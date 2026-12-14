// The round-up carousel slide: ONE template, drawn from an entry's own fields.
//
// Runbook standing rule: the carousel looks identical every week — format and
// PartyWeya's visual identity never change; only the facts and the line do.
// Stage 8's drift check exists to catch a design that has evolved, "even
// improved". So nothing here branches on a particular entry, a week, or how
// a slide happens to look: every size, colour and position is a constant
// below, and long text is clamped, never resized.
//
// Pure data → a satori element tree. Fonts and rendering live in
// src/lib/server/slides.ts; this file has no I/O so it can be tested alone.

import { REGISTERS, REGISTER_LABEL, zoneLabel, type Entry } from './roundup.js';
import { addDays, dayHeading, shortDate, type Register } from './week.js';

export const SLIDE_W = 1080; // Instagram portrait
export const SLIDE_H = 1350;

// The app's palette, as defined in src/routes/layout.css (@theme). Satori
// cannot read CSS custom properties, so these are the same values, not new ones.
export const INK = '#131315'; // --color-ink
export const LINE = '#2c2c32'; // --color-line
export const FG = '#ececef'; // --color-fg
export const DIM = '#8b8b94'; // --color-dim
export const REGISTER_COLOUR: Record<Register, string> = {
	CHILL: '#7fb2e5', // --color-chill
	SOCIAL: '#e8b04b', // --color-social
	HIGH_ENERGY: '#e5636f' // --color-energy
};

// Typefaces. Satori only knows the families it is handed; there is no system
// fallback to fall back to (a missing glyph renders as nothing, not as Arial).
export const SANS = 'TT Firs Neue';
export const MONO = 'IBM Plex Mono';

// The slide's type scale. Fixed: a long name is clamped, never shrunk to fit.
const T = {
	night: 34, // NIGHT + DATE — mono, uppercase
	register: 28, // the register label — mono, uppercase
	event: 104, // EVENT NAME — the largest thing on the slide; 2 lines max
	line: 50, // MY LINE — 3 lines max
	venue: 42, // VENUE · ZONE — 2 lines max
	time: 54 // TIME · PRICE — mono
} as const;

const BAR = 48; // the register's colour down the left edge, as on the build rows
const PAD_L = BAR + 80;
const PAD_R = 80;
const PAD_Y = 88;
const LOGO_W = 220; // partyweya.png is 602 × 298
const LOGO_H = Math.round((LOGO_W * 298) / 602);

type Style = Record<string, string | number>;
type Child = Node | string;
export interface Node {
	type: string;
	props: { style?: Style; children?: Child | Child[]; src?: string; width?: number; height?: number };
}

const h = (type: string, style: Style, children?: Child | Child[]): Node => ({ type, props: { style, children } });

/** Text clamped to `lines`; past that it ends in an ellipsis rather than pushing anything down. */
const clamped = (text: string, lines: number, style: Style): Node =>
	h('div', { display: 'block', lineClamp: lines, overflow: 'hidden', textOverflow: 'ellipsis', ...style }, text);

/** "10K" → "UGX 10K"; "Free" stays. The amount is exactly what the brief holds. */
export const priceLabel = (price: string | null) => (price == null ? null : price === 'Free' ? 'Free' : `UGX ${price}`);

const logo = (src: string): Node => ({ type: 'img', props: { src, width: LOGO_W, height: LOGO_H, style: { width: LOGO_W, height: LOGO_H } } });

function frame(bar: Node, children: Node[]): Node {
	return h('div', { width: SLIDE_W, height: SLIDE_H, display: 'flex', backgroundColor: INK, color: FG, fontFamily: SANS }, [
		bar,
		h('div', { flex: 1, display: 'flex', flexDirection: 'column', padding: `${PAD_Y}px ${PAD_R}px ${PAD_Y}px ${PAD_L - BAR}px` }, children)
	]);
}

/**
 * One entry's slide. `line` is the selling line exactly as typed on the brief
 * screen — or empty, in which case the slide simply has no line. Nothing here
 * writes, suggests or substitutes one (Rule F2, the quality gate).
 */
export function entrySlide(e: Entry, line: string, logoSrc: string): Node {
	const colour = REGISTER_COLOUR[e.register];
	const mine = line.trim();
	const place = [e.venue, e.zone && zoneLabel(e.zone)].filter(Boolean).join(' · ');
	const when = [e.startTime, priceLabel(e.price)].filter(Boolean).join(' · ');

	return frame(h('div', { width: BAR, height: SLIDE_H, backgroundColor: colour }), [
		// Calendar anchor + the register as a label.
		h('div', { display: 'flex', justifyContent: 'space-between', alignItems: 'center', height: 56 }, [
			h('div', { fontFamily: MONO, fontWeight: 600, fontSize: T.night, letterSpacing: 4, textTransform: 'uppercase', color: colour }, dayHeading(e.date)),
			h(
				'div',
				{ fontFamily: MONO, fontWeight: 600, fontSize: T.register, letterSpacing: 3, textTransform: 'uppercase', color: INK, backgroundColor: colour, padding: '8px 18px', borderRadius: 6 },
				REGISTER_LABEL[e.register]
			)
		]),
		// The body takes what is left and hides overflow, so nothing in it can
		// ever push the footer — the time — off the slide. Top-anchored, so the
		// event name starts at the same height on every slide, every week.
		h('div', { flex: 1, display: 'flex', flexDirection: 'column', overflow: 'hidden', paddingTop: 170, paddingBottom: 40 }, [
			clamped(e.eventName, 2, { fontWeight: 900, fontSize: T.event, lineHeight: 1.04, letterSpacing: -2 }),
			...(mine ? [clamped(mine, 3, { fontWeight: 500, fontSize: T.line, lineHeight: 1.25, marginTop: 44, color: FG })] : []),
			clamped(place, 2, { fontWeight: 700, fontSize: T.venue, lineHeight: 1.2, marginTop: 44, color: DIM })
		]),
		h('div', { display: 'flex', justifyContent: 'space-between', alignItems: 'flex-end', borderTop: `2px solid ${LINE}`, paddingTop: 40 }, [
			h('div', { fontFamily: MONO, fontWeight: 600, fontSize: T.time, lineHeight: 1 }, when),
			logo(logoSrc)
		])
	]);
}

/** The cover: the count that actually cleared, the week, and how it splits by mood. */
export function coverSlide(entries: Entry[], week: string, logoSrc: string): Node {
	const n = entries.length;
	const bar = h(
		'div',
		{ width: BAR, height: SLIDE_H, display: 'flex', flexDirection: 'column' },
		REGISTERS.map((r) => h('div', { flex: 1, backgroundColor: REGISTER_COLOUR[r] }))
	);
	return frame(bar, [
		h('div', { display: 'flex', alignItems: 'center', height: 56 }, [
			h('div', { fontFamily: MONO, fontWeight: 600, fontSize: T.night, letterSpacing: 4, textTransform: 'uppercase', color: FG }, `Mon ${shortDate(week)} – Sun ${shortDate(addDays(week, 6))}`)
		]),
		h('div', { flex: 1, display: 'flex', flexDirection: 'column', justifyContent: 'center' }, [
			h('div', { fontWeight: 900, fontSize: 360, lineHeight: 0.9, letterSpacing: -12 }, String(n)),
			h('div', { fontWeight: 900, fontSize: T.event, lineHeight: 1.04, letterSpacing: -2, marginTop: 8 }, n === 1 ? 'night' : 'nights'),
			h(
				'div',
				{ display: 'flex', flexDirection: 'column', marginTop: 64, gap: 14 },
				REGISTERS.map((r) =>
					h('div', { display: 'flex', alignItems: 'center', fontFamily: MONO, fontWeight: 600, fontSize: T.register + 4, letterSpacing: 3, textTransform: 'uppercase' }, [
						h('div', { width: 28, height: 28, backgroundColor: REGISTER_COLOUR[r], marginRight: 20, borderRadius: 4 }),
						h('div', { color: FG }, `${entries.filter((e) => e.register === r).length} ${REGISTER_LABEL[r]}`)
					])
				)
			)
		]),
		h('div', { display: 'flex', justifyContent: 'flex-end', alignItems: 'flex-end', borderTop: `2px solid ${LINE}`, paddingTop: 40 }, [logo(logoSrc)])
	]);
}

// ── Filenames: position first, so the upload order is the order decided ──

export const slug = (s: string) =>
	s
		.normalize('NFKD')
		.replace(/[̀-ͯ]/g, '')
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, '-')
		.replace(/^-|-$/g, '')
		.slice(0, 48)
		.replace(/-$/, '');

/**
 * Every file in the set, cover first, then entries in the order given (the
 * brief's decided order). Zero-padded to the set's size so they sort right.
 */
export function slideFiles(entries: Pick<Entry, 'key' | 'date' | 'eventName'>[]) {
	const width = Math.max(2, String(entries.length + 1).length);
	const num = (i: number) => String(i).padStart(width, '0');
	return [
		{ key: null, name: `${num(1)}-cover.png` },
		...entries.map((e, i) => ({ key: e.key, name: `${num(i + 2)}-${slug(dayHeading(e.date).split(' ').slice(0, 2).join(' '))}-${slug(e.eventName) || 'entry'}.png` }))
	];
}
