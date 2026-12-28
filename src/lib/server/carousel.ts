// The weekly carousel: the week's card list, saved as versions; the photo
// library; and rendering. Writes only CarouselVersion, CarouselPhotoUse,
// CarouselPhoto and the "posters" bucket's carousel/ folder. Never a night:
// the card list is what's printed, not a register edit — a wrong fact is
// fixed in the register and the card edited here, by hand.
//
// Photos follow two rules, checked on every save: a cover is used once, ever;
// a background not again within 4 weeks. "Used" means named by a week's
// current (latest) version, or recorded from the MEDIA LOG (usedBefore).

import sharp from 'sharp';
import { createHash, randomUUID } from 'node:crypto';
import { zipSync } from 'fflate';
import { CALLER_NAME } from '$app/env/private';
import { prisma } from './prisma.js';
import type { Tx } from './db.js';
import type { FileStore } from './storage.js';
import { Invalid } from './forms.js';
import { asDate, isoDate } from './register.js';
import { fetchImage } from './posters.js';
import { NOT_AN_IMAGE, sniffImage } from '../posters.js';
import { addDays } from '../build/week.js';
import { cardChanges, checkCard, columnsOf, creditOf, driveFileId, parseCards, posterState, priceLabel, type Card, type RowError } from '../build/carousel.js';
import { fitErrors, previewOf, renderCarousel, type Load, type PhotoIn } from './carousel-render.js';
import type { CarouselPhotoKind } from '../../generated/prisma/client';

export const PHOTO_MAX_BYTES = 30 * 1024 * 1024;
export const CARD_IMAGE_MAX_BYTES = 10 * 1024 * 1024;
export const BACKGROUND_GAP_DAYS = 28; // "not again within 4 weeks"
export const MAX_BACKGROUNDS = 3;
const EXT: Record<string, string> = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' };

export interface CarouselDeps {
	files: FileStore | null; // the "posters" bucket
	load: Load; //              static/ (fonts, arrows)
	fetch?: typeof fetch; //    a card image from a link
	by?: string;
}
const who = (d: { by?: string }) => d.by ?? CALLER_NAME ?? 'unknown';
const need = (files: FileStore | null) => {
	if (!files) throw new Invalid('Storage isn’t configured — nothing was saved.');
	return files;
};

export interface BackgroundUse {
	photoId: string;
	from: number;
	to: number;
}
export interface Photos {
	coverId: string | null;
	credit: string;
	backgrounds: BackgroundUse[];
}

// ── Reading ──

const versionInclude = { uses: { include: { photo: true } } } as const;

export async function currentVersion(week: string, db: Tx = prisma) {
	return db.carouselVersion.findFirst({ where: { week: asDate(week) }, orderBy: { n: 'desc' }, include: versionInclude });
}
export type Version = NonNullable<Awaited<ReturnType<typeof currentVersion>>>;

export const cardsOf = (v: { cards: unknown } | null) => ((v?.cards as Card[] | undefined) ?? []).map((c) => ({ ...c }));
export function photosOf(v: Version | null): Photos {
	if (!v) return { coverId: null, credit: '', backgrounds: [] };
	return {
		coverId: v.uses.find((u) => u.role === 'COVER')?.photoId ?? null,
		credit: v.coverCredit ?? '',
		backgrounds: v.uses
			.filter((u) => u.role === 'BACKGROUND')
			.map((u) => ({ photoId: u.photoId, from: u.fromSlide!, to: u.toSlide! }))
			.sort((a, b) => a.from - b.from)
	};
}

export async function history(week: string, db: Tx = prisma) {
	return db.carouselVersion.findMany({
		where: { week: asDate(week) },
		orderBy: { n: 'desc' },
		select: { id: true, n: true, note: true, savedBy: true, savedAt: true, renderedAt: true }
	});
}

/** Every week that uses each photo, by its current version — plus the MEDIA LOG's usedBefore. */
export async function photoUses(db: Tx = prisma) {
	const all = await db.carouselVersion.findMany({ select: { week: true, n: true, uses: { select: { photoId: true, role: true } } }, orderBy: [{ week: 'asc' }, { n: 'desc' }] });
	const current = new Map<string, (typeof all)[number]>();
	for (const v of all) if (!current.has(isoDate(v.week))) current.set(isoDate(v.week), v);
	const uses = new Map<string, { week: string; role: CarouselPhotoKind }[]>();
	for (const [week, v] of current) for (const u of v.uses) uses.set(u.photoId, [...(uses.get(u.photoId) ?? []), { week, role: u.role }]);
	return uses;
}

export async function library(db: Tx = prisma) {
	const [photos, uses] = await Promise.all([db.carouselPhoto.findMany({ where: { retiredAt: null }, orderBy: { addedAt: 'desc' } }), photoUses(db)]);
	return photos.map((p) => {
		const weeks = (uses.get(p.id) ?? []).map((u) => u.week);
		if (p.usedBefore) weeks.push(isoDate(p.usedBefore));
		weeks.sort();
		return { ...p, usedBefore: p.usedBefore ? isoDate(p.usedBefore) : null, weeks, lastUse: weeks[weeks.length - 1] ?? null };
	});
}

// ── The rules ──

const days = (a: string, b: string) => Math.round((Date.parse(`${a}T00:00:00Z`) - Date.parse(`${b}T00:00:00Z`)) / 86_400_000);

/** Why these photos can't go on this week, or [] if they can. */
export async function photoProblems(week: string, photos: Photos, nColumns: number, db: Tx = prisma) {
	const problems: string[] = [];
	const ids = [photos.coverId, ...photos.backgrounds.map((b) => b.photoId)].filter((x): x is string => !!x);
	const rows = new Map((await db.carouselPhoto.findMany({ where: { id: { in: ids } } })).map((p) => [p.id, p]));
	const uses = await photoUses(db);
	const elsewhere = (id: string) => {
		const p = rows.get(id)!;
		const weeks = (uses.get(id) ?? []).filter((u) => u.week !== week).map((u) => u.week);
		if (p.usedBefore && isoDate(p.usedBefore) !== week) weeks.push(isoDate(p.usedBefore));
		return weeks.sort();
	};
	if (photos.coverId) {
		const p = rows.get(photos.coverId);
		if (!p || p.retiredAt) problems.push('That cover photo isn’t in the library.');
		else if (p.kind !== 'COVER') problems.push(`${p.fileName} is a background photo, not a cover.`);
		else {
			const used = elsewhere(p.id);
			if (used.length) problems.push(`The cover ${p.fileName} was already used, week of ${used[0]}. A cover is used once, ever.`);
		}
	}
	if (photos.backgrounds.length > MAX_BACKGROUNDS) problems.push(`At most ${MAX_BACKGROUNDS} background photos.`);
	const last = nColumns + 1;
	const sorted = [...photos.backgrounds].sort((a, b) => a.from - b.from);
	sorted.forEach((b, i) => {
		const p = rows.get(b.photoId);
		if (!p || p.retiredAt) return problems.push('A background photo isn’t in the library.');
		if (p.kind !== 'BACKGROUND') problems.push(`${p.fileName} is a cover photo, not a background.`);
		if (!Number.isInteger(b.from) || !Number.isInteger(b.to) || b.from < 2 || b.to < b.from || b.to > last)
			problems.push(`${p.fileName}: slides ${b.from}–${b.to} aren’t in this week’s strip (slides 2–${last}).`);
		if (i > 0 && b.from <= sorted[i - 1].to) problems.push(`${p.fileName}: slides ${b.from}–${b.to} overlap the background before it.`);
		if (sorted.filter((x) => x.photoId === b.photoId).length > 1 && sorted.findIndex((x) => x.photoId === b.photoId) === i) problems.push(`${p.fileName} is used twice in one carousel.`);
		const near = elsewhere(p.id).filter((w) => Math.abs(days(w, week)) <= BACKGROUND_GAP_DAYS);
		if (near.length) problems.push(`The background ${p.fileName} was used week of ${near[near.length - 1]} — not again within 4 weeks.`);
	});
	return problems;
}

// ── The card list ──

/** A paste, checked: the parse, then fit with the real fonts. Every refusal names its row. */
export async function checkPaste(text: string, week: string, load: Load): Promise<{ cards: Card[]; errors: RowError[] }> {
	const parsed = parseCards(text, week);
	if (parsed.errors.length) return parsed;
	const { errors } = await fitErrors(parsed.cards, load);
	// Cards are in paste order with no blank rows between: card i is row i + 2.
	return errors.length ? { cards: [], errors: errors.map((e) => ({ row: e.card + 2, message: e.message })) } : parsed;
}

/** A card's poster: a library poster's file when the link is one of ours; a card image kept from before; else none. */
async function resolvePosters(cards: Card[], before: Card[], db: Tx) {
	const ids = [...new Set(cards.map((c) => driveFileId(c.poster)).filter((x): x is string => !!x))];
	const posters = ids.length
		? await db.poster.findMany({ where: { driveFileId: { in: ids } }, orderBy: { addedAt: 'desc' }, select: { id: true, driveFileId: true, storagePath: true } })
		: [];
	const byDrive = new Map<string, (typeof posters)[number]>();
	for (const p of posters) if (!byDrive.has(p.driveFileId!)) byDrive.set(p.driveFileId!, p);
	const kept = new Map(before.filter((c) => c.image?.kind === 'card').map((c) => [`${c.event}|${c.date}|${c.poster}`, c.image!]));
	return cards.map((c) => {
		const link = c.poster.trim();
		if (!link) return { ...c, image: null };
		const p = byDrive.get(driveFileId(link) ?? '');
		if (p) return { ...c, image: { kind: 'poster' as const, posterId: p.id, path: p.storagePath } };
		return { ...c, image: kept.get(`${c.event}|${c.date}|${c.poster}`) ?? c.image ?? null };
	});
}

async function newVersion(week: string, cards: Card[], photos: Photos, note: string, by: string, db: Tx) {
	const last = await db.carouselVersion.findFirst({ where: { week: asDate(week) }, orderBy: { n: 'desc' }, select: { n: true } });
	return db.carouselVersion.create({
		data: {
			week: asDate(week),
			n: (last?.n ?? 0) + 1,
			cards: cards as object[],
			coverCredit: photos.credit.trim() || null,
			note,
			savedBy: by,
			uses: {
				create: [
					...(photos.coverId ? [{ photoId: photos.coverId, role: 'COVER' as const }] : []),
					...photos.backgrounds.map((b) => ({ photoId: b.photoId, role: 'BACKGROUND' as const, fromSlide: b.from, toSlide: b.to }))
				]
			}
		},
		include: versionInclude
	});
}

/** Save a pasted card list as the week's next version, keeping the week's photos. */
export async function savePaste(text: string, week: string, d: CarouselDeps, db: Tx = prisma) {
	const { cards, errors } = await checkPaste(text, week, d.load);
	if (errors.length) throw new Invalid(errors.map((e) => `Row ${e.row}: ${e.message}`).join(' '));
	const cur = await currentVersion(week, db);
	const before = cardsOf(cur);
	const resolved = await resolvePosters(cards, before, db);
	const photos = photosOf(cur);
	// Background slides follow the strip: a run past the new last slide is dropped.
	const last = columnsOf(resolved).length + 1;
	photos.backgrounds = photos.backgrounds.filter((b) => b.from <= last).map((b) => ({ ...b, to: Math.min(b.to, last) }));
	const note = cur ? `Pasted again: ${cardChanges(before, resolved).join('; ') || 'no change'}` : `Pasted ${resolved.length} cards`;
	return newVersion(week, resolved, photos, note, who(d), db);
}

export type CardEdit = Pick<Card, 'event' | 'venue' | 'area' | 'start' | 'mood' | 'price' | 'line' | 'poster'>;

/** Edit one card — the only way to change what's printed after the paste. Checked as a pasted row is, fit included. */
export async function editCard(week: string, index: number, edit: CardEdit, d: CarouselDeps, db: Tx = prisma) {
	const cur = await currentVersion(week, db);
	if (!cur) throw new Invalid('Paste the week’s card list first.');
	const before = cardsOf(cur);
	if (!before[index]) throw new Invalid('That card isn’t in the list.');
	const tidy = { ...edit, start: edit.start.trim().padStart(5, '0') } as CardEdit;
	for (const k of Object.keys(tidy) as (keyof CardEdit)[]) tidy[k] = String(tidy[k] ?? '').trim() as never;
	const why = checkCard(tidy);
	if (why.length) throw new Invalid(`Card ${index + 1}: ${why.join('; ')}.`);
	tidy.price = priceLabel(tidy.price); // as printed: "50,000" is stored as 50K
	const posterChanged = tidy.poster !== before[index].poster;
	const after = before.map((c, i) => (i === index ? { ...c, ...tidy, image: posterChanged ? null : c.image } : c));
	const { errors } = await fitErrors(after, d.load);
	const mine = errors.filter((e) => e.card === index || /Column|Layout/.test(e.message));
	if (mine.length) throw new Invalid(mine.map((e) => e.message).join(' '));
	const resolved = posterChanged ? await resolvePosters(after, before, db) : after;
	return newVersion(week, resolved, photosOf(cur), cardChanges(before, resolved).join('; ') || 'No change', who(d), db);
}

/** Choose the cover, its credit and the backgrounds — refused if a photo rule says no. */
export async function setPhotos(week: string, photos: Photos, d: CarouselDeps, db: Tx = prisma) {
	const cur = await currentVersion(week, db);
	if (!cur) throw new Invalid('Paste the week’s card list first.');
	const cards = cardsOf(cur);
	const problems = await photoProblems(week, photos, columnsOf(cards).length, db);
	if (problems.length) throw new Invalid(problems.join(' '));
	const was = photosOf(cur);
	const note: string[] = [];
	if (was.coverId !== photos.coverId) note.push('cover');
	if (was.credit !== photos.credit.trim()) note.push('credit');
	if (JSON.stringify(was.backgrounds) !== JSON.stringify([...photos.backgrounds].sort((a, b) => a.from - b.from))) note.push('backgrounds');
	return newVersion(week, cards, photos, note.length ? `Photos: ${note.join(', ')}` : 'Photos: no change', who(d), db);
}

/** The image, checked from its bytes: JPEG / PNG / WebP, and it decodes. */
async function decode(bytes: Uint8Array, max: number) {
	if (bytes.length > max) throw new Invalid(`That image is over ${Math.round(max / 1024 / 1024)} MB.`);
	const mime = sniffImage(bytes);
	if (!mime) throw new Invalid(NOT_AN_IMAGE);
	try {
		const m = await sharp(bytes).rotate().toBuffer({ resolveWithObject: true });
		return { mime, width: m.info.width, height: m.info.height };
	} catch {
		throw new Invalid(NOT_AN_IMAGE);
	}
}
const sha = (b: Uint8Array) => createHash('sha256').update(b).digest('hex');

/** An unresolved card's image (a flyer that isn't a night's poster): uploaded or from a direct image link. Card-only: no Poster row. */
export async function setCardImage(week: string, index: number, from: { bytes: Uint8Array } | { url: string }, d: CarouselDeps, db: Tx = prisma) {
	const files = need(d.files);
	const cur = await currentVersion(week, db);
	if (!cur) throw new Invalid('Paste the week’s card list first.');
	const before = cardsOf(cur);
	if (!before[index]) throw new Invalid('That card isn’t in the list.');
	const bytes = 'bytes' in from ? from.bytes : await fetchImage(from.url, d.fetch ?? fetch);
	const { mime } = await decode(bytes, CARD_IMAGE_MAX_BYTES);
	const path = `carousel/cards/${sha(bytes)}.${EXT[mime]}`;
	await files.put(path, bytes, mime, 20_000);
	const after = before.map((c, i) => (i === index ? { ...c, image: { kind: 'card' as const, path, source: 'url' in from ? from.url.trim() : null } } : c));
	return newVersion(week, after, photosOf(cur), `Card ${index + 1} (${before[index].event}): poster image added`, who(d), db);
}

// ── The photo library ──

/** Store a photo once (by sha256): the original, and a thumbnail for the pages. */
export async function addPhoto(input: { bytes: Uint8Array; fileName: string; kind: CarouselPhotoKind }, d: CarouselDeps, db: Tx = prisma) {
	const files = need(d.files);
	const { mime, width, height } = await decode(input.bytes, PHOTO_MAX_BYTES);
	const hash = sha(input.bytes);
	const existing = await db.carouselPhoto.findUnique({ where: { sha256: hash } });
	if (existing) throw new Invalid(`That photo is already in the library, as ${existing.fileName}.`);
	const path = `carousel/photos/${hash}.${EXT[mime]}`;
	await files.put(path, input.bytes, mime, 60_000);
	const thumb = await sharp(input.bytes).rotate().resize({ width: 900, height: 900, fit: 'inside' }).jpeg({ quality: 80 }).toBuffer();
	await files.put(thumbPath(path), new Uint8Array(thumb), 'image/jpeg', 20_000);
	return db.carouselPhoto.create({
		data: { kind: input.kind, storagePath: path, sha256: hash, mimeType: mime, bytes: input.bytes.length, width, height, fileName: input.fileName.trim() || 'photo', credit: creditOf(input.fileName), addedBy: who(d) }
	});
}
export const thumbPath = (path: string) => path.replace(/^carousel\/photos\//, 'carousel/photos/thumb/').replace(/\.\w+$/, '.jpg');

/** A photo straight from a signed upload (carousel/incoming/…): read back, stored by its hash, the upload removed. */
export async function addUploaded(input: { path: string; fileName: string; kind: CarouselPhotoKind }, d: CarouselDeps, db: Tx = prisma) {
	const files = need(d.files);
	if (!/^carousel\/incoming\/[\w-]+$/.test(input.path)) throw new Invalid('That upload isn’t one of ours.');
	const got = await files.get(input.path, 60_000);
	if (!got) throw new Invalid('The upload didn’t arrive — try again.');
	const bytes = new Uint8Array(await new Response(got.body).arrayBuffer());
	try {
		return await addPhoto({ bytes, fileName: input.fileName, kind: input.kind }, d, db);
	} finally {
		await files.remove([input.path]).catch(() => {});
	}
}
export const incomingPath = () => `carousel/incoming/${randomUUID()}`;

export async function updatePhoto(id: string, o: { credit?: string; focusX?: number; focusY?: number; zoom?: number; usedBefore?: string | null; retire?: boolean }, db: Tx = prisma) {
	const data: Record<string, unknown> = {};
	if (o.credit !== undefined) {
		if (!o.credit.trim()) throw new Invalid('A credit can’t be blank.');
		data.credit = o.credit.trim();
	}
	for (const k of ['focusX', 'focusY'] as const)
		if (o[k] !== undefined) {
			if (!(o[k]! >= 0 && o[k]! <= 1)) throw new Invalid('The focus point must be inside the photo.');
			data[k] = o[k];
		}
	if (o.zoom !== undefined) {
		if (!(o.zoom >= 1 && o.zoom <= 4)) throw new Invalid('Zoom is from 1 to 4.');
		data.zoom = o.zoom;
	}
	if (o.usedBefore !== undefined) data.usedBefore = o.usedBefore ? asDate(o.usedBefore) : null;
	if (o.retire) data.retiredAt = new Date();
	return db.carouselPhoto.update({ where: { id }, data });
}

const LOG_MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
/** "21 Dec 2026" or 2026-12-21 → 2026-12-21. */
function logWeek(s: string) {
	const t = s.trim();
	if (/^\d{4}-\d{2}-\d{2}$/.test(t)) return t;
	const m = /^(\d{1,2})\s+([A-Za-z]{3})[a-z]*\s+(\d{4})$/.exec(t);
	if (!m) return null;
	const mi = LOG_MONTHS.indexOf(m[2].toLowerCase());
	return mi < 0 ? null : `${m[3]}-${String(mi + 1).padStart(2, '0')}-${m[1].padStart(2, '0')}`;
}

/**
 * The MEDIA LOG tab, pasted (Week · Cover file · Cover file ID · Cover credit ·
 * Background files · Background file IDs): each library photo whose file name
 * it names gets that week as usedBefore (the latest, when named twice).
 */
export async function importMediaLog(text: string, db: Tx = prisma) {
	const photos = await db.carouselPhoto.findMany({ where: { retiredAt: null }, select: { id: true, fileName: true, usedBefore: true } });
	const byName = new Map(photos.map((p) => [p.fileName.trim().toLowerCase(), p]));
	const latest = new Map<string, string>();
	const unread: number[] = [];
	text
		.replace(/\r\n?/g, '\n')
		.split('\n')
		.forEach((raw, i) => {
			const cells = raw.split('\t');
			if (!raw.trim() || /^week$/i.test(cells[0]?.trim() ?? '')) return;
			const week = logWeek(cells[0] ?? '');
			if (!week) return unread.push(i + 1);
			const names = [cells[1] ?? '', ...(cells[4] ?? '').split(',')].map((n) => n.trim().toLowerCase()).filter(Boolean);
			for (const n of names) {
				const p = byName.get(n);
				if (p && (latest.get(p.id) ?? '') < week) latest.set(p.id, week);
			}
		});
	for (const [id, week] of latest) await db.carouselPhoto.update({ where: { id }, data: { usedBefore: asDate(week) } });
	return { matched: latest.size, unread };
}

// ── Rendering ──

async function bytesAt(files: FileStore, path: string) {
	const got = await files.get(path, 60_000);
	if (!got) throw new Invalid(`A stored image is missing (${path}).`);
	return new Uint8Array(await new Response(got.body).arrayBuffer());
}

/** What stops this version's zip: unresolved posters, no cover. The preview renders anyway. */
export function blockers(cards: Card[], photos: Photos) {
	const out: string[] = [];
	cards.forEach((c, i) => posterState(c) === 'unresolved' && out.push(`Card ${i + 1} (${c.event}) has an unresolved poster.`));
	if (!photos.coverId) out.push('No cover photo.');
	if (photos.coverId && !photos.credit.trim()) out.push('No cover credit.');
	return out;
}

export interface Renders {
	n: number;
	ms: { ig: number; tt: number };
	files: { name: string; bytes: number }[]; // the slides, in the zip only
	previews: { ig: string; tt: string };
	zip: { path: string; bytes: number } | null;
	blocked: string[];
}

/** Render the week's current version, both sizes: the previews and (when nothing blocks it) the zip of every slide, into the bucket. */
export async function renderWeek(week: string, d: CarouselDeps, db: Tx = prisma) {
	const files = need(d.files);
	const v = await currentVersion(week, db);
	if (!v) throw new Invalid('Paste the week’s card list first.');
	const cards = cardsOf(v);
	const photos = photosOf(v);
	const photo = async (id: string): Promise<PhotoIn> => {
		const p = v.uses.find((u) => u.photoId === id)!.photo;
		return { bytes: await bytesAt(files, p.storagePath), focusX: p.focusX, focusY: p.focusY, zoom: p.zoom };
	};
	const posters = new Map<string, Uint8Array>();
	for (const c of cards) if (c.image && !posters.has(c.image.path)) posters.set(c.image.path, await bytesAt(files, c.image.path));
	const out = await renderCarousel(
		{
			cards,
			credit: photos.credit,
			cover: photos.coverId ? await photo(photos.coverId) : null,
			backgrounds: await Promise.all(photos.backgrounds.map(async (b) => ({ ...(await photo(b.photoId)), from: b.from, to: b.to }))),
			posters
		},
		d.load
	);
	const dir = `carousel/renders/${week}/v${v.n}-${randomUUID().slice(0, 8)}`;
	const list: Renders['files'] = [];
	const zipFiles: Record<string, [Uint8Array, { mtime: Date }]> = {};
	const mtime = new Date(`${week}T00:00:00Z`);
	const puts: { path: string; bytes: Uint8Array; mime: string }[] = [];
	for (const size of ['ig', 'tt'] as const)
		for (const f of out[size]!.files) {
			list.push({ name: f.name, bytes: f.png.length });
			zipFiles[f.name] = [new Uint8Array(f.png), { mtime }];
		}
	const previews = { ig: `${dir}/preview-ig.jpg`, tt: `${dir}/preview-tt.jpg` };
	puts.push({ path: previews.ig, bytes: new Uint8Array(await previewOf(out.ig!)), mime: 'image/jpeg' });
	puts.push({ path: previews.tt, bytes: new Uint8Array(await previewOf(out.tt!)), mime: 'image/jpeg' });
	const blocked = blockers(cards, photos);
	let zip: Renders['zip'] = null;
	if (!blocked.length) {
		const bytes = zipSync(zipFiles, { level: 0 });
		const path = `${dir}/partyweya-carousel-${week}.zip`;
		puts.push({ path, bytes, mime: 'application/zip' });
		zip = { path, bytes: bytes.length };
	}
	// Six at a time: Storage is a round trip away, and a week is ~20 files.
	for (let i = 0; i < puts.length; i += 6) await Promise.all(puts.slice(i, i + 6).map((p) => files.put(p.path, p.bytes, p.mime, p.mime === 'application/zip' ? 120_000 : 30_000)));
	const renders: Renders = { n: v.n, ms: { ig: out.ig!.ms, tt: out.tt!.ms }, files: list, previews, zip, blocked };
	await db.carouselVersion.update({ where: { id: v.id }, data: { renders: renders as object, renderedAt: new Date() } });
	return renders;
}

/** The week starting on the Monday, Sunday to Sunday: what the page defaults to. */
export const weekDays = (week: string) => Array.from({ length: 7 }, (_, i) => addDays(week, i));
