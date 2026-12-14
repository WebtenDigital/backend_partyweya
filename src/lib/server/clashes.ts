// One act at two venues on the same date: the nights as billed on those dates
// (lib/build/actsOn.ts — whose turn it is, a standing lineup, or the date's
// own), compared. Shown on the residency page and the week review; written
// to each date's callNote, for Wednesday's call, when the week is reviewed.

import type { Tx } from './db.js';
import { prisma } from './prisma.js';
import { fillTurn, RULE_ACTS } from './settle.js';
import { loadWeek } from './register.js';
import { actClashes, clashNote, lineupOn, ruleActs, ruleLineupOn, runsOn, type BilledNight, type Clash } from '../build/actsOn.js';
import { isoDay, mondayOf } from '../build/add.js';

const day = (d: Date) => d.toISOString().slice(0, 10);
const asDate = (d: string) => new Date(`${d}T00:00:00Z`);
const norm = (s: string) => s.trim().toLowerCase();

/** Every night on these dates, as billed: dated rows (a cancelled one takes its standing night out), and active standing nights that run. */
export async function billedNights(dates: string[], db: Tx = prisma): Promise<BilledNight[]> {
	if (!dates.length) return [];
	const dows = [...new Set(dates.map(isoDay))];
	const [residencies, rows] = await Promise.all([
		db.residency.findMany({ where: { active: true, dayOfWeek: { in: dows } }, select: { id: true, venueId: true, venue: { select: { name: true } }, ...RULE_ACTS } }),
		db.occurrence.findMany({
			where: { date: { in: dates.map(asDate) } },
			select: { id: true, date: true, status: true, residencyId: true, venueId: true, lineup: true, venue: { select: { name: true } }, residency: { select: RULE_ACTS } }
		})
	]);
	const out: BilledNight[] = [];
	const covered = new Set<string>();
	for (const o of rows) {
		const date = day(o.date);
		if (o.residencyId) covered.add(`${o.residencyId}|${date}`);
		if (o.status === 'CANCELLED') continue;
		out.push({
			key: o.residencyId ? `${o.residencyId}|${date}` : o.id,
			residencyId: o.residencyId,
			occurrenceId: o.id,
			venueId: o.venueId,
			venueName: o.venue.name,
			date,
			lineup: lineupOn(o.residency && ruleActs(o.residency), o.lineup, date)
		});
	}
	for (const r of residencies) {
		const rule = ruleActs(r);
		for (const date of dates)
			if (!covered.has(`${r.id}|${date}`) && runsOn(rule, date))
				out.push({ key: `${r.id}|${date}`, residencyId: r.id, occurrenceId: null, venueId: r.venueId, venueName: r.venue.name, date, lineup: ruleLineupOn(rule, date) });
	}
	return out;
}

/** An act's names and aliases → one id, so "Fauti" and "Fauti Band" are one act. */
async function actIds(db: Tx) {
	const acts = await db.act.findMany({ select: { id: true, name: true, aliases: true } });
	const byName = new Map<string, string>();
	for (const a of acts) for (const n of [a.name, ...a.aliases]) byName.set(norm(n), a.id);
	return (name: string) => byName.get(norm(name)) ?? norm(name);
}

/** The clashes on these dates, and the nights they're on. */
export async function clashesOn(dates: string[], db: Tx = prisma): Promise<{ clashes: Clash[]; nights: Map<string, BilledNight> }> {
	const [nights, idOf] = await Promise.all([billedNights(dates, db), actIds(db)]);
	return { clashes: actClashes(nights, idOf), nights: new Map(nights.map((n) => [n.key, n])) };
}

/**
 * The dated row a note goes on, changing nothing else: the row on file, or —
 * for a standing night's date with none — a new one in the state the date
 * reads now (confirmed only if it already is, on the rule's own confirmation;
 * otherwise a lead). A note never confirms a night.
 */
async function noteRow(tx: Tx, n: BilledNight): Promise<string> {
	if (n.occurrenceId) return n.occurrenceId;
	const r = await tx.residency.findUniqueOrThrow({ where: { id: n.residencyId! }, select: { venueId: true, eventName: true, category: true, source: true, claimType: true, lastConfirmed: true } });
	const row = (await loadWeek(mondayOf(n.date), tx)).rows.find((x) => x.key === n.key);
	const confirmed = !!row && (row.state === 'publishable' || row.state === 'needs-time');
	let id = `${n.residencyId}-${n.date}`;
	if (await tx.occurrence.findUnique({ where: { id } })) id = `${id}-note`;
	await tx.occurrence.create({
		data: {
			id, venueId: r.venueId, residencyId: n.residencyId, date: asDate(n.date), eventName: r.eventName, category: r.category, source: r.source, claimType: r.claimType,
			status: confirmed ? 'CONFIRMED' : 'LEAD',
			confirmedOn: confirmed ? r.lastConfirmed : null
		}
	});
	if (confirmed) await fillTurn(tx, id); // a confirmed date of acts that take turns carries its turn
	return id;
}

/** Each clashing night's date gets the note, once (a line already there isn't repeated). Returns the clashes noted. */
export async function noteClashes(tx: Tx, dates: string[]): Promise<Clash[]> {
	const { clashes, nights } = await clashesOn(dates, tx);
	for (const c of clashes) {
		const id = await noteRow(tx, nights.get(c.key)!);
		const note = clashNote(c);
		const o = await tx.occurrence.findUniqueOrThrow({ where: { id }, select: { callNote: true } });
		if (!o.callNote?.split('\n').includes(note)) await tx.occurrence.update({ where: { id }, data: { callNote: [o.callNote, note].filter(Boolean).join('\n') } });
	}
	return clashes;
}
