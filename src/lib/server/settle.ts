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
import { slug } from './forms.js';
import { asDate } from './register.js';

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
