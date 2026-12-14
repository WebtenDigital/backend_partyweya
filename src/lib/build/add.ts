// "Add to the register": the answers that decide which table a row lands in,
// and what its provenance lets PartyWeya claim. Shared by the form's live
// preview and the server action so the two can't disagree.

import { addDays, shortDate } from './week.js';
import { ORDINALS, placeOn, type Ordinal } from './recurrence.js';

export type Repeat = 'weekly' | 'fortnightly' | 'monthly' | 'once' | 'override' | 'cancelled';

/** The answers that write a standing night (a Residency) rather than a dated row. */
export const STANDING_REPEATS: Repeat[] = ['weekly', 'fortnightly', 'monthly'];

export const REPEATS: { key: Repeat; label: (day: string, ordinal?: string) => string; writes: string }[] = [
	{ key: 'weekly', label: (d) => `It’s every ${d}`, writes: 'RESIDENCY' },
	{ key: 'fortnightly', label: (d) => `Every other ${d}`, writes: 'RESIDENCY · FORTNIGHTLY' },
	{ key: 'monthly', label: (d, o) => `The ${(o || 'last').toLowerCase()} ${d} of the month`, writes: 'RESIDENCY · MONTHLY' },
	{ key: 'once', label: () => 'Just this once', writes: 'OCCURRENCE' },
	{ key: 'override', label: (d) => `Instead of the usual ${d}`, writes: 'OCCURRENCE · OVERRIDE' },
	{ key: 'cancelled', label: () => 'It’s off this week', writes: 'OCCURRENCE · CANCELLED' }
];

export type Provenance = 'venue' | 'promoter' | 'act' | 'ticketing' | 'listing' | 'suggested' | 'attended';

/** What each answer to "where did this come from?" writes. No default, on purpose. */
export const PROVENANCE: {
	key: Provenance;
	label: string;
	effect: string;
	confirms: boolean; // confirmed (publishable once timed) vs stays a LEAD
	sources: { key: string; label: string }[]; // the Source enum values this can mean
}[] = [
	{ key: 'venue', label: 'The venue told me', effect: 'FACTUAL · confirmed', confirms: true,
		sources: [{ key: 'OWNER', label: 'the owner' }, { key: 'MANAGER', label: 'a manager' }] },
	{ key: 'promoter', label: 'A promoter or agent told me', effect: 'FACTUAL · confirmed', confirms: true,
		sources: [{ key: 'PROMOTER', label: 'the promoter' }, { key: 'AGENT', label: 'an agent' }] },
	// The performer, about their own booking: a principal, so confirmed — though they
	// rarely know the door time, so it often lands as "blocks this week" for a venue call.
	{ key: 'act', label: 'The act told me', effect: 'FACTUAL · confirmed · time often unknown', confirms: true,
		sources: [{ key: 'ACT', label: 'the act themselves' }] },
	// A ticket platform selling the night is the organiser's own commitment, with
	// money behind it: confirmed. The claim is still FACTUAL (or TRANSFERRED), via claimFor.
	{ key: 'ticketing', label: 'A ticket platform is selling it', effect: 'FACTUAL · confirmed', confirms: true,
		sources: [{ key: 'TICKETING', label: 'a ticketing listing' }] },
	{ key: 'listing', label: 'I saw a listing or a flyer', effect: 'FACTUAL · stays a LEAD', confirms: false,
		sources: [{ key: 'SOCIAL_MEDIA', label: 'their social post' }, { key: 'FLYER', label: 'a flyer or poster' }, { key: 'PRESS', label: 'the press' }] },
	{ key: 'suggested', label: 'Someone suggested it', effect: 'no claim · needs a call', confirms: false,
		sources: [{ key: 'AUDIENCE', label: 'a reader' }] },
	{ key: 'attended', label: 'I was there', effect: 'VETTED · confirmed · logs attendance', confirms: true,
		sources: [{ key: 'ATTENDED', label: 'attendance' }] }
];

export const DAYS = ['', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];

/** ISO weekday, 1 = Monday … 7 = Sunday. */
export const isoDay = (date: string) => ((new Date(`${date}T00:00:00Z`).getUTCDay() + 6) % 7) + 1;

/** The Monday of the week a date sits in. */
export const mondayOf = (date: string) => addDays(date, 1 - isoDay(date));

/** The next date (from today, inclusive) that falls on an ISO weekday. */
export const nextOn = (today: string, day: number) => addDays(today, (day - isoDay(today) + 7) % 7);

// ─── A standing night's rule, from "does it repeat?" ────────────────────
// Shared by /add and the week review's "Add a night", so a fortnightly night
// gets its start date and a monthly one its week of the month the same way.

export type StandingRule = { recurrence: 'WEEKLY' | 'FORTNIGHTLY' | 'MONTHLY'; dayOfWeek: number; anchorDate: string | null; monthlyOrdinal: Ordinal | null };
const RECURRENCE_OF = { weekly: 'WEEKLY', fortnightly: 'FORTNIGHTLY', monthly: 'MONTHLY' } as const;
const ISO = /^\d{4}-\d{2}-\d{2}$/;

/**
 * The rule a weekly, fortnightly or monthly answer writes — or why it can't be
 * placed, which isn't saved: every other week from WHEN (a date it runs or
 * ran: its week's parity sets the weeks), which one of the month. A
 * fortnightly night's weekday is its start date's when no day is given.
 */
export function standingRule(
	repeat: 'weekly' | 'fortnightly' | 'monthly',
	o: { day: number | null; anchorDate?: string | null; monthlyOrdinal?: string | null }
): StandingRule | { error: string } {
	const anchor = repeat === 'fortnightly' ? (o.anchorDate ?? null) : null;
	if (repeat === 'fortnightly' && !(anchor && ISO.test(anchor))) return { error: 'Every other week from when? Give a date it runs (or ran).' };
	const day = o.day ?? (anchor ? isoDay(anchor) : null);
	if (!(day && day >= 1 && day <= 7)) return { error: 'Which night of the week?' };
	if (anchor && isoDay(anchor) !== day) return { error: `That date is a ${DAYS[isoDay(anchor)]} — give a ${DAYS[day]} it runs (or ran).` };
	const ordinal = repeat === 'monthly' ? (ORDINALS as readonly string[]).find((x) => x === o.monthlyOrdinal) ?? null : null;
	if (repeat === 'monthly' && !ordinal) return { error: 'Which one of the month — first, second, third, fourth or last?' };
	return { recurrence: RECURRENCE_OF[repeat], dayOfWeek: day, anchorDate: anchor, monthlyOrdinal: ordinal as Ordinal | null };
}

/** The first date on or after `from` the rule actually runs — a fortnightly night's off week isn't it. */
export function firstRun(rule: StandingRule, from: string): string {
	let date = nextOn(from, rule.dayOfWeek);
	for (let i = 0; i < 6; i++) {
		const p = placeOn(rule, date);
		if (!('on' in p) || p.on) return date;
		date = addDays(date, 7);
	}
	return date;
}

/** "every Friday", "every other Friday", "the last Friday of the month", "Sat 19 Dec only". */
export function patternLine(rule: StandingRule | null, date?: string | null): string {
	if (!rule) return `${DAYS[isoDay(date!)].slice(0, 3)} ${shortDate(date!)} only`;
	const d = DAYS[rule.dayOfWeek];
	if (rule.recurrence === 'FORTNIGHTLY') return `every other ${d}`;
	if (rule.recurrence === 'MONTHLY') return `the ${rule.monthlyOrdinal!.toLowerCase()} ${d} of the month`;
	return `every ${d}`;
}
