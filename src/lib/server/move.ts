// Moving a one-off to another date, from its page. The night itself moves:
// poster, prices, lineup, offers, contact and notes all hang off its row, so
// they go with it, and the old date shows nothing (no Off is written). Its id
// carries the date, so it's renamed — every foreign key to Occurrence cascades
// on update — and OccurrenceMove keeps the old id: the old URL redirects, and
// the inbox rows that name it (never rewritten) still find it.
//
// A standing night's date (an override) doesn't move here: moving it would
// bring the standing night back on the old date, and the new date has to be one
// of the rule's own. One-offs only.

import { CALLER_NAME } from '$app/env/private';
import type { Tx } from './db.js';
import { prisma } from './prisma.js';
import { Invalid } from './forms.js';
import { asDate, isoDate } from './register.js';
import { billedNights } from './clashes.js';
import { dayLabel, isDate, movedId } from '../build/move.js';

/**
 * Move the one-off `id` to `to` inside the caller's transaction. Refuses (Invalid)
 * a standing night's date, a date that's off or attended, and a date on which the
 * venue already has a night — never merged. Returns the night's id, new or kept.
 */
export async function moveOneOff(tx: Tx, id: string, to: string, by: string = CALLER_NAME ?? 'unknown'): Promise<string> {
	if (!isDate(to)) throw new Invalid('The date isn’t a real date — pick it from the calendar.');
	const o = await tx.occurrence.findUnique({
		where: { id },
		select: { id: true, date: true, eventName: true, venueId: true, residencyId: true, status: true, attendedAt: true, venue: { select: { name: true } } }
	});
	if (!o) throw new Invalid('This night isn’t on file any more — reload the page.');
	const from = isoDate(o.date);
	if (to === from) return o.id;
	if (o.residencyId) throw new Invalid('Only a one-off can move to another date. This is a standing night’s date: take it off, or change the standing night.');
	if (o.status === 'CANCELLED') throw new Invalid(`It’s off on ${dayLabel(from)}. Undo the Off first, then move it.`);
	if (o.attendedAt) throw new Invalid(`It was attended on ${dayLabel(isoDate(o.attendedAt))}, so its date stays.`);

	// Another night at this venue on the new date: say so, and don't merge.
	const there = (await billedNights([to], tx)).filter((n) => n.venueId === o.venueId && n.occurrenceId !== o.id);
	const [rows, standing] = await Promise.all([
		tx.occurrence.findMany({
			where: { venueId: o.venueId, date: asDate(to), id: { not: o.id }, OR: [{ status: { not: 'CANCELLED' } }, { eventName: o.eventName }] },
			select: { eventName: true, status: true }
		}),
		tx.residency.findMany({ where: { id: { in: there.filter((n) => !n.occurrenceId).map((n) => n.residencyId!) } }, select: { eventName: true } })
	]);
	const names = [...rows.map((r) => (r.status === 'CANCELLED' ? `${r.eventName} (off)` : r.eventName)), ...standing.map((r) => r.eventName)];
	if (names.length)
		throw new Invalid(`${o.venue.name} already has ${names.join(', ')} on ${dayLabel(to)}. Nothing moved — two nights aren’t merged.`);

	let newId = movedId(o.id, from, to) ?? o.id;
	if (newId !== o.id && (await tx.occurrence.findUnique({ where: { id: newId }, select: { id: true } }))) {
		newId = newId.startsWith(`${o.venueId}-`) ? '' : `${o.venueId}-${newId}`;
		if (!newId || (await tx.occurrence.findUnique({ where: { id: newId }, select: { id: true } })))
			throw new Invalid('Another night already has this one’s id on that date. Nothing moved.');
	}

	await tx.occurrence.update({ where: { id: o.id }, data: { id: newId, date: asDate(to) } });
	// A visit planned to this night moves with it.
	await tx.visit.updateMany({ where: { occurrenceId: newId, date: o.date }, data: { date: asDate(to) } });
	await tx.occurrenceMove.create({ data: { occurrenceId: newId, fromId: o.id, fromDate: o.date, toDate: asDate(to), movedBy: by } });
	return newId;
}

/** Where a moved night is now: its latest move from this id (null if it never moved). */
export async function movedFrom(id: string, db: Tx = prisma): Promise<string | null> {
	const m = await db.occurrenceMove.findFirst({ where: { fromId: id }, orderBy: { movedAt: 'desc' }, select: { occurrenceId: true } });
	return m?.occurrenceId ?? null;
}

/** Old ids → the nights' ids now, for rows that still name the old one (the inbox's). Ids that never moved aren't in the map. */
export async function currentIds(ids: (string | null)[], db: Tx = prisma): Promise<Map<string, string>> {
	const want = [...new Set(ids.filter((i): i is string => !!i))];
	if (!want.length) return new Map();
	const [moves, live] = await Promise.all([
		db.occurrenceMove.findMany({ where: { fromId: { in: want } }, orderBy: { movedAt: 'asc' }, select: { fromId: true, occurrenceId: true } }),
		db.occurrence.findMany({ where: { id: { in: want } }, select: { id: true } }) // an id on file again is that night's, not the moved one's
	]);
	const taken = new Set(live.map((o) => o.id));
	return new Map(moves.filter((m) => m.fromId !== m.occurrenceId && !taken.has(m.fromId)).map((m) => [m.fromId, m.occurrenceId]));
}
