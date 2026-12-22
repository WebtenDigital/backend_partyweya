// Importing one-off nights from the "Upcoming Events" sheet's CSV download.
//
// The sheet is where online research is cleaned; this is the one way it gets
// into the register. Pure — no database — so the page, the server and the
// tests all parse a file the same way. The server half (lib/server/import.ts)
// matches venues, finds duplicates and writes.
//
// What the sheet may NOT decide, it doesn't: the claim and the status come
// from the source, through the same rules as /add (claimFor, PROVENANCE). A
// "Claim" or "Register status" column in the file is read and ignored.
//
// Two layouts read: the older Events tab (Status, Venue, Lineup, Prices …) and
// the weekly sweep's month tabs (EVENT · DATE · START TIME · VENUE AS ANNOUNCED
// · ACT(S) · ADVERTISED PRICE · … · SOURCE · NEEDS A CALL). The sheet is the
// contract; the import adapts to it. A research sheet is forgiving: a blank
// register or category, an unreadable time or price is a warning and the row
// comes in as a lead — only a night with no name, date or venue is refused.

import { PROVENANCE } from './add.js';
import { nameKey, similarVenues } from '../venues.js';
import type { Category, Register, Source } from '../../generated/prisma/enums';

// ─── CSV ─────────────────────────────────────────────────────────────────

/**
 * RFC 4180: quoted fields, doubled quotes, newlines inside quotes, CRLF or LF.
 * Rows copied straight out of Google Sheets arrive tab-separated: a header line
 * with a tab in it is read that way.
 */
export function parseCsv(text: string): string[][] {
	const rows: string[][] = [];
	let row: string[] = [];
	let field = '';
	let quoted = false;
	const s = text.replace(/^﻿/, '');
	const sep = (s.split(/\r?\n/, 1)[0] ?? '').includes('\t') ? '\t' : ',';
	for (let i = 0; i < s.length; i++) {
		const c = s[i];
		if (quoted) {
			if (c === '"' && s[i + 1] === '"') (field += '"'), i++;
			else if (c === '"') quoted = false;
			else field += c;
		} else if (c === '"' && field === '') quoted = true;
		else if (c === sep) row.push(field), (field = '');
		else if (c === '\n' || c === '\r') {
			if (c === '\r' && s[i + 1] === '\n') i++;
			row.push(field), rows.push(row), (row = []), (field = '');
		} else field += c;
	}
	if (field !== '' || row.length) row.push(field), rows.push(row);
	return rows.filter((r) => r.some((c) => c.trim() !== ''));
}

// ─── The sheet's vocabulary ──────────────────────────────────────────────

const key = (s: string) => s.toLowerCase().replace(/\(.*?\)/g, '').replace(/[^a-z0-9]+/g, ' ').trim();

/** Column → field. Headers are matched loosely: case, brackets and punctuation don't matter. */
const COLUMNS = {
	status: ['status'], //        optional: without it, every row is read
	date: ['date'],
	eventName: ['event', 'event name'],
	venue: ['venue', 'venue as announced'],
	start: ['start', 'start time'],
	end: ['end', 'end time'],
	register: ['register'],
	category: ['category'],
	zone: ['zone'],
	venueType: ['venue type'],
	venueAddress: ['venue address', 'address'],
	venuePhone: ['venue phone'],
	prices: ['prices', 'advertised price'],
	priceGate: ['price at gate', 'price gate', 'gate price'],
	priceAdvance: ['price advance', 'advance price'],
	source: ['source'],
	sourceLink: ['source link', 'link'],
	lineup: ['lineup', 'line up', 'act', 'acts'], // "ACT(S)" reads as "act"
	bookingPhone: ['booking phone'],
	needsCall: ['needs a call'] //  any text: a lead whatever the source, and the reason kept
} as const;
type Field = keyof typeof COLUMNS;

/** Read, never imported: the claim and the status are derived. Shown so nobody thinks they were used. */
const DERIVED = ['claim', 'claim type', 'register status'];
/** The sweep's own bookkeeping columns: read, never imported. */
const BOOKKEEPING = ['source handle', 'deadline', 'imported'];

const REGISTERS: Record<string, Register> = { chill: 'CHILL', social: 'SOCIAL', 'high energy': 'HIGH_ENERGY', highenergy: 'HIGH_ENERGY' };

const CATEGORIES: Record<string, Category> = {
	'live band': 'LIVE_BAND',
	dj: 'DJ',
	karaoke: 'KARAOKE',
	quiz: 'QUIZ',
	acoustic: 'ACOUSTIC',
	poetry: 'POETRY',
	comedy: 'COMEDY',
	brunch: 'BRUNCH',
	pageant: 'PAGEANT',
	concert: 'CONCERT',
	'sports screening': 'SPORTS_SCREENING',
	'themed night': 'THEMED_NIGHT',
	'movie night': 'MOVIE_NIGHT',
	other: 'OTHER'
};

/** Every source a sheet row may give. ATTENDED is not one: only being in the room logs that, on /attend. */
const SOURCES: Record<string, Source> = {
	ticketing: 'TICKETING',
	'social media': 'SOCIAL_MEDIA',
	flyer: 'FLYER',
	press: 'PRESS',
	promoter: 'PROMOTER',
	act: 'ACT',
	agent: 'AGENT',
	owner: 'OWNER',
	manager: 'MANAGER',
	audience: 'AUDIENCE'
};

/**
 * The sheet's SOURCE holds where the event was found, not an enum word. Every
 * name it may give, by what it counts as — a new source is one line here.
 * Matched ignoring case, spaces and punctuation.
 */
export const SOURCE_NAMES: Record<'TICKETING' | 'PRESS' | 'SOCIAL_MEDIA', string[]> = {
	TICKETING: ['Quicket', 'Karitickets', 'Momoticketing', 'Tkt', 'Pinnket', 'Oazis'],
	PRESS: ['Evento Ug', 'Evento', 'All Events Kampala'],
	SOCIAL_MEDIA: ['Instagram', 'TikTok', 'Yeffe Party', 'OBO', 'OBO Entertainment', 'Free Guy', 'NRG Radio']
};
const squash = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '');
const BY_NAME = new Map<string, Source>(
	(Object.entries(SOURCE_NAMES) as [Source, string[]][]).flatMap(([source, names]) => names.map((n) => [squash(n), source] as const))
);

/**
 * A SOURCE cell → a Source. Several names ("Quicket; Evento", "Quicket, Instagram"
 * or "Instagram / Evento Ug"): TICKETING when any is a ticket platform, else the first one
 * recognised. The old enum words still read. An unknown name is named back.
 */
export function parseSource(cell: string): { source: Source | null; error: string | null } {
	const parts = cell.split(/[,;/]/).map((p) => p.trim()).filter(Boolean);
	const found: Source[] = [];
	for (const p of parts) {
		const s = BY_NAME.get(squash(p)) ?? SOURCES[key(p)] ?? SOURCES[key(p).replace(/ /g, '')];
		if (!s) return { source: null, error: `Unknown source: “${p}”. Add it to SOURCE_NAMES (lib/build/import.ts) if it’s one we use.` };
		found.push(s);
	}
	if (!found.length) return { source: null, error: 'No source.' };
	return { source: found.includes('TICKETING') ? 'TICKETING' : found[0], error: null };
}

/** Whether a source confirms the night (publishable once timed) or leaves it a lead — /add's rule. */
export const confirms = (source: Source) => PROVENANCE.some((p) => p.confirms && p.sources.some((s) => s.key === source));

export type VenueType = 'NIGHTLIFE' | 'EVENT_HOST';

// ─── Values ──────────────────────────────────────────────────────────────

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

/** 2026-11-28, or as the sheet shows it: "Sat, 28 Nov 2026" / "28 November 2026". A date without a year is refused. */
export function parseDate(v: string): string | null {
	const iso = v.match(/\b(\d{4})-(\d{2})-(\d{2})\b/);
	const out = (y: number, m: number, d: number) => {
		const date = new Date(Date.UTC(y, m - 1, d));
		return date.getUTCMonth() === m - 1 && date.getUTCDate() === d ? date.toISOString().slice(0, 10) : null;
	};
	if (iso) return out(+iso[1], +iso[2], +iso[3]);
	const named = v.toLowerCase().match(/\b(\d{1,2})(?:st|nd|rd|th)? ([a-z]{3})[a-z]*,? (\d{4})\b/);
	if (named && MONTHS.includes(named[2])) return out(+named[3], MONTHS.indexOf(named[2]) + 1, +named[1]);
	return null;
}

/** 21:00, 9:00 PM, 21:00:00, midnight, noon → "21:00"; anything else is null. */
export function parseTime(v: string): string | null {
	const word = v.trim().toLowerCase();
	if (word === 'midnight') return '00:00';
	if (word === 'noon' || word === 'midday') return '12:00';
	const m = word.match(/^(\d{1,2})(?::(\d{2}))?(?::\d{2})?\s*(am|pm)?$/);
	if (!m) return null;
	let h = +m[1];
	const min = m[2] ? +m[2] : 0;
	if (m[3]) {
		if (h < 1 || h > 12) return null;
		h = (h % 12) + (m[3] === 'pm' ? 12 : 0);
	} else if (!m[2]) return null; // a bare "9" is not a time
	if (h > 23 || min > 59) return null;
	return `${String(h).padStart(2, '0')}:${String(min).padStart(2, '0')}`;
}

/** "10,000", "10000", "UGX 10K", "Shs 125k", "125,000/=", "1.5M", "Free" → shillings. */
export function parseAmount(v: string): number | null {
	const s = v
		.trim()
		.toLowerCase()
		.replace(/^(?:ugx|ushs?|shs?)\.?\s*/, '')
		.replace(/\s*(?:\/=|\/-|ugx|ushs?|shs?\.?)$/, '')
		.replace(/[,\s]/g, '');
	if (s === 'free') return 0;
	const m = s.match(/^(\d+(?:\.\d+)?)([km]?)$/);
	if (!m) return null;
	const n = Math.round(Number(m[1]) * (m[2] === 'k' ? 1_000 : m[2] === 'm' ? 1_000_000 : 1));
	// A bare number under a thousand is never a price here ("seats 8", "4-10"): no night costs 8 shillings.
	if (!m[2] && n > 0 && n < 1_000) return null;
	return Number.isInteger(n) && n >= 0 ? n : null;
}

export interface ImportPrice {
	label: string;
	amount: number;
	timing: 'GATE' | 'ADVANCE' | null;
	perTable: boolean;
	seats: number | null; // a table's capacity, when the price says it ("table of 8")
}

// Words that make a label a child's or a young person's price: such a label may carry an age.
const YOUNG = /\b(?:kids?|child(?:ren)?|teens?|minors?|juniors?|students?)\b/i;
const YEARS = String.raw`(?:\s*(?:yrs?|years?)(?:\s*old)?)?`;
const AGE_RANGE = new RegExp(String.raw`\(?\s*(\d{1,2})\s*(?:[-–—]|to)\s*(\d{1,2})${YEARS}\s*\)?`, 'i');
const AGE_BOUND = new RegExp(String.raw`\(?\s*(under|below|over|above)\s*(\d{1,2})s?${YEARS}\s*\)?`, 'i');
// A table's size, said in the label: "table of 8", "table for 10", "8-seater table", "VIP table (8 pax)".
const SEATS = /\(?\s*(?:\b(?:of|for)\s+(\d{1,2})(?:\s*(?:people|persons|pax|guests))?|\b(\d{1,2})\s*-?\s*(?:seater|pax|people|persons|guests)\b|\bseats?\s*(\d{1,2})\b)\s*\)?/i;

/**
 * A label the way the register keeps it, or null when a number hides in it.
 * Only two numbers may stay: a child's age ("Kids (4-10yrs)" → "Kids 4–10",
 * "Children under 12") and a table's size ("table of 8" → "Table", 8 seats).
 * Anything else — "2 for", "5 people", "after 9" — makes the part unreadable.
 */
function labelOf(raw: string): { label: string; seats: number | null } | null {
	let label = raw.replace(/[:\-–]+$/, '').replace(/\s+/g, ' ').trim();
	let seats: number | null = null;
	if (/\btables?\b/i.test(label)) {
		const m = label.match(SEATS);
		if (m) {
			seats = Number(m[1] ?? m[2] ?? m[3]);
			label = label.replace(m[0], ' ');
		}
	} else if (YOUNG.test(label) || /^(?:under|below)\b/i.test(label)) {
		label = label.replace(AGE_RANGE, (_, a, b) => ` ${a}–${b} `).replace(AGE_BOUND, (_, w, n) => ` ${w.toLowerCase()} ${n} `);
		const ages = label.replace(/\b\d{1,2}–\d{1,2}\b/g, '').replace(/\b(?:under|below|over|above) \d{1,2}\b/gi, '');
		if (/\d/.test(ages)) return null;
		return { label: cap(label.replace(/\s+/g, ' ').trim()) || 'Entry', seats: null };
	}
	label = label.replace(/\s+/g, ' ').trim();
	if (/\d/.test(label)) return null;
	return { label: cap(label) || 'Entry', seats };
}
const cap = (s: string) => (s ? s[0].toUpperCase() + s.slice(1) : s);

const AMOUNT = String.raw`(?:(?:ugx|ushs?|shs?)\.?\s*)?\d[\d,.]*\s*[km]?(?:\s*(?:\/=|\/-|ugx|ushs?|shs?\.?))?`;
// "per person", "pp", "each": a per-person price says so in many ways, and means nothing more.
const PER_PERSON = /\b(?:per person|per head|a head|each|pp|p\/p)\b\.?/gi;

/** One part: "Adults 125K", "Shs 125k per person", "table of 8 300k", "free entry"; null when it doesn't read. */
function onePrice(raw: string): ImportPrice | null {
	const perTableSaid = /\bper table\b/i.test(raw);
	const text = raw.replace(/\bper table\b/i, '').replace(PER_PERSON, '').replace(/\s+/g, ' ').trim();
	if (/^free(?:\s+(?:entry|entrance))?$|^(?:entry|entrance)\s*(?::|-)?\s*free$/i.test(text)) return { label: 'Entry', amount: 0, timing: null, perTable: false, seats: null };
	const range = text.match(new RegExp(String.raw`^(.*?)\s*(${AMOUNT})\s*[-–—]\s*(${AMOUNT})$`, 'i'));
	if (range) {
		const low = parseAmount(range[2]);
		const high = parseAmount(range[3]);
		if (low == null || high == null || /\d/.test(range[1])) return null;
		return { label: 'From', amount: low, timing: null, perTable: false, seats: null };
	}
	const m = text.match(new RegExp(String.raw`^(.*?)\s*(${AMOUNT}|free)$`, 'i'));
	const amount = m ? parseAmount(m[2]) : null;
	const named = m ? labelOf(m[1]) : null;
	if (!m || amount == null || !named) return null;
	const timing = /\b(gate|door)\b/i.test(named.label) ? 'GATE' : /\b(advance|early)\b/i.test(named.label) ? 'ADVANCE' : null;
	const perTable = perTableSaid || /\btables?\b/i.test(named.label);
	return { label: named.label, amount, timing, perTable, seats: perTable ? named.seats : null };
}

/**
 * A night's tiers: "Regular 100K; VIP 200K; Table 2M per table". Parts are
 * split on ";", a new line, "·" or "|" — and on a comma that isn't inside a
 * number ("Entry 20k, table of 8 300k"), but only when every part of that
 * segment reads; otherwise the segment is one unreadable part, as before.
 * The label is everything before the amount ("Entry" when there's none).
 * "Gate" or "door" in a label marks a gate price, "advance" or "early" an
 * advance one; a label naming a table is per table, so it never sets the
 * "from" price. The amount may be written any way an act writes it: "125K",
 * "125,000", "UGX 125,000", "Shs 125k", "125K per person". "Free" and "free
 * entry" are free.
 *
 * A range ("UGX 300,000-5,000,000", "20K–600K") is never a tier: it is one row,
 * "From" its lower end. And no number may hide in a label (labelOf): only a
 * child's age or a table's size may — so a table size or an age range is
 * never read as a price.
 */
export function parsePrices(v: string): { prices: ImportPrice[]; bad: string[] } {
	const prices: ImportPrice[] = [];
	const bad: string[] = [];
	for (const segment of v.split(/[;\n·|]/).map((p) => p.trim()).filter(Boolean)) {
		const whole = onePrice(segment);
		const parts = segment.split(/,(?!\d{3}(?!\d))/).map((p) => p.trim()).filter(Boolean);
		const each = parts.length > 1 ? parts.map(onePrice) : [];
		if (each.length && each.every((p) => p)) prices.push(...(each as ImportPrice[]));
		else if (whole) prices.push(whole);
		else bad.push(segment);
	}
	return { prices, bad };
}

const money = (n: number) => (n === 0 ? 'Free' : n >= 1_000_000 ? `${+(n / 1_000_000).toFixed(3)}M` : n >= 1_000 ? `${+(n / 1_000).toFixed(3)}K` : String(n));

/** Tiers written back the register's way, so they read the same again: "Adults 125K; Kids 4–10 75K; Table of 8 300K". */
export function formatPrices(prices: ImportPrice[]): string {
	return prices
		.map((p) => {
			const table = p.perTable && !/\btables?\b/i.test(p.label) ? ' per table' : '';
			return `${p.label}${p.perTable && p.seats ? ` of ${p.seats}` : ''} ${money(p.amount)}${table}`;
		})
		.join('; ');
}

// ─── Rows ────────────────────────────────────────────────────────────────

export interface ImportRow {
	line: number; //            the row's line in the file, header = 1, as the sheet numbers it
	date: string | null;
	eventName: string;
	venue: string;
	startTime: string | null;
	endTime: string | null;
	register: Register | null;
	category: Category | null;
	source: Source | null;
	sourceLink: string | null;
	lineup: string[];
	prices: ImportPrice[];
	bookingPhone: string | null;
	priceNote: string | null; //  the price cell as advertised, verbatim
	callNote: string | null; //   NEEDS A CALL: why this night must be called before it's a fact
	// For a venue not in the register — ignored when it is.
	zone: string | null;
	venueType: VenueType | null;
	venueAddress: string | null;
	venuePhone: string | null;
	errors: string[]; //   any one stops the row
	warnings: string[]; // worth reading; the row still imports
}

export interface ParsedFile {
	rows: ImportRow[]; //   the Ready rows — every row, when the file has no Status column
	skipped: number; //     rows not marked Ready
	ignoredColumns: string[];
	problem: string | null; // the file itself can't be read
}

const READY = 'ready';

export function parseImport(csv: string, today: string): ParsedFile {
	const table = parseCsv(csv);
	if (!table.length) return { rows: [], skipped: 0, ignoredColumns: [], problem: 'The file is empty.' };
	const header = table[0].map(key);
	const col = {} as Record<Field, number>;
	for (const f of Object.keys(COLUMNS) as Field[]) col[f] = header.findIndex((h) => (COLUMNS[f] as readonly string[]).includes(h));
	const missing = (['date', 'eventName', 'venue'] as Field[]).filter((f) => col[f] < 0);
	if (missing.length)
		return {
			rows: [],
			skipped: 0,
			ignoredColumns: [],
			problem: `This doesn’t look like the Upcoming Events sheet: no ${missing.map((f) => COLUMNS[f][0]).join(', ')} column. Copy a month tab (header row included), or download it as CSV.`
		};
	const ignoredColumns = table[0].filter((_, i) => DERIVED.includes(header[i]) || BOOKKEEPING.includes(header[i]));
	// With a Status column, only Ready rows; without one, the sweep pasted only what it means to import.
	const byStatus = col.status >= 0;

	const rows: ImportRow[] = [];
	let skipped = 0;
	table.slice(1).forEach((cells, i) => {
		const get = (f: Field) => (col[f] >= 0 ? (cells[col[f]] ?? '').trim() : '');
		if (byStatus && key(get('status')) !== READY) {
			skipped++;
			return;
		}
		const errors: string[] = [];
		const warnings: string[] = [];

		const rawDate = get('date');
		const date = parseDate(rawDate);
		if (!rawDate) errors.push('No date.');
		else if (!date) errors.push(`“${rawDate}” isn’t a date with a year. Set the sheet’s date column to show the year, or use 2026-11-28.`);
		else if (date < today) warnings.push('This date has passed.');

		const eventName = get('eventName');
		if (!eventName) errors.push('No event name.');
		const venue = get('venue');
		if (!venue) errors.push('No venue.');
		else if (/^(tba|tbc|tbd|to be (announced|confirmed))$/i.test(venue.replace(/[^a-z ]/gi, '').trim()))
			errors.push(`Venue not announced yet (“${venue}”) — import it once the venue is named.`);

		// An unreadable start is a gap, not a refusal: the night comes in as a lead, with no time.
		const rawStart = get('start');
		const startTime = rawStart ? parseTime(rawStart) : null;
		if (rawStart && !startTime) warnings.push(`Start “${rawStart}” isn’t a time: it imports with none, as a lead, until a call sets one.`);
		else if (!rawStart) warnings.push('No start time: it imports as a lead and can’t go in the round-up until it has one.');
		const rawEnd = get('end');
		const endTime = rawEnd ? parseTime(rawEnd) : null;
		if (rawEnd && !endTime) errors.push(`End “${rawEnd}” isn’t a time — 24-hour, like 02:00.`);

		const pick = <T>(f: Field, map: Record<string, T>, label: string, required: boolean) => {
			const v = get(f);
			if (!v) {
				if (required) errors.push(`No ${label}.`);
				return null;
			}
			const found = map[key(v)] ?? map[key(v).replace(/ /g, '')];
			if (found == null) errors.push(`Unknown ${label}: “${v}”.`);
			return found ?? null;
		};
		// Blank register and category are set by hand later; an unknown word is still an error.
		// A blank register does NOT make the row a lead — status is source, start time and NEEDS
		// A CALL only. The publishable gate needs a register, so it can't reach a round-up without one.
		const register = pick('register', REGISTERS, 'register', false);
		if (!get('register')) warnings.push('Register not set — set it by hand before Friday’s selection; it can’t go in a round-up until it has one.');
		const category = pick('category', CATEGORIES, 'category', false) ?? (get('category') ? null : 'OTHER');
		if (!get('category')) warnings.push('No category: it imports as Other, to be sorted on the Unclassified list.');
		const rawSource = get('source');
		let source: Source | null = null;
		if (!rawSource) errors.push('No source.');
		else if (key(rawSource) === 'attended') errors.push('“Attended” can’t come from a sheet: log the visit on its night instead.');
		else {
			const s = parseSource(rawSource);
			if (s.error) errors.push(s.error);
			source = s.source;
		}
		if (source === 'AUDIENCE') warnings.push('A reader’s suggestion carries no claim: it imports as a lead that needs a call.');

		// The price cell is kept verbatim in priceNote, read or not. If any part can't be read,
		// no price rows are saved — a partial list would publish the wrong "from" price.
		const rawPrice = get('prices');
		const parsed = parsePrices(rawPrice);
		const prices = parsed.bad.length ? [] : parsed.prices;
		if (parsed.bad.length)
			warnings.push(`Price “${parsed.bad.join('; ')}” isn’t a label and an amount (“VIP 200K”): no price saved, the text is kept as advertised.`);
		// The sheet's older two columns, read when there's no Prices column.
		if (col.prices < 0) {
			const gate = get('priceGate');
			const adv = get('priceAdvance');
			for (const [v, label, timing] of [[gate, 'Entry', 'GATE'], [adv, 'Advance', 'ADVANCE']] as const) {
				if (!v) continue;
				const amount = parseAmount(v);
				if (amount == null) errors.push(`${label} price “${v}” isn’t an amount.`);
				else prices.push({ label, amount, timing, perTable: false, seats: null });
			}
		}
		if (!prices.length) warnings.push('No price: the night reads NOT ASKED YET until one is added.');

		const rawType = key(get('venueType'));
		const venueType: VenueType | null = rawType === 'nightlife' ? 'NIGHTLIFE' : rawType === 'event host' ? 'EVENT_HOST' : null;
		if (rawType && !venueType) errors.push(`Unknown venue type: “${get('venueType')}”.`);

		rows.push({
			line: i + 2,
			date,
			eventName,
			venue,
			startTime,
			endTime,
			register,
			category,
			source,
			sourceLink: get('sourceLink') || null,
			lineup: get('lineup').split(/[,;\n]/).map((s) => s.trim()).filter(Boolean),
			prices,
			bookingPhone: get('bookingPhone') || null,
			priceNote: rawPrice || null,
			callNote: get('needsCall') || null,
			zone: get('zone') || null,
			venueType,
			venueAddress: get('venueAddress') || null,
			venuePhone: get('venuePhone') || null,
			errors,
			warnings
		});
	});

	// The same night twice in one file: the first wins, the rest are refused.
	const seen = new Map<string, number>();
	for (const r of rows) {
		if (!r.date || !r.venue || !r.eventName) continue;
		const k = `${venueKey(r.venue)}|${r.date}|${venueKey(r.eventName)}`;
		const first = seen.get(k);
		if (first) r.errors.push(`The same night as line ${first}.`);
		else seen.set(k, r.line);
	}
	return { rows, skipped, ignoredColumns, problem: null };
}

// ─── Venues ──────────────────────────────────────────────────────────────

/** /add's name key, with "&" read as "and": flyers spell it both ways. */
export const venueKey = (name: string) => nameKey(name.replace(/&/g, ' and '));

// Words that don't tell two venues apart, in a name as a flyer writes it.
const FILLER = new Set(['the', 'hotel', 'club', 'lounge', 'and']);
const UNITS = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve', 'thirteen', 'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen'];
const TENS = ['', '', 'twenty', 'thirty', 'forty', 'fifty', 'sixty', 'seventy', 'eighty', 'ninety'];

/**
 * A name's telling words: lowercased, punctuation and "&" gone, the filler
 * words dropped, and number words written as digits — a run of them read the
 * way a name says it ("fourteen twenty" → 1420, "twenty one" → 21), so
 * "Fourteen Twenty" and "1420" are the same word.
 */
export function nameWords(name: string): string[] {
	const words = name.toLowerCase().replace(/&/g, ' ').replace(/[^a-z0-9]+/g, ' ').trim().split(' ').filter(Boolean);
	const out: string[] = [];
	let run: string[] = []; // the digits of a run of number words, segment by segment
	const flush = () => (run.length && out.push(run.join('')), (run = []));
	for (let i = 0; i < words.length; i++) {
		const w = words[i];
		const u = UNITS.indexOf(w);
		const t = TENS.indexOf(w);
		if (t >= 2) {
			const next = UNITS.indexOf(words[i + 1] ?? '');
			// "twenty one" is 21; "twenty" alone is 20
			if (next >= 1 && next <= 9) run.push(String(t * 10 + next)), i++;
			else run.push(String(t * 10));
		} else if (u >= 0) run.push(String(u));
		else {
			flush();
			if (!FILLER.has(w)) out.push(w);
		}
	}
	flush();
	return out;
}

/**
 * Venues in the register that might be this one — offered as a question,
 * never matched by themselves. Wider than /add's warning on purpose: research
 * copies names from flyers and listings. Near when:
 *  - one name starts with the other ("Kickoff Sports Bar & Grill"), or
 *  - every telling word of the register's name is in the sheet's, read up to
 *    its first comma ("Protea Hotel Kampala Skyz, Naguru" holds "Protea Skyz
 *    Hotel"; "Club Guvnor" holds "Guvnor"; "Fourteen Twenty" holds "1420").
 */
export function nearVenues<V extends { name: string }>(name: string, venues: V[]): V[] {
	const k = venueKey(name);
	const near = new Set(similarVenues(name, venues));
	const sheet = new Set(nameWords(name.split(',')[0]));
	for (const v of venues) {
		const vk = venueKey(v.name);
		if (k.length >= 4 && vk.length >= 4 && (k.startsWith(vk) || vk.startsWith(k))) near.add(v);
		const theirs = nameWords(v.name);
		if (theirs.length && theirs.every((w) => sheet.has(w))) near.add(v);
	}
	return [...near];
}

/** The register's venue with exactly this name, ignoring case, punctuation and a leading "the". */
export const sameVenue = <V extends { name: string }>(name: string, venues: V[]) => venues.find((v) => venueKey(v.name) === venueKey(name));
