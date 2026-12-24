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
import { lineupTransfers, ruleTransfers } from './provenance.js';
import { Invalid, slug } from './forms.js';
import { asDate, isoDate, loadWeek } from './register.js';
import { mondayOf } from '../build/add.js';
import { anchorFor, claimLineupOn, lineupOn, ruleActs, ruleLineupOn, type RuleActs } from '../build/actsOn.js';
import { savePrices, type ParsedPrice } from './price.js';
import { addPerks, type ParsedPerk } from './perks.js';

/** What a standing night's act needs — its lineup, and for acts that take turns, the rotation and the rule's dates — read for actsOn.ts. */
export const RULE_ACTS = {
	lineup: true,
	rotatingAct: true,
	rotation: true,
	rotationAnchor: true,
	dayOfWeek: true,
	recurrence: true,
	anchorDate: true,
	monthlyOrdinal: true
} as const;

/**
 * The provenance a write stores: the source after this report (attendance is
 * never overwritten by hearsay — sourceAfter), and the claim derived from it
 * and the lineup the row will bill (claimFor). No caller picks either.
 */
export async function provenance(tx: Tx, billed: string[], stored: Source | null, reported: Source) {
	const kept = sourceAfter(stored, reported);
	return { source: kept, claimType: claimFor(kept, await lineupTransfers(billed, tx)) };
}

/** A standing night's own provenance: as provenance(), its claim judged on every turn when acts take turns (ruleTransfers). */
export async function ruleProvenance(tx: Tx, rule: RuleActs, stored: Source | null, reported: Source) {
	const kept = sourceAfter(stored, reported);
	return { source: kept, claimType: claimFor(kept, await ruleTransfers(rule, tx)) };
}

/**
 * A confirmed date of a night whose acts take turns carries that turn's act on
 * its own row: what public_events (confirmed dated rows only) bills, and why a
 * later re-anchor moves only the dates not yet confirmed. Called by every
 * confirm path; a row with its own lineup (a swap) is left as it is.
 */
export async function fillTurn(tx: Tx, occurrenceId: string) {
	const o = await tx.occurrence.findUniqueOrThrow({ where: { id: occurrenceId }, select: { status: true, lineup: true, date: true, residency: { select: RULE_ACTS } } });
	if (o.status !== 'CONFIRMED' || o.lineup.length || !o.residency?.rotation.length) return;
	const lineup = ruleLineupOn(ruleActs(o.residency), isoDate(o.date));
	if (lineup.length) await tx.occurrence.update({ where: { id: occurrenceId }, data: { lineup } });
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
	o: { reported: Source; stored: Source | null; rule: RuleActs; now: Date; data?: Prisma.ResidencyUncheckedUpdateInput }
) {
	return tx.residency.update({
		where,
		data: { ...o.data, lastConfirmed: o.now, ...(await ruleProvenance(tx, o.rule, o.stored, o.reported)) }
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
	await fillTurn(tx, id); // confirmed: a rotation night's date carries its turn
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
		const r = await tx.residency.findUniqueOrThrow({ where: { id: night.residencyId }, select: { venueId: true, source: true, ...RULE_ACTS } });
		const rule = await confirmStanding(tx, { id: night.residencyId, venueId: r.venueId }, { reported: who.reported, stored: r.source, rule: ruleActs(r), now: who.now });
		const dated = await tx.occurrence.findFirst({ where: { residencyId: night.residencyId, date: asDate(night.date), status: { not: 'CANCELLED' } }, select: { id: true } });
		if (dated) await confirmNight(tx, { occurrenceId: dated.id }, who);
		return rule;
	}
	const o = await tx.occurrence.findUniqueOrThrow({ where: { id: night.occurrenceId }, select: { source: true, lineup: true, date: true, residency: { select: RULE_ACTS } } });
	const billed = claimLineupOn(o.residency && ruleActs(o.residency), o.lineup, isoDate(o.date));
	const done = await tx.occurrence.update({
		where: { id: night.occurrenceId },
		data: { status: 'CONFIRMED', confirmedOn: who.now, confirmedBy: who.by ?? CALLER_NAME, ...(await provenance(tx, billed, o.source, who.reported)) }
	});
	await fillTurn(tx, night.occurrenceId);
	return done;
}

/**
 * A time: its start, its end, or both ("8–11pm"); a part not given is left as
 * it is. This date only (a dated row), or the standing night's own (every week).
 */
export async function setTime(tx: Tx, night: NightRef, startTime: string | null, endTime: string | null, scope: 'date' | 'standing', who: Who) {
	const data = { ...(startTime && { startTime }), ...(endTime && { endTime }) };
	if (scope === 'standing') {
		if (!('residencyId' in night)) throw new Error('Only a standing night has a time every week.');
		return tx.residency.update({ where: { id: night.residencyId }, data });
	}
	const id = await rowFor(tx, night, who);
	return tx.occurrence.update({ where: { id }, data });
}

/** The price on file for a night's date: the date's own price rows, else the standing night's. Read only. */
export async function pricesOn(tx: Tx, night: NightRef) {
	const select = { label: true, amount: true, timing: true, perTable: true, seats: true } as const;
	if ('occurrenceId' in night) return tx.price.findMany({ where: { occurrenceId: night.occurrenceId }, select, orderBy: { sortOrder: 'asc' } });
	const dated = await tx.occurrence.findFirst({ where: { residencyId: night.residencyId, date: asDate(night.date), status: { not: 'CANCELLED' } }, select: { id: true } });
	const own = dated ? await tx.price.findMany({ where: { occurrenceId: dated.id }, select, orderBy: { sortOrder: 'asc' } }) : [];
	return own.length ? own : tx.price.findMany({ where: { residencyId: night.residencyId }, select, orderBy: { sortOrder: 'asc' } });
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

// ─── Acts that take turns: the two answers when the order and the week disagree ───

const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

async function rotationOf(tx: Tx, residencyId: string, act: string) {
	const r = await tx.residency.findUniqueOrThrow({ where: { id: residencyId }, select: { eventName: true, ...RULE_ACTS } });
	if (!r.rotation.some((n) => same(n, act))) throw new Invalid(`${act} isn’t one of the acts that take turns on ${r.eventName}.`);
	return { r, rule: ruleActs(r) };
}

/** "Swap this week only": another of the night's acts on that date — its own row's lineup; the order is untouched. */
export async function swapTurn(tx: Tx, night: { residencyId: string; date: string }, act: string, who: Who) {
	const { rule } = await rotationOf(tx, night.residencyId, act);
	return setDateLineup(tx, night, [act, ...rule.lineup.filter((n) => !same(n, act))], who);
}

/**
 * "The order has moved": re-anchor so `date` is `act`'s turn; every later week
 * follows. Dates already confirmed keep the act written on them (fillTurn);
 * `date`'s own row, if it carries the old turn, takes the new one.
 */
export async function reanchor(tx: Tx, night: { residencyId: string; date: string }, act: string) {
	const { r, rule } = await rotationOf(tx, night.residencyId, act);
	const anchor = anchorFor(rule, night.date, act);
	await tx.residency.update({ where: { id: night.residencyId }, data: { rotationAnchor: asDate(anchor) } });
	const row = await tx.occurrence.findFirst({ where: { residencyId: night.residencyId, date: asDate(night.date), status: { not: 'CANCELLED' } }, select: { id: true, lineup: true } });
	if (row?.lineup.length && r.rotation.some((n) => same(n, row.lineup[0])) && !same(row.lineup[0], act))
		await tx.occurrence.update({ where: { id: row.id }, data: { lineup: [act, ...row.lineup.slice(1).filter((n) => !same(n, act))] } });
	return anchor;
}

// ─── Off a date, and its Undo ───────────────────────────────────────────
// One path for every screen that takes a date off (the week review, /add, a
// night's own pages). Each Off is a DateOff row, kept for good: who said it,
// why, and the date as it was, which is what Undo puts back. Nothing here is
// public: public_events only stops listing the date.

export type OffSaidByName = 'VENUE' | 'ACT' | 'FLYER' | 'US';
export type OffWord = { reason: string; saidBy: OffSaidByName; via: 'week-review' | 'add' | 'night-page'; source?: Source | null };
/** The source an Off is heard from, by who said it — as /calls records a venue's word (OWNER). Us: no new source. */
export const OFF_SOURCE: Record<OffSaidByName, Source | null> = { VENUE: 'OWNER', ACT: 'ACT', FLYER: 'FLYER', US: null };
type Before = { status: 'LEAD' | 'CONFIRMED' | 'CHANGED'; confirmedOn: string | null; confirmedBy: string | null };

/** Whether a standing night's date reads confirmed now (no row of its own yet), as the Build reads it. */
async function standingReadsConfirmed(tx: Tx, residencyId: string, date: string) {
	const { rows } = await loadWeek(mondayOf(date), tx);
	const row = rows.find((r) => r.kind === 'STANDING' && r.residencyId === residencyId && r.date === date);
	return !!row && (row.state === 'publishable' || row.state === 'needs-time');
}

/**
 * Off that date: its row CANCELLED — the standing night drops out that date,
 * every other date and the standing night itself untouched. A date with no row
 * of its own gets one, made CANCELLED, never confirmed: no confirmedOn, so it
 * counts as no confirmation. What the date read before (confirmed or a lead)
 * is kept on the Off for Undo. A date already off is left as it is.
 */
export async function cancelDate(tx: Tx, night: NightRef, who: Who, word: OffWord) {
	const reason = word.reason.trim();
	if (!reason) throw new Invalid('Say why it’s off — a short reason.');
	const found =
		'occurrenceId' in night
			? await tx.occurrence.findUniqueOrThrow({ where: { id: night.occurrenceId }, select: { id: true, status: true, confirmedOn: true, confirmedBy: true, residencyId: true, date: true } })
			: await tx.occurrence.findFirst({ where: { residencyId: night.residencyId, date: asDate(night.date) }, select: { id: true, status: true, confirmedOn: true, confirmedBy: true, residencyId: true, date: true } });
	if (found?.status === 'CANCELLED') return { id: found.id, offId: null };
	let id: string;
	let before: Before;
	let residencyId: string | null;
	let date: string;
	if (found) {
		({ id, residencyId } = found);
		date = isoDate(found.date);
		before = { status: found.status, confirmedOn: found.confirmedOn?.toISOString() ?? null, confirmedBy: found.confirmedBy };
		await tx.occurrence.update({ where: { id }, data: { status: 'CANCELLED' } });
	} else {
		const n = night as { residencyId: string; date: string };
		({ residencyId, date } = n);
		const r = await tx.residency.findUniqueOrThrow({ where: { id: n.residencyId }, select: { venueId: true, eventName: true, category: true, source: true, claimType: true, lastConfirmed: true } });
		before = (await standingReadsConfirmed(tx, n.residencyId, n.date))
			? { status: 'CONFIRMED', confirmedOn: r.lastConfirmed?.toISOString() ?? null, confirmedBy: null }
			: { status: 'LEAD', confirmedOn: null, confirmedBy: null };
		id = `${n.residencyId}-${n.date}`;
		if (await tx.occurrence.findUnique({ where: { id } })) id = `${id}-off`;
		// Carries nothing of its own — every blank field still falls through to the rule.
		await tx.occurrence.create({
			data: { id, venueId: r.venueId, residencyId: n.residencyId, date: asDate(n.date), eventName: r.eventName, category: r.category, source: r.source, claimType: r.claimType, status: 'CANCELLED' }
		});
	}
	const off = await tx.dateOff.create({
		data: {
			occurrenceId: id,
			residencyId,
			date: asDate(date),
			reason,
			saidBy: word.saidBy,
			source: word.source !== undefined ? word.source : OFF_SOURCE[word.saidBy],
			via: word.via,
			before,
			madeForOff: !found,
			offAt: who.now,
			offBy: who.by ?? CALLER_NAME
		},
		select: { id: true }
	});
	return { id, offId: off.id };
}

/**
 * Undo an Off: the date back as it was before it (confirmed or a lead, with
 * the confirmation it had), its time, price and lineup as they are. The Off
 * stays in the history, marked undone, by whom and when. Only a date's latest
 * Off, and only while the date is still off.
 */
export async function undoOff(tx: Tx, offId: string, who: { now: Date; by?: string }) {
	const off = await tx.dateOff.findUnique({ where: { id: offId }, include: { occurrence: { select: { status: true } } } });
	if (!off) throw new Invalid('That Off isn’t on file — reload.');
	if (off.undoneAt) throw new Invalid('That Off was already undone.');
	if (off.occurrence.status !== 'CANCELLED') throw new Invalid('That date isn’t off any more — nothing to undo.');
	const later = await tx.dateOff.findFirst({ where: { occurrenceId: off.occurrenceId, offAt: { gt: off.offAt } }, select: { id: true } });
	if (later) throw new Invalid('A later Off of that date is the one to undo.');
	const b = off.before as Before;
	await tx.occurrence.update({
		where: { id: off.occurrenceId },
		data: { status: b.status, confirmedOn: b.confirmedOn ? new Date(b.confirmedOn) : null, confirmedBy: b.confirmedBy }
	});
	await fillTurn(tx, off.occurrenceId); // back on and confirmed: a rotation date carries its turn again
	await tx.dateOff.update({ where: { id: offId }, data: { undoneAt: who.now, undoneBy: who.by ?? CALLER_NAME } });
	return off.occurrenceId;
}

/**
 * An act no longer plays a standing night: their name off its lineup. Not a
 * confirmation of the night — lastConfirmed and the source stay; the claim is
 * re-derived from who's still billed (an act that transferred may have gone).
 */
export async function removeFromStandingLineup(tx: Tx, residencyId: string, names: string[]) {
	const r = await tx.residency.findUniqueOrThrow({ where: { id: residencyId }, select: { source: true, ...RULE_ACTS } });
	const gone = new Set(names.map((n) => n.trim().toLowerCase()));
	const lineup = r.lineup.filter((n) => !gone.has(n.trim().toLowerCase()));
	return tx.residency.update({ where: { id: residencyId }, data: { lineup, claimType: claimFor(r.source, await ruleTransfers(ruleActs({ ...r, lineup }), tx)) } });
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
		const lineup = withAct(lineupOn(o.residency && ruleActs(o.residency), o.lineup, isoDate(o.date)));
		await tx.occurrence.update({ where: { id }, data: { lineup, claimType: claimFor(o.source, await lineupTransfers(lineup, tx)) } });
		return { occurrenceId: id, residencyId: o.residencyId, lineup };
	};
	if ('occurrenceId' in night) return onDated(night.occurrenceId);

	const r = await tx.residency.findUniqueOrThrow({
		where: { id: night.residencyId },
		select: { venueId: true, eventName: true, category: true, source: true, lastConfirmed: true, ...RULE_ACTS }
	});
	const rule = ruleActs(r);
	// "Every week": the standing lineup — never a rotating night's (its act is that date's).
	if (night.everyWeek && !r.rotatingAct) {
		const lineup = withAct(r.lineup);
		await tx.residency.update({ where: { id: night.residencyId }, data: { lineup, claimType: claimFor(r.source, await ruleTransfers({ ...rule, lineup }, tx)) } });
		return { occurrenceId: null, residencyId: night.residencyId, lineup };
	}
	// This week only, or a rotating night's act: that date's row if there is one, else one in the state the date reads now.
	const found = await tx.occurrence.findFirst({ where: { residencyId: night.residencyId, date: asDate(night.date) }, select: { id: true, status: true } });
	if (found?.status === 'CANCELLED') throw new Invalid(`${r.eventName} is off on ${night.date} — nothing to add the act to.`);
	if (found) return onDated(found.id);
	let id = `${night.residencyId}-${night.date}`;
	if (await tx.occurrence.findUnique({ where: { id } })) id = `${id}-act`;
	const lineup = withAct(ruleLineupOn(rule, night.date)); // that date's billing — whose turn it is, on a rotation — plus the act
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

/** An offer as a sender or a flyer names it: "Half-price cocktails", before 9pm, until a date. */
export interface OfferIn {
	kind: string; //            DRINK · FOOD · ENTRY · THEME · OTHER
	label: string;
	condition: string | null;
	until: string | null; //    YYYY-MM-DD, its last day; null = until told otherwise
}

/**
 * An offer added to a night already on file (the week review's "Add offer", a
 * flyer's "Attach + add"). A one-off's own offers; a standing night's every
 * week (`everyWeek`), else that date's row — made, if need be, in the state the
 * date already reads, so an offer neither confirms a lead nor undoes a
 * confirmation. The same offer already there is not added twice. `heard`: the
 * sender said so (its own confirmation, as on a call); a flyer's isn't one.
 */
export async function addOfferToNight(
	tx: Tx,
	night: { occurrenceId: string } | { residencyId: string; date: string; dateConfirmed: boolean; everyWeek: boolean },
	offer: OfferIn,
	who: Who & { heard: boolean }
): Promise<{ occurrenceId: string | null; residencyId: string | null; added: boolean }> {
	const perk = {
		id: null,
		kind: offer.kind as ParsedPerk['kind'],
		label: offer.label.trim(),
		condition: offer.condition?.trim() || null,
		activeUntil: offer.until ? asDate(offer.until) : null,
		sortOrder: 0,
		scope: null,
		confirmed: who.heard
	};
	const heard = who.heard ? { at: who.now, by: who.by ?? CALLER_NAME } : null;
	const on = async (parent: { occurrenceId: string } | { residencyId: string }) => ({
		occurrenceId: 'occurrenceId' in parent ? parent.occurrenceId : null,
		residencyId: 'residencyId' in parent ? parent.residencyId : null,
		added: (await addPerks(tx, parent, [perk], heard)) > 0
	});
	if ('occurrenceId' in night) return on({ occurrenceId: night.occurrenceId });
	if (night.everyWeek) return on({ residencyId: night.residencyId });

	const found = await tx.occurrence.findFirst({ where: { residencyId: night.residencyId, date: asDate(night.date) }, select: { id: true, status: true } });
	if (found?.status === 'CANCELLED') throw new Invalid(`That night is off on ${night.date} — nothing to add the offer to.`);
	if (found) return { ...(await on({ occurrenceId: found.id })), residencyId: night.residencyId };
	const r = await tx.residency.findUniqueOrThrow({ where: { id: night.residencyId }, select: { venueId: true, eventName: true, category: true, source: true, claimType: true, lastConfirmed: true } });
	let id = `${night.residencyId}-${night.date}`;
	if (await tx.occurrence.findUnique({ where: { id } })) id = `${id}-offer`;
	// Nothing of its own but the offer: every other field falls through to the standing night.
	await tx.occurrence.create({
		data: {
			id,
			venueId: r.venueId,
			residencyId: night.residencyId,
			date: asDate(night.date),
			eventName: r.eventName,
			category: r.category,
			source: r.source,
			claimType: r.claimType,
			...(night.dateConfirmed ? { status: 'CONFIRMED', confirmedOn: r.lastConfirmed ?? who.now, confirmedBy: who.by ?? CALLER_NAME } : { status: 'LEAD' })
		}
	});
	if (night.dateConfirmed) await fillTurn(tx, id);
	return { ...(await on({ occurrenceId: id })), residencyId: night.residencyId };
}
