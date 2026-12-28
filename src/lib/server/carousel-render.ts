// Rendering the weekly carousel: satori lays out the real text with the real
// fonts, resvg rasterises, sharp crops the photos and cuts the strip into
// slides. No browser, nothing generated, nothing stretched.
//
// Each size's week strip is ONE image — every slide side by side — cut every
// 1080 px, so a background, an arrow or a bridge stroke runs on across a cut.
// The cover is drawn on its own. Fit is measured with the same engine and the
// same fonts before anything renders: a Line that needs a third line on the
// card is refused, never shrunk.

import satori from 'satori';
import { Resvg } from '@resvg/resvg-js';
import sharp from 'sharp';
import { columnsOf, cropRect, slideNames, type Card, type Column } from '#lib/build/carousel.js';
import {
	CARD,
	CHILL_PILL,
	HEIGHT,
	NAME_MIN,
	NAME_W,
	SANS,
	SLIDE_W,
	T,
	VENUE_W,
	coverTree,
	unbreakable,
	crossings,
	layout,
	stripTree,
	type Assets,
	type ChillPill,
	type Layout,
	type Node,
	type Size
} from '#lib/build/carousel-design.js';

type Weight = 400 | 500 | 700 | 800 | 900;
const FONT_FILES: { weight: Weight; path: string }[] = [
	{ weight: 400, path: '/fonts/TT-Firs-Neue-Regular.woff' },
	{ weight: 500, path: '/fonts/TT-Firs-Neue-Medium.woff' },
	{ weight: 700, path: '/fonts/TT-Firs-Neue-Bold.woff' },
	{ weight: 800, path: '/fonts/TT-Firs-Neue-ExtraBold.woff' },
	{ weight: 900, path: '/fonts/TT-Firs-Neue-Black.woff' }
];
const ASSET_FILES = {
	swipe: '/carousel/swipe-arrow.png',
	underline: '/carousel/underline.png',
	circled: '/carousel/circled-arrow.png',
	circledCover: '/carousel/circled-arrow-cover.png'
} as const;

/** Reads a file the app serves from static/. */
export type Load = (path: string) => Promise<ArrayBuffer>;
export const loadFrom =
	(fetch: typeof globalThis.fetch): Load =>
	async (path) => {
		const res = await fetch(path);
		if (!res.ok) throw new Error(`Carousel asset ${path} could not be loaded (${res.status}). Not rendering without it.`);
		return res.arrayBuffer();
	};

interface Kit {
	fonts: { name: string; weight: Weight; style: 'normal'; data: ArrayBuffer }[];
	assets: Assets;
}
let cached: Promise<Kit> | null = null;
async function kit(load: Load): Promise<Kit> {
	cached ??= (async () => {
		const fonts = await Promise.all(FONT_FILES.map(async (f) => ({ name: SANS, weight: f.weight, style: 'normal' as const, data: await load(f.path) })));
		const entries = await Promise.all(Object.entries(ASSET_FILES).map(async ([k, p]) => [k, `data:image/png;base64,${Buffer.from(await load(p)).toString('base64')}`] as const));
		return { fonts, assets: Object.fromEntries(entries) as unknown as Assets };
	})().catch((e) => {
		cached = null;
		throw e;
	});
	return cached;
}

const toSvg = (tree: Node, k: Kit, width: number, height?: number) =>
	satori(tree as unknown as Parameters<typeof satori>[0], { width, ...(height ? { height } : {}), fonts: k.fonts } as Parameters<typeof satori>[1]);

// ── Fit: measured, never guessed ──

/** How tall `text` lays out at `width` in this style: satori's own layout, read back from the SVG. */
async function heightOf(k: Kit, width: number, style: Record<string, string | number>, children: Node['props']['children']) {
	const svg = await toSvg({ type: 'div', props: { style: { width, display: 'flex', flexWrap: 'wrap', fontFamily: SANS, ...style }, children } }, k, width);
	return Number(/height="([\d.]+)"/.exec(svg)?.[1] ?? 0);
}
const block = (s: string, style: Record<string, string | number>): Node => ({ type: 'div', props: { style: { display: 'block', width: '100%', ...style }, children: s } });
const flexText = (s: string, style: Record<string, string | number> = {}): Node => ({ type: 'div', props: { style: { display: 'flex', ...style }, children: s } });

export interface Fit {
	nameSize: number; // the event name's font size: T.name, or shrunk as far as NAME_MIN × T.name to stay on one line
	problems: string[];
}

/**
 * The largest name size, from T.name down to NAME_MIN × T.name, at which the
 * name sits on one line; null if it doesn't fit even at the smallest.
 * break-all makes "one line" mean the whole string's width fits, even for a
 * single long word.
 */
async function nameSizeOf(k: Kit, event: string) {
	const oneLine = async (size: number) =>
		(await heightOf(k, NAME_W, {}, [block(unbreakable(event), { fontSize: size, lineHeight: `${T.nameLH}px`, fontWeight: 800, wordBreak: 'break-all' })])) <= T.nameLH + 1;
	if (await oneLine(T.name)) return T.name;
	let lo = T.name * NAME_MIN;
	if (!(await oneLine(lo))) return null;
	let hi: number = T.name; // lo fits, hi doesn't: 6 halvings → within 0.1 px
	for (let i = 0; i < 6; i++) {
		const mid = (lo + hi) / 2;
		if (await oneLine(mid)) lo = mid;
		else hi = mid;
	}
	return lo;
}

/** Each card's fit on the card: name on 1 line (shrunk to 85% at most), Venue • Area on 1, the pill row on 1, the Line ≤ 2. */
export async function fitCards(cards: Card[], load: Load): Promise<Fit[]> {
	const k = await kit(load);
	return Promise.all(
		cards.map(async (c) => {
			const problems: string[] = [];
			const nameSize = await nameSizeOf(k, c.event);
			if (nameSize === null) problems.push(`the event name doesn’t fit on one line of the card, even shrunk to ${Math.round(NAME_MIN * 100)}%`);
			// One line or not: the whole row's height against its first item's alone.
			const venueStyle = { alignItems: 'center', fontSize: T.venue, fontWeight: 800, lineHeight: '34px' };
			const venue1 = await heightOf(k, VENUE_W, venueStyle, [flexText(c.venue)]);
			const venueH = await heightOf(k, VENUE_W, venueStyle, [
				flexText(c.venue),
				{ type: 'div', props: { style: { width: 11, height: 11, margin: '0 22px 0 20px', flexShrink: 0 } } },
				flexText(c.area)
			]);
			if (venueH > venue1 + 4) problems.push('“Venue • Area” doesn’t fit on one line of the card');
			const pillW = CARD.textRight - 160 - CARD.textX - 10;
			const pillStyle = { alignItems: 'center' };
			const pillText = flexText(c.mood.toUpperCase(), { fontSize: T.pill, fontWeight: 500, padding: '0 11px', letterSpacing: 0.3, lineHeight: `${CARD.pillH}px` });
			const pill1 = await heightOf(k, pillW, pillStyle, [pillText]);
			const pillRowH = c.price.trim()
				? await heightOf(k, pillW, pillStyle, [pillText, flexText(/^free$/i.test(c.price.trim()) ? 'FREE' : c.price.trim(), { fontSize: T.price, fontWeight: 500, marginLeft: CARD.priceGap, lineHeight: `${CARD.pillH}px` })])
				: pill1;
			if (pillRowH > pill1 + 4) problems.push(`the price “${c.price}” is too long for the pill row`);
			const lineH = await heightOf(k, CARD.lineW, {}, [block(unbreakable(c.line), { fontSize: T.line, lineHeight: `${T.lineLH}px`, fontWeight: 400 })]);
			const lines = Math.round(lineH / T.lineLH);
			if (lines > 2) problems.push(`the Line needs ${lines} lines on the card — 2 at most (${c.line.length} characters)`);
			return { nameSize: nameSize ?? T.name * NAME_MIN, problems };
		})
	);
}

/** Every refusal for a checked card list, by card: fit, and a column too tall for either size. */
export async function fitErrors(cards: Card[], load: Load) {
	const fits = await fitCards(cards, load);
	const byCard = new Map(cards.map((c, i) => [c, fits[i]]));
	const errors: { card: number; message: string }[] = [];
	fits.forEach((f, i) => f.problems.forEach((p) => errors.push({ card: i, message: `${cards[i].event}: ${p}.` })));
	const columns = columnsOf(cards);
	for (const size of ['ig', 'tt'] as const) {
		const l = layout(columns, size, (c) => byCard.get(c)!.nameSize);
		for (const o of l.overflow) {
			const first = cards.indexOf(columns[o.column].cards[0]);
			errors.push({ card: first, message: `Column ${columns[o.column].cards[0].column} is ${Math.ceil(o.by)} px too tall for the ${size === 'ig' ? 'Instagram' : 'TikTok'} slide — too many cards.` });
		}
		for (const what of crossings(l)) errors.push({ card: 0, message: `Layout: ${what} crosses a slide edge.` });
	}
	return { fits, errors };
}

// ── Images ──

export interface PhotoIn {
	bytes: Uint8Array;
	focusX: number;
	focusY: number;
	zoom: number;
}

/** The photo, turned upright, scaled to cover w × h with its focus kept in, cropped to exactly w × h. Never stretched. */
export async function crop(bytes: Uint8Array, w: number, h: number, fx = 0.5, fy = 0.5, zoom = 1, quality = 88) {
	const upright = await sharp(bytes).rotate().toBuffer({ resolveWithObject: true });
	const r = cropRect(upright.info.width, upright.info.height, w, h, fx, fy, zoom);
	const out = await sharp(upright.data).resize(r.sw, r.sh, { fit: 'fill' }).extract({ left: r.left, top: r.top, width: w, height: h }).jpeg({ quality }).toBuffer();
	return `data:image/jpeg;base64,${out.toString('base64')}`;
}

export interface CarouselIn {
	cards: Card[];
	credit: string;
	cover: PhotoIn | null;
	backgrounds: (PhotoIn & { from: number; to: number })[]; // slides, the cover being 1
	posters: Map<string, Uint8Array>; //                         by storage path
	chill?: ChillPill;
}
export interface SizeOut {
	files: { name: string; png: Buffer }[];
	strip: Buffer; //   the whole week strip, uncut (for the preview)
	layout: Layout;
	ms: number;
}

async function renderSize(input: CarouselIn, columns: Column[], fits: Map<Card, Fit>, size: Size, k: Kit): Promise<SizeOut> {
	const t0 = Date.now();
	const H = HEIGHT[size];
	const l = layout(columns, size, (c) => fits.get(c)!.nameSize);
	const bad = crossings(l);
	if (l.overflow.length || bad.length) throw new Error(`The ${size} layout doesn’t fit: ${[...bad, ...l.overflow.map((o) => `column ${o.column + 1}`)].join(', ')}`);

	const backgrounds = await Promise.all(
		input.backgrounds
			.map((b) => ({ b, x: (b.from - 2) * SLIDE_W, w: (Math.min(b.to, columns.length + 1) - b.from + 1) * SLIDE_W }))
			.filter(({ w }) => w > 0)
			.map(async ({ b, x, w }) => ({ src: await crop(b.bytes, w, H, b.focusX, b.focusY, b.zoom), rect: { x, y: 0, w, h: H } }))
	);
	const posterSrc = new Map<Card, string>();
	await Promise.all(
		l.cards.map(async (box) => {
			const path = box.card.image?.path;
			const bytes = path ? input.posters.get(path) : null;
			if (bytes) posterSrc.set(box.card, await crop(bytes, CARD.poster.w, box.h - 2 * CARD.poster.y, 0.5, 0.4, 1, 90));
		})
	);
	const svg = await toSvg(stripTree(l, { backgrounds, poster: (c) => posterSrc.get(c) ?? null }, k.assets, input.chill ?? CHILL_PILL), k, l.width, H);
	const strip = new Resvg(svg, { font: { loadSystemFonts: false } }).render().asPng();
	const names = slideNames(columns, size === 'ig' ? 'IG' : 'TT');

	const coverSrc = input.cover ? await crop(input.cover.bytes, SLIDE_W, H, input.cover.focusX, input.cover.focusY, input.cover.zoom) : null;
	const coverSvg = await toSvg(coverTree(input.cards, input.credit, size, coverSrc, k.assets), k, SLIDE_W, H);
	const coverPng = new Resvg(coverSvg, { font: { loadSystemFonts: false } }).render().asPng();

	const slides = await Promise.all(columns.map((c) => sharp(strip).extract({ left: c.index * SLIDE_W, top: 0, width: SLIDE_W, height: H }).png().toBuffer()));
	const files = [{ name: names[0], png: Buffer.from(coverPng) }, ...slides.map((png, i) => ({ name: names[i + 1], png }))];
	const big = files.find((f) => f.png.length >= 8_000_000);
	if (big) throw new Error(`${big.name} is ${(big.png.length / 1e6).toFixed(1)} MB — over the 8 MB limit.`);
	return { files, strip: Buffer.from(strip), layout: l, ms: Date.now() - t0 };
}

/** Both sizes, every slide. Throws if the list doesn't fit — fitErrors refuses it before it gets here. */
export async function renderCarousel(input: CarouselIn, load: Load, sizes: Size[] = ['ig', 'tt']) {
	const k = await kit(load);
	const { fits, errors } = await fitErrors(input.cards, load);
	if (errors.length) throw new Error(errors.map((e) => e.message).join(' '));
	const byCard = new Map(input.cards.map((c, i) => [c, fits[i]]));
	const columns = columnsOf(input.cards);
	const out: Partial<Record<Size, SizeOut>> = {};
	for (const s of sizes) out[s] = await renderSize(input, columns, byCard, s, k);
	return out;
}

/** The preview: the strip with the cover in front, scaled down to a JPEG small enough to send. */
export async function previewOf(size: SizeOut, height = 720) {
	const cover = size.files[0].png;
	const full = await sharp({ create: { width: size.layout.width + SLIDE_W, height: size.layout.height, channels: 3, background: '#000' } })
		.composite([
			{ input: cover, left: 0, top: 0 },
			{ input: size.strip, left: SLIDE_W, top: 0 }
		])
		.png()
		.toBuffer();
	return sharp(full).resize({ height }).jpeg({ quality: 80 }).toBuffer();
}
