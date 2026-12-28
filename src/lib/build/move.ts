// Moving a one-off to another date: the pure parts (the question asked, the
// new id). The write is lib/server/move.ts.

const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** A real calendar date, "2026-12-23" — not "2026-02-30". */
export function isDate(s: string): boolean {
	if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
	const d = new Date(`${s}T00:00:00Z`);
	return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}

/** "2026-12-21" → "Mon 21 Dec". */
export function dayLabel(date: string): string {
	const d = new Date(`${date}T00:00:00Z`);
	return `${DAYS[d.getUTCDay()]} ${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]}`;
}

/** The question asked before a move is saved. */
export const moveQuestion = (night: string, from: string, to: string) => `Move ${night} from ${dayLabel(from)} to ${dayLabel(to)}?`;

/** The id a moved night takes: its date swapped, when its id ends with it (the-silo-daycation-2026-10-25); null keeps the id. */
export function movedId(id: string, from: string, to: string): string | null {
	return id.endsWith(`-${from}`) ? `${id.slice(0, -from.length)}${to}` : null;
}
