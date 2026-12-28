// Posters: a night's flyer, kept for good. ONE write — savePoster — for all
// three ways in (a WhatsApp flyer in the week review, an upload on the
// night's page, an image URL), the way settle.ts is the one write for the
// register. The original goes to the private "posters" bucket (deduplicated
// by sha256, never expired); then a JPEG copy, at most 1500 px on its long
// side, to the Drive Library folder — what Cora opens. A Drive failure never
// loses the poster: it is saved, marked FAILED and retried.
//
// A poster is evidence, never a confirm: nothing here touches a night's time,
// price, lineup or status, and no existing settlement or EVIDENCE row.

import sharp from 'sharp';
import { createHash } from 'node:crypto';
import { CALLER_NAME } from '$app/env/private';
import { prisma } from './prisma.js';
import type { Tx } from './db.js';
import type { FileStore } from './storage.js';
import type { Drive } from './drive.js';
import { Invalid } from './forms.js';
import { asDate, loadWeek } from './register.js';
import { mondayOf } from '../build/add.js';
import {
	DRIVE_MAX_ATTEMPTS,
	DRIVE_MAX_PX,
	NOT_AN_IMAGE,
	POSTER_MAX_BYTES,
	STANDING_IS_GENERIC,
	TOO_LARGE,
	driveLink,
	driveName,
	nightOfRow,
	pickPoster,
	posterPath,
	refuseImageUrl,
	sniffImage,
	type LivePoster,
	type PosterRule,
	type PosterScope
} from '../posters.js';

export interface PosterDeps {
	files: FileStore | null; //  the "posters" bucket
	inbox: FileStore | null; //  the "inbox-media" bucket: read only, for a WhatsApp flyer's bytes
	drive: Drive | null;
	driveOff?: string; //        why there's no Drive (not configured): the FAILED reason
	fetch?: typeof fetch; //     the image-URL path
	now?: () => Date;
}

export type PosterFrom = { kind: 'WHATSAPP'; mediaId: string } | { kind: 'UPLOAD'; bytes: Uint8Array } | { kind: 'URL'; url: string };
export interface PosterInput {
	night: { residencyId?: string | null; occurrenceId?: string | null };
	scope: PosterScope;
	date?: string | null; // "this date only" on a standing night; a WhatsApp flyer's night date
	showsDate: boolean;
	showsGuest: boolean;
	from: PosterFrom;
	originalUrl?: string | null;
}

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const day = (d: Date) => d.toISOString().slice(0, 10);

/** Where the poster goes: the slot it fills (and retires the old one of), and the names its Drive copy gets. */
async function slotOf(db: Tx, input: PosterInput) {
	if (input.night.occurrenceId) {
		const o = await db.occurrence.findUnique({
			where: { id: input.night.occurrenceId },
			select: { id: true, date: true, eventName: true, residencyId: true, venue: { select: { name: true } }, residency: { select: { eventName: true } } }
		});
		if (!o) throw new Invalid('That night is no longer in the register.');
		// A standing night's own date (an override row): the poster belongs to the standing night, on that date.
		if (o.residencyId) {
			return input.scope === 'standing'
				? { residencyId: o.residencyId, occurrenceId: null, date: null, venue: o.venue.name, night: o.residency!.eventName, label: null }
				: { residencyId: o.residencyId, occurrenceId: null, date: day(o.date), venue: o.venue.name, night: o.eventName, label: day(o.date) };
		}
		if (input.scope === 'standing') throw new Invalid('A one-date night has no standing poster — choose “this date only”.');
		return { residencyId: null, occurrenceId: o.id, date: null, venue: o.venue.name, night: o.eventName, label: day(o.date) };
	}
	if (!input.night.residencyId) throw new Invalid('Which night is it the poster for?');
	const r = await db.residency.findUnique({ where: { id: input.night.residencyId }, select: { id: true, eventName: true, venue: { select: { name: true } } } });
	if (!r) throw new Invalid('That night is no longer in the register.');
	if (input.scope === 'standing') return { residencyId: r.id, occurrenceId: null, date: null, venue: r.venue.name, night: r.eventName, label: null };
	if (!input.date || !DATE.test(input.date)) throw new Invalid('Which date is this poster for?');
	return { residencyId: r.id, occurrenceId: null, date: input.date, venue: r.venue.name, night: r.eventName, label: input.date };
}

/** The slot's live poster(s), for retiring: same night, same date. */
const slotWhere = (s: { residencyId: string | null; occurrenceId: string | null; date: string | null }) =>
	s.occurrenceId ? { occurrenceId: s.occurrenceId, retiredAt: null } : { residencyId: s.residencyId, date: s.date ? asDate(s.date) : null, occurrenceId: null, retiredAt: null };

async function readAll(body: ReadableStream<Uint8Array>, max: number) {
	const reader = body.getReader();
	const parts: Uint8Array[] = [];
	let n = 0;
	for (;;) {
		const { done, value } = await reader.read();
		if (done) break;
		n += value.length;
		if (n > max) {
			await reader.cancel().catch(() => {});
			throw new Invalid(TOO_LARGE);
		}
		parts.push(value);
	}
	return new Uint8Array(Buffer.concat(parts));
}

/** A direct image URL's bytes: redirects followed by hand (each hop checked again), 10 MB at most, never a page. */
export async function fetchImage(url: string, f: typeof fetch) {
	let at = url;
	for (let hop = 0; hop < 4; hop++) {
		const no = refuseImageUrl(at);
		if (no) throw new Invalid(no);
		let res: Response;
		try {
			res = await f(at, { redirect: 'manual', signal: AbortSignal.timeout(15_000), headers: { accept: 'image/*', 'user-agent': 'PartyWeya-backend/1.0 (poster fetch)' } });
		} catch {
			throw new Invalid('Couldn’t fetch that image — check the link, or upload the file.');
		}
		const next = res.headers.get('location');
		if (res.status >= 300 && res.status < 400 && next) {
			at = new URL(next, at).toString();
			continue;
		}
		if (!res.ok || !res.body) throw new Invalid(`That image link answered HTTP ${res.status}.`);
		const type = (res.headers.get('content-type') ?? '').toLowerCase();
		if (type.startsWith('text/html')) throw new Invalid('That link opens a page, not an image. Open the image itself and copy its address — or upload the file.');
		if (Number(res.headers.get('content-length') ?? 0) > POSTER_MAX_BYTES) throw new Invalid(TOO_LARGE);
		return readAll(res.body, POSTER_MAX_BYTES);
	}
	throw new Invalid('That link redirects too many times.');
}

async function bytesOf(from: PosterFrom, d: PosterDeps) {
	if (from.kind === 'UPLOAD') return { bytes: from.bytes, message: null, imageUrl: null };
	if (from.kind === 'URL') return { bytes: await fetchImage(from.url, d.fetch ?? fetch), message: null, imageUrl: from.url.trim() };
	const m = await prisma.inboxMedia.findUnique({
		where: { id: from.mediaId },
		select: { status: true, storagePath: true, messageId: true, message: { select: { contactPhone: true } } }
	});
	if (!m) throw new Invalid('That flyer isn’t in the inbox.');
	if (m.status !== 'STORED' || !m.storagePath) throw new Invalid('That flyer’s file is no longer stored — upload it on the night’s page instead.');
	if (!d.inbox) throw new Invalid('Storage isn’t configured — nothing was saved.');
	const got = await d.inbox.get(m.storagePath, 20_000);
	if (!got) throw new Invalid('That flyer’s file is no longer stored — upload it on the night’s page instead.');
	return { bytes: await readAll(got.body, POSTER_MAX_BYTES), message: { id: m.messageId, phone: m.message.contactPhone }, imageUrl: null };
}

/** The image, checked from its bytes: JPEG / PNG / WebP, 10 MB at most, and it decodes. */
async function checked(bytes: Uint8Array) {
	if (bytes.length > POSTER_MAX_BYTES) throw new Invalid(TOO_LARGE);
	const mime = sniffImage(bytes);
	if (!mime) throw new Invalid(NOT_AN_IMAGE);
	try {
		const m = await sharp(bytes).metadata();
		return { mime, width: m.width ?? null, height: m.height ?? null };
	} catch {
		throw new Invalid(NOT_AN_IMAGE);
	}
}

/**
 * Save a poster: the slot (a standing night, one date of it, or a dated night),
 * the image (from a WhatsApp flyer, an upload or a URL), the original stored
 * once per sha256, the slot's old poster retired, the row written — and, for a
 * WhatsApp flyer, its POSTER settlement. Then the Drive copy, whose failure
 * leaves the poster saved and FAILED.
 */
export async function savePoster(input: PosterInput, d: PosterDeps) {
	const now = d.now ?? (() => new Date());
	if (input.scope === 'standing' && (input.showsDate || input.showsGuest)) throw new Invalid(STANDING_IS_GENERIC);
	const slot = await slotOf(prisma, input);
	if (input.from.kind === 'WHATSAPP' && (!input.date || !DATE.test(input.date))) throw new Invalid('Which night’s date was the flyer attached to?');
	if (!d.files) throw new Invalid('Storage isn’t configured — nothing was saved.');
	const got = await bytesOf(input.from, d);
	const img = await checked(got.bytes);
	const sha256 = createHash('sha256').update(got.bytes).digest('hex');
	// The same image already stored (for this night or another): one file, its own row.
	const twin = await prisma.poster.findFirst({ where: { sha256 }, select: { storagePath: true } });
	const storagePath = twin?.storagePath ?? posterPath(sha256, img.mime);
	if (!twin) await d.files.put(storagePath, got.bytes, img.mime, 30_000);

	const at = now();
	const poster = await prisma.$transaction(async (tx: Tx) => {
		await tx.poster.updateMany({ where: slotWhere(slot), data: { retiredAt: at } });
		const p = await tx.poster.create({
			data: {
				residencyId: slot.residencyId,
				occurrenceId: slot.occurrenceId,
				date: slot.date ? asDate(slot.date) : null,
				storagePath,
				sha256,
				mimeType: img.mime,
				bytes: got.bytes.length,
				width: img.width,
				height: img.height,
				source: input.from.kind,
				messageId: got.message?.id ?? null,
				imageUrl: got.imageUrl,
				originalUrl: input.originalUrl?.trim() || null,
				showsDate: input.showsDate,
				showsGuest: input.showsGuest,
				addedBy: CALLER_NAME,
				addedAt: at
			}
		});
		if (input.from.kind === 'WHATSAPP' && got.message) {
			await tx.inboxSettlement.create({
				data: {
					week: asDate(mondayOf(input.date!)),
					senderPhone: got.message.phone,
					senderKind: 'flyer',
					residencyId: slot.residencyId,
					occurrenceId: slot.occurrenceId,
					date: asDate(input.date!),
					action: 'POSTER',
					value: { flyer: true, mediaId: input.from.mediaId, messageId: got.message.id, eventName: slot.night, posterId: p.id, scope: input.scope },
					messageIds: [got.message.id],
					appliedBy: CALLER_NAME
				}
			});
		}
		return p;
	});
	const drive = await copyToDrive(poster.id, d);
	const where = slot.label ? `${slot.night}, ${slot.label} only` : `${slot.night}, every week`;
	return {
		id: poster.id,
		drive,
		message: drive.status === 'STORED' ? `Poster saved for ${where} — in Drive.` : `Poster saved for ${where}. Its Drive copy failed (${drive.error}) — it’s retried, and listed on /posters.`
	};
}

/** A JPEG for Drive: turned upright, at most 1500 px on the long side, on white (no transparency). */
export const toJpeg = (bytes: Uint8Array) =>
	sharp(bytes).rotate().resize(DRIVE_MAX_PX, DRIVE_MAX_PX, { fit: 'inside', withoutEnlargement: true }).flatten({ background: '#ffffff' }).jpeg({ quality: 85, mozjpeg: true }).toBuffer();

/** The poster's Drive copy: made once; a failure is recorded (and retried by retryDrive). */
export async function copyToDrive(id: string, d: PosterDeps): Promise<{ status: 'STORED' | 'FAILED'; fileId: string | null; error: string | null }> {
	const now = d.now ?? (() => new Date());
	const p = await prisma.poster.findUniqueOrThrow({
		where: { id },
		select: {
			storagePath: true,
			driveStatus: true,
			driveFileId: true,
			driveAttempts: true,
			date: true,
			residency: { select: { eventName: true, venue: { select: { name: true } } } },
			occurrence: { select: { eventName: true, date: true, venue: { select: { name: true } } } }
		}
	});
	if (p.driveStatus === 'STORED' && p.driveFileId) return { status: 'STORED', fileId: p.driveFileId, error: null };
	const fail = async (error: string) => {
		await prisma.poster.update({ where: { id }, data: { driveStatus: 'FAILED', driveError: error.slice(0, 300), driveAttempts: p.driveAttempts + 1, driveLastAttemptAt: now() } });
		return { status: 'FAILED' as const, fileId: null, error };
	};
	if (!d.drive) return fail(d.driveOff ?? 'Google Drive isn’t configured');
	if (!d.files) return fail('Storage isn’t configured');
	try {
		const got = await d.files.get(p.storagePath, 20_000);
		if (!got) return fail('the stored original is missing');
		const jpeg = await toJpeg(await readAll(got.body, POSTER_MAX_BYTES));
		const night = p.occurrence ?? p.residency!;
		const date = p.occurrence ? day(p.occurrence.date) : p.date ? day(p.date) : null;
		const fileId = await d.drive.upload(driveName(night.venue.name, night.eventName, date), new Uint8Array(jpeg), 'image/jpeg');
		await prisma.poster.update({ where: { id }, data: { driveStatus: 'STORED', driveFileId: fileId, driveError: null, driveAttempts: p.driveAttempts + 1, driveLastAttemptAt: now() } });
		return { status: 'STORED', fileId, error: null };
	} catch (e) {
		return fail(e instanceof Error ? e.message : 'the Drive upload failed');
	}
}

/** Live posters with no Drive copy yet: FAILED ones, and PENDING ones left over (a copy cut off mid-way). Never past DRIVE_MAX_ATTEMPTS. */
export async function retryDrive(d: PosterDeps, o: { ids?: string[]; limit?: number } = {}) {
	const now = (d.now ?? (() => new Date()))();
	const rows = await prisma.poster.findMany({
		where: {
			retiredAt: null,
			driveAttempts: { lt: DRIVE_MAX_ATTEMPTS },
			OR: [{ driveStatus: 'FAILED' }, { driveStatus: 'PENDING', addedAt: { lt: new Date(+now - 5 * 60_000) } }],
			...(o.ids && { id: { in: o.ids } })
		},
		orderBy: { driveLastAttemptAt: { sort: 'asc', nulls: 'first' } },
		take: o.limit ?? 20,
		select: { id: true }
	});
	const out = { stored: 0, failed: 0 };
	for (const r of rows) out[(await copyToDrive(r.id, d)).status === 'STORED' ? 'stored' : 'failed']++;
	return out;
}

// ── Reading ──────────────────────────────────────────────────────────────

const LIVE = { id: true, residencyId: true, occurrenceId: true, date: true, showsDate: true, showsGuest: true, driveFileId: true, driveStatus: true, retiredAt: true } as const;
const live = (p: { date: Date | null; retiredAt: Date | null } & Omit<LivePoster, 'date' | 'retiredAt'>): LivePoster => ({ ...p, date: p.date ? day(p.date) : null, retiredAt: p.retiredAt?.toISOString() ?? null });

/** The live posters of these nights. */
async function livePosters(db: Tx, residencyIds: string[], occurrenceIds: string[]) {
	const rows = await db.poster.findMany({ where: { retiredAt: null, OR: [{ residencyId: { in: residencyIds } }, { occurrenceId: { in: occurrenceIds } }] }, select: LIVE });
	return rows.map(live);
}

/** Each week row's poster, in place (posterUrl, posterRule): the build pages' cards, which the carousel tab reads. */
export async function markPosters<R extends { key: string; kind: string; residencyId?: string; date: string; posterUrl?: string | null; posterRule?: PosterRule | null }>(rows: R[], db: Tx = prisma) {
	const nights = rows.map(nightOfRow);
	const posters = await livePosters(db, [...new Set(nights.flatMap((n) => (n.residencyId ? [n.residencyId] : [])))], nights.flatMap((n) => (n.occurrenceId ? [n.occurrenceId] : [])));
	rows.forEach((r, i) => {
		const got = pickPoster(nights[i], posters);
		r.posterUrl = got ? driveLink(got.poster.driveFileId!) : null;
		r.posterRule = got?.rule ?? null;
	});
}

/** GET /api/posters?week=: one row per night that week — its id, date, the Drive link or null, and the rule that picked it. */
export async function weekPosters(week: string, db: Tx = prisma) {
	const { rows } = await loadWeek(week, db);
	await markPosters(rows, db);
	return rows.map((r) => ({
		night: r.key,
		kind: r.kind,
		residencyId: r.residencyId ?? null,
		occurrenceId: r.kind === 'STANDING' ? null : r.key,
		date: r.date,
		eventName: r.eventName,
		venue: r.venue.name,
		posterUrl: r.posterUrl ?? null,
		rule: r.posterRule ?? null
	}));
}

/** A night's posters, for its page: live first, then the retired ones (history). */
export async function nightPosters(night: { residencyId?: string; occurrenceId?: string }, db: Tx = prisma) {
	const rows = await db.poster.findMany({
		where: night.occurrenceId ? { occurrenceId: night.occurrenceId } : { residencyId: night.residencyId },
		orderBy: [{ retiredAt: { sort: 'desc', nulls: 'first' } }, { date: { sort: 'asc', nulls: 'first' } }, { addedAt: 'desc' }],
		select: { id: true, date: true, source: true, showsDate: true, showsGuest: true, addedBy: true, addedAt: true, retiredAt: true, driveFileId: true, driveStatus: true, driveError: true, width: true, height: true }
	});
	return rows.map((p) => ({
		...p,
		date: p.date ? day(p.date) : null,
		addedAt: p.addedAt.toISOString(),
		retiredAt: p.retiredAt?.toISOString() ?? null,
		driveUrl: p.driveFileId && p.driveStatus === 'STORED' ? driveLink(p.driveFileId) : null
	}));
}

/** /posters: standing nights with no live standing poster (by venue), and live posters whose Drive copy failed. */
export async function posterGaps(db: Tx = prisma) {
	const [nights, failed] = await Promise.all([
		db.residency.findMany({
			where: { active: true, posters: { none: { date: null, retiredAt: null } } },
			select: { id: true, eventName: true, dayOfWeek: true, venue: { select: { name: true } } },
			orderBy: [{ venue: { name: 'asc' } }, { eventName: 'asc' }]
		}),
		db.poster.findMany({
			where: { retiredAt: null, driveStatus: 'FAILED' },
			orderBy: { addedAt: 'desc' },
			select: { id: true, residencyId: true, occurrenceId: true, date: true, driveError: true, driveAttempts: true, residency: { select: { eventName: true, venue: { select: { name: true } } } }, occurrence: { select: { eventName: true, venue: { select: { name: true } } } } }
		})
	]);
	return {
		missing: nights.map((n) => ({ id: n.id, eventName: n.eventName, venue: n.venue.name, dayOfWeek: n.dayOfWeek })),
		failed: failed.map((p) => ({
			id: p.id,
			href: p.occurrenceId ? `/occurrences/${p.occurrenceId}` : `/residencies/${p.residencyId}`,
			eventName: (p.occurrence ?? p.residency)!.eventName,
			venue: (p.occurrence ?? p.residency)!.venue.name,
			date: p.date ? day(p.date) : null,
			error: p.driveError,
			attempts: p.driveAttempts
		}))
	};
}

/** The stored original, for the night page's thumbnail (behind the login). */
export async function posterFile(id: string, files: FileStore | null) {
	const p = await prisma.poster.findUnique({ where: { id }, select: { storagePath: true, mimeType: true } });
	if (!p || !files) return null;
	const got = await files.get(p.storagePath);
	return got ? { body: got.body, mimeType: p.mimeType } : null;
}

/** Which EVIDENCE flyers (by media id) are already a live poster — the week review shows them so. */
export async function postersFromMessages(messageIds: string[], db: Tx = prisma) {
	if (!messageIds.length) return new Set<string>();
	const rows = await db.poster.findMany({ where: { messageId: { in: messageIds }, retiredAt: null }, select: { messageId: true } });
	return new Set(rows.map((r) => r.messageId!));
}

// ── "Use as poster" on a WhatsApp flyer ──────────────────────────────────

/**
 * A flyer already attached as a night's EVIDENCE, made that night's poster:
 * the night and date come from its EVIDENCE row (never from the page), the
 * bytes from inbox-media. "This date only" unless standing is chosen.
 */
export async function posterFromFlyer(f: { mediaId: string; scope: PosterScope; showsDate: boolean; showsGuest: boolean }, d: PosterDeps) {
	if (!f.mediaId) throw new Invalid('Which flyer?');
	const ev = await prisma.inboxSettlement.findFirst({
		where: { senderKind: 'flyer', action: 'EVIDENCE', value: { path: ['mediaId'], equals: f.mediaId } },
		orderBy: { appliedAt: 'desc' },
		select: { residencyId: true, occurrenceId: true, date: true }
	});
	if (!ev) throw new Invalid('Attach the flyer to its night first (“Lead from this flyer” → already in) — then use it as the poster.');
	const r = await savePoster(
		{ night: { residencyId: ev.residencyId, occurrenceId: ev.occurrenceId }, scope: f.scope, date: day(ev.date), showsDate: f.showsDate, showsGuest: f.showsGuest, from: { kind: 'WHATSAPP', mediaId: f.mediaId } },
		d
	);
	return { message: r.message, href: ev.occurrenceId ? `/occurrences/${ev.occurrenceId}` : `/residencies/${ev.residencyId}`, posterId: r.id };
}

/** Each EVIDENCE flyer's poster state, by media id: made into a poster (and still live?), or not yet. */
export async function flyerPosterMarks(messageIds: string[], db: Tx = prisma) {
	if (!messageIds.length) return {} as Record<string, { line: string; live: boolean }>;
	const rows = await db.inboxSettlement.findMany({
		where: { senderKind: 'flyer', action: 'POSTER', messageIds: { hasSome: messageIds } },
		orderBy: { appliedAt: 'asc' },
		select: { value: true, date: true }
	});
	const ids = rows.map((r) => (r.value as { posterId?: string }).posterId).filter((x): x is string => !!x);
	const posters = new Map((await db.poster.findMany({ where: { id: { in: ids } }, select: { id: true, retiredAt: true, date: true, occurrenceId: true } })).map((p) => [p.id, p]));
	const out: Record<string, { line: string; live: boolean }> = {};
	for (const r of rows) {
		const v = r.value as { mediaId?: string; posterId?: string; eventName?: string };
		const p = v.posterId ? posters.get(v.posterId) : undefined;
		if (!v.mediaId || !p) continue;
		const scope = p.date || p.occurrenceId ? `${day(r.date)} only` : 'every week';
		out[v.mediaId] = { line: `→ poster: ${v.eventName ?? 'the night'}, ${scope}${p.retiredAt ? ' (since replaced)' : ''}`, live: !p.retiredAt };
	}
	return out;
}

// ── A night page's poster panel ──────────────────────────────────────────

/**
 * What a night's page shows: the poster it shows now (by the carousel's rule,
 * on `on`), its posters — live first, then history — and whether standing can
 * be chosen. A standing night's date (an override row) shows the standing
 * night's posters for that date and its standing one.
 */
export async function posterPanel(night: { residencyId?: string; occurrenceId?: string }, on: string, db: Tx = prisma) {
	let residencyId = night.residencyId ?? null;
	let occurrenceId = night.occurrenceId ?? null;
	let fixedDate: string | null = null;
	if (occurrenceId) {
		const o = await db.occurrence.findUniqueOrThrow({ where: { id: occurrenceId }, select: { residencyId: true, date: true } });
		fixedDate = day(o.date);
		if (o.residencyId) [residencyId, occurrenceId] = [o.residencyId, null];
	}
	const all = await nightPosters(occurrenceId ? { occurrenceId } : { residencyId: residencyId! }, db);
	const posters = fixedDate && !occurrenceId ? all.filter((p) => p.date === null || p.date === fixedDate) : all;
	const liveRows = await db.poster.findMany({ where: { id: { in: posters.filter((p) => !p.retiredAt).map((p) => p.id) } }, select: LIVE });
	const got = pickPoster({ residencyId, occurrenceId, date: fixedDate ?? on }, liveRows.map(live));
	return {
		posters,
		current: got ? { id: got.poster.id, rule: got.rule, driveUrl: driveLink(got.poster.driveFileId!) } : null,
		standing: !!residencyId,
		date: fixedDate
	};
}

