// What a night costs, as published. A night's prices are rows (the Price
// table): the venue's own label, an amount, maybe a timing, maybe an on-sale
// deadline, maybe per table. The published figure is DERIVED here, as of a
// date, and stored nowhere — every reader (the week, /build, the round-up,
// the call queue) calls this, so no two screens can disagree about it.
//
// Pure, and outside lib/server on purpose: the week module that calls it is
// loaded in the browser too. lib/server/price.ts re-exports it beside the
// parsing and saving.

/** UGX, the way the register writes it: Free, 900, 20K, 1.5M. */
export function shillings(n: number | null) {
	if (n == null) return '—';
	if (n === 0) return 'Free';
	if (n >= 1_000_000) return `${+(n / 1_000_000).toFixed(1)}M`;
	if (n >= 1_000) return `${+(n / 1_000).toFixed(1)}K`;
	return String(n);
}

export interface PriceRow {
	label: string; //                  the venue's word: "Entry", "VIP", "BD Squad"
	amount: number; //                 UGX; 0 = free
	timing: 'GATE' | 'ADVANCE' | null;
	availableUntil: string | null; //  YYYY-MM-DD, the last day on sale
	perTable: boolean; //              per table, not per person
	seats: number | null; //           a table's capacity
	sortOrder?: number;
}

/** Still on sale on `asOf`: an early bird past its deadline is a price nobody can buy. */
const onSale = (p: PriceRow, asOf: string) => p.availableUntil == null || p.availableUntil >= asOf;

/**
 * A child's or student's price ("Kids 4–10", "Children under 12", "Students"):
 * a real tier, kept and shown, but not what a night costs an adult — so it
 * never sets the published figure while an adult's (general) price is on sale.
 * The one place a label is read: a venue's own word for who the price is for.
 */
export const concession = (p: Pick<PriceRow, 'label'>) => /\b(?:kids?|child(?:ren)?|teens?|minors?|juniors?|students?)\b|^(?:under|below)\b/i.test(p.label);

/** The per-person rows on sale that set the figure: the adults' (general) ones, or — when there are none — the rest. */
function headline(rows: PriceRow[], asOf: string) {
	const each = rows.filter((p) => !p.perTable && onSale(p, asOf));
	const adult = each.filter((p) => !concession(p));
	return adult.length ? adult : each;
}

/**
 * The floor: the cheapest per-person price on sale on `asOf`, or null when
 * there is none. Per-table rows never count — "table 500K" is a different
 * unit, and as a door price it would be a lie. Nor does a child's price while
 * an adult's is on sale ("Adults 125K; Kids 4–10 75K" is 125K). `asOf` is
 * required: a Sunday Build for next Saturday asks about next Saturday, not
 * about today.
 */
export function floor(rows: PriceRow[], asOf: string): number | null {
	const amounts = headline(rows, asOf).map((p) => p.amount);
	return amounts.length ? Math.min(...amounts) : null;
}

export interface PriceLabel {
	asked: boolean; //         any price on file at all — none reads NOT ASKED YET, never free
	entry: string | null; //   "Free", "20K", "from 20K"; null when no per-person price is on sale
	tables: string[]; //       per-table rows, listed apart: "VIP table 500K · seats 8"
}

/** The published figure for a night on `asOf`, and its tables, separately. */
export function priceLabel(rows: PriceRow[], asOf: string): PriceLabel {
	const low = floor(rows, asOf);
	const tiers = new Set(headline(rows, asOf).map((p) => p.amount));
	return {
		asked: rows.length > 0,
		// Free entry is free, whatever a VIP pays; otherwise several prices are "from" the lowest.
		entry: low == null ? null : low === 0 || tiers.size === 1 ? shillings(low) : `from ${shillings(low)}`,
		tables: rows
			.filter((p) => p.perTable && onSale(p, asOf))
			.sort((a, b) => a.amount - b.amount)
			.map((p) => `${p.label} ${shillings(p.amount)}${p.seats ? ` · seats ${p.seats}` : ' per table'}`)
	};
}

/**
 * The row a visit's "what did you pay at the gate" checks and corrects: the
 * first adult per-person gate price, else the first adult per-person price,
 * else the first per-person price at all.
 */
export const entryRow = <T extends Pick<PriceRow, 'perTable' | 'timing' | 'label'>>(rows: T[]): T | undefined =>
	rows.find((p) => !p.perTable && !concession(p) && p.timing === 'GATE') ?? rows.find((p) => !p.perTable && !concession(p)) ?? rows.find((p) => !p.perTable);

/**
 * The same price, however it's labelled: the same amounts, per person or per
 * table, tier for tier ("Entry 20K" and "Gate 20,000" are; "Adults 125K;
 * Kids 75K" and "Entry 125K" aren't). An act's price is checked this way
 * against the one on file (week review).
 */
export function samePrices(a: Pick<PriceRow, 'amount' | 'perTable'>[], b: Pick<PriceRow, 'amount' | 'perTable'>[]) {
	const key = (rows: typeof a) => rows.map((p) => `${p.amount}|${p.perTable}`).sort().join(',');
	return key(a) === key(b);
}
