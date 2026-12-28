// npm run test:db — the weekly carousel through the app's own code: versions,
// card edits, posters resolved, the photo rules, rendering into the bucket.
// In rolled-back transactions. Storage is a Map, the web a stub: nothing
// leaves this machine. And nothing here touches a night.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import sharp from 'sharp';
import { unzipSync } from 'fflate';
import { createPrisma, type Tx } from '../src/lib/server/db.ts';
import {
	addPhoto,
	blockers,
	cardsOf,
	currentVersion,
	editCard,
	history,
	importMediaLog,
	library,
	photoProblems,
	renderWeek,
	savePaste,
	setCardImage,
	setPhotos,
	type CarouselDeps
} from '../src/lib/server/carousel.ts';
import { posterState } from '../src/lib/build/carousel.ts';
import type { Load } from '../src/lib/server/carousel-render.ts';
import type { FileStore } from '../src/lib/server/storage.ts';
import { use, reset, disconnect } from './support/prisma.ts';
import { guard } from './support/guard.ts';

const db = createPrisma(process.env.DIRECT_URL ?? process.env.DATABASE_URL!);
after(async () => {
	await db.$disconnect();
	await disconnect();
});
class Rollback extends Error {}
async function rolledBack(fn: (tx: Tx) => Promise<void>) {
	await db
		.$transaction(
			async (tx) => {
				await guard(tx);
				use(tx);
				try {
					await fn(tx);
				} finally {
					reset();
				}
				throw new Rollback();
			},
			{ timeout: 180_000, maxWait: 20_000 }
		)
		.catch((e) => {
			if (!(e instanceof Rollback)) throw e;
		});
}

const ROOT = new URL('../', import.meta.url);
const load: Load = async (p) => {
	const b = readFileSync(new URL(`static${p}`, ROOT));
	return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer;
};
// The 21 Dec list as given has one name too long at the Fix 6 sizes (it's refused — src/lib/server/carousel-render.test.ts);
// these tests use it shortened.
const DEC = readFileSync(new URL('tests/fixtures/carousel/21-dec-2026.tsv', ROOT), 'utf8').replace('Christmas Day Friday Night Live\t', 'Christmas Friday Night Live\t');
const WEEK = '2026-12-21';

function memoryFiles() {
	const files = new Map<string, Uint8Array>();
	const store: FileStore = {
		put: async (path, bytes) => void files.set(path, bytes),
		remove: async (paths) => paths.forEach((p) => files.delete(p)),
		sign: async (path) => `https://signed.example/${path}`,
		get: async (path) => {
			const b = files.get(path);
			return b ? { body: new Blob([b as BlobPart]).stream(), length: b.length } : null;
		}
	};
	return { files, store };
}
const image = (w: number, h: number, colour: string) =>
	sharp({ create: { width: w, height: h, channels: 3, background: colour } })
		.png()
		.toBuffer()
		.then((b) => new Uint8Array(b));
function deps(o: Partial<CarouselDeps> = {}) {
	const m = memoryFiles();
	return { m, d: { files: m.store, load, by: 'TEST', ...o } as CarouselDeps };
}
/** The register's rows, counted: the carousel must leave every one as it was. */
async function register(tx: Tx) {
	const [o, r, v, p] = await Promise.all([tx.occurrence.count(), tx.residency.count(), tx.venue.count(), tx.poster.count()]);
	return { o, r, v, p };
}
const withPoster = (tsv: string, row: number, link: string) =>
	tsv
		.trimEnd()
		.split('\n')
		.map((l, i) => (i === row - 1 ? l.replace(/\t[^\t]*$/, `\t${link}`) : l))
		.join('\n');

test('test 7: a card list saves as v1; editing one card’s Line makes v2, and the history shows both — no night touched', () =>
	rolledBack(async (tx) => {
		const before = await register(tx);
		const { d } = deps();
		const v1 = await savePaste(DEC, WEEK, d, tx);
		assert.equal(v1.n, 1);
		assert.equal(cardsOf(v1).length, 22);
		assert.equal(v1.savedBy, 'TEST');
		const i = cardsOf(v1).findIndex((c) => c.event === 'Christmas Eve at Tales');
		const c = cardsOf(v1)[i];
		const v2 = await editCard(WEEK, i, { ...c, line: 'Fauti Band live with Winnie Nwagi, Christmas Eve guest' }, d, tx);
		assert.equal(v2.n, 2);
		assert.equal(cardsOf(v2)[i].line, 'Fauti Band live with Winnie Nwagi, Christmas Eve guest');
		assert.deepEqual(
			cardsOf(v2).filter((_, k) => k !== i),
			cardsOf(v1).filter((_, k) => k !== i),
			'every other card as it was'
		);
		const h = await history(WEEK, tx);
		assert.deepEqual(
			h.map((v) => [v.n, v.savedBy]),
			[
				[2, 'TEST'],
				[1, 'TEST']
			]
		);
		assert.equal(h[0].note, `Card ${i + 1} (Christmas Eve at Tales): line`);
		assert.equal(h[1].note, 'Pasted 22 cards');
		// An edit that doesn't fit is refused, and makes no version.
		await assert.rejects(editCard(WEEK, i, { ...c, line: c.line.repeat(4) }, d, tx), /Line needs \d lines/);
		assert.equal((await history(WEEK, tx)).length, 2);
		assert.deepEqual(await register(tx), before);
	}));

test('test 2: a paste with 4 cards in a column is refused, naming the row — nothing saved', () =>
	rolledBack(async (tx) => {
		const lines = DEC.trimEnd().split('\n');
		const four = [...lines.slice(0, 3), lines[1].replace('Pearl Music', 'Also Pearl'), lines[1].replace('Pearl Music', 'And Pearl'), ...lines.slice(3)].join('\n');
		await assert.rejects(savePaste(four, WEEK, deps().d, tx), /Row 5: Column 1 already has 3 cards/);
		assert.equal(await currentVersion(WEEK, tx), null);
	}));

test('test 4: a blank poster is the grey frame, a library link that poster, an unknown Drive link unresolved — until an image link fixes it', () =>
	rolledBack(async (tx) => {
		const night = await tx.residency.findFirstOrThrow({ select: { id: true } });
		const poster = await tx.poster.create({
			data: { residencyId: night.id, storagePath: 'sha256/zz-library.png', sha256: 'zz', mimeType: 'image/png', bytes: 10, source: 'UPLOAD', showsDate: false, showsGuest: false, addedBy: 'TEST', driveFileId: 'zzLibraryPosterFileId01', driveStatus: 'STORED' }
		});
		const before = await register(tx);
		const tsv = withPoster(withPoster(DEC, 3, 'https://drive.google.com/file/d/zzLibraryPosterFileId01/view'), 4, 'https://drive.google.com/file/d/zzSomeoneElsesFlyer0001/view');
		const { d, m } = deps({
			fetch: (async (url: string) => {
				assert.equal(url, 'https://cdn.example.com/flyer.png');
				return new Response(await image(600, 800, '#2050c0'), { headers: { 'content-type': 'image/png' } });
			}) as typeof fetch
		});
		const v1 = await savePaste(tsv, WEEK, d, tx);
		const cards = cardsOf(v1);
		assert.equal(posterState(cards[0]), 'frame');
		assert.equal(posterState(cards[1]), 'image');
		assert.deepEqual(cards[1].image, { kind: 'poster', posterId: poster.id, path: 'sha256/zz-library.png' });
		assert.equal(posterState(cards[2]), 'unresolved');
		assert.ok(blockers(cards, { coverId: null, credit: '', backgrounds: [] }).some((b) => /Card 3 .* unresolved poster/.test(b)));

		const v2 = await setCardImage(WEEK, 2, { url: 'https://cdn.example.com/flyer.png' }, d, tx);
		const fixed = cardsOf(v2)[2];
		assert.equal(posterState(fixed), 'image');
		assert.equal(fixed.image?.kind, 'card');
		assert.match(fixed.image!.path, /^carousel\/cards\/[0-9a-f]{64}\.png$/);
		assert.ok(m.files.has(fixed.image!.path), 'stored in the posters bucket, under carousel/cards/');
		// A card image is the card's only: no Poster row, no night touched. Pasting the same list again keeps it.
		assert.deepEqual(await register(tx), before);
		const v3 = await savePaste(tsv, WEEK, d, tx);
		assert.equal(cardsOf(v3)[2].image?.path, fixed.image!.path);
	}));

test('test 8: a cover used once is refused, with the week; a background not again within 4 weeks; the MEDIA LOG counts too', () =>
	rolledBack(async (tx) => {
		const { d } = deps();
		const cover = await addPhoto({ bytes: await image(1200, 1600, '#802020'), fileName: 'The Guvnor 2.jpg', kind: 'COVER' }, d, tx);
		assert.equal(cover.credit, 'The Guvnor');
		const bg = await addPhoto({ bytes: await image(3000, 2000, '#204080'), fileName: 'Crowd.jpg', kind: 'BACKGROUND' }, d, tx);
		await assert.rejects(addPhoto({ bytes: await image(3000, 2000, '#204080'), fileName: 'again.jpg', kind: 'BACKGROUND' }, d, tx), /already in the library, as Crowd.jpg/);

		await savePaste(DEC, WEEK, d, tx);
		await setPhotos(WEEK, { coverId: cover.id, credit: 'The Guvnor', backgrounds: [{ photoId: bg.id, from: 2, to: 4 }] }, d, tx);
		const nextWeek = '2026-12-28';
		// The cover again, a week later: refused, naming the week it was used.
		assert.deepEqual(await photoProblems(nextWeek, { coverId: cover.id, credit: 'x', backgrounds: [] }, 8, tx), [`The cover The Guvnor 2.jpg was already used, week of ${WEEK}. A cover is used once, ever.`]);
		// The background 3 weeks later: refused. 5 weeks later: fine.
		assert.match((await photoProblems('2027-01-11', { coverId: null, credit: '', backgrounds: [{ photoId: bg.id, from: 2, to: 3 }] }, 8, tx))[0], /used week of 2026-12-21 — not again within 4 weeks/);
		assert.deepEqual(await photoProblems('2027-01-25', { coverId: null, credit: '', backgrounds: [{ photoId: bg.id, from: 2, to: 3 }] }, 8, tx), []);
		// Re-saving its own week is fine: the rule is about other weeks.
		assert.deepEqual(await photoProblems(WEEK, { coverId: cover.id, credit: 'x', backgrounds: [{ photoId: bg.id, from: 2, to: 4 }] }, 8, tx), []);
		// Overlapping runs, and slides past the strip, are refused.
		const bg2 = await addPhoto({ bytes: await image(3000, 2000, '#208040'), fileName: 'Bar.jpg', kind: 'BACKGROUND' }, d, tx);
		const bad = await photoProblems('2027-03-01', { coverId: null, credit: '', backgrounds: [{ photoId: bg.id, from: 2, to: 5 }, { photoId: bg2.id, from: 5, to: 12 }] }, 8, tx);
		assert.ok(bad.some((p) => /overlap/.test(p)) && bad.some((p) => /aren’t in this week’s strip \(slides 2–9\)/.test(p)), bad.join(' | '));

		// The MEDIA LOG: a cover used in the Canva days is used.
		const old = await addPhoto({ bytes: await image(1200, 1600, '#405060'), fileName: 'Mezo Noir.jpg', kind: 'COVER' }, d, tx);
		const r = await importMediaLog('Week\tCover file\tCover file ID\tCover credit\tBackground files\tBackground file IDs\n30 Nov 2026\tMezo Noir.jpg\tabc\tMezo Noir\tCrowd.jpg, Nope.jpg\tx,y\n', tx);
		assert.deepEqual(r, { matched: 2, unread: [] });
		assert.deepEqual(await photoProblems('2027-03-01', { coverId: old.id, credit: 'x', backgrounds: [] }, 8, tx), ['The cover Mezo Noir.jpg was already used, week of 2026-11-30. A cover is used once, ever.']);
		const lib = await library(tx);
		assert.equal(lib.find((p) => p.id === cover.id)!.lastUse, WEEK);
		assert.equal(lib.find((p) => p.id === bg.id)!.lastUse, WEEK); // 21 Dec is later than the MEDIA LOG's 30 Nov
	}));

test('rendering stores every slide, both sizes, and the zip once nothing blocks it', () =>
	rolledBack(async (tx) => {
		const { d, m } = deps();
		await savePaste(DEC, WEEK, d, tx);
		const first = await renderWeek(WEEK, d, tx);
		assert.equal(first.zip, null);
		assert.deepEqual(first.blocked, ['No cover photo.']);
		const cover = await addPhoto({ bytes: await image(1200, 1600, '#603030'), fileName: 'Cover.jpg', kind: 'COVER' }, d, tx);
		await setPhotos(WEEK, { coverId: cover.id, credit: 'All Events Kampala', backgrounds: [] }, d, tx);
		const r = await renderWeek(WEEK, d, tx);
		assert.equal(r.n, 2); // v1 the paste, v2 the photos: rendering makes no version
		assert.deepEqual(r.blocked, []);
		assert.equal(r.files.length, 18);
		assert.ok(r.files.every((f) => f.bytes < 8_000_000));
		const zip = unzipSync(m.files.get(r.zip!.path)!);
		assert.deepEqual(Object.keys(zip).sort(), [...r.files.map((f) => f.name)].sort());
		assert.ok(Object.keys(zip).includes('IG-05-thu-2.png') && Object.keys(zip).includes('TT-01-cover.png'));
		assert.ok(m.files.has(r.previews.ig) && m.files.has(r.previews.tt));
		const v = await currentVersion(WEEK, tx);
		assert.ok(v!.renderedAt);
	}));
