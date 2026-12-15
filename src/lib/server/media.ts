// Inbox media (stage 1c), the database and network side: copy a message's
// image or document from Telnyx into Storage, retry the ones that failed,
// expire the old ones, and add up what's stored. Every dependency is passed
// in (database, file store, fetch, clock), so the tests run it against fakes;
// media-env.ts wires the real ones.
//
// A message is always stored before its media is fetched (the webhook), and a
// media failure only ever writes a FAILED row — it never touches the message.

import { createHash } from 'node:crypto';
import type { Tx } from './db.js';
import type { FileStore } from './storage.js';
import { MAX_ATTEMPTS, WARN_BYTES, expiryOf, expiryPlan, imageSize, pathFor, retryable, sizeLabel, sourceOf, storeAs } from '#lib/inbox/media.js';

export const MAX_BYTES = 25 * 1024 * 1024; // a bigger file is refused (the Free plan caps uploads at 50 MB)

type Log = Pick<Console, 'warn' | 'error'>;

export interface MediaDeps {
	db: Tx;
	files: FileStore | null; //    null: Storage isn't configured — nothing is fetched or recorded
	fetch?: typeof fetch;
	now?: () => Date;
	log?: Log;
	fetchMs?: number; //           the webhook keeps these short (Vercel's time limit); the cron and backfill don't
	uploadMs?: number;
}

export type MediaOutcome = 'stored' | 'deduplicated' | 'failed' | 'skipped' | 'already' | 'not-configured';

const sha256 = (b: Uint8Array) => createHash('sha256').update(b).digest('hex');
const short = (e: unknown) => (e instanceof Error ? `${e.name === 'TimeoutError' ? 'timed out: ' : ''}${e.message}` : String(e)).slice(0, 500);

/** Whether a parsed message's media is one we store — checked before touching the database. */
export const wantsMedia = (m: { kind: string; mediaMeta: unknown }) => !!storeAs(m.kind, sourceOf(m.mediaMeta)?.mime);

/**
 * Copy one message's media into Storage. Idempotent: a message already
 * STORED or EXPIRED is left alone; a FAILED one is tried again. Same bytes
 * already stored (sha256) → no upload, the row points at that file.
 */
export async function storeMedia(messageId: string, d: MediaDeps): Promise<MediaOutcome> {
	const now = d.now ?? (() => new Date());
	const m = await d.db.inboxMessage.findUnique({
		where: { id: messageId },
		select: { id: true, kind: true, mediaMeta: true, media: { select: { status: true, attempts: true } } }
	});
	if (!m) return 'skipped';
	const src = sourceOf(m.mediaMeta);
	const as = storeAs(m.kind, src?.mime ?? (m.mediaMeta as { mime_type?: string } | null)?.mime_type);
	if (!as) return 'skipped';
	if (m.media && m.media.status !== 'FAILED') return 'already';
	if (!d.files) return 'not-configured';

	const attempts = (m.media?.attempts ?? 0) + 1;
	const mimeType = src?.mime ?? 'application/octet-stream';
	const failed = async (error: string, final = false) => {
		const data = { status: 'FAILED' as const, mimeType, fileName: src?.fileName ?? null, lastError: error, attempts: final ? Math.max(attempts, MAX_ATTEMPTS) : attempts, lastAttemptAt: now() };
		await d.db.inboxMedia.upsert({ where: { messageId }, create: { messageId, ...data }, update: data });
		return 'failed' as const;
	};
	if (!src) return failed('no media link in the message', true);

	let bytes: Uint8Array;
	try {
		const res = await (d.fetch ?? fetch)(src.url, { signal: AbortSignal.timeout(d.fetchMs ?? 20_000) });
		if (!res.ok) return failed(`fetch: HTTP ${res.status}`, res.status === 404 || res.status === 410);
		const declared = Number(res.headers.get('content-length') ?? 0);
		if (declared > MAX_BYTES) return failed(`too large: ${sizeLabel(declared)}`, true);
		bytes = new Uint8Array(await res.arrayBuffer());
	} catch (e) {
		return failed(`fetch: ${short(e)}`);
	}
	if (bytes.length > MAX_BYTES) return failed(`too large: ${sizeLabel(bytes.length)}`, true);
	if (!bytes.length) return failed('fetch: empty file');

	const hash = sha256(bytes);
	// The same file already stored for another message: point at it.
	const twin = await d.db.inboxMedia.findFirst({ where: { sha256: hash, status: 'STORED', storagePath: { not: null } }, select: { storagePath: true } });
	const storagePath = twin?.storagePath ?? pathFor(hash, mimeType, src.fileName);
	if (!twin) {
		try {
			await d.files.put(storagePath, bytes, mimeType, d.uploadMs ?? 30_000);
		} catch (e) {
			return failed(`upload: ${short(e)}`);
		}
	}
	const size = as === 'image' ? imageSize(bytes) : null;
	const at = now();
	const data = {
		status: 'STORED' as const,
		storagePath,
		mimeType,
		bytes: bytes.length,
		sha256: hash,
		width: size?.width ?? null,
		height: size?.height ?? null,
		fileName: src.fileName,
		storedAt: at,
		expiresAt: expiryOf(at),
		lastError: null,
		attempts,
		lastAttemptAt: at
	};
	await d.db.inboxMedia.upsert({ where: { messageId }, create: { messageId, ...data }, update: data });
	return twin ? 'deduplicated' : 'stored';
}

/**
 * Try FAILED media again — the given messages' (a thread or the week review
 * opened), or the oldest leftovers (the daily cron). Never past MAX_ATTEMPTS:
 * those stay FAILED and show as failed.
 */
export async function retryFailed(d: MediaDeps, o: { messageIds?: string[]; limit?: number } = {}) {
	const rows = await d.db.inboxMedia.findMany({
		where: { status: 'FAILED', attempts: { lt: MAX_ATTEMPTS }, ...(o.messageIds && { messageId: { in: o.messageIds } }) },
		orderBy: { lastAttemptAt: 'asc' },
		take: o.limit ?? 20,
		select: { messageId: true, status: true, attempts: true }
	});
	const out: Record<string, number> = {};
	for (const r of rows.filter(retryable)) {
		const got = await storeMedia(r.messageId, d);
		out[got] = (out[got] ?? 0) + 1;
	}
	return out;
}

/**
 * Past expiresAt: the file deleted — unless a newer message's unexpired row
 * still points at it — and the row marked EXPIRED. The row and the message
 * stay; settlements don't refer to files and are untouched.
 */
export async function expireDue(d: MediaDeps) {
	const now = (d.now ?? (() => new Date()))();
	const due = await d.db.inboxMedia.findMany({ where: { status: 'STORED', expiresAt: { lte: now } }, select: { storagePath: true } });
	if (!due.length || !d.files) return { expired: 0, filesDeleted: 0 };
	const paths = [...new Set(due.map((r) => r.storagePath).filter((p): p is string => !!p))];
	const sharing = await d.db.inboxMedia.findMany({
		where: { OR: [{ storagePath: { in: paths } }, { status: 'STORED', expiresAt: { lte: now } }] },
		select: { id: true, storagePath: true, status: true, expiresAt: true }
	});
	const plan = expiryPlan(sharing, now);
	await d.files.remove(plan.deleteFiles); // the files first: a failed delete leaves the rows STORED, to try again tomorrow
	await d.db.inboxMedia.updateMany({ where: { id: { in: plan.expire } }, data: { status: 'EXPIRED' } });
	return { expired: plan.expire.length, filesDeleted: plan.deleteFiles.length };
}

/** Bytes in Storage now: each stored file once, however many messages share it. */
export async function storedBytes(db: Tx): Promise<number> {
	const rows = await db.$queryRaw<{ total: bigint | number | null }[]>`
		SELECT coalesce(sum(bytes), 0) AS total
		FROM (SELECT DISTINCT ON ("storagePath") "storagePath", bytes FROM "InboxMedia" WHERE status = 'STORED' AND "storagePath" IS NOT NULL) f`;
	return Number(rows[0]?.total ?? 0);
}

/** A warning in the logs once Storage passes 700 MB (the Free plan has 1 GB). */
export async function warnIfLarge(db: Tx, log: Log = console) {
	const total = await storedBytes(db);
	if (total > WARN_BYTES) log.warn(`inbox media: ${sizeLabel(total)} stored — above the ${sizeLabel(WARN_BYTES)} warning line (Free plan: 1 GB)`);
	return total;
}

/**
 * One stored file, as the page gets it: streamed from the private bucket
 * with its own type (200), or a plain status — 404 not stored (never, or
 * failed), 410 expired (deleted after 90 days), 503 Storage not set up, 502
 * Storage didn't answer. A document asked for with `download` keeps its name.
 */
export async function serveMedia(id: string, d: Pick<MediaDeps, 'db' | 'files'>, o: { download?: boolean } = {}): Promise<Response> {
	const text = (status: number, message: string) => new Response(message, { status, headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' } });
	const m = await d.db.inboxMedia.findUnique({ where: { id }, select: { status: true, storagePath: true, mimeType: true, fileName: true } });
	if (!m) return text(404, 'No such file');
	if (m.status === 'EXPIRED') return text(410, 'Deleted after 90 days');
	if (m.status !== 'STORED' || !m.storagePath) return text(404, 'Not stored');
	if (!d.files) return text(503, 'Storage isn’t configured');
	let file: Awaited<ReturnType<FileStore['get']>>;
	try {
		file = await d.files.get(m.storagePath);
	} catch (e) {
		console.error('inbox media: read failed', { id, error: e });
		return text(502, 'Storage didn’t answer');
	}
	if (!file) return text(404, 'File missing from Storage');
	const name = (m.fileName ?? 'file').replace(/["\\\r\n]/g, '_');
	return new Response(file.body, {
		status: 200,
		headers: {
			'content-type': m.mimeType,
			...(file.length && { 'content-length': String(file.length) }),
			'content-disposition': `${o.download ? 'attachment' : 'inline'}; filename="${name}"; filename*=UTF-8''${encodeURIComponent(m.fileName ?? 'file')}`,
			// Private to this browser; the same flyer on the next page view comes from its cache.
			'cache-control': 'private, max-age=3600',
			'x-content-type-options': 'nosniff'
		}
	});
}
