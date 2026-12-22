// One new venue, one spelling. Before a read is saved, every venue it names
// that isn't in the register ("Jayden Leisure Gardens", "Jaiden Leisure
// Garden") is put through the near-matcher — against the others in the read
// and against new venues in other senders' open suggestions this week — and
// names that match become one venue, spelled one way. Pure: the runner
// (run.ts) passes in the week's earlier names. Stored suggestions are never
// changed; only the read being saved is.

import { nameWords, nearVenues, venueKey } from '../../build/import.js';
import { townsIn } from './place.js';
import type { Checked } from './check.js';

/** Two words a letter apart (one added, dropped or changed): "jayden" / "jaiden", "garden" / "gardens". */
function withinOne(a: string, b: string) {
	if (a === b) return true;
	if (Math.abs(a.length - b.length) > 1) return false;
	let i = 0;
	while (i < a.length && a[i] === b[i]) i++;
	return a.slice(i + (a.length >= b.length ? 1 : 0)) === b.slice(i + (b.length >= a.length ? 1 : 0));
}

/**
 * The same new venue, spelled two ways: the near-matcher's rules (/add's)
 * holding both ways, or every telling word a letter apart from the other's,
 * in order. Never
 * across towns: "Arrows Bar, Hoima" is not "Arrows Bar, Jinja".
 */
export function sameNewVenue(a: string, b: string) {
	if (townsIn(a).join() !== townsIn(b).join()) return false;
	if (venueKey(a) === venueKey(b)) return true;
	// Both ways: /add's matcher alone is one-way on purpose ("Jayden Hotel" is near "Jayden Leisure Gardens"), fine for a question, too loose to merge on.
	if (nearVenues(a, [{ name: b }]).length && nearVenues(b, [{ name: a }]).length) return true;
	const wa = nameWords(a);
	const wb = nameWords(b);
	return wa.length >= 2 && wa.length === wb.length && wa.every((w, i) => w === wb[i] || (w.length >= 4 && wb[i].length >= 4 && withinOne(w, wb[i])));
}

/** The clearest spelling: the most telling words, then written with capitals, then the longest; the first on a tie. */
const clearest = (names: string[]) =>
	[...names].sort((x, y) => nameWords(y).length - nameWords(x).length || Number(/[A-Z]/.test(y)) - Number(/[A-Z]/.test(x)) || y.length - x.length)[0];

const oneLine = (s: string) => {
	const t = s.replace(/\s+/g, ' ').trim();
	return t.length > 400 ? `${t.slice(0, 399).trimEnd()}…` : t;
};

/**
 * The read's new venues, one name each. A name already in an earlier open
 * suggestion this week (another sender's) keeps that spelling; otherwise the
 * clearest of the read's own. A renamed one says so in its reason. Two
 * nights at the one venue on different days or times both stay, under the
 * one name; the same night twice in one read is one suggestion.
 */
export function unifyNewVenues(kept: Checked[], earlier: string[]): { kept: Checked[]; notes: string[] } {
	type Group = { fixed: string | null; names: string[]; members: Checked[] };
	const groups: Group[] = [];
	const out = kept.map((c) => (c.payload.night && !c.payload.night.venueId ? { ...c, payload: { ...c.payload, night: { ...c.payload.night } } } : c));
	for (const c of out) {
		const night = c.payload.night;
		if (!night || night.venueId) continue;
		let g = groups.find((x) => x.names.some((n) => sameNewVenue(n, night.venueName)));
		if (!g) {
			const prior = earlier.find((e) => sameNewVenue(e, night.venueName)) ?? null;
			g = { fixed: prior, names: prior ? [prior] : [], members: [] };
			groups.push(g);
		}
		g.names.push(night.venueName);
		g.members.push(c);
	}
	const notes: string[] = [];
	const dropped = new Set<Checked>();
	for (const g of groups) {
		const name = g.fixed ?? clearest(g.names);
		const nights = new Set<string>();
		for (const c of g.members) {
			const night = c.payload.night!;
			const key = `${c.action}|${night.date}|${c.payload.startTime ?? ''}`;
			if (nights.has(key)) {
				dropped.add(c);
				notes.push(`couldn't use: add a night ${name} ${night.date} — the same night as another suggestion in this read`);
				continue;
			}
			nights.add(key);
			if (night.venueName !== name) {
				c.reason = oneLine(`${c.reason} (written “${night.venueName}”; the same new venue as “${name}”${g.fixed ? ' in another suggestion this week' : ''})`);
				night.venueName = name;
			}
		}
	}
	return { kept: out.filter((c) => !dropped.has(c)), notes };
}
