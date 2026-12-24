// Off one date of a night, and Undo — through settle.ts only, against the dev
// database, every test rolled back. Run with caffeinate (long runs and sleep
// don't mix): node --import ./scripts/test-db.mjs --test --test-concurrency=1 tests/dateoff.db.test.ts

import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { createPrisma, type Tx } from '../src/lib/server/db.ts';
import { addDays, kampalaToday, nextMonday } from '../src/lib/build/week.ts';
import { cancelDate, undoOff } from '../src/lib/server/settle.ts';
import { offDateForm, offStandingForm, offsOfDate, offsOfStanding, undoForm } from '../src/lib/server/offs.ts';
import { loadWeek } from '../src/lib/server/register.ts';
import { turnOn, ruleActs } from '../src/lib/build/actsOn.ts';
import { RULE_ACTS } from '../src/lib/server/settle.ts';
import { use, reset, disconnect } from './support/prisma.ts';
import { guard } from './support/guard.ts';

const db = createPrisma(process.env.DIRECT_URL ?? process.env.DATABASE_URL!);
after(async () => {
	await db.$disconnect();
	await disconnect();
});

class Rollback extends Error {}
async function rolledBack(fn: (tx: Tx) => Promise<void>) {
	await db
		.$transaction(
			async (tx) => {
				await guard(tx);
				use(tx);
				try {
					await fn(tx);
				} finally {
					reset();
				}
				throw new Rollback();
			},
			{ timeout: 240_000, maxWait: 20_000 }
		)
		.catch((e) => {
			if (!(e instanceof Rollback)) throw e;
		});
}

const week = nextMonday(kampalaToday());
const fri = addDays(week, 4);
const sun = addDays(week, 6);
const asDate = (d: string) => new Date(`${d}T00:00:00Z`);
// A fresh time each call, as each click is: "the latest Off" is by time.
const who = { reported: 'OWNER' as const, get now() { return new Date(); }, by: 'TEST' };
const form = (o: Record<string, string>) => {
	const f = new FormData();
	for (const [k, v] of Object.entries(o)) f.append(k, v);
	return f;
};

const VENUE = 'zz-off-lounge';
const R = 'zz-off-fridays'; //   a standing Friday, confirmed two days ago
const RL = 'zz-off-lead'; //     a standing Friday nobody has confirmed
const ROT = 'zz-off-sundays'; // a Sunday whose two bands take turns
const O = 'zz-off-oneoff'; //    a one-off, confirmed, with its own time and price

async function seed(tx: Tx) {
	await tx.venue.create({ data: { id: VENUE, name: 'ZZ Off Lounge', zoneName: 'KOLOLO' } });
	const confirmed = new Date(Date.now() - 2 * 86_400_000);
	await tx.residency.create({
		data: { id: R, venueId: VENUE, eventName: 'ZZ Off Fridays', category: 'LIVE_BAND', dayOfWeek: 5, register: 'SOCIAL', startTime: '21:00', lineup: ['ZZ Off Band'], source: 'OWNER', lastConfirmed: confirmed }
	});
	await tx.residency.create({ data: { id: RL, venueId: VENUE, eventName: 'ZZ Lead Fridays', category: 'DJ', dayOfWeek: 5, register: 'SOCIAL', startTime: '22:00', lineup: ['ZZ Lead DJ'] } });
	await tx.residency.create({
		data: { id: ROT, venueId: VENUE, eventName: 'ZZ Turn Sundays', category: 'LIVE_BAND', dayOfWeek: 7, register: 'SOCIAL', startTime: '20:00', rotation: ['ZZ Band A', 'ZZ Band B'], rotationAnchor: asDate(sun), lastConfirmed: confirmed, source: 'OWNER' }
	});
	await tx.occurrence.create({
		data: { id: O, venueId: VENUE, date: asDate(fri), eventName: 'ZZ Off One-off', category: 'DJ', register: 'SOCIAL', startTime: '23:00', lineup: ['ZZ Guest'], status: 'CONFIRMED', confirmedOn: confirmed, confirmedBy: 'YSM', source: 'PROMOTER' }
	});
	await tx.price.create({ data: { occurrenceId: O, label: 'Entry', amount: 20000, sortOrder: 0 } });
}

const standingSnapshot = (tx: Tx, id: string) =>
	tx.residency.findUniqueOrThrow({ where: { id }, select: { startTime: true, endTime: true, lineup: true, rotation: true, rotationAnchor: true, dayOfWeek: true, lastConfirmed: true, source: true, active: true, prices: true, perks: true } });

test('1 Off a standing date with no row: a row made CANCELLED, never confirmed; the standing night untouched; the date gone from the build and public_events', () =>
	rolledBack(async (tx) => {
		await seed(tx);
		const standing = await standingSnapshot(tx, R);
		assert.ok((await loadWeek(week, tx)).rows.some((r) => r.residencyId === R && r.date === fri), 'on before the Off');
		const { id, offId } = await cancelDate(tx, { residencyId: R, date: fri }, who, { reason: 'Closed for a private event', saidBy: 'VENUE', via: 'night-page' });
		const o = await tx.occurrence.findUniqueOrThrow({ where: { id } });
		assert.deepEqual([o.status, o.confirmedOn, o.confirmedBy, o.lineup, o.startTime], ['CANCELLED', null, null, [], null], 'no confirmation stamped; nothing of its own');
		const off = await tx.dateOff.findUniqueOrThrow({ where: { id: offId! } });
		assert.deepEqual([off.reason, off.saidBy, off.source, off.via, off.madeForOff, off.residencyId], ['Closed for a private event', 'VENUE', 'OWNER', 'night-page', true, R]);
		assert.equal((off.before as { status: string }).status, 'CONFIRMED', 'the date read confirmed before');
		assert.deepEqual(await standingSnapshot(tx, R), standing, 'the standing night is untouched');
		assert.ok(!(await loadWeek(week, tx)).rows.some((r) => r.residencyId === R && r.date === fri), 'gone from the build that date');
		assert.ok((await loadWeek(addDays(week, 7), tx)).rows.some((r) => r.residencyId === R), 'the next week still runs');
		const listed = await tx.$queryRaw<{ id: string }[]>`SELECT "id" FROM public_events WHERE "id" IN (${id}, ${O})`;
		assert.deepEqual(listed.map((x) => x.id), [O], 'the off Friday is not public; the one-off that date still is');
		// Off again: already off — nothing new.
		assert.deepEqual(await cancelDate(tx, { residencyId: R, date: fri }, who, { reason: 'again', saidBy: 'US', via: 'night-page' }), { id, offId: null });
	}));

test('2 an Off needs a reason and who said it; without, nothing is written', () =>
	rolledBack(async (tx) => {
		await seed(tx);
		await assert.rejects(cancelDate(tx, { occurrenceId: O }, who, { reason: '   ', saidBy: 'VENUE', via: 'night-page' }), /Say why it’s off/);
		await assert.rejects(offDateForm(O, form({ offReason: '', offSaidBy: 'VENUE' })), /Say why it’s off/);
		await assert.rejects(offDateForm(O, form({ offReason: 'rained off', offSaidBy: '' })), /Who said it’s off/);
		assert.equal((await tx.occurrence.findUniqueOrThrow({ where: { id: O } })).status, 'CONFIRMED');
		assert.equal(await tx.dateOff.count({ where: { occurrenceId: O } }), 0);
	}));

test('3 Undo puts a dated night back as it was — confirmed, its confirmation, time, price and lineup — and the Off stays in the history, undone, by whom', () =>
	rolledBack(async (tx) => {
		await seed(tx);
		const before = await tx.occurrence.findUniqueOrThrow({ where: { id: O }, include: { prices: true } });
		await offDateForm(O, form({ offReason: 'DJ is ill', offSaidBy: 'ACT' }));
		const [off] = await offsOfDate(O, 'CANCELLED', tx);
		assert.deepEqual([off.reason, off.saidBy, off.undoable], ['DJ is ill', 'ACT', true]);
		assert.equal((await tx.dateOff.findUniqueOrThrow({ where: { id: off.id } })).source, 'ACT');
		await undoForm(form({ offId: off.id }), { occurrenceId: O });
		const back = await tx.occurrence.findUniqueOrThrow({ where: { id: O }, include: { prices: true } });
		assert.deepEqual(
			[back.status, back.confirmedOn, back.confirmedBy, back.startTime, back.lineup, back.source, back.prices.map((p) => p.amount)],
			[before.status, before.confirmedOn, before.confirmedBy, before.startTime, before.lineup, before.source, before.prices.map((p) => p.amount)]
		);
		const kept = await tx.dateOff.findUniqueOrThrow({ where: { id: off.id } });
		assert.ok(kept.undoneAt && kept.undoneBy, 'undone, by whom and when — not deleted');
		await assert.rejects(undoOff(tx, off.id, who), /already undone/);
		const again = await offsOfDate(O, 'CONFIRMED', tx);
		assert.equal(again[0].undoable, false);
	}));

test('4 Undo of a row made only for the Off: back to what the date read — a lead stays a lead, a confirmed date its own confirmation, never "confirmed now"', () =>
	rolledBack(async (tx) => {
		await seed(tx);
		const lastConfirmed = (await tx.residency.findUniqueOrThrow({ where: { id: R } })).lastConfirmed;
		const c = await cancelDate(tx, { residencyId: R, date: fri }, who, { reason: 'Power cut', saidBy: 'VENUE', via: 'night-page' });
		const l = await cancelDate(tx, { residencyId: RL, date: fri }, who, { reason: 'Owner away', saidBy: 'US', via: 'night-page' });
		await undoOff(tx, c.offId!, who);
		await undoOff(tx, l.offId!, who);
		const confirmed = await tx.occurrence.findUniqueOrThrow({ where: { id: c.id } });
		const lead = await tx.occurrence.findUniqueOrThrow({ where: { id: l.id } });
		assert.deepEqual([confirmed.status, confirmed.confirmedOn?.toISOString()], ['CONFIRMED', lastConfirmed?.toISOString()]);
		assert.deepEqual([lead.status, lead.confirmedOn], ['LEAD', null]);
		const rows = (await loadWeek(week, tx)).rows;
		assert.ok(rows.some((r) => r.residencyId === R && r.date === fri), 'back in the build');
		assert.equal((await tx.dateOff.findUniqueOrThrow({ where: { id: l.offId! } })).source, null, 'us: no new source');
	}));

test('5 a turn-taking night: the picker says whose turn each date is; an Off still uses the turn', () =>
	rolledBack(async (tx) => {
		await seed(tx);
		const rule = ruleActs(await tx.residency.findUniqueOrThrow({ where: { id: ROT }, select: RULE_ACTS }));
		const next = addDays(sun, 7);
		const turnAfter = turnOn(rule, next);
		const { dates } = await offsOfStanding(ROT, kampalaToday(), tx);
		const d = dates.find((x) => x.date === sun)!;
		assert.equal(d.turn, turnOn(rule, sun));
		await offStandingForm(ROT, form({ offDate: sun, offReason: 'Venue closed for Christmas', offSaidBy: 'VENUE' }));
		const rule2 = ruleActs(await tx.residency.findUniqueOrThrow({ where: { id: ROT }, select: RULE_ACTS }));
		assert.equal(turnOn(rule2, next), turnAfter, 'the next Sunday is still the next act’s turn');
		const after = await offsOfStanding(ROT, kampalaToday(), tx);
		assert.equal(after.dates.find((x) => x.date === sun)!.off, true);
		assert.deepEqual(after.offs.map((o) => [o.date, o.reason]), [[sun, 'Venue closed for Christmas']], 'listed under the dates, with Undo');
	}));

test('6 a standing night’s page offers only dates it runs; an Off from it or from another night is refused', () =>
	rolledBack(async (tx) => {
		await seed(tx);
		await assert.rejects(offStandingForm(R, form({ offDate: addDays(fri, 1), offReason: 'x', offSaidBy: 'US' })), /doesn’t run on that date/);
		const c = await cancelDate(tx, { residencyId: RL, date: fri }, who, { reason: 'x', saidBy: 'US', via: 'night-page' });
		await assert.rejects(undoForm(form({ offId: c.offId! }), { residencyId: R }), /isn’t one of this night’s/);
		await assert.rejects(undoForm(form({ offId: c.offId! }), { occurrenceId: O }), /isn’t one of this night’s/);
	}));

test('7 a flyer’s Off records FLYER; a date already off keeps its record; nothing is ever deleted', () =>
	rolledBack(async (tx) => {
		await seed(tx);
		const rowsBefore = await tx.occurrence.count({ where: { venueId: VENUE } });
		const c = await cancelDate(tx, { occurrenceId: O }, who, { reason: '“No show this Sunday” on their flyer', saidBy: 'FLYER', via: 'night-page' });
		assert.equal((await tx.dateOff.findUniqueOrThrow({ where: { id: c.offId! } })).source, 'FLYER');
		assert.equal((await tx.occurrence.findUniqueOrThrow({ where: { id: O } })).source, 'PROMOTER', 'the date’s own source stays');
		await undoOff(tx, c.offId!, who);
		const c2 = await cancelDate(tx, { occurrenceId: O }, who, { reason: 'Off after all', saidBy: 'VENUE', via: 'night-page' });
		await assert.rejects(undoOff(tx, c.offId!, who), /already undone/);
		assert.equal((await offsOfDate(O, 'CANCELLED', tx)).filter((o) => o.undoable).map((o) => o.id)[0], c2.offId);
		assert.equal(await tx.dateOff.count({ where: { occurrenceId: O } }), 2, 'both Offs kept');
		assert.equal(await tx.occurrence.count({ where: { venueId: VENUE } }), rowsBefore, 'no row deleted');
	}));
