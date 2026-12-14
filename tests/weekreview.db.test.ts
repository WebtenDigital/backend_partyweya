// npm run test:db — the WhatsApp week review's apply step (applyBlock,
// addNight) against the dev database: every action, the claim rules, the
// booking line that can only add leads, the callNote a disagreement appends,
// and the InboxSettlement each write leaves with its evidence. Every test
// builds its own venues, act, contacts and messages and rolls them back.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { createPrisma, type Tx } from '../src/lib/server/db.ts';
import { addDays, kampalaToday, nextMonday } from '../src/lib/build/week.ts';
import { applyBlock, addNight, loadReview, whyByVenue } from '../src/lib/server/weekreview.ts';
import type { Choice } from '../src/lib/inbox/weekreview.ts';
import { venueNote } from '../src/lib/server/import.ts';
import { use, reset, disconnect } from './support/prisma.ts';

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
const wed = addDays(week, 2);
const fri = addDays(week, 4);
const sat = addDays(week, 5);
const asDate = (d: string) => new Date(`${d}T00:00:00Z`);

// Numbers no real contact has (+999 is no country).
const ACT = '+999100000001'; //       the band's leader, attached by hand
const OWNER = '+999100000002'; //     the lounge's owner, attached by hand with a name
const NAMELESS = '+999100000003'; //  attached to the lounge, nobody named on it
const BOOKING = '+999100000004'; //   only the Saturday's booking line in the register

const R1 = 'zz-wr-fridays'; //  the lounge's Friday, billing the band and its keys player
const R2 = 'zz-wr-saturdays'; // the lounge's Saturday, someone else's night
const O1 = 'zz-wr-wednesday'; // a one-off at the other venue, billing the band by its alias
const key = { fri: `${R1}|${fri}`, sat: `${R2}|${sat}`, wed: O1 };

let sent = 0;
async function message(tx: Tx, phone: string, direction: 'IN' | 'OUT_ECHO' = 'IN') {
	const at = new Date(Date.parse(`${week}T09:00:00+03:00`) + sent * 1000); // Monday morning, a second apart
	const m = await tx.inboxMessage.create({
		data: { telnyxEventId: `zz-wr-${++sent}`, direction, contactPhone: phone, eventType: 'message.received', kind: 'TEXT', text: 'about this week', sentAt: at, receivedAt: at, raw: {} }
	});
	return m.id;
}

async function seed(tx: Tx) {
	await tx.venue.create({ data: { id: 'zz-wr-lounge', name: 'ZZ Review Lounge', zoneName: 'KOLOLO' } });
	await tx.venue.create({ data: { id: 'zz-wr-hall', name: 'ZZ Review Hall', zoneName: 'CBD' } });
	await tx.act.create({ data: { id: 'zz-wr-band', name: 'ZZ Review Band', aliases: ['ZZ The Review Band'] } });
	await tx.residency.create({
		data: { id: R1, venueId: 'zz-wr-lounge', eventName: 'ZZ Live Fridays', category: 'LIVE_BAND', dayOfWeek: 5, register: 'SOCIAL', startTime: '21:00', lineup: ['ZZ Review Band', 'ZZ Keys'] }
	});
	await tx.residency.create({
		data: { id: R2, venueId: 'zz-wr-lounge', eventName: 'ZZ Saturday Session', category: 'DJ', dayOfWeek: 6, register: 'HIGH_ENERGY', startTime: '22:00', lineup: ['ZZ Somebody Else'], bookingPhone: BOOKING }
	});
	await tx.occurrence.create({
		data: { id: O1, venueId: 'zz-wr-hall', date: asDate(wed), eventName: 'ZZ Midweek Show', category: 'LIVE_BAND', startTime: '20:00', lineup: ['ZZ The Review Band'] }
	});
	await tx.inboxContact.createMany({
		data: [
			{ phone: ACT, actId: 'zz-wr-band', person: 'Moses', personRole: 'BAND_LEADER' },
			{ phone: OWNER, venueId: 'zz-wr-lounge', person: 'Grace', personRole: 'OWNER' },
			{ phone: NAMELESS, venueId: 'zz-wr-lounge' }
		]
	});
	const ids = { act: [await message(tx, ACT), await message(tx, ACT)], owner: [await message(tx, OWNER)], nameless: [await message(tx, NAMELESS)], booking: [await message(tx, BOOKING)] };
	await message(tx, ACT, 'OUT_ECHO'); // our own reply: never evidence, never marked reviewed
	return ids;
}

const pick = (k: string, action: Choice['action'], value = '', scope: Choice['scope'] = 'date'): Choice => ({ key: k, action, value, scope, ticked: true });
const settlements = (tx: Tx, phone: string) => tx.inboxSettlement.findMany({ where: { senderPhone: phone }, orderBy: { appliedAt: 'asc' } });
const dated = (tx: Tx, residencyId: string, date: string) => tx.occurrence.findFirst({ where: { residencyId, date: asDate(date) } });

test('who sees what: an act its billed nights anywhere (aliases too), a venue its own', () =>
	rolledBack(async (tx) => {
		await seed(tx);
		const { blocks } = await loadReview(week);
		const of = (p: string) => blocks.find((b) => b.sender.phone === p);
		assert.deepEqual(of(ACT)!.rows.map((r) => r.key), [key.wed, key.fri]);
		assert.deepEqual(of(OWNER)!.rows.map((r) => r.key), [key.fri, key.sat]);
		assert.deepEqual([of(ACT)!.sender.kind, of(OWNER)!.sender.kind, of(BOOKING)!.sender.kind, of(BOOKING)!.sender.via], ['act', 'venue', 'venue', 'register']);
	}));

test('Confirm: the standing confirmation with the act’s source, no dated row, and an InboxSettlement holding the IN message ids', () =>
	rolledBack(async (tx) => {
		const ids = await seed(tx);
		assert.equal(await applyBlock(week, ACT, [pick(key.fri, 'CONFIRM')]), 1);
		const r = await tx.residency.findUniqueOrThrow({ where: { id: R1 } });
		assert.ok(r.lastConfirmed, 'confirmed');
		assert.equal(r.source, 'ACT');
		assert.equal(await dated(tx, R1, fri), null, '"same" makes no dated row');
		const [s] = await settlements(tx, ACT);
		assert.deepEqual(
			{ action: s.action, kind: s.senderKind, residencyId: s.residencyId, occurrenceId: s.occurrenceId, date: s.date.toISOString().slice(0, 10), week: s.week.toISOString().slice(0, 10), by: s.appliedBy },
			{ action: 'CONFIRM', kind: 'act', residencyId: R1, occurrenceId: null, date: fri, week, by: 'TEST' }
		);
		assert.deepEqual([...s.messageIds].sort(), [...ids.act].sort(), 'the IN messages, not our echo');
		assert.deepEqual(s.value, { startTime: '21:00', lineup: ['ZZ Review Band', 'ZZ Keys'] });
		const row = (await loadReview(week, { phone: ACT })).blocks[0].rows.find((x) => x.key === key.fri)!;
		assert.equal(row.state, 'confirmed');
	}));

test('Leave writes nothing to the register; once every night is settled or left, the sender’s IN messages are reviewed', () =>
	rolledBack(async (tx) => {
		const ids = await seed(tx);
		await applyBlock(week, ACT, [pick(key.fri, 'CONFIRM')]);
		assert.equal(await tx.inboxMessage.count({ where: { contactPhone: ACT, reviewedAt: { not: null } } }), 0, 'one night still open');
		const before = await tx.occurrence.findUniqueOrThrow({ where: { id: O1 } });
		await applyBlock(week, ACT, [pick(key.wed, 'LEAVE')]);
		assert.deepEqual(await tx.occurrence.findUniqueOrThrow({ where: { id: O1 } }), before, 'Leave touched the night');
		assert.deepEqual((await settlements(tx, ACT)).map((s) => s.action), ['CONFIRM', 'LEAVE']);
		const reviewed = await tx.inboxMessage.findMany({ where: { contactPhone: ACT, reviewedAt: { not: null } }, select: { id: true } });
		assert.deepEqual(reviewed.map((m) => m.id).sort(), [...ids.act].sort(), 'the IN messages only');
		assert.equal((await loadReview(week, { phone: ACT })).blocks[0].settled, true);
		assert.equal((await whyByVenue(week)).get('zz-wr-hall'), 'left');
	}));

test('Unticked rows and rows with no action write nothing', () =>
	rolledBack(async (tx) => {
		await seed(tx);
		assert.equal(await applyBlock(week, ACT, [{ ...pick(key.fri, 'CONFIRM'), ticked: false }, pick(key.wed, null)]), 0);
		assert.equal((await settlements(tx, ACT)).length, 0);
		assert.equal((await tx.residency.findUniqueOrThrow({ where: { id: R1 } })).lastConfirmed, null);
	}));

test('Time: this week only goes on a dated row; "every week" changes the standing night; a bad time is refused before any write', () =>
	rolledBack(async (tx) => {
		await seed(tx);
		await assert.rejects(applyBlock(week, ACT, [pick(key.fri, 'CONFIRM'), pick(key.wed, 'TIME', '9pm')]), /a time like 21:00/);
		assert.equal((await settlements(tx, ACT)).length, 0, 'the good row wasn’t written either');
		await applyBlock(week, ACT, [pick(key.fri, 'TIME', '22:30')]);
		const o = await dated(tx, R1, fri);
		assert.deepEqual([o?.startTime, o?.status], ['22:30', 'CONFIRMED']);
		let r = await tx.residency.findUniqueOrThrow({ where: { id: R1 } });
		assert.equal(r.startTime, '21:00', 'the standing time is untouched');
		assert.ok(r.lastConfirmed, 'confirm + time confirms');
		await applyBlock(week, ACT, [pick(key.wed, 'TIME', '19:30')]);
		assert.equal((await tx.occurrence.findUniqueOrThrow({ where: { id: O1 } })).startTime, '19:30');
		await applyBlock(week, ACT, [pick(key.fri, 'TIME', '23:00', 'standing')]);
		r = await tx.residency.findUniqueOrThrow({ where: { id: R1 } });
		assert.equal(r.startTime, '23:00');
		assert.deepEqual((await settlements(tx, ACT)).map((s) => [s.action, (s.value as { startTime: string }).startTime]), [
			['TIME', '22:30'],
			['TIME', '19:30'],
			['TIME', '23:00']
		]);
	}));

test('Lineup: that date’s billing, the claim re-derived; an empty lineup is refused', () =>
	rolledBack(async (tx) => {
		await seed(tx);
		await assert.rejects(applyBlock(week, ACT, [pick(key.fri, 'LINEUP', '  ')]), /who’s on/);
		await applyBlock(week, ACT, [pick(key.fri, 'LINEUP', 'ZZ Review Band, ZZ Guest Sax')]);
		const o = await dated(tx, R1, fri);
		assert.deepEqual(o?.lineup, ['ZZ Review Band', 'ZZ Guest Sax']);
		assert.equal(o?.source, 'ACT');
		assert.deepEqual((await tx.residency.findUniqueOrThrow({ where: { id: R1 } })).lineup, ['ZZ Review Band', 'ZZ Keys'], 'the standing lineup is untouched');
		const [s] = await settlements(tx, ACT);
		assert.deepEqual(s.value, { startTime: '21:00', lineup: ['ZZ Review Band', 'ZZ Guest Sax'] });
	}));

test('Off: that date cancelled, every other week untouched; the review shows it off', () =>
	rolledBack(async (tx) => {
		await seed(tx);
		await applyBlock(week, ACT, [pick(key.fri, 'OFF'), pick(key.wed, 'OFF')]);
		assert.equal((await dated(tx, R1, fri))?.status, 'CANCELLED');
		assert.equal((await tx.occurrence.findUniqueOrThrow({ where: { id: O1 } })).status, 'CANCELLED');
		assert.equal(await dated(tx, R1, addDays(fri, 7)), null);
		assert.equal((await tx.residency.findUniqueOrThrow({ where: { id: R1 } })).active, true);
		const rows = (await loadReview(week, { phone: ACT })).blocks[0].rows;
		assert.deepEqual(rows.map((r) => [r.key, r.state]), [
			[key.wed, 'off'],
			[key.fri, 'off']
		]);
	}));

test('Remove: the act off the standing lineup — not a confirmation; only a standing night has one', () =>
	rolledBack(async (tx) => {
		await seed(tx);
		await assert.rejects(applyBlock(week, ACT, [pick(key.wed, 'REMOVE')]), /Only a standing night/);
		await applyBlock(week, ACT, [pick(key.fri, 'REMOVE')]);
		const r = await tx.residency.findUniqueOrThrow({ where: { id: R1 } });
		assert.deepEqual(r.lineup, ['ZZ Keys']);
		assert.deepEqual([r.lastConfirmed, r.source], [null, null], 'lastConfirmed and the source stay');
		assert.deepEqual((await settlements(tx, ACT)).map((s) => [s.action, s.residencyId]), [['REMOVE', R1]]);
	}));

test('Price: a venue’s word, on that date’s own price rows; an act can’t; a price that doesn’t read is refused', () =>
	rolledBack(async (tx) => {
		await seed(tx);
		await assert.rejects(applyBlock(week, ACT, [pick(key.fri, 'PRICE', 'Entry 20K')]), /An act can’t price/);
		await assert.rejects(applyBlock(week, OWNER, [pick(key.sat, 'PRICE', 'whatever they like')]), /a price like/);
		await applyBlock(week, OWNER, [pick(key.sat, 'PRICE', 'Entry 20K')]);
		const o = await dated(tx, R2, sat);
		const prices = await tx.price.findMany({ where: { occurrenceId: o!.id } });
		assert.deepEqual(prices.map((p) => [p.label, p.amount]), [['Entry', 20000]]);
		assert.equal(await tx.price.count({ where: { residencyId: R2 } }), 0, 'the standing price is untouched');
		const [s] = await settlements(tx, OWNER);
		assert.deepEqual([s.action, s.senderKind, s.value], ['PRICE', 'venue', { price: 'Entry 20K' }]);
		await applyBlock(week, OWNER, [pick(key.sat, 'CONFIRM')]);
		assert.equal((await tx.residency.findUniqueOrThrow({ where: { id: R2 } })).source, 'OWNER', 'an owner’s word is stored as the owner’s');
	}));

test('Claim rules: an act settles only nights billing it, a venue only its own — whatever the page posts', () =>
	rolledBack(async (tx) => {
		await seed(tx);
		await assert.rejects(applyBlock(week, ACT, [pick(key.sat, 'CONFIRM')]), /reload and try again/);
		await assert.rejects(applyBlock(week, OWNER, [pick(key.wed, 'CONFIRM')]), /reload and try again/);
		assert.equal(await tx.inboxSettlement.count({ where: { senderPhone: { in: [ACT, OWNER] } } }), 0);
		assert.equal((await tx.residency.findUniqueOrThrow({ where: { id: R2 } })).lastConfirmed, null);
		assert.equal((await tx.occurrence.findUniqueOrThrow({ where: { id: O1 } })).status, 'LEAD');
	}));

// Each refusal reloads the week (~10 s against a remote database): split so each test stays inside its transaction's timeout.
const VALUE = { TIME: '22:00', PRICE: 'Entry 10K', LINEUP: 'ZZ A' } as Record<string, string>;
async function refusedThenLeave(tx: Tx, phone: string, actions: Choice['action'][]) {
	for (const action of actions) await assert.rejects(applyBlock(week, phone, [pick(key.sat, action, VALUE[action!] ?? '')]), /can only add leads/, `${phone} ${action}`);
	await applyBlock(week, phone, [pick(key.sat, 'LEAVE')]);
	assert.deepEqual((await settlements(tx, phone)).map((s) => s.action), ['LEAVE']);
	assert.equal(await dated(tx, R2, sat), null);
	assert.equal((await tx.residency.findUniqueOrThrow({ where: { id: R2 } })).lastConfirmed, null);
}

test('A venue number attached with nobody named on it can’t settle — only leave', () =>
	rolledBack(async (tx) => {
		await seed(tx);
		await refusedThenLeave(tx, NAMELESS, ['CONFIRM', 'TIME', 'PRICE']);
	}));

test('Only the booking line can’t settle either — only leave', () =>
	rolledBack(async (tx) => {
		await seed(tx);
		await refusedThenLeave(tx, BOOKING, ['CONFIRM', 'LINEUP', 'OFF']);
	}));

test('The booking line adds a night at its own venue — a lead, never confirmed — and nowhere else', () =>
	rolledBack(async (tx) => {
		await seed(tx);
		await addNight(week, BOOKING, { venueId: 'zz-wr-lounge', newVenue: null, weekly: true, day: 4, date: null, startTime: '20:00', eventName: 'ZZ Thursday Jam', category: 'LIVE_BAND', register: 'SOCIAL' });
		const jam = await tx.residency.findFirstOrThrow({ where: { venueId: 'zz-wr-lounge', eventName: 'ZZ Thursday Jam' } });
		assert.deepEqual([jam.lastConfirmed, jam.source, jam.lineup], [null, 'MANAGER', []]);
		const add = await tx.inboxSettlement.findFirstOrThrow({ where: { senderPhone: BOOKING, action: 'ADD' } });
		assert.deepEqual([add.residencyId, add.date.toISOString().slice(0, 10)], [jam.id, addDays(week, 3)]);
		await assert.rejects(
			addNight(week, BOOKING, { venueId: 'zz-wr-hall', newVenue: null, weekly: false, day: null, date: wed, startTime: null, eventName: 'ZZ Elsewhere', category: 'DJ', register: 'SOCIAL' }),
			/can add nights at ZZ Review Lounge only/
		);
	}));

test('An act adds a night at a new venue: a lead billed with the act; the venue made as an event host', () =>
	rolledBack(async (tx) => {
		const ids = await seed(tx);
		await addNight(week, ACT, { venueId: null, newVenue: 'ZZ Review Brand New Garden', weekly: false, day: null, date: sat, startTime: '18:00', eventName: null, category: 'LIVE_BAND', register: 'SOCIAL' });
		const v = await tx.venue.findFirstOrThrow({ where: { name: 'ZZ Review Brand New Garden' } });
		assert.equal(v.notes, venueNote('ACT'));
		const o = await tx.occurrence.findFirstOrThrow({ where: { venueId: v.id } });
		assert.deepEqual([o.eventName, o.lineup, o.status, o.source, o.startTime], ['ZZ Review Band', ['ZZ Review Band'], 'LEAD', 'ACT', '18:00']);
		const s = await tx.inboxSettlement.findFirstOrThrow({ where: { senderPhone: ACT, action: 'ADD' } });
		assert.deepEqual([s.occurrenceId, s.residencyId, [...s.messageIds].sort()], [o.id, null, [...ids.act].sort()]);
	}));

test('A disagreement goes onto the night’s callNote as a new line — never over what’s there, never twice', () =>
	rolledBack(async (tx) => {
		await seed(tx);
		await tx.occurrence.create({
			data: { id: 'zz-wr-fri-override', venueId: 'zz-wr-lounge', residencyId: R1, date: asDate(fri), eventName: 'ZZ Live Fridays', category: 'LIVE_BAND', callNote: 'NEEDS A CALL' }
		});
		await applyBlock(week, ACT, [pick(key.fri, 'TIME', '21:00')]);
		assert.equal((await tx.occurrence.findUniqueOrThrow({ where: { id: 'zz-wr-fri-override' } })).callNote, 'NEEDS A CALL', 'one side alone is no disagreement');
		await applyBlock(week, OWNER, [pick(key.fri, 'TIME', '22:00')]);
		await applyBlock(week, OWNER, [pick(key.fri, 'TIME', '22:00')]);
		const o = await tx.occurrence.findUniqueOrThrow({ where: { id: 'zz-wr-fri-override' } });
		assert.equal(o.callNote, 'NEEDS A CALL\nWeek review: act says 21:00, venue says 22:00');
		assert.equal(o.startTime, '22:00', 'the venue’s word stands');
	}));

test('A venue’s lineup that leaves the act off is a disagreement too', () =>
	rolledBack(async (tx) => {
		await seed(tx);
		await applyBlock(week, ACT, [pick(key.fri, 'CONFIRM')]);
		await applyBlock(week, OWNER, [pick(key.fri, 'LINEUP', 'ZZ Other Band')]);
		assert.equal((await dated(tx, R1, fri))?.callNote, 'Week review: venue bills ZZ Other Band');
		// Agreeing writes no note.
		await applyBlock(week, OWNER, [pick(key.sat, 'CONFIRM')]);
		assert.equal((await dated(tx, R2, sat))?.callNote ?? null, null);
	}));
