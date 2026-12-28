// The weekly carousel's card list: what's pasted (the Published tab of the
// PARTYWEYA CAROUSEL LIST sheet, tab-separated, header row included), how it's
// checked, and the words each card prints. Pure: no I/O, so it's tested alone.
//
// The card list is what's printed — word for word. Nothing here rewrites an
// event name, venue, area, price or line, and nothing reads the register.

import { addDays } from './week.js';

export const MOODS = ['Chill', 'Social', 'High-Energy'] as const;
export type Mood = (typeof MOODS)[number];

export const HEADER = ['Column', 'Day', 'Date', 'Event', 'Venue', 'Area', 'Start', 'Mood', 'Price', 'Line', 'Poster'] as const;
export const MAX_PER_COLUMN = 3;
export const MAX_COLUMNS = 19; // Instagram's 20 slides, less the cover

/** Where a card's poster comes from, once resolved. Blank Poster → no image: the grey frame. */
export type CardImage = { kind: 'poster'; posterId: string; path: string } | { kind: 'card'; path: string; source: string | null };

export interface Card {
	column: number;
	day: string; //   as pasted ("Tue")
	date: string; //  YYYY-MM-DD
	event: string;
	venue: string;
	area: string;
	start: string; // HH:MM, 24-hour
	mood: Mood;
	price: string; // as printed (formatPrice, at Preview); '' = blank (nothing printed)
	line: string;
	poster: string; // as pasted: a Drive link, or ''
	image?: CardImage | null;
}

export type PosterState = 'frame' | 'image' | 'unresolved';
export const posterState = (c: Card): PosterState => (c.image ? 'image' : c.poster.trim() ? 'unresolved' : 'frame');

export interface RowError {
	row: number; // the line in the paste, the header being row 1
	message: string;
}

const DAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
const DAY_NAMES = ['SUNDAY', 'MONDAY', 'TUESDAY', 'WEDNESDAY', 'THURSDAY', 'FRIDAY', 'SATURDAY'];
const MONTHS = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];
const ISO = /^\d{4}-\d{2}-\d{2}$/;
const TIME = /^([01]?\d|2[0-3]):([0-5]\d)$/;

const weekday = (iso: string) => new Date(`${iso}T00:00:00Z`).getUTCDay();
const validIso = (s: string) => ISO.test(s) && new Date(`${s}T00:00:00Z`).toISOString().slice(0, 10) === s;

// ── Prices: one printed form, set at Preview (Fix 6) ──
// Free → FREE; an amount → 50K / 2M ("50,000", "50k", "2,000,000"); a range or
// "From X" → FROM <the lowest>; dollars → USD 80; "30K per kid" → 30K / KID;
// blank → nothing. Anything else is refused with the reason.

const PRICE_HELP = 'write Free, an amount (50K or 50,000), a range (50K–100K) or “From 50K”, USD 80, or an amount per person (30K per kid) — or leave it blank';
type Amount = { ugx: number } | { usd: number };

/** One amount: "50,000", "50k", "UGX 50,000/=", "2M", "USD 80", "$80", "80 USD". */
function amountOf(t: string): Amount | null {
	const s = t.trim();
	let m = /^(?:USD|US\$|\$)\s*(\d+(?:\.\d+)?)$/i.exec(s) ?? /^(\d+(?:\.\d+)?)\s*USD$/i.exec(s);
	if (m) return { usd: Number(m[1]) };
	m = /^(?:(?:UGX|USH|SHS?)\.?\s*)?(\d{1,3}(?:,\d{3})+|\d+(?:\.\d+)?)\s*([KM])?\s*(?:\/=|\/-)?$/i.exec(s);
	if (!m) return null;
	const n = Number(m[1].replace(/,/g, '')) * (m[2] ? (m[2].toUpperCase() === 'K' ? 1e3 : 1e6) : 1);
	return Number.isFinite(n) ? { ugx: n } : null;
}

const trim = (n: number) => String(Math.round(n * 100) / 100);
/** 50000 → 50K, 12500 → 12.5K, 2000000 → 2M, 1500000 → 1.5M; USD 80. Null: under UGX 1,000. */
function amountLabel(a: Amount): string | null {
	if ('usd' in a) return `USD ${trim(a.usd)}`;
	if (a.ugx >= 1e6) return `${trim(a.ugx / 1e6)}M`;
	if (a.ugx >= 1e3) return `${trim(a.ugx / 1e3)}K`;
	return null;
}
const lowest = (a: Amount, b: Amount): Amount | null => ('usd' in a) !== ('usd' in b) ? null : ('usd' in a ? (a.usd <= (b as { usd: number }).usd ? a : b) : a.ugx <= (b as { ugx: number }).ugx ? a : b);

/** A price as the card prints it, or why it can't be printed. Already-printed forms read back the same. */
export function formatPrice(raw: string): { price: string } | { error: string } {
	const t = raw.trim().replace(/\s+/g, ' ');
	if (!t) return { price: '' };
	if (/^free$/i.test(t)) return { price: 'FREE' };
	const refuse = (why?: string) => ({ error: `price “${t}” ${why ?? 'isn’t a price the card can print'}: ${PRICE_HELP}.` });
	// "… per kid" / "… / KID" / "… each": the unit, kept, after the amount.
	let body = t;
	let unit = '';
	const per = /^(.*?)\s*(?:\bper\b|\/(?!=|-)|\ba\b)\s*([A-Za-z][A-Za-z ]*)$/i.exec(t);
	if (per) [body, unit] = [per[1], per[2].trim().toUpperCase()];
	// "From 145K", "145K upwards", "50K–100K", "50,000 - 100,000", "800K to 2M": the lowest, as FROM.
	let from = false;
	let m = /^from\s+(.+?)$/i.exec(body);
	if (m) [from, body] = [true, m[1]];
	m = /^(.+?)\s*(?:upwards|and above|\+)$/i.exec(body);
	if (m) [from, body] = [true, m[1]];
	let amount: Amount | null;
	const range = /^(.+?)\s*(?:–|—|-|\bto\b)\s*(.+)$/i.exec(body);
	// A bare number in a range borrows the other side's currency or K/M: "USD 50-100", "50-100K".
	const sideOf = (x: string, other: string) => {
		if (!/^\d+(?:\.\d+)?$/.test(x.trim())) return amountOf(x);
		const o = /^(?:USD|US\$|\$)/i.test(other.trim()) ? 'USD ' : '';
		const k = /([KM])\s*$/i.exec(other.trim())?.[1] ?? '';
		return amountOf(`${o}${x.trim()}${o ? '' : k}`);
	};
	if (range && sideOf(range[1], range[2]) && sideOf(range[2], range[1])) {
		const a = sideOf(range[1], range[2])!;
		const b = sideOf(range[2], range[1])!;
		amount = lowest(a, b);
		if (!amount) return refuse('mixes dollars and shillings');
		from = true;
	} else amount = amountOf(body);
	if (!amount) return refuse();
	const label = amountLabel(amount);
	if (!label) return refuse('is under UGX 1,000 — is it in thousands (50K) or in dollars (USD 50)');
	return { price: `${from ? 'FROM ' : ''}${label}${unit ? ` / ${unit}` : ''}` };
}

/** The price as printed: formatted, or — a version saved before the rule — as it was written. */
export const priceLabel = (price: string) => {
	const f = formatPrice(price);
	return 'price' in f ? f.price : price.trim();
};

/** 20:00 → 8PM, 21:30 → 9.30PM, 12:30 → 12.30PM, 00:00 → 12AM, 09:00 → 9AM. */
export function time12(hhmm: string) {
	const m = TIME.exec(hhmm.trim());
	if (!m) return hhmm;
	const h = Number(m[1]);
	const mins = m[2];
	const hour = h % 12 === 0 ? 12 : h % 12;
	return `${hour}${mins === '00' ? '' : `.${mins}`}${h < 12 ? 'AM' : 'PM'}`;
}

export const ordinal = (n: number) => {
	const t = n % 100;
	if (t >= 11 && t <= 13) return 'th';
	return ['th', 'st', 'nd', 'rd'][n % 10] ?? 'th';
};

/** A date's parts for a heading or the cover: day name, number, ordinal, month. */
export function dateParts(iso: string) {
	const d = new Date(`${iso}T00:00:00Z`);
	const n = d.getUTCDate();
	return { day: DAY_NAMES[d.getUTCDay()], num: String(n), ord: ordinal(n), month: MONTHS[d.getUTCMonth()] };
}
/** "Dec" from "DEC". */
export const titleMonth = (m: string) => m[0] + m.slice(1).toLowerCase();

/** The day names that go in file names: "tue". */
export const dayShort = (iso: string) => DAYS[weekday(iso)];

/** Every slide's file name: IG-01-cover.png, IG-02-tue.png, a day's second slide IG-05-thu-2.png. */
export function slideNames(columns: Column[], prefix: 'IG' | 'TT') {
	const pad = (i: number) => String(i).padStart(2, '0');
	const seen = new Map<string, number>();
	return [
		`${prefix}-01-cover.png`,
		...columns.map((c, i) => {
			const k = (seen.get(c.date) ?? 0) + 1;
			seen.set(c.date, k);
			return `${prefix}-${pad(i + 2)}-${dayShort(c.date)}${k > 1 ? `-${k}` : ''}.png`;
		})
	];
}

export interface Column {
	index: number; //       0-based; slide = index + 2
	date: string;
	continued: boolean; //  the same day as the column before: no heading, a bridge stroke instead
	cards: Card[];
}

/** The cards grouped by column, in order. Assumes a checked list. */
export function columnsOf(cards: Card[]): Column[] {
	const by = new Map<number, Card[]>();
	for (const c of cards) by.set(c.column, [...(by.get(c.column) ?? []), c]);
	const nums = [...by.keys()].sort((a, b) => a - b);
	return nums.map((n, i) => {
		const cs = by.get(n)!;
		return { index: i, date: cs[0].date, continued: i > 0 && by.get(nums[i - 1])![0].date === cs[0].date, cards: cs };
	});
}

/** The cover's date line: from the first day shown to the last. */
export function dateRange(cards: Card[]) {
	const dates = cards.map((c) => c.date).sort();
	return { from: dateParts(dates[0]), to: dateParts(dates[dates.length - 1]) };
}

/** The default background runs, as slide numbers (cover = 1): the columns split in three — 8 columns → 2–4, 5–7, 8–9. */
export function defaultRanges(nColumns: number) {
	const a = Math.ceil(nColumns / 3);
	const b = Math.ceil((nColumns - a) / 2);
	const sizes = [a, b, nColumns - a - b].filter((s) => s > 0);
	let at = 2;
	return sizes.map((s) => {
		const r = { from: at, to: at + s - 1 };
		at += s;
		return r;
	});
}

/** A Google Drive file link's id: /file/d/<id>/…, ?id=<id>, /uc?id=<id>. Null for anything else. */
export function driveFileId(link: string) {
	let u: URL;
	try {
		u = new URL(link.trim());
	} catch {
		return null;
	}
	if (!/(^|\.)drive\.google\.com$|(^|\.)docs\.google\.com$/.test(u.hostname)) return null;
	const m = /\/file\/d\/([\w-]{10,})/.exec(u.pathname);
	if (m) return m[1];
	const id = u.searchParams.get('id');
	return id && /^[\w-]{10,}$/.test(id) ? id : null;
}

/** A photo's credit from its file name: no extension, no trailing " <number>" — "The Guvnor 2.jpg" → "The Guvnor". */
export const creditOf = (fileName: string) =>
	fileName
		.replace(/\.[a-z0-9]{2,5}$/i, '')
		.replace(/ \d+$/, '')
		.trim();

/**
 * How a W × H photo fills a w × h frame: scaled to cover it (never stretched),
 * `zoom` times tighter, and moved so the focus point (fx, fy: 0–1 across and
 * down the photo) is as near the frame's centre as the photo's edges allow.
 * The same rule draws the photo page's preview, so what's set there is what prints.
 */
export function cropRect(W: number, H: number, w: number, h: number, fx = 0.5, fy = 0.5, zoom = 1) {
	const scale = Math.max(w / W, h / H) * Math.max(1, zoom);
	const sw = Math.max(w, Math.round(W * scale));
	const sh = Math.max(h, Math.round(H * scale));
	const clamp = (v: number, max: number) => Math.min(max, Math.max(0, Math.round(v)));
	return { scale, sw, sh, left: clamp(fx * sw - w / 2, sw - w), top: clamp(fy * sh - h / 2, sh - h) };
}

const norm = (s: string) => s.trim().toLowerCase();

/**
 * Parse and check a pasted card list for the week starting `week` (a Monday).
 * Every refusal names its row and why. Fit on the card (a Line in 2 lines,
 * a name in 1 — shrunk to 85% at most — venue • area in 1) is measured with the real fonts on the
 * server, after this: see fitErrors in src/lib/server/carousel-render.ts.
 */
export function parseCards(text: string, week: string): { cards: Card[]; errors: RowError[] } {
	const errors: RowError[] = [];
	const lines = text.replace(/\r\n?/g, '\n').split('\n');
	// Blank lines at the end (a copied range often has one) aren't rows.
	while (lines.length && !lines[lines.length - 1].trim()) lines.pop();
	if (!lines.length || !lines[0].trim()) return { cards: [], errors: [{ row: 1, message: 'Nothing pasted.' }] };

	const head = lines[0].split('\t').map((h) => h.trim());
	const want = HEADER.join(' · ');
	if (head.length < HEADER.length - 1 || HEADER.some((h, i) => i < head.length && norm(head[i]) !== norm(h)) || head.length > HEADER.length)
		return { cards: [], errors: [{ row: 1, message: `The header row must be: ${want} (tab-separated, as copied from the Published tab).` }] };

	const days = new Set(Array.from({ length: 7 }, (_, i) => addDays(week, i)));
	const cards: Card[] = [];
	const rowOf = new Map<Card, number>();

	lines.slice(1).forEach((raw, i) => {
		const row = i + 2;
		if (!raw.trim()) return errors.push({ row, message: 'An empty row in the middle of the list.' });
		const cells = raw.split('\t').map((c) => c.trim());
		if (cells.length > HEADER.length) return errors.push({ row, message: `${cells.length} cells — a row has ${HEADER.length}. Is there a tab inside a cell?` });
		while (cells.length < HEADER.length) cells.push('');
		const [column, day, date, event, venue, area, start, mood, price, line, poster] = cells;
		const why: string[] = [];
		const col = Number(column);
		if (!/^\d+$/.test(column) || col < 1) why.push(`Column “${column}” isn’t a column number`);
		if (!validIso(date)) why.push(`Date “${date}” isn’t a date (YYYY-MM-DD)`);
		else if (!days.has(date)) why.push(`${date} isn’t in the week of ${week}`);
		else if (!DAYS.includes(norm(day).slice(0, 3)) || DAYS.indexOf(norm(day).slice(0, 3)) !== weekday(date)) why.push(`Day “${day}” doesn’t match ${date} (a ${titleMonth(dateParts(date).day)})`);
		if (!event) why.push('no event name');
		if (!venue) why.push('no venue');
		if (!area) why.push('no area');
		if (!start) why.push('no start time');
		else if (!TIME.test(start)) why.push(`start time “${start}” isn’t HH:MM, 24-hour`);
		const m = MOODS.find((x) => norm(x) === norm(mood));
		if (!m) why.push(`mood “${mood}” isn’t Chill, Social or High-Energy`);
		const pf = formatPrice(price);
		if ('error' in pf) why.push(pf.error);
		if (!line) why.push('no Line');
		if (poster && !/^https?:\/\//i.test(poster)) why.push(`Poster “${poster.slice(0, 40)}” isn’t a link — leave it blank for the grey frame`);
		if (why.length) return errors.push({ row, message: why.join('; ') + '.' });
		const card: Card = { column: col, day, date, event, venue, area, start: start.padStart(5, '0'), mood: m!, price: 'price' in pf ? pf.price : price, line, poster };
		cards.push(card);
		rowOf.set(card, row);
	});

	// Columns: at most 3 cards; one day each; in date order; numbered without gaps.
	const byCol = new Map<number, Card[]>();
	for (const c of cards) {
		const list = byCol.get(c.column) ?? [];
		list.push(c);
		byCol.set(c.column, list);
		if (list.length > MAX_PER_COLUMN) errors.push({ row: rowOf.get(c)!, message: `Column ${c.column} already has ${MAX_PER_COLUMN} cards — this is a ${list.length}th.` });
		else if (list[0].date !== c.date) errors.push({ row: rowOf.get(c)!, message: `Column ${c.column} is ${list[0].date}; this card is ${c.date}. A column is one day.` });
	}
	const nums = [...byCol.keys()].sort((a, b) => a - b);
	nums.forEach((n, i) => {
		if (n !== i + 1) errors.push({ row: rowOf.get(byCol.get(n)![0])!, message: `Column ${n} comes after column ${nums[i - 1] ?? 0}: columns are numbered 1, 2, 3 … without gaps.` });
		else if (i > 0 && byCol.get(n)![0].date < byCol.get(nums[i - 1])![0].date) errors.push({ row: rowOf.get(byCol.get(n)![0])!, message: `Column ${n} (${byCol.get(n)![0].date}) is before column ${n - 1}’s day.` });
	});
	if (nums.length > MAX_COLUMNS) errors.push({ row: rowOf.get(byCol.get(nums[MAX_COLUMNS])![0])!, message: `More than ${MAX_COLUMNS} columns — Instagram takes 20 slides with the cover.` });
	// Within a column the sheet's order is kept: it is the order decided.
	if (!cards.length && !errors.length) errors.push({ row: 2, message: 'No cards under the header row.' });
	errors.sort((a, b) => a.row - b.row);
	return { cards: errors.length ? [] : cards, errors };
}

/** The editable text of a card, checked the same way a pasted row is. */
export function checkCard(c: Pick<Card, 'event' | 'venue' | 'area' | 'start' | 'mood' | 'price' | 'line' | 'poster'>) {
	const why: string[] = [];
	if (!c.event.trim()) why.push('no event name');
	if (!c.venue.trim()) why.push('no venue');
	if (!c.area.trim()) why.push('no area');
	if (!c.start.trim()) why.push('no start time');
	else if (!TIME.test(c.start.trim())) why.push(`start time “${c.start}” isn’t HH:MM, 24-hour`);
	if (!MOODS.includes(c.mood)) why.push(`mood “${c.mood}” isn’t Chill, Social or High-Energy`);
	const pf = formatPrice(c.price);
	if ('error' in pf) why.push(pf.error);
	if (!c.line.trim()) why.push('no Line');
	if (c.poster.trim() && !/^https?:\/\//i.test(c.poster.trim())) why.push('Poster isn’t a link — leave it blank for the grey frame');
	return why;
}

/** What changed between two card lists, card by card: "Card 7 (Quiz Night): Line". */
export function cardChanges(before: Card[], after: Card[]) {
	const fields = ['column', 'date', 'event', 'venue', 'area', 'start', 'mood', 'price', 'line', 'poster'] as const;
	const out: string[] = [];
	if (before.length !== after.length) out.push(`${before.length} → ${after.length} cards`);
	after.forEach((c, i) => {
		const b = before[i];
		if (!b) return;
		const changed: string[] = fields.filter((f) => String(b[f]) !== String(c[f]));
		if ((b.image?.path ?? null) !== (c.image?.path ?? null)) changed.push('poster image');
		if (changed.length) out.push(`Card ${i + 1} (${c.event}): ${changed.join(', ')}`);
	});
	return out;
}
