// The nav's search, read from the register. Names first — every night,
// venue and act by name only — then the full rows and their dates for the
// results that will actually show (lib/build/search.ts expands them).

import { prisma } from './prisma.js';
import type { Tx } from './db.js';
import { NIGHT_INCLUDE, asDate, isoDate, occurrenceIn, residencyIn } from './register.js';
import { addDays, kampalaToday, type OccurrenceIn, type ResidencyIn } from '#lib/build/week.js';
import { resolveAct, type ActRef, type ActRole } from '#lib/build/acts.js';
import {
	BACK_DAYS,
	LIMIT,
	bestRank,
	bills,
	buildHref,
	datedNight,
	dayLabel,
	fold,
	heldReason,
	inWindow,
	matchRank,
	patternShort,
	relDay,
	standingDates,
	type DateState,
	type NightDate
} from '#lib/build/search.js';

export type Group = 'nights' | 'venues' | 'acts';
export const GROUPS: Group[] = ['nights', 'venues', 'acts'];
const ALL_LIMIT = 100;
/** How far ahead dated rows are read for the next dates: enough for three monthly nights and an act's next three. */
const AHEAD_DAYS = 200;

const ROLE_ONE: Record<ActRole, string> = {
	BAND: 'Band',
	DJ: 'DJ',
	COMEDIAN: 'Comedian',
	POET: 'Poet',
	ACOUSTIC_ACT: 'Acoustic act',
	HOST: 'Host',
	MCEE: 'MCee',
	ARTIST: 'Artist',
	OTHER: 'Other'
};

export interface DateHit {
	date: string;
	label: string; //  "Sun 20 Dec"
	rel: string; //    "in 5 days"
	state: DateState;
	acts: string[];
	href: string; //   /build?week=…&highlight=…
}

export interface NightHit {
	key: string;
	kind: 'standing' | 'one-off' | 'override';
	href: string; //       the residency or occurrence page
	eventName: string;
	venue: string;
	zone: string | null;
	status: 'active' | 'past' | 'stopped' | 'cancelled';
	note: string | null; // why it matched when the name didn't ("bills Fauti"), or why it stopped
	pattern: string | null; // standing: "Every other Friday"
	held: string | null; //    standing that can't be placed: why
	dates: DateHit[]; //       standing: the next three; dated: its one date
}

export interface VenueHit {
	id: string;
	name: string;
	zone: string | null;
	href: string;
}

export interface ActDate extends DateHit {
	night: string;
	venue: string;
}

export interface ActHit {
	key: string;
	name: string;
	role: string; //   "Band", or "unclassified"
	href: string;
	dates: ActDate[]; // its next three billed dates
}

export interface Found<T> {
	items: T[];
	total: number;
}

export interface SearchResult {
	q: string;
	nights: Found<NightHit>;
	venues: Found<VenueHit>;
	acts: Found<ActHit>;
}

const empty = (q: string): SearchResult => ({ q, nights: { items: [], total: 0 }, venues: { items: [], total: 0 }, acts: { items: [], total: 0 } });

const dateHit = (d: NightDate, today: string): DateHit => ({
	date: d.date,
	label: dayLabel(d.date),
	rel: relDay(d.date, today),
	state: d.state,
	acts: d.acts,
	href: buildHref(d)
});

type Candidate =
	| { kind: 'standing'; id: string; tier: number; rank: number; date: null; via: string | null }
	| { kind: 'dated'; id: string; tier: number; rank: number; date: string; via: string | null; residencyId: string | null };

/**
 * Search the register. `all` lifts one group's limit — and, for nights, the
 * four-week window on dated rows.
 */
export async function search(q: string, { today = kampalaToday(), all = null as Group | null, db = prisma as Tx } = {}): Promise<SearchResult> {
	q = q.trim().slice(0, 100);
	if (fold(q).length < 2) return empty(q);
	const limitOf = (g: Group) => (all === g ? ALL_LIMIT : LIMIT);
	const allNights = all === 'nights';

	// ── names only ────────────────────────────────────────────────────────
	const [residencies, occurrences, venues, acts] = await Promise.all([
		db.residency.findMany({
			select: {
				id: true, eventName: true, active: true, stoppedReason: true, dayOfWeek: true, recurrence: true, monthlyOrdinal: true,
				lineup: true, rotation: true, venueId: true, venue: { select: { name: true, zoneName: true } }
			}
		}),
		db.occurrence.findMany({
			where: allNights ? {} : { date: { gte: asDate(addDays(today, -BACK_DAYS)) } },
			select: { id: true, eventName: true, date: true, status: true, residencyId: true, lineup: true, venue: { select: { name: true, zoneName: true } } }
		}),
		db.venue.findMany({ select: { id: true, name: true, zoneName: true } }),
		db.act.findMany({ select: { id: true, name: true, aliases: true, role: true } })
	]);
	const refs: ActRef[] = acts.map((a) => ({ ...a, role: a.role as ActRole | null, transfers: null }));

	// ── acts: on file by name or alias; and names billed that no act claims ──
	type ActMatch = { key: string; id: string | null; name: string; role: ActRole | null; names: Set<string>; rank: number };
	const actMatches = new Map<string, ActMatch>();
	for (const a of refs) {
		const rank = bestRank(q, [a.name, ...a.aliases]);
		if (rank != null) actMatches.set(`act:${a.id}`, { key: `act:${a.id}`, id: a.id, name: a.name, role: a.role, names: new Set([a.name, ...a.aliases].map(fold)), rank });
	}
	const billed = [...residencies.flatMap((r) => [...r.lineup, ...r.rotation]), ...occurrences.flatMap((o) => o.lineup)];
	for (const name of billed) {
		const n = name.trim();
		if (!n || resolveAct(n, refs)) continue;
		const key = `name:${fold(n)}`;
		const rank = matchRank(q, n);
		if (rank != null && !actMatches.has(key)) actMatches.set(key, { key, id: null, name: n, role: null, names: new Set([fold(n)]), rank });
	}
	const matchedActs = [...actMatches.values()].sort((a, b) => a.rank - b.rank || a.name.localeCompare(b.name));
	const billedBy = (lineup: string[]) => matchedActs.find((a) => bills(lineup, a.names))?.name ?? null;

	// ── nights: by name or venue, else by an act they bill ───────────────
	const matchedResidencies = new Set<string>();
	const candidates: Candidate[] = [];
	for (const r of residencies) {
		let rank = matchRank(q, r.eventName, [r.venue.name]);
		const via = rank == null ? billedBy([...r.lineup, ...r.rotation]) : null;
		if (rank == null && via) rank = 4;
		if (rank == null) continue;
		matchedResidencies.add(r.id);
		candidates.push({ kind: 'standing', id: r.id, tier: r.active ? 0 : 2, rank, date: null, via: via && `bills ${via}` });
	}
	for (const o of occurrences) {
		const date = isoDate(o.date);
		let rank = matchRank(q, o.eventName, [o.venue.name]);
		const via = rank == null ? billedBy(o.lineup) : null;
		if (rank == null && via) rank = 4;
		if (rank == null) continue;
		const past = date < today;
		// A matched standing night's own past dates are its history — on its page, or under "show all".
		if (o.residencyId && matchedResidencies.has(o.residencyId) && past && !allNights) continue;
		if (!allNights && !inWindow(date, today)) continue;
		candidates.push({ kind: 'dated', id: o.id, tier: o.status === 'CANCELLED' ? 2 : past ? 1 : 0, rank, date, via: via && `bills ${via}`, residencyId: o.residencyId });
	}
	candidates.sort(
		(a, b) =>
			a.tier - b.tier ||
			a.rank - b.rank ||
			Number(a.kind === 'dated') - Number(b.kind === 'dated') ||
			(a.date && b.date ? (a.tier === 1 ? b.date.localeCompare(a.date) : a.date.localeCompare(b.date)) : 0)
	);

	// ── full rows, only for what will show ────────────────────────────────
	const nightLimit = limitOf('nights');
	const top = candidates.slice(0, nightLimit + 6); // a few spare: an override folded into its night drops out
	const topActs = matchedActs.slice(0, limitOf('acts'));
	const actResidencies = residencies.filter((r) => r.active && topActs.some((a) => bills([...r.lineup, ...r.rotation], a.names))).map((r) => r.id);
	const actDated = occurrences.filter((o) => isoDate(o.date) >= today && topActs.some((a) => bills(o.lineup, a.names))).map((o) => o.id);

	const resIds = [...new Set([...top.flatMap((c) => (c.kind === 'standing' ? [c.id] : c.residencyId ? [c.residencyId] : [])), ...actResidencies])];
	const datedIds = [...new Set([...top.filter((c) => c.kind === 'dated').map((c) => c.id), ...actDated])];
	const [fullRes, fullOcc] = await Promise.all([
		resIds.length ? db.residency.findMany({ where: { id: { in: resIds } }, include: NIGHT_INCLUDE }) : [],
		resIds.length || datedIds.length
			? db.occurrence.findMany({
					where: {
						OR: [
							{ id: { in: datedIds } },
							{ residencyId: { in: resIds }, date: { gte: asDate(today), lte: asDate(addDays(today, AHEAD_DAYS)) } }
						]
					},
					include: NIGHT_INCLUDE
				})
			: []
	]);
	const resById = new Map(fullRes.map((r) => [r.id, { row: r, rule: residencyIn(r) }]));
	const occIn: OccurrenceIn[] = fullOcc.map(occurrenceIn);
	const occById = new Map(occIn.map((o) => [o.id, o]));
	const ownOf = (id: string) => occIn.filter((o) => o.residencyId === id);
	const activeRule = (id: string | null): ResidencyIn | null => (id && resById.get(id)?.row.active ? resById.get(id)!.rule : null);

	const shownDates = new Map<string, Set<string>>(); // residency → its dates already shown, so an override isn't listed twice
	const nights: NightHit[] = [];
	let folded = 0;
	for (const c of top) {
		if (nights.length >= nightLimit) break;
		if (c.kind === 'standing') {
			const { row, rule } = resById.get(c.id)!;
			const held = row.active ? heldReason(rule) : null;
			const dates = row.active && !held ? standingDates(rule, ownOf(c.id), today) : [];
			shownDates.set(c.id, new Set(dates.map((d) => d.date)));
			nights.push({
				key: `r:${c.id}`,
				kind: 'standing',
				href: `/residencies/${c.id}`,
				eventName: row.eventName,
				venue: row.venue.name,
				zone: row.venue.zoneName,
				status: row.active ? 'active' : 'stopped',
				note: row.active ? c.via : [`stopped — ${row.stoppedReason ?? 'no reason recorded'}`, c.via].filter(Boolean).join(' · '),
				pattern: patternShort(row),
				held,
				dates: dates.map((d) => dateHit(d, today))
			});
		} else {
			const o = occById.get(c.id)!;
			if (o.residencyId && shownDates.get(o.residencyId)?.has(o.date)) {
				folded++;
				continue;
			}
			const d = datedNight(o, activeRule(o.residencyId));
			nights.push({
				key: `o:${c.id}`,
				kind: o.residencyId ? 'override' : 'one-off',
				href: `/occurrences/${c.id}`,
				eventName: o.eventName,
				venue: o.venue.name,
				zone: o.venue.zone,
				status: o.status === 'CANCELLED' ? 'cancelled' : c.tier === 1 ? 'past' : 'active',
				note: c.via,
				pattern: null,
				held: null,
				dates: [dateHit(d, today)]
			});
		}
	}

	// ── acts, each with its next three billed dates ───────────────────────
	const actHits: ActHit[] = topActs.map((a) => {
		const found = new Map<string, ActDate>();
		const add = (d: NightDate, night: string, venue: string) => {
			if (d.state === 'off' || d.date < today || !bills(d.acts, a.names)) return;
			const k = d.key ?? `${night}|${d.date}`;
			if (!found.has(k)) found.set(k, { ...dateHit(d, today), night, venue });
		};
		for (const id of actResidencies) {
			const r = resById.get(id);
			if (r && bills([...r.rule.lineup, ...(r.rule.rotation ?? [])], a.names))
				for (const d of standingDates(r.rule, ownOf(id), today, 10)) add(d, r.row.eventName, r.row.venue.name);
		}
		for (const id of actDated) {
			const o = occById.get(id);
			if (o && bills(o.lineup, a.names)) add(datedNight(o, activeRule(o.residencyId)), o.eventName, o.venue.name);
		}
		return {
			key: a.key,
			name: a.name,
			role: a.role ? ROLE_ONE[a.role] : 'unclassified',
			href: a.id ? `/acts/${a.id}` : '/acts',
			dates: [...found.values()].sort((x, y) => x.date.localeCompare(y.date)).slice(0, 3)
		};
	});

	// ── venues ────────────────────────────────────────────────────────────
	const venueHits = venues
		.map((v) => ({ v, rank: matchRank(q, v.name) }))
		.filter((x): x is { v: (typeof venues)[number]; rank: number } => x.rank != null)
		.sort((a, b) => a.rank - b.rank || a.v.name.localeCompare(b.v.name));

	return {
		q,
		nights: { items: nights, total: candidates.length - folded },
		venues: {
			items: venueHits.slice(0, limitOf('venues')).map(({ v }) => ({ id: v.id, name: v.name, zone: v.zoneName, href: `/venues/${v.id}` })),
			total: venueHits.length
		},
		acts: { items: actHits, total: matchedActs.length }
	};
}
