// Paid clients, dated. A venue, an act or an organiser pays for a period —
// usually a calendar month — so a night is paid on some dates and not others.
// A night is PAID on a date when that date falls inside an engagement for its
// venue, for any act billed that date (the row's lineup, already resolved for
// the date by actsOn.ts: whose turn it is, a one-week guest), or for its
// organiser.
//
// Information only, and internal: the build pages rank by match quality alone
// (Build Queue rule) — nothing here may order, filter, gate or publish.
// No database — tested from fixtures.

export type PaidBy = 'venue' | 'act' | 'organiser';
const ORDER: PaidBy[] = ['venue', 'act', 'organiser'];

export interface Engagement {
	id: string;
	venueId: string | null;
	actId: string | null;
	organiserId: string | null; // exactly one of the three
	product: string; //            "Line 1 campaign", "Band Night Promo — Pro"
	startDate: string; //          YYYY-MM-DD, inclusive
	endDate: string; //            YYYY-MM-DD, inclusive — always set: no open-ended engagements
}

export const covers = (e: Pick<Engagement, 'startDate' | 'endDate'>, date: string) => e.startDate <= date && date <= e.endDate;

/**
 * Who is paying on this row's date, in the order venue, act, organiser. `actOf`
 * resolves a billed name (by name or alias) to an act id, or null.
 */
export function paidOn(
	row: { date: string; venue: { id: string }; lineup: string[]; organiserId?: string | null },
	engagements: Engagement[],
	actOf: (billed: string) => string | null
): PaidBy[] {
	const live = engagements.filter((e) => covers(e, row.date));
	if (!live.length) return [];
	const acts = new Set(row.lineup.map(actOf).filter((id): id is string => !!id));
	const by = new Set<PaidBy>();
	for (const e of live) {
		if (e.venueId && e.venueId === row.venue.id) by.add('venue');
		if (e.actId && acts.has(e.actId)) by.add('act');
		if (e.organiserId && row.organiserId && e.organiserId === row.organiserId) by.add('organiser');
	}
	return ORDER.filter((k) => by.has(k));
}

/** The row's label: "PAID · venue", "PAID · act", "PAID · venue + organiser" — null when nobody pays on that date. */
export const paidLabel = (by: PaidBy[] | undefined) => (by?.length ? `PAID · ${ORDER.filter((k) => by.includes(k)).join(' + ')}` : null);

/** The last day of a date's month: an engagement's default end (packages are monthly). */
export function endOfMonth(date: string): string {
	const [y, m] = date.split('-').map(Number);
	return new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
}

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const real = (d: string) => DAY.test(d) && new Date(`${d}T00:00:00Z`).toISOString().slice(0, 10) === d;

/** An engagement as the form gives it: the product, the start, the end (blank → the start month's last day). */
export function engagementFrom(o: { product: string | null; startDate: string | null; endDate: string | null }): { product: string; startDate: string; endDate: string } | { error: string } {
	const product = o.product?.trim() ?? '';
	if (!product) return { error: 'What they’re paying for — a product or tier.' };
	if (product.length > 200) return { error: 'The product, in under 200 characters.' };
	const startDate = o.startDate?.trim() ?? '';
	if (!real(startDate)) return { error: 'A start date.' };
	const endDate = o.endDate?.trim() || endOfMonth(startDate);
	if (!real(endDate)) return { error: 'An end date.' };
	if (endDate < startDate) return { error: 'It ends before it starts.' };
	return { product, startDate, endDate };
}

/** "Line 1 campaign · 1 Dec – 31 Dec 2026", and whether it's on, ended or to come, as of today. */
export function engagementState(e: Pick<Engagement, 'startDate' | 'endDate'>, today: string): 'active' | 'ended' | 'upcoming' {
	return today < e.startDate ? 'upcoming' : today > e.endDate ? 'ended' : 'active';
}
