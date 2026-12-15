// The nav's search: what matches, and what each night's dates read as.
//
// Matching is folded — case and accents ignored — and every word of the query
// must appear somewhere in the night's name or its venue's ("ray brunch",
// "A&S brunch"). Dates come from buildWeek over the one night and its own
// dated rows, so a turn, a swap, a cancelled week and the confirmation window
// read exactly as the Sunday Build reads them.
//
// Pure, dates as YYYY-MM-DD.

import { addDays, buildWeek, daysBetween, shortDate, type OccurrenceIn, type ResidencyIn, type Row } from './week.js';
import { DAYS, isoDay, mondayOf, nextOn } from './add.js';
import { runsOn } from './actsOn.js';
import { placeOn } from './recurrence.js';

/** Dated rows older than this many days only show under "show all". */
export const BACK_DAYS = 28;
/** Results per group before "show all". */
export const LIMIT = 8;

/** Lower case, accents off, spaces squeezed: "Café  Javas" → "cafe javas". */
export const fold = (s: string) =>
	s
		.normalize('NFD')
		.replace(/\p{M}/gu, '')
		.toLowerCase()
		.replace(/\s+/g, ' ')
		.trim();

/**
 * How well a query matches, lower is better, null for no match:
 * 0 the name starts with it · 1 the name contains it · 2 every word is in the name
 * · 3 every word is in the name or the rest (the venue's name, an alias).
 */
export function matchRank(query: string, name: string, rest: string[] = []): number | null {
	const q = fold(query);
	if (!q) return null;
	const n = fold(name);
	if (n.startsWith(q)) return 0;
	if (n.includes(q)) return 1;
	const words = q.split(' ');
	if (words.every((w) => n.includes(w))) return 2;
	const all = [n, ...rest.map(fold)].join(' ');
	return words.every((w) => all.includes(w)) ? 3 : null;
}

/** The best rank over a name and its aliases. */
export const bestRank = (query: string, names: string[]) =>
	names.reduce<number | null>((best, n) => {
		const r = matchRank(query, n);
		return r != null && (best == null || r < best) ? r : best;
	}, null);

/** Within the window: from BACK_DAYS ago on. */
export const inWindow = (date: string, today: string) => date >= addDays(today, -BACK_DAYS);

/** "Every Sunday", "Every other Friday", "Last Saturday", "First Friday". */
export function patternShort(rule: { recurrence: string; dayOfWeek: number; monthlyOrdinal?: string | null }): string {
	const day = DAYS[rule.dayOfWeek];
	if (rule.recurrence === 'WEEKLY') return `Every ${day}`;
	if (rule.recurrence === 'FORTNIGHTLY') return `Every other ${day}`;
	if (rule.recurrence === 'MONTHLY' && rule.monthlyOrdinal) return `${rule.monthlyOrdinal[0]}${rule.monthlyOrdinal.slice(1).toLowerCase()} ${day}`;
	if (rule.recurrence === 'MONTHLY') return `Monthly, ${day}s`;
	return `${rule.recurrence[0]}${rule.recurrence.slice(1).toLowerCase()}, ${day}s`;
}

/** "Sun 20 Dec". */
export const dayLabel = (date: string) => `${DAYS[isoDay(date)].slice(0, 3)} ${shortDate(date)}`;

/** "today", "tomorrow", "in 5 days", "yesterday", "2 days ago". */
export function relDay(date: string, today: string): string {
	const n = daysBetween(today, date);
	if (n === 0) return 'today';
	if (n === 1) return 'tomorrow';
	if (n === -1) return 'yesterday';
	return n > 1 ? `in ${n} days` : `${-n} days ago`;
}

export type DateState = 'confirmed' | 'lead' | 'changed' | 'held' | 'off';

/** A Build row's state as the search says it; no row on a date the night runs means it's off that week. */
export const dateState = (row: Row | undefined): DateState =>
	!row ? 'off' : row.state === 'publishable' || row.state === 'needs-time' ? 'confirmed' : row.state;

export interface NightDate {
	date: string;
	week: string; //      its Monday, for /build?week=
	state: DateState;
	acts: string[]; //    who's on, as the Build bills it (actsOn)
	key: string | null; // the Build row's key, for &highlight= — none when it's off
}

/**
 * A Build row's date-specific highlight: a standing night's date as
 * "night|date" whatever row the Build makes of it (its rule, or an override's
 * own row), a one-off by its id. /build matches either form (`highlights`).
 */
export const dateKey = (row: Pick<Row, 'key' | 'residencyId' | 'date'>) => (row.residencyId ? `${row.residencyId}|${row.date}` : row.key);
export const highlights = (row: Pick<Row, 'key' | 'residencyId' | 'date'>, highlight: string | null) =>
	!!highlight && (row.key === highlight || dateKey(row) === highlight);

/** Why a standing night has no dates to show, or null. */
export function heldReason(r: Pick<ResidencyIn, 'recurrence' | 'anchorDate' | 'monthlyOrdinal'>): string | null {
	const p = placeOn(r, '2000-01-03');
	return 'held' in p ? p.held : null;
}

/**
 * A standing night's next `n` dates from `from` (inclusive), each as the Build
 * reads it: `own` is the night's dated rows (overrides, swaps, cancellations).
 */
export function standingDates(r: ResidencyIn, own: OccurrenceIn[], from: string, n = 3): NightDate[] {
	const out: NightDate[] = [];
	const mine = own.filter((o) => o.residencyId === r.id);
	for (let d = nextOn(from, r.dayOfWeek), i = 0; out.length < n && i < 60; d = addDays(d, 7), i++) {
		if (!runsOn(r, d)) continue;
		const week = mondayOf(d);
		const row = buildWeek(week, [r], mine).find((x) => x.residencyId === r.id && x.date === d);
		out.push({ date: d, week, state: dateState(row), acts: row?.lineup ?? [], key: row ? dateKey(row) : null });
	}
	return out;
}

/** A dated row (one-off or override) as the Build reads it; `rule` is its standing night if that's still active. */
export function datedNight(o: OccurrenceIn, rule: ResidencyIn | null): NightDate {
	const week = mondayOf(o.date);
	if (o.status === 'CANCELLED') return { date: o.date, week, state: 'off', acts: o.lineup, key: null };
	const row = buildWeek(week, rule ? [rule] : [], [o]).find((x) => x.key === o.id);
	return { date: o.date, week, state: dateState(row), acts: row?.lineup ?? o.lineup, key: row ? dateKey(row) : null };
}

/** Does a lineup bill any of these names (folded)? */
export const bills = (lineup: string[], names: Set<string>) => lineup.some((n) => names.has(fold(n)));

/** The Build link for a date: its week, scrolled to its row when it has one. */
export const buildHref = (d: Pick<NightDate, 'week' | 'key'>) =>
	`/build?week=${d.week}${d.key ? `&highlight=${encodeURIComponent(d.key)}` : ''}`;

/** Where the results panel sits, in px from the search box's left edge. It starts
 *  at the box's left (0) and moves left only as far as needed to end `margin` px
 *  inside the viewport's right edge — never so far that it starts closer than
 *  `margin` to the left edge. On a narrow screen the panel is viewport − 2·margin
 *  wide, so this lands it exactly full-width. */
export function panelShift(boxLeft: number, panelWidth: number, viewport: number, margin = 16): number {
	let left = boxLeft;
	if (left + panelWidth > viewport - margin) left = viewport - margin - panelWidth;
	if (left < margin) left = margin;
	return Math.round(left - boxLeft);
}
