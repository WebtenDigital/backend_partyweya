// Settling a night: the writes that confirm it, change one date of it, or
// take it off — one path each, shared by the call screen (/calls), Add to the
// register (/add) and the WhatsApp week review. Before this module each screen
// wrote them inline; what they write is unchanged.
//
// Confirming a standing night is the standing confirmation (Residency.lastConfirmed,
// held for its tier's window). A one-date row — an override Occurrence — is
// only made when that date differs: its time, price, lineup, or it's off.

import { CALLER_NAME } from '$app/env/private';
import type { Tx } from './db.js';
import type { ClaimType, Prisma, Source } from '../../generated/prisma/client';
import { claimFor, sourceAfter } from '../provenance.js';
import { lineupTransfers } from './provenance.js';
import { Invalid, slug } from './forms.js';
import { asDate, isoDate } from './register.js';
import { claimLineupOn, lineupOn } from '../build/actsOn.js';

/** What a standing night's act needs, read for lineupOn / claimLineupOn. */
export const RULE_ACTS = { lineup: true, rotatingAct: true } as const;
import { savePrices, type ParsedPrice } from './price.js';

/**
 * The provenance a write stores: the source after this report (attendance is
 * never overwritten by hearsay — sourceAfter), and the claim derived from it
 * and the lineup the row will bill (claimFor). No caller picks either.
 */
export async function provenance(tx: Tx, billed: string[], stored: Source | null, reported: Source) {
	const kept = sourceAfter(stored, reported);
	return { source: kept, claimType: claimFor(kept, await lineupTransfers(billed, tx)) };
}

/** A dated night's readable id, like the sheet's: the-silo-daycation-2026-10-25 — the venue's id prefixed on a clash. */
export async function occurrenceId(tx: Tx, eventName: string, date: string, venueId: string) {
	const id = `${slug(eventName)}-${date}`;
	return (await tx.occurrence.findUnique({ where: { id }, select: { id: true } })) ? `${venueId}-${id}` : id;
}

/**
 * Confirm a standing night: lastConfirmed now (the tier window runs from it —
 * firstConfirmedAt is set by the database the first time), its provenance
 * from `reported`, plus whatever else the caller changes on the rule.
 */
export async function confirmStanding(
	tx: Tx,
	where: { id: string; venueId: string },
	o: { reported: Source; stored: Source | null; billed: string[]; now: Date; data?: Prisma.ResidencyUncheckedUpdateInput }
) {
	return tx.residency.update({
		where,
		data: { ...o.data, lastConfirmed: o.now, ...(await provenance(tx, o.billed, o.stored, o.reported)) }
	});
}

/**
 * Write a dated night: update the given row, or create one under a readable id.
 * `data` is written either way; `createOnly` only on a new row (what an update
 * must leave as it is — /add's cancellation keeps the row's category).
 */
export async function saveDated(
	tx: Tx,
	o: {
		existingId: string | null;
		venueId: string;
		data: Omit<Prisma.OccurrenceUncheckedUpdateInput, 'id' | 'venueId'> & { date: Date; eventName: string };
		createOnly?: Partial<Prisma.OccurrenceUncheckedCreateInput>;
	}
) {
	if (o.existingId) return tx.occurrence.update({ where: { id: o.existingId, venueId: o.venueId }, data: o.data, select: { id: true, residencyId: true } });
	const id = await occurrenceId(tx, o.data.eventName, o.data.date.toISOString().slice(0, 10), o.venueId);
	// A new row needs its category: in `data` (/calls) or `createOnly` (/add) — the database refuses one without.
	const data = { ...o.createOnly, ...o.data, id, venueId: o.venueId } as Prisma.OccurrenceUncheckedCreateInput;
	return tx.occurrence.create({ data, select: { id: true, residencyId: true } });
}

/**
 * One date of a standing night, as its own row. Usually it already exists;
 * otherwise an override carrying nothing of its own — every blank field falls
 * through to the rule (buildWeek) — and confirmed now, as the rule just was,
 * so the date doesn't drop to unconfirmed for want of a row. (Was /calls' thisDate.)
 */
export async function dateRow(
	tx: Tx,
	n: { residencyId: string; venueId: string; date: string; eventName: string; category: Prisma.OccurrenceCreateInput['category']; source: Source | null; claimType: ClaimType | null },
	now: Date,
	by: string = CALLER_NAME
) {
	const found = await tx.occurrence.findFirst({ where: { residencyId: n.residencyId, date: asDate(n.date) }, select: { id: true } });
	if (found) return found.id;
	let id = `${n.residencyId}-${n.date}`;
	if (await tx.occurrence.findUnique({ where: { id } })) id = `${id}-offer`;
	await tx.occurrence.create({
		data: {
			id,
			venueId: n.venueId,
			residencyId: n.residencyId,
			date: asDate(n.date),
			eventName: n.eventName,
			category: n.category,
			source: n.source,
			claimType: n.claimType,
			status: 'CONFIRMED',
			confirmedOn: now,
			confirmedBy: by
		}
	});
	return id;
}

// ─── One week of a night: what the week review writes ───────────────────
// Each takes the night as the week shows it: a standing night's date
// (residencyId + date) or a dated row (occurrenceId).

export type NightRef = { occurrenceId: string } | { residencyId: string; date: string };
type Who = { reported: Source; now: Date; by?: string };

/** The dated row this change goes on: the row itself, or the standing night's row for that date (made if need be). */
async function rowFor(tx: Tx, night: NightRef, who: Who) {
	if ('occurrenceId' in night) return night.occurrenceId;
	const r = await tx.residency.findUniqueOrThrow({ where: { id: night.residencyId }, select: { venueId: true, eventName: true, category: true, source: true, claimType: true } });
	return dateRow(tx, { residencyId: night.residencyId, venueId: r.venueId, date: night.date, eventName: r.eventName, category: r.category, source: r.source, claimType: r.claimType }, who.now, who.by);
}

/**
 * Confirm, as is. A standing night: the standing confirmation — no dated row
 * made for "same"; but a dated row already on file for that date (a change
 * made earlier) is confirmed too, or the week would still read it as a lead.
 * A dated row: CONFIRMED now.
 */
export async function confirmNight(tx: Tx, night: NightRef, who: Who) {
	if ('residencyId' in night) {
		const r = await tx.residency.findUniqueOrThrow({ where: { id: night.residencyId }, select: { venueId: true, source: true, lineup: true, rotatingAct: true } });
		const rule = await confirmStanding(tx, { id: night.residencyId, venueId: r.venueId }, { reported: who.reported, stored: r.source, billed: r.rotatingAct ? [] : r.lineup, now: who.now });
		const dated = await tx.occurrence.findFirst({ where: { residencyId: night.residencyId, date: asDate(night.date), status: { not: 'CANCELLED' } }, select: { id: true } });
		if (dated) await confirmNight(tx, { occurrenceId: dated.id }, who);
		return rule;
	}
	const o = await tx.occurrence.findUniqueOrThrow({ where: { id: night.occurrenceId }, select: { source: true, lineup: true, date: true, residency: { select: RULE_ACTS } } });
	const billed = claimLineupOn(o.residency, o.lineup, isoDate(o.date));
	return tx.occurrence.update({
		where: { id: night.occurrenceId },
		data: { status: 'CONFIRMED', confirmedOn: who.now, confirmedBy: who.by ?? CALLER_NAME, ...(await provenance(tx, billed, o.source, who.reported)) }
	});
}

/** A start time: this date only (a dated row), or the standing night's own (every week). */
export async function setTime(tx: Tx, night: NightRef, startTime: string, scope: 'date' | 'standing', who: Who) {
	if (scope === 'standing') {
		if (!('residencyId' in night)) throw new Error('Only a standing night has a time every week.');
		return tx.residency.update({ where: { id: night.residencyId }, data: { startTime } });
	}
	const id = await rowFor(tx, night, who);
	return tx.occurrence.update({ where: { id }, data: { startTime } });
}

/** The entry price for that date only: the dated row's own price rows (savePrices — the model /add uses). */
export async function setDatePrices(tx: Tx, night: NightRef, prices: ParsedPrice[], who: Who) {
	const id = await rowFor(tx, night, who);
	await savePrices(tx, { occurrenceId: id }, prices);
	return id;
}

/** That date's lineup ("instead of the usual"); the claim follows what it bills. */
export async function setDateLineup(tx: Tx, night: NightRef, lineup: string[], who: Who) {
	const id = await rowFor(tx, night, who);
	const o = await tx.occurrence.findUniqueOrThrow({ where: { id }, select: { source: true } });
	return tx.occurrence.update({ where: { id }, data: { lineup, ...(await provenance(tx, lineup, o.source, who.reported)) } });
}

/** Off that date: the dated row CANCELLED — the standing night drops out that week, every other week untouched. */
export async function cancelDate(tx: Tx, night: NightRef, who: Who) {
	const id = await rowFor(tx, night, who);
	return tx.occurrence.update({ where: { id }, data: { status: 'CANCELLED' } });
}

/**
 * An act no longer plays a standing night: their name off its lineup. Not a
 * confirmation of the night — lastConfirmed and the source stay; the claim is
 * re-derived from who's still billed (an act that transferred may have gone).
 */
export async function removeFromStandingLineup(tx: Tx, residencyId: string, names: string[]) {
	const r = await tx.residency.findUniqueOrThrow({ where: { id: residencyId }, select: { lineup: true, source: true, rotatingAct: true } });
	const gone = new Set(names.map((n) => n.trim().toLowerCase()));
	const lineup = r.lineup.filter((n) => !gone.has(n.trim().toLowerCase()));
	return tx.residency.update({ where: { id: residencyId }, data: { lineup, claimType: claimFor(r.source, await lineupTransfers(r.rotatingAct ? [] : lineup, tx)) } });
}

/**
 * Add to a night's callNote — a new line, never over what's there (the sheet
 * import's NEEDS A CALL may be in it). A note puts the night on Wednesday's
 * call list; a call that confirms the night clears it, as today.
 */
export async function appendCallNote(tx: Tx, night: NightRef, note: string, who: Who) {
	const id = await rowFor(tx, night, who);
	const o = await tx.occurrence.findUniqueOrThrow({ where: { id }, select: { callNote: true } });
	if (o.callNote?.split('\n').includes(note)) return id;
	await tx.occurrence.update({ where: { id }, data: { callNote: [o.callNote, note].filter(Boolean).join('\n') } });
	return id;
}

/**
 * An act added to a night already on file, from the act's own word (the week
 * review's "Add [act] to this night"): their name joins the lineup. Not a
 * confirmation: lastConfirmed, the status and the source stay, and the claim is
 * re-derived from who's now billed. On a standing night it goes on one date's
 * row ("this week only"), or on the rule's lineup (`everyWeek`) — never on a
 * rotating night's rule. If that row has to be made, it's made in the state the
 * date already reads (`dateConfirmed`), because a dated row's status decides the
 * date, and joining must neither confirm a lead nor undo a confirmation.
 */
export async function addActToNight(
	tx: Tx,
	night: { occurrenceId: string } | { residencyId: string; date: string; dateConfirmed: boolean; everyWeek: boolean },
	name: string,
	who: Who
): Promise<{ occurrenceId: string | null; residencyId: string | null; lineup: string[] }> {
	const withAct = (lineup: string[]) => (lineup.some((n) => n.trim().toLowerCase() === name.trim().toLowerCase()) ? lineup : [...lineup, name]);
	const onDated = async (id: string) => {
		const o = await tx.occurrence.findUniqueOrThrow({ where: { id }, select: { lineup: true, source: true, date: true, residencyId: true, residency: { select: RULE_ACTS } } });
		const lineup = withAct(lineupOn(o.residency, o.lineup, isoDate(o.date)));
		await tx.occurrence.update({ where: { id }, data: { lineup, claimType: claimFor(o.source, await lineupTransfers(lineup, tx)) } });
		return { occurrenceId: id, residencyId: o.residencyId, lineup };
	};
	if ('occurrenceId' in night) return onDated(night.occurrenceId);

	const r = await tx.residency.findUniqueOrThrow({
		where: { id: night.residencyId },
		select: { venueId: true, eventName: true, category: true, lineup: true, source: true, rotatingAct: true, lastConfirmed: true }
	});
	// "Every week": the standing lineup — never a rotating night's (its act is that date's).
	if (night.everyWeek && !r.rotatingAct) {
		const lineup = withAct(r.lineup);
		await tx.residency.update({ where: { id: night.residencyId }, data: { lineup, claimType: claimFor(r.source, await lineupTransfers(lineup, tx)) } });
		return { occurrenceId: null, residencyId: night.residencyId, lineup };
	}
	// This week only, or a rotating night's act: that date's row if there is one, else one in the state the date reads now.
	const found = await tx.occurrence.findFirst({ where: { residencyId: night.residencyId, date: asDate(night.date) }, select: { id: true, status: true } });
	if (found?.status === 'CANCELLED') throw new Invalid(`${r.eventName} is off on ${night.date} — nothing to add the act to.`);
	if (found) return onDated(found.id);
	let id = `${night.residencyId}-${night.date}`;
	if (await tx.occurrence.findUnique({ where: { id } })) id = `${id}-act`;
	const lineup = withAct(r.lineup);
	await tx.occurrence.create({
		data: {
			id,
			venueId: r.venueId,
			residencyId: night.residencyId,
			date: asDate(night.date),
			eventName: r.eventName,
			category: r.category,
			lineup,
			source: r.source,
			claimType: claimFor(r.source, await lineupTransfers(lineup, tx)),
			...(night.dateConfirmed ? { status: 'CONFIRMED', confirmedOn: r.lastConfirmed ?? who.now, confirmedBy: who.by ?? CALLER_NAME } : { status: 'LEAD' })
		}
	});
	return { occurrenceId: id, residencyId: night.residencyId, lineup };
}
