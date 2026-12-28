// The carousel renderer, with the real fonts and real PNGs: fit refusals,
// posters and the grey frame, continuous backgrounds across the cuts, the
// TikTok size, and a one-card edit changing only that card. No database,
// no Storage, no network.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import sharp from 'sharp';
import { parseCards, columnsOf, type Card } from '#lib/build/carousel.js';
import { CARD, FRAME, SLIDE_W, T, type CardBox } from '#lib/build/carousel-design.js';
import { fitErrors, renderCarousel, type CarouselIn, type Load } from './carousel-render.js';

const ROOT = new URL('../../../', import.meta.url);
const load: Load = async (p) => {
	const b = readFileSync(new URL(`static${p}`, ROOT));
	return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer;
};
const DEC = readFileSync(new URL('tests/fixtures/carousel/21-dec-2026.tsv', ROOT), 'utf8');
/** The 21 Dec list as given has one name too long at the Fix 6 sizes (refused: see below); the render tests use it shortened. */
const LONG_NAME = 'Christmas Day Friday Night Live';
const cardsOf = () => parseCards(DEC, '2026-12-21').cards.map((c) => (c.event === LONG_NAME ? { ...c, event: 'Christmas Friday Night Live' } : c));
/** A smooth photo: a horizontal and vertical gradient, so neighbouring pixels are nearly equal and a seam shows. */
const gradient = (w: number, h: number) => {
	const data = Buffer.alloc(w * h * 3);
	for (let y = 0; y < h; y++)
		for (let x = 0; x < w; x++) {
			const i = (y * w + x) * 3;
			data[i] = Math.round((x / w) * 255);
			data[i + 1] = Math.round((y / h) * 255);
			data[i + 2] = 128;
		}
	return sharp(data, { raw: { width: w, height: h, channels: 3 } }).jpeg({ quality: 95 }).toBuffer().then((b) => new Uint8Array(b));
};
const solid = (colour: string) => sharp({ create: { width: 600, height: 800, channels: 3, background: colour } }).png().toBuffer().then((b) => new Uint8Array(b));
const px = async (png: Buffer, x: number, y: number) => [...(await sharp(png).extract({ left: x, top: y, width: 1, height: 1 }).removeAlpha().raw().toBuffer())];
const near = (a: number[], b: number[], tol = 6) => a.every((v, i) => Math.abs(v - b[i]) <= tol);
const hex = (h: string) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
const base = (cards: Card[], o: Partial<CarouselIn> = {}): CarouselIn => ({ cards, credit: 'All Events Kampala', cover: null, backgrounds: [], posters: new Map(), ...o });

test('test 3: a Line too long for 2 lines is refused before rendering', async () => {
	const cards = cardsOf();
	cards[3].line = 'Midweek live band night with D Maestroz Band and a social vibe, and then a very long tail of words that cannot fit';
	const { errors } = await fitErrors(cards, load);
	assert.equal(errors.length, 1);
	assert.equal(errors[0].card, 3);
	assert.match(errors[0].message, /^Spring Night: the Line needs \d lines on the card — 2 at most/);
	await assert.rejects(renderCarousel(base(cards), load, ['ig']), /Line needs \d lines/);
});

test('test 3: a long event name shrinks (to 36 px at most) to stay on one line; past that the row is refused', async () => {
	const cards = cardsOf();
	cards[0].event = 'Christmas Eve, Kampala Style'; //                  too wide at 42: shrunk to about 38
	cards[1].event = 'Christmas Day Friday Night Live at Guvnor'; //     far too wide even at 36
	const { fits, errors } = await fitErrors(cards, load);
	assert.ok(fits[0].nameSize < T.name && fits[0].nameSize >= 36, `shrunk to ${fits[0].nameSize}`);
	assert.equal(fits[0].problems.length, 0);
	assert.equal(fits[2].nameSize, T.name, 'a name that fits keeps its size');
	assert.deepEqual(
		errors.map((e) => e.card),
		[1]
	);
	assert.match(errors[0].message, /the event name doesn’t fit on one line of the card, even shrunk to 86%/);
	cards[1] = cardsOf()[1];
	const out = await renderCarousel(base(cards), load, ['ig']);
	assert.ok(out.ig!.layout.cards.every((b) => b.h === CARD.h), 'every card is one height');
});

test('Fix 6: the 21 Dec list as given — "Christmas Day Friday Night Live" doesn’t fit even at 36 px, and is refused by its card', async () => {
	const cards = parseCards(DEC, '2026-12-21').cards;
	const { errors } = await fitErrors(cards, load);
	assert.deepEqual(
		errors.map((e) => cards[e.card].event),
		[LONG_NAME]
	);
});

test('test 4 (render): a blank poster draws the grey frame; a poster draws that poster, cropped to the frame', async () => {
	const cards = cardsOf();
	cards[1] = { ...cards[1], poster: 'https://drive.google.com/file/d/abcdefghijklmnop/view', image: { kind: 'poster', posterId: 'p1', path: 'sha256/red.png' } };
	const out = await renderCarousel(base(cards, { posters: new Map([['sha256/red.png', await solid('#d01020')]]) }), load, ['ig']);
	const l = out.ig!.layout;
	const at = (i: number) => l.cards.find((b) => b.card === cards[i])!;
	const mid = (b: CardBox) => [Math.round(b.x + CARD.poster.x + CARD.poster.w / 2), Math.round(b.y + b.h / 2)] as const;
	assert.ok(near(await px(out.ig!.strip, ...mid(at(0))), hex(FRAME)), 'card 1: grey frame');
	assert.ok(near(await px(out.ig!.strip, ...mid(at(1))), [0xd0, 0x10, 0x20]), 'card 2: its poster');
});

test('test 5: a background across slides 2–4 is one continuous image — no seam, no restart at the cuts', async () => {
	const out = await renderCarousel(base(cardsOf(), { backgrounds: [{ bytes: await gradient(2400, 3000), focusX: 0.5, focusY: 0.3, zoom: 1, from: 2, to: 4 }] }), load, ['ig']);
	const [s2, s3, s4] = out.ig!.files.slice(1, 4).map((f) => f.png);
	// Rows near the top: background only (no card, heading, stroke or arrow).
	const column = async (png: Buffer, x: number) => [...(await sharp(png).extract({ left: x, top: 8, width: 1, height: 40 }).removeAlpha().raw().toBuffer())];
	const diff = (a: number[], b: number[]) => a.reduce((t, v, i) => t + Math.abs(v - b[i]), 0) / a.length;
	const inside = diff(await column(s2, SLIDE_W - 2), await column(s2, SLIDE_W - 1));
	const cut23 = diff(await column(s2, SLIDE_W - 1), await column(s3, 0));
	const cut34 = diff(await column(s3, SLIDE_W - 1), await column(s4, 0));
	assert.ok(cut23 <= inside + 1.5 && cut34 <= inside + 1.5, `edge pixels: inside ${inside.toFixed(2)}, cuts ${cut23.toFixed(2)} / ${cut34.toFixed(2)}`);
	// Not restarted: each slide's left edge is a different part of the photo.
	assert.ok(diff(await column(s2, 0), await column(s3, 0)) > 8 && diff(await column(s3, 0), await column(s4, 0)) > 8, "each slide starts on a new part of the photo");
	// And slide 5 has no photo: just the darkened ground.
	assert.ok(near(await px(out.ig!.files[4].png, 500, 20), [8, 8, 9], 4));
});

test('test 6: TikTok renders at 1080 × 1270 with no smaller text, every slide under 8 MB', async () => {
	const out = await renderCarousel(base(cardsOf(), { backgrounds: [{ bytes: await gradient(3000, 2400), focusX: 0.5, focusY: 0.6, zoom: 1, from: 5, to: 7 }] }), load);
	for (const s of ['ig', 'tt'] as const)
		for (const f of out[s]!.files) {
			const m = await sharp(f.png).metadata();
			assert.deepEqual([m.width, m.height], [1080, s === 'ig' ? 1440 : 1270], f.name);
			assert.ok(f.png.length < 8_000_000, f.name);
		}
	assert.deepEqual(
		out.tt!.files.map((f) => f.name),
		out.ig!.files.map((f) => f.name.replace(/^IG/, 'TT'))
	);
	// One type table for both sizes: the card's sizes are T's, whichever size draws it.
	assert.ok(Object.values(T).every((v) => v > 0));
	assert.equal(out.tt!.layout.cards.length, out.ig!.layout.cards.length);
	assert.deepEqual(
		out.tt!.layout.cards.map((c) => c.h),
		out.ig!.layout.cards.map((c) => c.h),
		'the same cards, not shrunk'
	);
});

test('test 7: editing one card’s Line changes only that card', async () => {
	const before = cardsOf();
	const after = cardsOf();
	after[6].line = 'Fauti Band live with Winnie Nwagi, Christmas Eve guest';
	const [a, b] = await Promise.all([renderCarousel(base(before), load, ['ig']), renderCarousel(base(after), load, ['ig'])]);
	const ra = await sharp(a.ig!.strip).removeAlpha().raw().toBuffer({ resolveWithObject: true });
	const rb = await sharp(b.ig!.strip).removeAlpha().raw().toBuffer();
	const W = ra.info.width;
	let box = { x0: Infinity, y0: Infinity, x1: -1, y1: -1 };
	for (let i = 0; i < rb.length; i += 3)
		if (ra.data[i] !== rb[i] || ra.data[i + 1] !== rb[i + 1] || ra.data[i + 2] !== rb[i + 2]) {
			const p = i / 3;
			const [x, y] = [p % W, Math.floor(p / W)];
			box = { x0: Math.min(box.x0, x), y0: Math.min(box.y0, y), x1: Math.max(box.x1, x), y1: Math.max(box.y1, y) };
		}
	const card = b.ig!.layout.cards.find((c) => c.card.event === 'Christmas Eve at Tales')!;
	assert.ok(box.x1 >= 0, 'something changed');
	assert.ok(box.x0 >= card.x && box.x1 < card.x + card.w && box.y0 >= card.y && box.y1 < card.y + card.h, `changed pixels ${JSON.stringify(box)} inside the card ${JSON.stringify({ x: card.x, y: card.y, w: card.w, h: card.h })}`);
	assert.equal(columnsOf(after).length, 8);
});
