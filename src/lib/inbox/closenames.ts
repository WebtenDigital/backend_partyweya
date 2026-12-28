// "Did you mean …?" before a new act, venue or organiser is made from the inbox.
// A typed name that's a spelling away from one already in the register is
// most likely that one, and a second record would split its history. So the
// close ones are shown first; adding new anyway stays one tap away.

export type RecordType = 'act' | 'venue' | 'organiser';
export interface NamedRecord {
	type: RecordType;
	id: string;
	name: string;
	aliases?: string[];
}
export interface CloseName extends NamedRecord {
	/** The name it matched on: its own, or one of its aliases. */
	via: string;
	distance: number;
}

/** Words that don't make a different name: "The Bizzy Band" ~ "Bizzy". */
const FILLER = new Set(['the', 'band', 'dj', 'mc', 'mcee']);

/**
 * A name folded for comparing: case, accents, punctuation, spacing and filler
 * words go; a doubled letter counts once and z reads as s ("Bizzy" ~ "Busy").
 */
export function foldName(name: string) {
	const words = name
		.toLowerCase()
		.normalize('NFKD')
		.replace(/[\u0300-\u036f]/g, '')
		.replace(/[^a-z0-9 ]+/g, ' ')
		.split(/\s+/)
		.filter(Boolean);
	const kept = words.filter((w) => !FILLER.has(w));
	return (kept.length ? kept : words)
		.join('')
		.replace(/z/g, 's')
		.replace(/(.)\1+/g, '$1');
}

function distance(a: string, b: string) {
	const row = Array.from({ length: b.length + 1 }, (_, i) => i);
	for (let i = 1; i <= a.length; i++) {
		let prev = row[0];
		row[0] = i;
		for (let j = 1; j <= b.length; j++) {
			const tmp = row[j];
			row[j] = Math.min(row[j] + 1, row[j - 1] + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1));
			prev = tmp;
		}
	}
	return row[b.length];
}

/** How far apart two folded names are, or null if they're not close. */
function closeness(f: string, g: string): number | null {
	if (!f || !g) return null;
	if (f === g) return 0;
	// One inside the other: "Bizzy B" holds "Bizzy". Both long enough to mean it.
	if (Math.min(f.length, g.length) >= 4 && (f.includes(g) || g.includes(f))) return 1;
	const d = distance(f, g);
	return d <= Math.max(1, Math.floor(Math.min(f.length, g.length) / 4)) ? d : null;
}

/** The records whose name (or an act's alias) is close to `name`, closest first. */
export function closeNames(name: string, records: NamedRecord[], limit = 6): CloseName[] {
	const f = foldName(name);
	if (f.length < 3) return [];
	const out: CloseName[] = [];
	for (const r of records) {
		let best: { via: string; d: number } | null = null;
		for (const n of [r.name, ...(r.aliases ?? [])]) {
			const d = closeness(f, foldName(n));
			if (d !== null && (!best || d < best.d)) best = { via: n, d };
		}
		if (best) out.push({ ...r, via: best.via, distance: best.d });
	}
	return out.sort((a, b) => a.distance - b.distance || a.name.localeCompare(b.name)).slice(0, limit);
}
