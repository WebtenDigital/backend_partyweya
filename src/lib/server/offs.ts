// A night's Offs, for its own pages: what a date's page and a standing
// night's page show and post. The writes are settle.ts' (cancelDate, undoOff);
// this reads, and turns a posted form into one of those calls. Internal only.

import { CALLER_NAME } from '$app/env/private';
import { prisma } from './prisma.js';
import type { Tx } from './db.js';
import { Invalid } from './forms.js';
import { asDate, isoDate } from './register.js';
import { RULE_ACTS, cancelDate, undoOff } from './settle.js';
import { nextTurns, ruleActs } from '../build/actsOn.js';
import { addDays } from '../build/week.js';
import { offWord, type OffView } from '../build/off.js';


const view = (o: { id: string; date: Date; reason: string; saidBy: string; offAt: Date; offBy: string; undoneAt: Date | null; undoneBy: string | null }, undoable: boolean): OffView => ({
	id: o.id,
	date: isoDate(o.date),
	reason: o.reason,
	saidBy: o.saidBy,
	offAt: o.offAt.toISOString(),
	offBy: o.offBy,
	undoneAt: o.undoneAt?.toISOString() ?? null,
	undoneBy: o.undoneBy,
	undoable
});

/** A date's Offs, newest first; only the latest, while the date is still off, can be undone. */
export async function offsOfDate(occurrenceId: string, status: string, db: Tx = prisma) {
	const rows = await db.dateOff.findMany({ where: { occurrenceId }, orderBy: [{ offAt: 'desc' }, { id: 'desc' }] });
	return rows.map((o, i) => view(o, i === 0 && !o.undoneAt && status === 'CANCELLED'));
}

/**
 * A standing night's dates to offer an Off on: the next eight it runs (its
 * weekday, its fortnightly or monthly pattern), whose turn each is on a night
 * that takes turns, and the last two it ran (to correct the record). Each says
 * whether it's already off. Its Offs on those dates, each with Undo.
 */
export async function offsOfStanding(residencyId: string, today: string, db: Tx = prisma) {
	const r = await db.residency.findUniqueOrThrow({ where: { id: residencyId }, select: RULE_ACTS });
	const rule = ruleActs(r);
	const past = nextTurns(rule, addDays(today, -70), 20).filter((t) => t.date < today).slice(-2);
	const upcoming = nextTurns(rule, today, 8);
	const dates = [...past, ...upcoming];
	const rows = await db.occurrence.findMany({ where: { residencyId, date: { in: dates.map((d) => asDate(d.date)) } }, select: { id: true, date: true, status: true } });
	const off = new Set(rows.filter((o) => o.status === 'CANCELLED').map((o) => isoDate(o.date)));
	const offs = await db.dateOff.findMany({
		where: { residencyId, date: { gte: asDate(dates[0]?.date ?? today) }, undoneAt: null, occurrence: { status: 'CANCELLED' } }, // the dates it offers: the two passed ones too
		orderBy: [{ date: 'asc' }, { offAt: 'desc' }]
	});
	const latest = offs.filter((o, i) => offs.findIndex((x) => x.occurrenceId === o.occurrenceId) === i);
	return {
		dates: dates.map((d) => ({ date: d.date, turn: rule.rotation?.length ? d.act : null, off: off.has(d.date), passed: d.date < today })),
		offs: latest.map((o) => view(o, true))
	};
}

const who = () => ({ reported: 'OWNER' as const, now: new Date(), by: CALLER_NAME });

/** "Off this date" on a date's own page. */
export async function offDateForm(occurrenceId: string, f: FormData) {
	const word = offWord(String(f.get('offReason') ?? ''), String(f.get('offSaidBy') ?? ''));
	if ('error' in word) throw new Invalid(word.error);
	return prisma.$transaction((tx: Tx) => cancelDate(tx, { occurrenceId }, who(), { ...word, via: 'night-page' }));
}

/** "Off on a date…" on a standing night's page: only a date the night runs on. */
export async function offStandingForm(residencyId: string, f: FormData) {
	const date = String(f.get('offDate') ?? '');
	if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Invalid('Pick the date it’s off.');
	const word = offWord(String(f.get('offReason') ?? ''), String(f.get('offSaidBy') ?? ''));
	if ('error' in word) throw new Invalid(word.error);
	const r = await prisma.residency.findUniqueOrThrow({ where: { id: residencyId }, select: RULE_ACTS });
	if (nextTurns(ruleActs(r), date, 1)[0]?.date !== date) throw new Invalid('That night doesn’t run on that date.');
	return prisma.$transaction((tx: Tx) => cancelDate(tx, { residencyId, date }, who(), { ...word, via: 'night-page' }));
}

/** Undo: an Off of this night (a date's own, or one of the standing night's dates). */
export async function undoForm(f: FormData, of: { occurrenceId: string } | { residencyId: string }) {
	const id = String(f.get('offId') ?? '');
	const off = await prisma.dateOff.findUnique({ where: { id }, select: { occurrenceId: true, residencyId: true } });
	if (!off || ('occurrenceId' in of ? off.occurrenceId !== of.occurrenceId : off.residencyId !== of.residencyId)) throw new Invalid('That Off isn’t one of this night’s — reload.');
	return prisma.$transaction((tx: Tx) => undoOff(tx, id, { now: new Date(), by: CALLER_NAME }));
}
