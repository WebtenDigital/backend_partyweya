// Taking one date off: the words every screen uses for it (/add, a date's
// page, a standing night's page). The write is settle.ts' cancelDate; this is
// only what's asked and said. Internal — none of it is ever public.
//
// Pure, dates as YYYY-MM-DD.

import { daysBetween, kampalaToday, shortDate } from './week.js';
import { isoDay } from './add.js';

export type OffSaidBy = 'VENUE' | 'ACT' | 'FLYER' | 'US';
/** One Off as a night's page shows it. */
export type OffView = { id: string; date: string; reason: string; saidBy: string; offAt: string; offBy: string; undoneAt: string | null; undoneBy: string | null; undoable: boolean };
/** Who said it's off, as asked — it decides the source the Off records (the venue's word is OWNER, as /calls). */
export const OFF_SAID_BY: { key: OffSaidBy; label: string }[] = [
	{ key: 'VENUE', label: 'the venue' },
	{ key: 'ACT', label: 'the act' },
	{ key: 'FLYER', label: 'a flyer' },
	{ key: 'US', label: 'us' }
];
const SAID: Record<OffSaidBy, string> = { VENUE: 'the venue', ACT: 'the act', FLYER: 'a flyer', US: 'us' };
export const saidByLabel = (k: string) => SAID[k as OffSaidBy] ?? k.toLowerCase();

/** The source an Off is heard from, by who said it — as /calls records a venue's word (OWNER). Us: no new source. */
export const OFF_SOURCE_OF: Record<OffSaidBy, 'OWNER' | 'ACT' | 'FLYER' | null> = { VENUE: 'OWNER', ACT: 'ACT', FLYER: 'FLYER', US: null };

export const OFF_REASON_MAX = 200;

/** A reason and who said it, from a form — or what's missing. */
export function offWord(reason: string | null | undefined, saidBy: string | null | undefined): { reason: string; saidBy: OffSaidBy } | { error: string } {
	const r = (reason ?? '').trim().replace(/\s+/g, ' ');
	if (!r) return { error: 'Say why it’s off — a short reason.' };
	if (r.length > OFF_REASON_MAX) return { error: `Keep the reason short — ${OFF_REASON_MAX} characters at most.` };
	if (!saidBy || !(saidBy in SAID)) return { error: 'Who said it’s off — the venue, the act, a flyer, or us?' };
	return { reason: r, saidBy: saidBy as OffSaidBy };
}

const WEEKDAY = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
/** "Sun 27 Dec" */
export const offDay = (date: string) => `${WEEKDAY[isoDay(date) - 1]} ${shortDate(date)}`;

/** The one-line confirm, with a warning on a date that has passed. */
export function offConfirm(night: string, date: string, today: string) {
	const passed = daysBetween(today, date) < 0 ? ' This date has passed — it will be marked off to correct the record.' : '';
	return `Take ${night} off on ${offDay(date)}? It drops from the build and the public listing for that date.${passed}`;
}

/** When an Off was taken, as a Kampala date: "24 Dec". */
export const saidOn = (iso: string) => shortDate(kampalaToday(new Date(iso)));

/** "Off on Sun 27 Dec — closed for a private event (the venue, 24 Dec)" */
export function offBanner(o: { date: string; reason: string; saidBy: string; offAt: string }) {
	return `Off on ${offDay(o.date)} — ${o.reason} (${saidByLabel(o.saidBy)}, ${saidOn(o.offAt)})`;
}
