// Inbox media (stage 1c) against the dev database, in rolled-back transactions.
// Storage and Telnyx are fakes here: a Map for the bucket, a stub for fetch —
// nothing leaves this machine. Numbers are +999 (no country), like the other tests.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, sign } from 'node:crypto';
import { createPrisma, type Tx } from '../src/lib/server/db.ts';
import { handleTelnyx } from '../src/lib/server/telnyx-webhook.ts';
import { dbStore } from '../src/lib/server/inbox.ts';
import { expireDue, retryFailed, serveMedia, storeMedia, storedBytes, wantsMedia, type MediaDeps } from '../src/lib/server/media.ts';
import type { FileStore } from '../src/lib/server/storage.ts';
import { disconnect } from './support/prisma.ts';
import { guard } from './support/guard.ts';

const db = createPrisma(process.env.DIRECT_URL ?? process.env.DATABASE_URL!);
after(async () => {
	await db.$disconnect();
	await disconnect();
});
class Rollback extends Error {}
const rolledBack = (fn: (tx: Tx) => Promise<void>) =>
	db.$transaction(async (tx) => { await guard(tx); await fn(tx); throw new Rollback(); }, { timeout: 120_000, maxWait: 20_000 }).catch((e) => {
		if (!(e instanceof Rollback)) throw e;
	});

// A bucket in memory, counting uploads.
function memoryFiles() {
	const files = new Map<string, Uint8Array>();
	const puts: string[] = [];
	const store: FileStore = {
		put: async (path, bytes) => void (puts.push(path), files.set(path, bytes)),
		remove: async (paths) => paths.forEach((p) => files.delete(p)),
		sign: async (path) => `https://signed.example/${path}`,
		get: async (path) => {
			const b = files.get(path);
			return b ? { body: new Blob([b as BlobPart]).stream(), length: b.length } : null;
		}
	};
	return { files, puts, store };
}
// A 2×3 PNG header is enough to read its size.
const png = (seed: number) => {
	const b = new Uint8Array(40);
	b.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 0, 0, 0, 2, 0, 0, 0, 3]);
	b[39] = seed;
	return b;
};
const serving = (bytes: Uint8Array): typeof fetch => async () => new Response(bytes as BodyInit, { status: 200, headers: { 'content-type': 'image/png' } });
const down: typeof fetch = async () => { throw new TypeError('fetch failed: ECONNRESET'); };

const { publicKey, privateKey } = generateKeyPairSync('ed25519');
const key = (publicKey.export({ format: 'der', type: 'spki' }) as Buffer).toString('base64');
const now = new Date();
const ts = String(Math.floor(+now / 1000));
const SENDER = '+999300000001';
const imageEvent = (n: number, extra: Record<string, unknown> = {}) =>
	JSON.stringify({
		data: {
			id: `zz-media-evt-${n}`,
			event_type: 'message.received',
			payload: {
				id: `zz-media-msg-${n}`,
				from: { phone_number: SENDER },
				body: { type: 'image', timestamp: String(Math.floor(+now / 1000)), image: { id: `m${n}`, url: `https://media.example/${n}.png`, mime_type: 'image/png', caption: 'flyer' }, ...extra }
			}
		}
	});
const deliver = (tx: Tx, body: string, d: MediaDeps) =>
	handleTelnyx({
		rawBody: body, signature: sign(null, Buffer.from(`${ts}|${body}`), privateKey).toString('base64'), timestamp: ts, publicKey: key, now,
		store: dbStore(tx), wantsMedia, afterStore: (id) => storeMedia(id, d), log: { error: () => {}, warn: () => {} }
	});
const messageOf = (tx: Tx, n: number) => tx.inboxMessage.findUniqueOrThrow({ where: { messageId: `zz-media-msg-${n}` }, include: { media: true } });

test('the webhook stores the message even when the media fetch fails — the media row says FAILED, with why', () =>
	rolledBack(async (tx) => {
		const mem = memoryFiles();
		const reply = await deliver(tx, imageEvent(1), { db: tx, files: mem.store, fetch: down });
		assert.equal(reply.status, 200);
		const m = await messageOf(tx, 1);
		assert.equal(m.kind, 'IMAGE');
		assert.deepEqual([m.media?.status, m.media?.attempts, m.media?.storagePath], ['FAILED', 1, null]);
		assert.match(m.media!.lastError!, /ECONNRESET/);
		assert.equal(mem.puts.length, 0);
		// A video: the message is stored, its media never looked for.
		const video = JSON.stringify({ data: { id: 'zz-media-evt-v', event_type: 'message.received', payload: { id: 'zz-media-msg-v', from: { phone_number: SENDER }, body: { type: 'video', video: { url: 'https://media.example/v.mp4', mime_type: 'video/mp4' } } } } });
		assert.equal((await deliver(tx, video, { db: tx, files: mem.store, fetch: serving(png(9)) })).status, 200);
		const v = await tx.inboxMessage.findUniqueOrThrow({ where: { messageId: 'zz-media-msg-v' }, include: { media: true } });
		assert.deepEqual([v.kind, v.media], ['VIDEO', null]);
	}));

test('retry flips FAILED → STORED; the same flyer from another message is one file, two rows', () =>
	rolledBack(async (tx) => {
		const mem = memoryFiles();
		await deliver(tx, imageEvent(2), { db: tx, files: mem.store, fetch: down });
		const failedId = (await messageOf(tx, 2)).id;
		// The thread is opened: its FAILED media is retried, and Telnyx answers this time.
		const got = await retryFailed({ db: tx, files: mem.store, fetch: serving(png(1)) }, { messageIds: [failedId] });
		assert.deepEqual(got, { stored: 1 });
		const m = (await messageOf(tx, 2)).media!;
		assert.deepEqual([m.status, m.attempts, m.width, m.height, m.bytes, m.lastError], ['STORED', 2, 2, 3, 40, null]);
		assert.match(m.storagePath!, /^sha256\/[0-9a-f]{64}\.png$/);
		assert.equal(Math.round((+m.expiresAt! - +m.storedAt!) / 86_400_000), 90);
		assert.deepEqual(mem.puts, [m.storagePath]);
		// The same bytes again, another message: no second upload, the same file.
		await deliver(tx, imageEvent(3), { db: tx, files: mem.store, fetch: serving(png(1)) });
		const twin = (await messageOf(tx, 3)).media!;
		assert.deepEqual([twin.status, twin.storagePath, mem.puts.length], ['STORED', m.storagePath, 1]);
		assert.equal(await storedBytes(tx) >= 40, true);
		// Ten tries and it stops: left FAILED, not retried again.
		await deliver(tx, imageEvent(4), { db: tx, files: mem.store, fetch: down });
		await tx.inboxMedia.update({ where: { messageId: (await messageOf(tx, 4)).id }, data: { attempts: 10 } });
		assert.deepEqual(await retryFailed({ db: tx, files: mem.store, fetch: serving(png(4)) }, { messageIds: [(await messageOf(tx, 4)).id] }), {});
	}));

test('expiry deletes the file only when no unexpired row points at it; rows, messages and settlements stay', () =>
	rolledBack(async (tx) => {
		const mem = memoryFiles();
		const d = { db: tx, files: mem.store, fetch: serving(png(7)) };
		await deliver(tx, imageEvent(5), d);
		await deliver(tx, imageEvent(6), d); // the same flyer
		const [a, b] = [(await messageOf(tx, 5)).media!, (await messageOf(tx, 6)).media!];
		assert.equal(a.storagePath, b.storagePath);
		await tx.venue.create({ data: { id: 'zz-media-club', name: 'ZZ Media Club', zoneName: 'KOLOLO', phones: [], conversationTest: 'NO' } });
		await tx.residency.create({ data: { id: 'zz-media-sundays', venueId: 'zz-media-club', eventName: 'ZZ Media Sundays', category: 'LIVE_BAND', dayOfWeek: 7, register: 'SOCIAL' } });
		await tx.inboxSettlement.create({
			data: { week: new Date('2026-12-14'), senderPhone: SENDER, senderKind: 'act', residencyId: 'zz-media-sundays', date: new Date('2026-12-20'), action: 'CONFIRM', messageIds: [(await messageOf(tx, 5)).id], appliedBy: 'TEST' }
		});
		const past = new Date(Date.now() - 86_400_000);
		// Only the first has expired: its row goes EXPIRED, the file stays for the second.
		await tx.inboxMedia.update({ where: { id: a.id }, data: { expiresAt: past } });
		assert.deepEqual(await expireDue(d), { expired: 1, filesDeleted: 0 });
		assert.equal(mem.files.has(a.storagePath!), true);
		// Then the second: now the file goes.
		await tx.inboxMedia.update({ where: { id: b.id }, data: { expiresAt: past } });
		assert.deepEqual(await expireDue(d), { expired: 1, filesDeleted: 1 });
		assert.equal(mem.files.has(a.storagePath!), false);
		const rows = await tx.inboxMedia.findMany({ where: { id: { in: [a.id, b.id] } } });
		assert.deepEqual(rows.map((r) => r.status), ['EXPIRED', 'EXPIRED']);
		assert.equal(await tx.inboxMessage.count({ where: { messageId: { in: ['zz-media-msg-5', 'zz-media-msg-6'] } } }), 2);
		assert.equal(await tx.inboxSettlement.count({ where: { senderPhone: SENDER } }), 1);
		// An expired file isn't fetched again.
		assert.equal(await storeMedia((await messageOf(tx, 5)).id, d), 'already');
	}));

test('the media route: a stored file comes back as itself (200, its type); missing 404, expired 410, never stored 404', () =>
	rolledBack(async (tx) => {
		const mem = memoryFiles();
		const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 4, 0, 0, 0xff, 0xc0, 0, 17, 8, 0, 3, 0, 2, 3, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0xff, 0xd9]);
		const flyer = (n: number) => imageEvent(n).replace('image/png', 'image/jpeg').replace(`${n}.png`, `${n}.jpg`);
		const d = { db: tx, files: mem.store, fetch: (async () => new Response(jpeg as BodyInit, { status: 200 })) as typeof fetch };
		await deliver(tx, flyer(8), d);
		const media = (await messageOf(tx, 8)).media!;
		const ok = await serveMedia(media.id, d);
		assert.equal(ok.status, 200);
		assert.equal(ok.headers.get('content-type'), 'image/jpeg');
		assert.match(ok.headers.get('cache-control')!, /^private/);
		assert.deepEqual(new Uint8Array(await ok.arrayBuffer()), jpeg);
		// Asked to download: an attachment.
		assert.match((await serveMedia(media.id, d, { download: true })).headers.get('content-disposition')!, /^attachment/);
		// No such row: 404. The file gone from the bucket: 404, not a 500.
		assert.equal((await serveMedia('no-such-media', d)).status, 404);
		mem.files.clear();
		assert.equal((await serveMedia(media.id, d)).status, 404);
		// Expired: 410 Gone.
		await tx.inboxMedia.update({ where: { id: media.id }, data: { status: 'EXPIRED' } });
		const gone = await serveMedia(media.id, d);
		assert.deepEqual([gone.status, await gone.text()], [410, 'Deleted after 90 days']);
		// Never stored (failed): 404. Storage not set up: 503.
		await deliver(tx, flyer(9), { ...d, fetch: down });
		assert.equal((await serveMedia((await messageOf(tx, 9)).media!.id, d)).status, 404);
		await tx.inboxMedia.update({ where: { id: media.id }, data: { status: 'STORED' } });
		assert.equal((await serveMedia(media.id, { db: tx, files: null })).status, 503);
	}));
