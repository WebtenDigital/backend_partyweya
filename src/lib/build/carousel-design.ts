// The weekly carousel's design: where everything goes, and the satori tree
// that draws it. Measured off the 30 Nov – 6 Dec published strip (1080 × 1440
// a slide). Pure: no I/O — fonts, images and rasterising are in
// src/lib/server/carousel-render.ts.
//
// The strip is drawn as ONE wide image (every slide side by side) and cut
// every 1080 px afterwards, so backgrounds, arrows and bridge strokes run on
// across the cuts. Cards and text are placed only inside their own slide —
// layout() checks that, and nothing shrinks to fit: text sizes are one table
// (T) shared by both sizes; TikTok only tightens the vertical spacing.

import { dateParts, dateRange, priceLabel, time12, titleMonth, posterState, type Card, type Column, type Mood } from './carousel.js';

export const SLIDE_W = 1080;
export type Size = 'ig' | 'tt';
export const HEIGHT: Record<Size, number> = { ig: 1440, tt: 1270 };

// ── Palette: the brand's, as the published strip shows it ──
export const INK = '#212121'; //       card text
export const CARD_BG = '#F4F4F4';
export const FRAME = '#D9D9D9'; //     a card with no poster: the grey frame, nothing inside
export const WHITE = '#F4F4F4'; //     headings and cover text
export const ORANGE = '#F04E23'; //    the venue–area dot, "Party Program", the cover's arrow
export const PILL: Record<Mood, string> = { 'High-Energy': '#F04E23', Social: '#8C52FF', Chill: '#F6C500' };
export const CHEVRON = '#F6C500';
export const DARKEN = 0.54; //         black over every photo
export const FADED = 0.2; //           the large arrows behind the cards

/** The Chill pill: white on yellow is hard to read. 'dark' = ink text; 'outline' = white text, dark outline. */
export type ChillPill = 'dark' | 'outline';
export const CHILL_PILL: ChillPill = 'dark';

export const SANS = 'TT Firs Neue';

/** No line break at a hyphen or dash inside a word ("high-note", "Band—it’s"): a word joiner (U+2060, drawn as nothing) either side. */
export const unbreakable = (s: string) => s.replace(/(\S)([-–—])(?=\S)/g, '$1\u2060$2\u2060');

// ── Type: one table for both sizes ──
export const T = {
	heading: 50, //   MONDAY 30TH NOV
	headingSup: 27, // the ordinal
	// The card (Fix 6, phone readability): sizes at 1080 wide.
	name: 42, //      event name, one line; shrunk as far as NAME_MIN × 42 (36) to fit
	nameLH: 52,
	venue: 28, //     Venue • Area, 1 line
	venueLH: 38,
	pill: 26,
	price: 30, //     bold
	startsAt: 20,
	startsAtLH: 24,
	time: 30,
	timeLH: 36,
	line: 28, //      the Line, 2 lines at most
	lineLH: 37,
	coverTitle: 150,
	coverTitleLH: 160,
	coverDate: 34,
	coverDateSup: 19,
	coverProgram: 84,
	coverSmall: 26
} as const;

// ── The card: same in both sizes ──
export const CARD = {
	w: 868,
	h: 312,
	radius: 30,
	poster: { x: 22, y: 20, w: 160, radius: 20 },
	textX: 222,
	textRight: 825, //  the time's right edge
	nameTop: 28, //     name 28–80
	venueTop: 90, //    venue • area 90–128
	pillTop: 150, //    pill row 150–192, its bottom level with the time's
	pillH: 42,
	pillPad: 13, //     the pill's side padding
	priceGap: 40, //    from the pill's end to the price
	startsTop: 132, //  "Starts at" 132–156, the time 156–192
	timeW: 150, //      the time column's width, right-aligned at textRight ("12.30PM")
	lineTop: 210, //    the Line 210–284
	lineW: 530, //     to 20 px short of the arrow
	arrow: { x: 772, y: 221, d: 53 }
};
export const NAME_W = CARD.w - CARD.textX - 30;
/** The smallest an event name is shrunk to stay on one line; past this the row is refused. */
export const NAME_MIN = 36 / 42;
export const VENUE_W = CARD.w - CARD.textX - 24;
/** The mood pill and the price: up to the time column, 14 px clear of it. */
export const PILL_ROW_W = CARD.textRight - CARD.timeW - 14 - CARD.textX;

// ── Each size's vertical rhythm ──
interface Spec {
	h: number;
	headingX: number;
	headingTop: number; //  top of the heading's line box
	underline: { dx: number; y: number; w: number }; // dx from headingX
	cardX: number;
	cardTop: number;
	gap: number;
	bottom: number; //      the least space under the last card
	bridge: { before: number; w: number }; //           the stroke over a cut: starts `before` px left of it
}
export const SPEC: Record<Size, Spec> = {
	// Fix 6: cards and headings start together at x 48 (the cards widened for the larger text).
	ig: { h: 1440, headingX: 106, headingTop: 78, underline: { dx: 100, y: 163, w: 505 }, cardX: 106, cardTop: 253, gap: 46, bottom: 40, bridge: { before: 170, w: 420 } },
	// TikTok's own header covers the top of a photo post: the headings start TT_TOP_CLEAR down, and the rest follows.
	tt: { h: 1270, headingX: 106, headingTop: 110, underline: { dx: 100, y: 188, w: 505 }, cardX: 106, cardTop: 256, gap: 19, bottom: 40, bridge: { before: 170, w: 420 } }
};
export const TT_TOP_CLEAR = 110;
export const UNDERLINE_ASPECT = 103 / 1600; // static/carousel/underline.png
export const MARGIN = 40; //                   cards and text stay this far inside their slide (37 px × 1.08)

// The loop arrow (static/carousel/swipe-arrow.png, 354 × 204), used as it is.
export const SWIPE = { w: 354, h: 204 };
export const SOLID_W = 330;
export const FADED_SCALE = 2.5;

export interface Rect {
	x: number;
	y: number;
	w: number;
	h: number;
}
export interface Placed extends Rect {
	rotate: number;
}

const overlaps = (a: Rect, b: Rect) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
/** The bounding box of a w × h box turned by `deg` about its centre. */
export function turned(w: number, h: number, deg: number) {
	const r = (Math.abs(deg) * Math.PI) / 180;
	return { w: w * Math.cos(r) + h * Math.sin(r), h: w * Math.sin(r) + h * Math.cos(r) };
}

export interface CardBox extends Rect {
	card: Card;
	column: number;
	nameSize: number;
}
export interface Layout {
	size: Size;
	width: number;
	height: number;
	cards: CardBox[];
	headings: { column: number; x: number; y: number; date: string }[];
	underlines: Rect[];
	bridges: Rect[];
	solid: Placed[];
	faded: Placed[];
	chevron: Rect | null;
	overflow: { column: number; by: number }[]; // a column too tall for the slide: refused before rendering
}

/**
 * Where everything goes on the strip. `nameSize(card)` is the card's measured
 * name size (names are always one line, so every card is CARD.h tall). Arrows are placed only where they
 * overlap no card; there may be fewer than three solid ones in a week whose
 * columns are all full.
 */
export function layout(columns: Column[], size: Size, nameSize: (c: Card) => number): Layout {
	const s = SPEC[size];
	const n = columns.length;
	const width = n * SLIDE_W;
	const cards: CardBox[] = [];
	const overflow: Layout['overflow'] = [];
	const freeTop: number[] = [];
	for (const col of columns) {
		let y = s.cardTop;
		for (const card of col.cards) {
			const h = CARD.h;
			cards.push({ card, column: col.index, nameSize: nameSize(card), x: col.index * SLIDE_W + s.cardX, y, w: CARD.w, h });
			y += h + s.gap;
		}
		const bottom = y - s.gap;
		if (bottom > s.h - s.bottom) overflow.push({ column: col.index, by: bottom - (s.h - s.bottom) });
		freeTop.push(bottom + 36);
	}
	const headings = columns.filter((c) => !c.continued).map((c) => ({ column: c.index, x: c.index * SLIDE_W + s.headingX, y: s.headingTop, date: c.date }));
	const uh = Math.round(s.underline.w * UNDERLINE_ASPECT);
	const underlines = headings.map((hd) => ({ x: hd.x + s.underline.dx, y: s.underline.y, w: s.underline.w, h: uh }));
	const bh = Math.round(s.bridge.w * UNDERLINE_ASPECT);
	const bridges = columns.filter((c) => c.continued).map((c) => ({ x: c.index * SLIDE_W - s.bridge.before, y: s.underline.y + 2, w: s.bridge.w, h: bh }));

	// Solid arrows: in the free space under a column's cards, crossing a cut where they can.
	const sw = SOLID_W;
	const sh = Math.round((SOLID_W * SWIPE.h) / SWIPE.w);
	const tilts = [8, 20, 2];
	const floor = s.h - 40;
	const candidates: Placed[] = [];
	const fits = (r: Rect) => r.y >= 0 && r.y + r.h <= floor && !cards.some((c) => overlaps(r, c));
	const place = (cx: number, cy: number, rotate: number): Placed => ({ x: cx - sw / 2, y: cy - sh / 2, w: sw, h: sh, rotate });
	const boxOf = (p: Placed) => {
		const t = turned(p.w, p.h, p.rotate);
		return { x: p.x + p.w / 2 - t.w / 2, y: p.y + p.h / 2 - t.h / 2, w: t.w, h: t.h };
	};
	for (let k = 0; k < n; k++) {
		const rotate = tilts[k % tilts.length];
		const t = turned(sw, sh, rotate);
		const cut = k * SLIDE_W;
		// Into column k's free band, starting in column k-1's right margin.
		if (k > 0) {
			const cy = Math.max(freeTop[k] + t.h / 2, Math.min(floor - t.h / 2, freeTop[k] + 40 + t.h / 2));
			const p = place(cut - 150 + t.w / 2, cy, rotate);
			if (fits(boxOf(p))) {
				candidates.push(p);
				continue;
			}
			// Or in column k-1's free band, ending in column k's left margin.
			const cy2 = Math.max(freeTop[k - 1] + t.h / 2, Math.min(floor - t.h / 2, freeTop[k - 1] + 40 + t.h / 2));
			const q = place(cut + 70 - t.w / 2, cy2, rotate);
			if (fits(boxOf(q))) {
				candidates.push(q);
				continue;
			}
		} else {
			// Inside the first column, under its cards, pointing on to the next.
			const p = place(SLIDE_W / 2 + 120, freeTop[0] + 40 + t.h / 2, rotate);
			if (fits(boxOf(p)) && p.x + p.w <= SLIDE_W - 10) candidates.push(p);
		}
	}
	// Up to three, at least most of a slide apart: as many as fit, then the best spread over the week.
	let solid: Placed[] = [];
	let best = -Infinity;
	const targets = [1 / 6, 1 / 2, 5 / 6].map((f) => width * f);
	const choose = (from: number, picked: Placed[]) => {
		if (picked.length) {
			const spread = -picked.reduce((t, p, i) => t + Math.abs(p.x + p.w / 2 - targets[Math.min(i, 2)]), 0) / width;
			const score = picked.length * 10 + spread;
			if (score > best) [best, solid] = [score, [...picked]];
		}
		if (picked.length === 3) return;
		for (let i = from; i < candidates.length; i++) {
			const c = candidates[i];
			if (picked.every((p) => Math.abs(p.x - c.x) >= SLIDE_W * 0.9)) choose(i + 1, [...picked, c]);
		}
	};
	choose(0, []);
	solid.sort((a, b) => a.x - b.x);

	// Faded arrows: large, behind the cards, across three cuts spread over the week.
	const fw = Math.round(SOLID_W * FADED_SCALE);
	const fh = Math.round((fw * SWIPE.h) / SWIPE.w);
	const faded: Placed[] = [];
	if (n >= 2) {
		const seen = new Set<number>();
		[
			[1 / 6, 0.3, -22],
			[1 / 2, 0.34, 16],
			[5 / 6, 0.5, -10]
		].forEach(([frac, yf, rotate]) => {
			const k = Math.min(n - 1, Math.max(1, Math.round(n * frac)));
			if (seen.has(k)) return;
			seen.add(k);
			faded.push({ x: k * SLIDE_W - fw / 2, y: s.h * yf - fh / 2, w: fw, h: fh, rotate });
		});
	}

	// The »» chevron: across the cut after the second column, at middle height, in the gap between columns.
	const ck = n >= 3 ? 2 : n === 2 ? 1 : 0;
	const chevron = ck ? { x: ck * SLIDE_W - 38 - 75, y: s.h / 2 - 40, w: 150, h: 80 } : null;

	return { size, width, height: s.h, cards, headings, underlines, bridges, solid, faded, chevron, overflow };
}

/** Cards and text must sit inside their own slide, MARGIN px from its edges. Returns what doesn't. */
export function crossings(l: Layout) {
	const bad: string[] = [];
	const inside = (r: Rect, what: string, vertical = true) => {
		const slide = Math.floor(r.x / SLIDE_W);
		const left = slide * SLIDE_W + MARGIN;
		const right = (slide + 1) * SLIDE_W - MARGIN;
		if (r.x < left || r.x + r.w > right || (vertical && (r.y < MARGIN || r.y + r.h > l.height - MARGIN))) bad.push(what);
	};
	l.cards.forEach((c) => inside(c, `card “${c.card.event}”`));
	// A heading's width is at most "WEDNESDAY 30TH SEP" (~620 px); its glyphs sit well inside its line box.
	l.headings.forEach((h) => inside({ x: h.x, y: h.y, w: 620, h: 70 }, `heading ${h.date}`, false));
	return bad;
}

// ── The satori tree ──

type Style = Record<string, string | number>;
type Child = Node | string;
export interface Node {
	type: string;
	props: { style?: Style; children?: Child | Child[]; src?: string; width?: number; height?: number };
}
const h = (type: string, style: Style, children?: Child | Child[]): Node => ({ type, props: { style, children } });
const img = (src: string, style: Style & { width: number; height: number }): Node => ({ type: 'img', props: { src, width: style.width, height: style.height, style } });
const abs = (r: Rect, style: Style = {}): Style => ({ position: 'absolute', left: r.x, top: r.y, width: r.w, height: r.h, ...style });

export interface Assets {
	swipe: string; //       data URIs
	underline: string;
	circled: string;
	circledCover: string;
}
export interface Photo {
	src: string; //          already cropped to exactly its box
	rect: Rect;
}
export interface StripImages {
	backgrounds: Photo[];
	poster: (c: Card) => string | null; // cropped to the poster frame
}

/** Text that never wraps past `lines`; the fit check refuses anything longer before it gets here. */
const text = (s: string, style: Style, lines = 1): Node => h('div', { display: 'block', lineClamp: lines, overflow: 'hidden', ...style }, s);

function pill(mood: Mood, chill: ChillPill): Node {
	const yellow = mood === 'Chill';
	const colour = yellow && chill === 'dark' ? INK : '#FFFFFF';
	return h(
		'div',
		{
			display: 'flex',
			alignItems: 'center',
			height: CARD.pillH,
			padding: `0 ${CARD.pillPad}px`,
			borderRadius: 6,
			backgroundColor: PILL[mood],
			color: colour,
			fontSize: T.pill,
			fontWeight: 500,
			letterSpacing: 0.3,
			...(yellow && chill === 'outline' ? { WebkitTextStroke: `1.4px ${INK}` } : {})
		},
		mood.toUpperCase()
	);
}

/** The circled down-arrow. The supplied file's ring is too fine to show at 53 px, so the ring is drawn at the reference's weight. */
const circled = (src: string, d: number, ring: string, weight: number): Node =>
	h('div', { display: 'flex', width: d, height: d, borderRadius: d / 2, border: `${weight}px solid ${ring}`, alignItems: 'center', justifyContent: 'center' }, [img(src, { width: d - 2 * weight, height: d - 2 * weight })]);

export function cardNode(b: CardBox, src: string | null, a: Assets, chill: ChillPill): Node {
	const c = b.card;
	const posterH = b.h - 2 * CARD.poster.y;
	const state = posterState(c);
	const poster =
		state === 'image' && src
			? h('div', { ...abs({ x: CARD.poster.x, y: CARD.poster.y, w: CARD.poster.w, h: posterH }), display: 'flex', borderRadius: CARD.poster.radius, overflow: 'hidden' }, [img(src, { width: CARD.poster.w, height: posterH })])
			: state === 'unresolved'
				? // Preview only: the zip is refused while any card is unresolved.
					h(
						'div',
						{ ...abs({ x: CARD.poster.x, y: CARD.poster.y, w: CARD.poster.w, h: posterH }), display: 'flex', alignItems: 'center', justifyContent: 'center', borderRadius: CARD.poster.radius, backgroundColor: FRAME, border: '5px dashed #E5484D', color: '#E5484D', fontSize: 20, fontWeight: 700 },
						'UNRESOLVED'
					)
				: h('div', { ...abs({ x: CARD.poster.x, y: CARD.poster.y, w: CARD.poster.w, h: posterH }), display: 'flex', borderRadius: CARD.poster.radius, backgroundColor: FRAME });
	const price = priceLabel(c.price);
	return h('div', { ...abs(b), display: 'flex', backgroundColor: CARD_BG, borderRadius: CARD.radius, color: INK, fontFamily: SANS }, [
		poster,
		text(unbreakable(c.event), { ...abs({ x: CARD.textX, y: CARD.nameTop, w: NAME_W, h: T.nameLH }), fontSize: b.nameSize, lineHeight: `${T.nameLH}px`, fontWeight: 800, whiteSpace: 'nowrap' }),
		h('div', { ...abs({ x: CARD.textX, y: CARD.venueTop, w: VENUE_W, h: T.venueLH }), display: 'flex', alignItems: 'center', fontSize: T.venue, lineHeight: `${T.venueLH}px`, fontWeight: 800 }, [
			h('div', { display: 'flex' }, c.venue),
			h('div', { width: 11, height: 11, borderRadius: 6, backgroundColor: ORANGE, margin: '0 22px 0 20px', flexShrink: 0 }),
			h('div', { display: 'flex' }, c.area)
		]),
		h('div', { ...abs({ x: CARD.textX, y: CARD.pillTop, w: PILL_ROW_W, h: CARD.pillH }), display: 'flex', alignItems: 'center' }, [
			pill(c.mood, chill),
			...(price ? [h('div', { display: 'flex', marginLeft: CARD.priceGap, fontSize: T.price, fontWeight: 700, lineHeight: `${CARD.pillH}px` }, price)] : [])
		]),
		h('div', { ...abs({ x: CARD.textRight - CARD.timeW, y: CARD.startsTop, w: CARD.timeW, h: T.startsAtLH + T.timeLH }), display: 'flex', flexDirection: 'column', alignItems: 'flex-end' }, [
			h('div', { display: 'flex', fontSize: T.startsAt, fontWeight: 400, lineHeight: `${T.startsAtLH}px` }, 'Starts at'),
			h('div', { display: 'flex', fontSize: T.time, fontWeight: 800, lineHeight: `${T.timeLH}px` }, time12(c.start))
		]),
		text(unbreakable(c.line), { ...abs({ x: CARD.textX, y: CARD.lineTop, w: CARD.lineW, h: T.lineLH * 2 }), fontSize: T.line, lineHeight: `${T.lineLH}px`, fontWeight: 400 }, 2),
		h('div', { ...abs({ x: CARD.arrow.x, y: CARD.arrow.y, w: CARD.arrow.d, h: CARD.arrow.d }), display: 'flex' }, [circled(a.circled, CARD.arrow.d, INK, 1.6)])
	]);
}

function headingNode(x: number, y: number, date: string): Node {
	const p = dateParts(date);
	return h('div', { position: 'absolute', left: x, top: y, display: 'flex', alignItems: 'flex-start', color: WHITE, fontFamily: SANS, fontWeight: 700, fontSize: T.heading, lineHeight: `${T.heading * 1.2}px`, letterSpacing: 0.5 }, [
		h('div', { display: 'flex' }, `${p.day} ${p.num}`),
		h('div', { display: 'flex', fontSize: T.headingSup, lineHeight: `${T.headingSup * 1.2}px`, marginTop: 2, marginLeft: 3 }, p.ord.toUpperCase()),
		h('div', { display: 'flex', marginLeft: 16 }, p.month)
	]);
}

/** »»: three solid right-pointing chevrons, drawn (no file was supplied for it) as a small SVG. */
export function chevronSvg(w = 150, h = 80) {
	const one = (x: number) => `<polygon points="${x},0 ${x + 26},0 ${x + 66},${h / 2} ${x + 26},${h} ${x},${h} ${x + 40},${h / 2}" fill="${CHEVRON}"/>`;
	const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">${one(0)}${one(42)}${one(84)}</svg>`;
	return `data:image/svg+xml;base64,${btoa(svg)}`;
}
const chevronNode = (r: Rect): Node => img(chevronSvg(r.w, r.h), { ...abs(r), width: r.w, height: r.h });

const arrowNode = (p: Placed, src: string, opacity = 1): Node =>
	img(src, { position: 'absolute', left: p.x, top: p.y, width: p.w, height: p.h, opacity, transform: `rotate(${p.rotate}deg)` });

export function stripTree(l: Layout, images: StripImages, a: Assets, chill: ChillPill = CHILL_PILL): Node {
	return h('div', { position: 'relative', display: 'flex', width: l.width, height: l.height, backgroundColor: '#131315', fontFamily: SANS, overflow: 'hidden' }, [
		...images.backgrounds.map((b) => img(b.src, { ...abs(b.rect), width: b.rect.w, height: b.rect.h })),
		h('div', { ...abs({ x: 0, y: 0, w: l.width, h: l.height }), backgroundColor: `rgba(0,0,0,${DARKEN})` }),
		...l.faded.map((p) => arrowNode(p, a.swipe, FADED)),
		...l.headings.map((hd) => headingNode(hd.x, hd.y, hd.date)),
		...[...l.underlines, ...l.bridges].map((u) => img(a.underline, { ...abs(u), width: u.w, height: u.h })),
		...l.cards.map((b) => cardNode(b, images.poster(b.card), a, chill)),
		...l.solid.map((p) => arrowNode(p, a.swipe)),
		...(l.chevron ? [chevronNode(l.chevron)] : [])
	]);
}

// ── The cover ──

export const COVER = {
	titleX: 82,
	titleTop: { ig: 50, tt: 110 }, // TikTok: TT_TOP_CLEAR, below TikTok's own header
	dateX: 90,
	// TikTok's lower group sits as low as the 150 px rule allows.
	dateTop: { ig: 1090, tt: 908 },
	programTop: { ig: 1140, tt: 958 },
	arrow: { cx: 931, cy: { ig: 1180, tt: 1006 }, d: 72 },
	smallTop: { ig: 1272, tt: 1086 } // "Cover: …" and "Swipe"; TikTok keeps them ≥ 150 px above the bottom
};
/** The lowest ink on the cover is the small line's box bottom. */
export const coverBottom = (size: Size) => COVER.smallTop[size] + Math.round(T.coverSmall * 1.3);

const supText = (num: string, ord: string, month: string, size: number, sup: number): Node[] => [
	h('div', { display: 'flex' }, num),
	h('div', { display: 'flex', fontSize: sup, lineHeight: `${sup * 1.2}px`, marginTop: 1, marginLeft: 1 }, ord),
	h('div', { display: 'flex', marginLeft: size * 0.25 }, titleMonth(month))
];

export function coverTree(cards: Card[], credit: string, size: Size, photo: string | null, a: Assets): Node {
	const H = HEIGHT[size];
	const r = dateRange(cards);
	return h('div', { position: 'relative', display: 'flex', width: SLIDE_W, height: H, backgroundColor: '#131315', fontFamily: SANS, color: '#FFFFFF', overflow: 'hidden' }, [
		...(photo ? [img(photo, { position: 'absolute', left: 0, top: 0, width: SLIDE_W, height: H })] : []),
		h('div', { ...abs({ x: 0, y: 0, w: SLIDE_W, h: H }), backgroundColor: `rgba(0,0,0,${DARKEN})` }),
		h('div', { ...abs({ x: 0, y: 0, w: SLIDE_W, h: 510 + COVER.titleTop[size] }), backgroundImage: 'linear-gradient(to bottom, rgba(0,0,0,0.55), rgba(0,0,0,0))' }),
		h('div', { ...abs({ x: 0, y: H - 640, w: SLIDE_W, h: 640 }), backgroundImage: 'linear-gradient(to top, rgba(0,0,0,0.6), rgba(0,0,0,0))' }),
		h('div', { position: 'absolute', left: COVER.titleX, top: COVER.titleTop[size], display: 'flex', flexDirection: 'column', fontWeight: 700, fontSize: T.coverTitle, lineHeight: `${T.coverTitleLH}px`, letterSpacing: -1 }, [
			h('div', { display: 'flex' }, 'This Week’s'),
			h('div', { display: 'flex' }, 'Party')
		]),
		h('div', { position: 'absolute', left: COVER.dateX, top: COVER.dateTop[size], display: 'flex', alignItems: 'flex-start', fontWeight: 700, fontSize: T.coverDate, lineHeight: `${T.coverDate * 1.2}px` }, [
			...supText(r.from.num, r.from.ord, r.from.month, T.coverDate, T.coverDateSup),
			h('div', { display: 'flex', margin: `0 ${T.coverDate * 0.3}px` }, '–'),
			...supText(r.to.num, r.to.ord, r.to.month, T.coverDate, T.coverDateSup)
		]),
		h('div', { position: 'absolute', left: COVER.dateX - 2, top: COVER.programTop[size], display: 'flex', color: ORANGE, fontWeight: 700, fontSize: T.coverProgram, lineHeight: `${T.coverProgram * 1.15}px`, letterSpacing: -0.5 }, 'Party Program'),
		h('div', { position: 'absolute', left: COVER.arrow.cx - COVER.arrow.d / 2, top: COVER.arrow.cy[size] - COVER.arrow.d / 2, display: 'flex' }, [circled(a.circledCover, COVER.arrow.d, ORANGE, 2)]),
		h('div', { position: 'absolute', left: 97, top: COVER.smallTop[size], display: 'flex', fontWeight: 700, fontSize: T.coverSmall, lineHeight: `${T.coverSmall * 1.3}px` }, credit ? `Cover: ${credit}` : ''),
		h('div', { position: 'absolute', left: 820, width: 148, top: COVER.smallTop[size], display: 'flex', justifyContent: 'flex-end', fontWeight: 700, fontSize: T.coverSmall, lineHeight: `${T.coverSmall * 1.3}px` }, 'Swipe')
	]);
}
