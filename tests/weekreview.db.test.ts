// npm run test:db — the WhatsApp week review's apply step (applyBlock,
// addNight) against the dev database: every action, the claim rules, the
// booking line that can only add leads, the callNote a disagreement appends,
// and the InboxSettlement each write leaves with its evidence. Every test
// builds its own venues, act, contacts and messages and rolls them back.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { createPrisma, type Tx } from '../src/lib/server/db.ts';
import { addDays, kampalaToday, nextMonday } from '../src/lib/build/week.ts';
import { applyBlock, applyFormBySender, addNight, loadReview, whyByVenue, type AddInput } from '../src/lib/server/weekreview.ts';
import { loadWeek } from '../src/lib/server/register.ts';
import { oneFact } from '../src/lib/build/fact.ts';
import { noChoice, ROW_FIELDS, type Choice, type OfferChoice, type Status } from '../src/lib/inbox/weekreview.ts';
import { venueNote } from '../src/lib/server/import.ts';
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

/** The Add form's answers: this date only unless `repeat` says otherwise. */
const add = (o: Partial<AddInput>): AddInput => ({
	venueId: null, newVenue: null, repeat: 'once', day: null, date: null, anchorDate: null, monthlyOrdinal: null, startTime: null, eventName: null,
	category: 'OTHER', register: 'SOCIAL', join: null, separate: false, ...o
});
type Old = Status | 'TIME' | 'PRICE' | 'LINEUP' | null;
/** A ticked row: a status — or, as the tests below were written, a time, price or lineup, which is a Confirm carrying it. */
const pick = (k: string, action: Old, value = '', scope: 'date' | 'standing' = 'date'): Choice => {
	const c: Choice = { ...noChoice(k), ticked: true, status: action === 'TIME' || action === 'PRICE' || action === 'LINEUP' ? 'CONFIRM' : action };
	if (action === 'TIME') c.time = { start: value, end: '', scope };
	else if (action === 'PRICE') c.price = { value };
	else if (action === 'LINEUP') c.lineup = { value };
	else c.value = value;
	return c;
};
/** Apply, the nights that couldn't be written thrown as one error (most tests settle one night). */
const apply = async (w: string, phone: string, choices: Choice[]) => {
	const r = await applyBlock(w, phone, choices);
	const failed = Object.values(r.errors);
	if (failed.length) throw new Error(failed.join(' '));
	return r.written;
};
const withOffer = (k: string, o: Partial<OfferChoice> = {}): Choice => ({ ...pick(k, 'CONFIRM'), offer: { kind: 'DRINK', label: 'Half-price cocktails', condition: 'before 9pm', until: '', scope: 'date', ...o } });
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
		assert.equal(await apply(week, ACT, [pick(key.fri, 'CONFIRM')]), 1);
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
		await apply(week, ACT, [pick(key.fri, 'CONFIRM')]);
		assert.equal(await tx.inboxMessage.count({ where: { contactPhone: ACT, reviewedAt: { not: null } } }), 0, 'one night still open');
		const before = await tx.occurrence.findUniqueOrThrow({ where: { id: O1 } });
		await apply(week, ACT, [pick(key.wed, 'LEAVE')]);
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
		assert.equal(await apply(week, ACT, [{ ...pick(key.fri, 'CONFIRM'), ticked: false }, pick(key.wed, null)]), 0);
		assert.equal((await settlements(tx, ACT)).length, 0);
		assert.equal((await tx.residency.findUniqueOrThrow({ where: { id: R1 } })).lastConfirmed, null);
	}));

test('Time: this week only goes on a dated row; "every week" changes the standing night; a bad time is refused before any write', () =>
	rolledBack(async (tx) => {
		await seed(tx);
		// A bad time refuses its own night only: the other night in the block is still written.
		const r0 = await applyBlock(week, ACT, [pick(key.fri, 'CONFIRM'), pick(key.wed, 'TIME', '9pm')]);
		assert.deepEqual([r0.written, Object.keys(r0.errors)], [1, [key.wed]]);
		assert.match(r0.errors[key.wed], /a start time like 21:00/);
		assert.deepEqual((await settlements(tx, ACT)).map((s) => s.action), ['CONFIRM'], 'Wednesday wrote nothing');
		await apply(week, ACT, [pick(key.fri, 'TIME', '22:30')]);
		const o = await dated(tx, R1, fri);
		assert.deepEqual([o?.startTime, o?.status], ['22:30', 'CONFIRMED']);
		let r = await tx.residency.findUniqueOrThrow({ where: { id: R1 } });
		assert.equal(r.startTime, '21:00', 'the standing time is untouched');
		assert.ok(r.lastConfirmed, 'confirm + time confirms');
		await apply(week, ACT, [pick(key.wed, 'TIME', '19:30')]);
		assert.equal((await tx.occurrence.findUniqueOrThrow({ where: { id: O1 } })).startTime, '19:30');
		await apply(week, ACT, [pick(key.fri, 'TIME', '23:00', 'standing')]);
		r = await tx.residency.findUniqueOrThrow({ where: { id: R1 } });
		assert.equal(r.startTime, '23:00');
		assert.deepEqual((await settlements(tx, ACT)).filter((s) => s.action === 'TIME').map((s) => (s.value as { startTime: string }).startTime), ['22:30', '19:30', '23:00']);
		// An end time ("8–11pm"; "ends 23:00") reaches that date's night; the start left blank stays as it is.
		await apply(week, ACT, [{ ...pick(key.wed, 'CONFIRM'), time: { start: '', end: '23:30', scope: 'date' } }]);
		assert.deepEqual([(await tx.occurrence.findUniqueOrThrow({ where: { id: O1 } })).startTime, (await tx.occurrence.findUniqueOrThrow({ where: { id: O1 } })).endTime], ['19:30', '23:30']);
	}));

/** The Apply form as the page now posts it: only the rows being applied, one of each field per row. */
function applyForm(rows: Partial<Record<(typeof ROW_FIELDS)[number], string>>[], only: string | null = null) {
	const f = new FormData();
	f.append('week', week);
	if (only) f.append('only', only);
	for (const r of rows) for (const k of ROW_FIELDS) f.append(k, r[k] ?? (k === 'c_scope' || k === 'c_oscope' ? 'date' : k === 'c_okind' ? 'DRINK' : ''));
	return f;
}

test('the Apply form: only the ticked rows posted still apply (an end time with no start); fields out of step are refused whole, nothing written', () =>
	rolledBack(async (tx) => {
		await seed(tx);
		const r = await applyFormBySender(applyForm([{ c_phone: ACT, c_key: key.fri, c_status: 'CONFIRM', c_tick: '1', c_end: '23:00' }], ACT));
		assert.deepEqual([r.written, r.errors], [{ [ACT]: 1 }, {}]);
		const o = await dated(tx, R1, fri);
		assert.deepEqual([o?.status, o?.endTime], ['CONFIRMED', '23:00']);
		const before = (await settlements(tx, ACT)).length;
		const bad = applyForm([{ c_phone: ACT, c_key: key.wed, c_status: 'CONFIRM', c_tick: '1' }]);
		bad.append('c_end', '23:00'); // one field too many
		await assert.rejects(applyFormBySender(bad), /out of step/);
		assert.equal((await settlements(tx, ACT)).length, before, 'the refused request wrote nothing');
	}));

test('Lineup: with a Confirm, that date’s billing, the claim re-derived; an empty lineup field is no lineup', () =>
	rolledBack(async (tx) => {
		await seed(tx);
		await apply(week, ACT, [pick(key.fri, 'LINEUP', 'ZZ Review Band, ZZ Guest Sax')]);
		const o = await dated(tx, R1, fri);
		assert.deepEqual(o?.lineup, ['ZZ Review Band', 'ZZ Guest Sax']);
		assert.equal(o?.source, 'ACT');
		assert.deepEqual((await tx.residency.findUniqueOrThrow({ where: { id: R1 } })).lineup, ['ZZ Review Band', 'ZZ Keys'], 'the standing lineup is untouched');
		const parts = await settlements(tx, ACT);
		assert.deepEqual(parts.map((s) => s.action).sort(), ['CONFIRM', 'LINEUP']);
		for (const s of parts) assert.deepEqual(s.value, { startTime: '21:00', lineup: ['ZZ Review Band', 'ZZ Guest Sax'] });
		assert.equal(o?.status, 'CONFIRMED', 'a lineup goes with a confirm');
	}));

test('Off: that date cancelled, every other week untouched; the review shows it off', () =>
	rolledBack(async (tx) => {
		await seed(tx);
		await apply(week, ACT, [pick(key.fri, 'OFF'), pick(key.wed, 'OFF')]);
		assert.equal((await dated(tx, R1, fri))?.status, 'CANCELLED');
		assert.equal((await tx.occurrence.findUniqueOrThrow({ where: { id: O1 } })).status, 'CANCELLED');
		assert.equal(await dated(tx, R1, addDays(fri, 7)), null);
		assert.equal((await tx.residency.findUniqueOrThrow({ where: { id: R1 } })).active, true);
		// Each Off is a DateOff (settle.ts' one path): the act said it, from the week review; the Friday's row, made for it, confirms nothing.
		const offs = await tx.dateOff.findMany({ where: { OR: [{ residencyId: R1 }, { occurrenceId: O1 }] }, orderBy: { date: 'asc' } });
		assert.deepEqual(offs.map((o) => [o.saidBy, o.source, o.via, o.madeForOff]), [['ACT', 'ACT', 'week-review', false], ['ACT', 'ACT', 'week-review', true]]);
		assert.match(offs[0].reason, /^Week review — .* said it’s off this week$/);
		assert.equal((await dated(tx, R1, fri))?.confirmedOn, null, 'not a confirmation');
		const rows = (await loadReview(week, { phone: ACT })).blocks[0].rows;
		assert.deepEqual(rows.map((r) => [r.key, r.state]), [
			[key.wed, 'off'],
			[key.fri, 'off']
		]);
	}));

test('Remove: the act off the standing lineup — not a confirmation; only a standing night has one', () =>
	rolledBack(async (tx) => {
		await seed(tx);
		await assert.rejects(apply(week, ACT, [pick(key.wed, 'REMOVE')]), /Only a standing night/);
		await apply(week, ACT, [pick(key.fri, 'REMOVE')]);
		const r = await tx.residency.findUniqueOrThrow({ where: { id: R1 } });
		assert.deepEqual(r.lineup, ['ZZ Keys']);
		assert.deepEqual([r.lastConfirmed, r.source], [null, null], 'lastConfirmed and the source stay');
		assert.deepEqual((await settlements(tx, ACT)).map((s) => [s.action, s.residencyId]), [['REMOVE', R1]]);
	}));

test('Price: with a Confirm, on that date’s own price rows — a venue’s on its nights, an act’s on the nights billing it; a price that doesn’t read is refused', () =>
	rolledBack(async (tx) => {
		await seed(tx);
		await assert.rejects(apply(week, OWNER, [pick(key.sat, 'PRICE', 'whatever they like')]), /isn’t a price/);
		assert.equal(await dated(tx, R2, sat), null, 'nothing written for that night');
		await apply(week, OWNER, [pick(key.sat, 'PRICE', 'Entry 20K')]);
		const o = await dated(tx, R2, sat);
		const prices = await tx.price.findMany({ where: { occurrenceId: o!.id } });
		assert.deepEqual(prices.map((p) => [p.label, p.amount]), [['Entry', 20000]]);
		assert.equal(await tx.price.count({ where: { residencyId: R2 } }), 0, 'the standing price is untouched');
		const s = (await settlements(tx, OWNER)).find((x) => x.action === 'PRICE')!;
		assert.deepEqual([s.senderKind, s.value], ['venue', { price: 'Entry 20K', written: true }]);
		assert.equal(o!.status, 'CONFIRMED', 'a price goes with a confirm');
		// An act's price on a night billing it, nothing on file: written, the act its source.
		await apply(week, ACT, [pick(key.fri, 'PRICE', 'Entry 15K')]);
		const f = await dated(tx, R1, fri);
		assert.deepEqual((await tx.price.findMany({ where: { occurrenceId: f!.id } })).map((p) => [p.label, p.amount]), [['Entry', 15000]]);
		assert.equal(f!.source, 'ACT');
		await assert.rejects(apply(week, ACT, [pick(key.sat, 'PRICE', 'Entry 15K')]), /reload and try again/); // not a night billing it: not in its block
		await apply(week, OWNER, [pick(key.sat, 'CONFIRM')]);
		assert.equal((await tx.residency.findUniqueOrThrow({ where: { id: R2 } })).source, 'OWNER', 'an owner’s word is stored as the owner’s');
	}));

test('Claim rules: an act settles only nights billing it, a venue only its own — whatever the page posts', () =>
	rolledBack(async (tx) => {
		await seed(tx);
		await assert.rejects(apply(week, ACT, [pick(key.sat, 'CONFIRM')]), /reload and try again/);
		await assert.rejects(apply(week, OWNER, [pick(key.wed, 'CONFIRM')]), /reload and try again/);
		assert.equal(await tx.inboxSettlement.count({ where: { senderPhone: { in: [ACT, OWNER] } } }), 0);
		assert.equal((await tx.residency.findUniqueOrThrow({ where: { id: R2 } })).lastConfirmed, null);
		assert.equal((await tx.occurrence.findUniqueOrThrow({ where: { id: O1 } })).status, 'LEAD');
	}));

// Each refusal reloads the week (~10 s against a remote database): split so each test stays inside its transaction's timeout.
const VALUE = { TIME: '22:00', PRICE: 'Entry 10K', LINEUP: 'ZZ A' } as Record<string, string>;
async function refusedThenLeave(tx: Tx, phone: string, actions: Old[]) {
	for (const action of actions) await assert.rejects(apply(week, phone, [pick(key.sat, action, VALUE[action!] ?? '')]), /can only add leads/, `${phone} ${action}`);
	await apply(week, phone, [pick(key.sat, 'LEAVE')]);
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
		await addNight(week, BOOKING, add({ venueId: 'zz-wr-lounge', repeat: 'weekly', day: 4, startTime: '20:00', eventName: 'ZZ Thursday Jam', category: 'LIVE_BAND' }));
		const jam = await tx.residency.findFirstOrThrow({ where: { venueId: 'zz-wr-lounge', eventName: 'ZZ Thursday Jam' } });
		assert.deepEqual([jam.lastConfirmed, jam.source, jam.lineup], [null, 'MANAGER', []]);
		const made = await tx.inboxSettlement.findFirstOrThrow({ where: { senderPhone: BOOKING, action: 'ADD' } });
		assert.deepEqual([made.residencyId, made.date.toISOString().slice(0, 10)], [jam.id, addDays(week, 3)]);
		await assert.rejects(
			addNight(week, BOOKING, add({ venueId: 'zz-wr-hall', date: wed, eventName: 'ZZ Elsewhere', category: 'DJ' })),
			/can add nights at ZZ Review Lounge only/
		);
	}));

test('An act adds a night at a new venue: a lead billed with the act; the venue made as an event host', () =>
	rolledBack(async (tx) => {
		const ids = await seed(tx);
		const { message } = await addNight(week, ACT, add({ newVenue: 'ZZ Review Brand New Garden', date: sat, startTime: '18:00', category: 'LIVE_BAND' }));
		assert.match(message, /^Saved ZZ Review Band at ZZ Review Brand New Garden — Sat .+ only\. A lead until a call confirms it\./);
		const v = await tx.venue.findFirstOrThrow({ where: { name: 'ZZ Review Brand New Garden' } });
		assert.equal(v.notes, venueNote('ACT'));
		const o = await tx.occurrence.findFirstOrThrow({ where: { venueId: v.id } });
		assert.deepEqual([o.eventName, o.lineup, o.status, o.source, o.startTime], ['ZZ Review Band at ZZ Review Brand New Garden', ['ZZ Review Band'], 'LEAD', 'ACT', '18:00']);
		const s = await tx.inboxSettlement.findFirstOrThrow({ where: { senderPhone: ACT, action: 'ADD' } });
		assert.deepEqual([s.occurrenceId, s.residencyId, [...s.messageIds].sort()], [o.id, null, [...ids.act].sort()]);
		// In the act's rows straight away: it bills the act and falls this week.
		assert.ok((await loadReview(week, { phone: ACT })).blocks[0].rows.some((r) => r.occurrenceId === o.id));
	}));

test('Add at a venue that already has a night then: nothing saved without an answer; "Every week" puts the act in its lineup — not a confirmation', () =>
	rolledBack(async (tx) => {
		await seed(tx);
		const weeklySat = add({ venueId: 'zz-wr-lounge', repeat: 'weekly', day: 6 });
		await assert.rejects(addNight(week, ACT, weeklySat), /ZZ Review Lounge already has ZZ Saturday Session, Sat 22:00, billed ZZ Somebody Else — add to it, or create a new night anyway/);
		await assert.rejects(addNight(week, ACT, { ...weeklySat, join: `residency:${R1}` }), /isn’t one the venue has then/); // the Friday isn't the clash
		const { message } = await addNight(week, ACT, { ...weeklySat, join: `residency:${R2}`, joinScope: 'standing' });
		assert.equal(message, 'Added ZZ Review Band to ZZ Saturday Session at ZZ Review Lounge, every week it runs.');
		assert.equal(await dated(tx, R2, sat), null, 'no date row: it’s the rule’s lineup');
		const r = await tx.residency.findUniqueOrThrow({ where: { id: R2 } });
		assert.deepEqual([r.lineup, r.lastConfirmed, r.source], [['ZZ Somebody Else', 'ZZ Review Band'], null, null]);
		assert.equal(await tx.residency.count({ where: { venueId: 'zz-wr-lounge' } }), 2, 'no new night');
		const s = await tx.inboxSettlement.findFirstOrThrow({ where: { senderPhone: ACT, action: 'ADD' } });
		assert.deepEqual([s.residencyId, s.occurrenceId, s.date.toISOString().slice(0, 10), (s.value as { joined: boolean }).joined], [R2, null, sat, true]);
		await assert.rejects(addNight(week, ACT, { ...weeklySat, join: `residency:${R2}`, joinScope: 'standing' }), /already billed on ZZ Saturday Session/);
	}));

test('"This week only" (the default) puts the act on that date’s row, the standing lineup untouched, the date’s state unchanged', () =>
	rolledBack(async (tx) => {
		await seed(tx);
		// Unconfirmed: this week's Saturday reads a lead, so its row is made a LEAD.
		const { message } = await addNight(week, ACT, add({ venueId: 'zz-wr-lounge', repeat: 'weekly', day: 6, join: `residency:${R2}` }));
		assert.match(message, /^Added ZZ Review Band to ZZ Saturday Session at ZZ Review Lounge for Sat /);
		const o = await dated(tx, R2, sat);
		assert.deepEqual([o?.lineup, o?.status], [['ZZ Somebody Else', 'ZZ Review Band'], 'LEAD']);
		const r = await tx.residency.findUniqueOrThrow({ where: { id: R2 } });
		assert.deepEqual([r.lineup, r.lastConfirmed], [['ZZ Somebody Else'], null], 'the standing night untouched');
		const s = await tx.inboxSettlement.findFirstOrThrow({ where: { senderPhone: ACT, action: 'ADD' } });
		assert.deepEqual([s.residencyId, s.date.toISOString().slice(0, 10)], [R2, sat]);
		// Confirmed: a night confirmed today reads confirmed this week, so its row is made CONFIRMED — the state unchanged.
		await tx.residency.create({
			data: { id: 'zz-wr-thursdays', venueId: 'zz-wr-hall', eventName: 'ZZ Hall Thursdays', category: 'LIVE_BAND', dayOfWeek: 4, register: 'SOCIAL', startTime: '20:00', lineup: ['ZZ House'], lastConfirmed: new Date() }
		});
		const thu = addDays(week, 3);
		await addNight(week, ACT, add({ venueId: 'zz-wr-hall', date: thu, join: 'residency:zz-wr-thursdays' }));
		const t = await dated(tx, 'zz-wr-thursdays', thu);
		assert.deepEqual([t?.lineup, t?.status], [['ZZ House', 'ZZ Review Band'], 'CONFIRMED']);
		assert.deepEqual((await tx.residency.findUniqueOrThrow({ where: { id: 'zz-wr-thursdays' } })).lineup, ['ZZ House']);
	}));

test('…or a new night anyway, one more click: fortnightly from its start date', () =>
	rolledBack(async (tx) => {
		await seed(tx);
		const start = addDays(sat, 7);
		const { message } = await addNight(week, ACT, add({ venueId: 'zz-wr-lounge', repeat: 'fortnightly', anchorDate: start, eventName: 'ZZ Other Saturdays', separate: true }));
		assert.match(message, /^Saved ZZ Other Saturdays at ZZ Review Lounge — every other Saturday, starting Sat .+\. Confirmed — the act told you\. Not in this week/);
		const n = await tx.residency.findFirstOrThrow({ where: { venueId: 'zz-wr-lounge', eventName: 'ZZ Other Saturdays' } });
		assert.deepEqual([n.recurrence, n.dayOfWeek, n.anchorDate?.toISOString().slice(0, 10), n.lineup, n.source, n.claimType], ['FORTNIGHTLY', 6, start, ['ZZ Review Band'], 'ACT', 'FACTUAL']);
		assert.ok(n.lastConfirmed, 'the act’s word confirms it');
		const s = await tx.inboxSettlement.findFirstOrThrow({ where: { senderPhone: ACT, action: 'ADD' } });
		assert.equal(s.date.toISOString().slice(0, 10), start, 'its first night, not this week’s off week');
	}));

test('Joining a rotating night puts the act on that date’s row, in the state the date already reads', () =>
	rolledBack(async (tx) => {
		await seed(tx);
		// Confirmed 4–7 days before the review week (never in the future): tier B holds 10 days, so this
		// week reads confirmed and the next one lapsed, whatever weekday the test runs on.
		const called = [kampalaToday(), addDays(week, -4)].sort()[0];
		await tx.residency.update({ where: { id: R2 }, data: { rotatingAct: true, lastConfirmed: new Date(`${called}T09:00:00Z`) } });
		// Confirmed recently: tier B holds 10 days — this week's Saturday reads confirmed, so its row is made CONFIRMED…
		await addNight(week, ACT, add({ venueId: 'zz-wr-lounge', date: sat, join: `residency:${R2}` }));
		let o = await dated(tx, R2, sat);
		assert.deepEqual([o?.lineup, o?.status], [['ZZ Somebody Else', 'ZZ Review Band'], 'CONFIRMED']);
		assert.deepEqual((await tx.residency.findUniqueOrThrow({ where: { id: R2 } })).lineup, ['ZZ Somebody Else'], 'the rule is untouched');
		// …the week after, past the window, reads a lead: its row is made a LEAD. Joining confirms nothing.
		const next = addDays(sat, 7);
		await addNight(week, ACT, add({ venueId: 'zz-wr-lounge', date: next, join: `residency:${R2}` }));
		o = await dated(tx, R2, next);
		assert.deepEqual([o?.lineup, o?.status], [['ZZ Somebody Else', 'ZZ Review Band'], 'LEAD']);
	}));

test('A disagreement goes onto the night’s callNote as a new line — never over what’s there, never twice', () =>
	rolledBack(async (tx) => {
		await seed(tx);
		await tx.occurrence.create({
			data: { id: 'zz-wr-fri-override', venueId: 'zz-wr-lounge', residencyId: R1, date: asDate(fri), eventName: 'ZZ Live Fridays', category: 'LIVE_BAND', callNote: 'NEEDS A CALL' }
		});
		await apply(week, ACT, [pick(key.fri, 'TIME', '21:00')]);
		assert.equal((await tx.occurrence.findUniqueOrThrow({ where: { id: 'zz-wr-fri-override' } })).callNote, 'NEEDS A CALL', 'one side alone is no disagreement');
		await apply(week, OWNER, [pick(key.fri, 'TIME', '22:00')]);
		await apply(week, OWNER, [pick(key.fri, 'TIME', '22:00')]);
		const o = await tx.occurrence.findUniqueOrThrow({ where: { id: 'zz-wr-fri-override' } });
		assert.equal(o.callNote, 'NEEDS A CALL\nWeek review: act says 21:00, venue says 22:00');
		assert.equal(o.startTime, '22:00', 'the venue’s word stands');
	}));

test('A venue’s lineup that leaves the act off is a disagreement too', () =>
	rolledBack(async (tx) => {
		await seed(tx);
		await apply(week, ACT, [pick(key.fri, 'CONFIRM')]);
		await apply(week, OWNER, [pick(key.fri, 'LINEUP', 'ZZ Other Band')]);
		assert.equal((await dated(tx, R1, fri))?.callNote, 'Week review: venue bills ZZ Other Band');
		// Agreeing writes no note.
		await apply(week, OWNER, [pick(key.sat, 'CONFIRM')]);
		assert.equal((await dated(tx, R2, sat))?.callNote ?? null, null);
	}));

test('Add a night → "This week only" on a Sunday night writes that Sunday’s date — by date or by weekday', () =>
	rolledBack(async (tx) => {
		await seed(tx);
		const sun = addDays(week, 6);
		const S = 'zz-wr-sundays';
		await tx.residency.create({ data: { id: S, venueId: 'zz-wr-lounge', eventName: 'ZZ Live Band Sundays', category: 'LIVE_BAND', dayOfWeek: 7, register: 'SOCIAL', startTime: '20:30', lineup: ['ZZ Vipi'] } });
		for (const by of [{ repeat: 'once' as const, date: sun }, { repeat: 'weekly' as const, day: 7 }]) {
			await addNight(week, ACT, add({ venueId: 'zz-wr-lounge', ...by, join: `residency:${S}`, joinScope: 'date' }));
			const rows = await tx.occurrence.findMany({ where: { residencyId: S }, select: { id: true, date: true, lineup: true } });
			assert.deepEqual(rows.map((o) => [o.id, o.date.toISOString().slice(0, 10), o.lineup]), [[`${S}-${sun}`, sun, ['ZZ Vipi', 'ZZ Review Band']]], by.repeat);
			const [s] = await tx.inboxSettlement.findMany({ where: { senderPhone: ACT, action: 'ADD' } });
			assert.equal(s.date.toISOString().slice(0, 10), sun);
			await tx.inboxSettlement.deleteMany({ where: { senderPhone: ACT } });
			await tx.occurrence.deleteMany({ where: { residencyId: S } });
		}
		assert.equal(await tx.residency.count({ where: { venueId: 'zz-wr-lounge', dayOfWeek: 6, eventName: 'ZZ Live Band Sundays' } }), 0, 'no new Saturday night');
	}));

test('An act adds a night at a venue on file: confirmed on its word — ACT, FACTUAL; no time is "needs time", not a lead', () =>
	rolledBack(async (tx) => {
		await seed(tx);
		await addNight(week, ACT, add({ venueId: 'zz-wr-hall', date: sat, eventName: 'ZZ Hall Gig', category: 'LIVE_BAND' }));
		const o = await tx.occurrence.findFirstOrThrow({ where: { venueId: 'zz-wr-hall', eventName: 'ZZ Hall Gig' } });
		assert.deepEqual([o.status, o.source, o.claimType, o.startTime, o.lineup], ['CONFIRMED', 'ACT', 'FACTUAL', null, ['ZZ Review Band']]);
		assert.ok(o.confirmedOn);
		const row = (await loadReview(week, { phone: ACT })).blocks[0].rows.find((r) => r.occurrenceId === o.id)!;
		assert.deepEqual([row.state, row.missing.includes('time')], ['confirmed', true]);
		// A venue's reply still adds a lead.
		await addNight(week, OWNER, add({ venueId: 'zz-wr-lounge', date: wed, eventName: 'ZZ Lounge Midweek', category: 'DJ', startTime: '20:00' }));
		assert.equal((await tx.occurrence.findFirstOrThrow({ where: { eventName: 'ZZ Lounge Midweek' } })).status, 'LEAD');
	}));

test('A Sunday start date makes a Sunday night — weekly and fortnightly — and a standing night’s name on another day is that night', () =>
	rolledBack(async (tx) => {
		await seed(tx);
		const sun = addDays(week, 6);
		await addNight(week, ACT, add({ venueId: 'zz-wr-hall', repeat: 'fortnightly', anchorDate: sun, eventName: 'ZZ Hall Sundays', category: 'LIVE_BAND', startTime: '20:30' }));
		await addNight(week, ACT, add({ venueId: 'zz-wr-lounge', repeat: 'weekly', day: 7, eventName: 'ZZ Lounge Sundays', category: 'LIVE_BAND', startTime: '20:30' }));
		const f = await tx.residency.findFirstOrThrow({ where: { eventName: 'ZZ Hall Sundays' } });
		const w = await tx.residency.findFirstOrThrow({ where: { eventName: 'ZZ Lounge Sundays' } });
		assert.deepEqual([f.dayOfWeek, f.anchorDate?.toISOString().slice(0, 10), f.id], [7, sun, 'zz-wr-hall-zz-hall-sundays']);
		assert.deepEqual([w.dayOfWeek, w.anchorDate, w.id], [7, null, 'zz-wr-lounge-zz-lounge-sundays']);
		const made = await tx.inboxSettlement.findMany({ where: { senderPhone: ACT, action: 'ADD' }, orderBy: { appliedAt: 'asc' } });
		assert.deepEqual(made.map((m) => m.date.toISOString().slice(0, 10)), [sun, sun]);
		// "ZZ Hall Sundays" again, with a Saturday picked: that's the Sunday night — nothing saved without an answer…
		await assert.rejects(
			addNight(week, ACT, add({ venueId: 'zz-wr-hall', repeat: 'fortnightly', anchorDate: addDays(sun, -1), eventName: 'zz hall sundays', category: 'LIVE_BAND' })),
			/already has ZZ Hall Sundays/
		);
		assert.equal(await tx.residency.count({ where: { venueId: 'zz-wr-hall', dayOfWeek: 6 } }), 0, 'no Saturday copy');
	}));

test('An offer goes with a venue’s Confirm: on that date’s row, heard from the venue; an OFFER part with its messages; the one fact reads it', () =>
	rolledBack(async (tx) => {
		const ids = await seed(tx);
		assert.equal(await apply(week, OWNER, [withOffer(key.sat)]), 1);
		const o = await dated(tx, R2, sat);
		assert.equal(o!.status, 'CONFIRMED');
		const [p] = await tx.perk.findMany({ where: { occurrenceId: o!.id } });
		assert.deepEqual([p.kind, p.label, p.condition, p.confirmedBy !== null], ['DRINK', 'Half-price cocktails', 'before 9pm', true]); // heard from the venue
		assert.equal(await tx.perk.count({ where: { residencyId: R2 } }), 0, 'this date only: the standing night untouched');
		const s = (await settlements(tx, OWNER)).find((x) => x.action === 'OFFER')!;
		assert.deepEqual([s.senderKind, s.residencyId, s.date.toISOString().slice(0, 10)], ['venue', R2, sat]);
		assert.deepEqual(s.messageIds, ids.owner);
		// The one fact, as the build pages read it.
		const row = (await loadWeek(week, tx)).rows.find((r) => r.key === o!.id);
		assert.deepEqual(oneFact(row!), { kind: 'offer', text: 'Half-price cocktails, before 9pm' });
		// The same offer again isn't added twice.
		await apply(week, OWNER, [withOffer(key.sat)]);
		assert.equal(await tx.perk.count({ where: { occurrenceId: o!.id } }), 1);
	}));

test('An offer every week goes on the standing night; a theme too; an act, a nameless number, another venue’s night are refused — so is an offer with no Confirm', () =>
	rolledBack(async (tx) => {
		await seed(tx);
		await apply(week, OWNER, [withOffer(key.fri, { kind: 'THEME', label: '80s night', condition: '', scope: 'weekly' })]);
		assert.deepEqual((await tx.perk.findMany({ where: { residencyId: R1 } })).map((p) => [p.kind, p.label]), [['THEME', '80s night']]);
		assert.equal(await dated(tx, R1, fri), null, 'every week: no dated row');
		await assert.rejects(apply(week, ACT, [withOffer(key.fri)]), /venue’s to say/);
		await assert.rejects(apply(week, NAMELESS, [withOffer(key.sat)]), /can only add leads/);
		await assert.rejects(apply(week, OWNER, [withOffer(key.wed)]), /reload and try again/);
		await assert.rejects(apply(week, OWNER, [withOffer(key.sat, { kind: 'NOPE' })]), /What kind of offer/);
		// With Off (or anything but Confirm) the offer field is never written.
		await apply(week, OWNER, [{ ...withOffer(key.sat), status: 'OFF' }]);
		assert.equal(await tx.perk.count({ where: { occurrence: { residencyId: R2 } } }), 0);
		assert.equal(await tx.inboxSettlement.count({ where: { senderPhone: { in: [ACT, NAMELESS] } } }), 0);
	}));
