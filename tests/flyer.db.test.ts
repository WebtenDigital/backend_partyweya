// npm run test:db — "Lead from this flyer" (stage 1c-b) against the dev
// database, in rolled-back transactions: a lead made from a seeded message and
// its stored flyer; "already in" attaching the flyer as evidence without a new
// row; the new-venue path; the settlement each leaves; the handled line and
// the /inbox count. Numbers are +999 (no country), like the other tests.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { createPrisma, type Tx } from '../src/lib/server/db.ts';
import { addDays, kampalaToday, nextMonday } from '../src/lib/build/week.ts';
import { flyerMarks, leadFromFlyer, ownPhones, skipFlyer, unhandledFlyers, unskipFlyer, type FlyerInput } from '../src/lib/server/flyer.ts';
import { loadReview } from '../src/lib/server/weekreview.ts';
import { loadThreads } from '../src/lib/server/inbox.ts';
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
			{ timeout: 120_000, maxWait: 20_000 }
		)
		.catch((e) => {
			if (!(e instanceof Rollback)) throw e;
		});
}

const OWN = '+999400000001'; //    a collector: our own number
const OTHER = '+999400000002'; //  anyone else
const week = nextMonday(kampalaToday());
const sun = addDays(week, 6);
const sat = addDays(week, 5);
const VENUE = 'zz-flyer-lounge';
const SUNDAYS = 'zz-flyer-sundays';

let n = 0;
/** A message with a stored image, as the webhook leaves it. */
async function flyer(tx: Tx, phone: string, status: 'STORED' | 'FAILED' = 'STORED') {
	n++;
	const at = new Date();
	const m = await tx.inboxMessage.create({
		data: { telnyxEventId: `zz-flyer-evt-${n}-${Date.now()}`, direction: 'IN', contactPhone: phone, eventType: 'message.received', kind: 'IMAGE', sentAt: at, receivedAt: at, raw: {} }
	});
	const media = await tx.inboxMedia.create({
		data: { messageId: m.id, mimeType: 'image/jpeg', status, ...(status === 'STORED' && { storagePath: `sha256/zz${n}.jpg`, sha256: `zz${n}`, bytes: 1000, storedAt: at }) }
	});
	return { messageId: m.id, mediaId: media.id };
}

async function seed(tx: Tx) {
	await tx.inboxContact.create({ data: { phone: OWN, label: 'ZZ Collector', collector: true } });
	await tx.inboxContact.create({ data: { phone: OTHER, label: 'Somebody' } });
	await tx.venue.create({ data: { id: VENUE, name: 'ZZ Flyer Lounge', tier: 'C' } });
	await tx.residency.create({
		data: { id: SUNDAYS, venueId: VENUE, eventName: 'ZZ Live Band Sundays', category: 'LIVE_BAND', dayOfWeek: 7, recurrence: 'WEEKLY', register: 'SOCIAL', lineup: ['ZZ Flyer Band'] }
	});
}

const input = (o: Partial<FlyerInput> & { mediaId: string }): FlyerInput => ({
	venueId: VENUE,
	newVenue: null,
	repeat: 'once',
	date: sat,
	monthlyOrdinal: null,
	category: 'LIVE_BAND',
	register: 'SOCIAL',
	startTime: '21:00',
	price: null,
	lineup: [],
	eventName: null,
	source: 'SOCIAL_MEDIA',
	whereSeen: null,
	attachTo: null,
	addToNight: false,
	offer: null,
	separate: false,
	...o
});

test('a lead from our own number’s flyer: a LEAD one-off, its note and price as worded, the settlement, the handled line', () =>
	rolledBack(async (tx) => {
		await seed(tx);
		const f = await flyer(tx, OWN);
		assert.deepEqual(await ownPhones(tx).then((p) => p.filter((x) => x.startsWith('+9994'))), [OWN]);
		assert.equal((await unhandledFlyers([OWN], tx))[OWN], 1);

		const out = await leadFromFlyer(input({ mediaId: f.mediaId, lineup: ['ZZ Guest Band'], price: 'Entry 20K', whereSeen: 'Instagram story' }));
		assert.ok('message' in out);
		assert.match(out.message, /^Lead added: ZZ Guest Band at ZZ Flyer Lounge, .* — on the call list\.$/);

		const o = await tx.occurrence.findFirstOrThrow({ where: { venueId: VENUE, date: new Date(`${sat}T00:00:00Z`) }, include: { prices: true } });
		assert.equal(o.status, 'LEAD');
		assert.equal(o.source, 'SOCIAL_MEDIA');
		assert.equal(o.eventName, 'ZZ Guest Band at ZZ Flyer Lounge'); // blank name: "[act] at [venue]"
		assert.deepEqual(o.lineup, ['ZZ Guest Band']);
		assert.equal(o.callNote, 'From a flyer (social media) — Instagram story. Needs a call.');
		assert.equal(o.priceNote, 'Entry 20K');
		assert.deepEqual(o.prices.map((p) => [p.label, p.amount]), [['Entry', 20000]]);
		assert.equal(out.href, `/occurrences/${o.id}`); // the night's own page

		const s = await tx.inboxSettlement.findFirstOrThrow({ where: { occurrenceId: o.id } });
		assert.equal(s.action, 'ADD');
		assert.equal(s.senderKind, 'flyer');
		assert.equal(s.senderPhone, OWN);
		assert.deepEqual(s.messageIds, [f.messageId]);
		assert.deepEqual((s.value as { flyer: boolean; mediaId: string }).flyer, true);
		assert.equal((s.value as { mediaId: string }).mediaId, f.mediaId);

		const marks = await flyerMarks([f.messageId], tx);
		assert.match(marks[f.mediaId].line, /^→ lead: ZZ Guest Band at ZZ Flyer Lounge, /);
		assert.equal(marks[f.mediaId].href, out.href);
		assert.equal((await unhandledFlyers([OWN], tx))[OWN], undefined); // nothing left to log

		// Handled once: a second go is refused, nothing more written.
		await assert.rejects(leadFromFlyer(input({ mediaId: f.mediaId, date: addDays(sat, 7) })), /already been handled/);
		// The week review doesn't read a flyer as a sender's word.
		const review = await loadReview(week, {}, tx);
		assert.equal(review.blocks.some((b) => b.sender.phone === OWN), false);
	}));

test('already in: the match is shown and nothing saved; "attach as evidence" records EVIDENCE and makes no row', () =>
	rolledBack(async (tx) => {
		await seed(tx);
		const f = await flyer(tx, OTHER);
		const count = async () => [await tx.occurrence.count({ where: { venueId: VENUE } }), await tx.residency.count({ where: { venueId: VENUE } })];
		const before = await count();

		const asked = await leadFromFlyer(input({ mediaId: f.mediaId, date: sun, source: 'FLYER', eventName: 'Live Band Sundays' }));
		assert.ok('duplicates' in asked);
		assert.deepEqual(asked.duplicates.map((d) => d.key), [`residency:${SUNDAYS}`]);
		assert.match(asked.duplicates[0].line, /^ZZ Flyer Lounge already has ZZ Live Band Sundays, Sun 21:00|^ZZ Flyer Lounge already has ZZ Live Band Sundays, Sun, billed ZZ Flyer Band/);
		assert.equal(asked.duplicates[0].name, 'ZZ Live Band Sundays');
		assert.equal(asked.duplicates[0].href, `/residencies/${SUNDAYS}`);
		assert.equal(asked.duplicates[0].addLabel, 'Attach + add the start time (21:00)'); // it has none on file
		assert.deepEqual(await count(), before);
		assert.equal(await tx.inboxSettlement.count({ where: { messageIds: { has: f.messageId } } }), 0);

		const out = await leadFromFlyer(input({ mediaId: f.mediaId, date: sun, source: 'FLYER', attachTo: `residency:${SUNDAYS}` }));
		assert.ok('message' in out);
		assert.equal(out.message, 'Flyer attached as evidence for ZZ Live Band Sundays.');
		assert.equal(out.href, `/residencies/${SUNDAYS}`);
		assert.deepEqual(await count(), before); // no new row
		assert.equal((await tx.residency.findUniqueOrThrow({ where: { id: SUNDAYS } })).startTime, null); // attach only: nothing added

		const s = await tx.inboxSettlement.findFirstOrThrow({ where: { messageIds: { has: f.messageId } } });
		assert.equal(s.action, 'EVIDENCE');
		assert.equal(s.residencyId, SUNDAYS);
		assert.equal(s.date.toISOString().slice(0, 10), sun);
		assert.equal((s.value as { source: string }).source, 'FLYER');
		assert.equal((await flyerMarks([f.messageId], tx))[f.mediaId].line, '→ evidence for: ZZ Live Band Sundays');

		// "It's different — save anyway": a new lead beside it.
		const g = await flyer(tx, OTHER);
		const saved = await leadFromFlyer(input({ mediaId: g.mediaId, date: sun, eventName: 'ZZ Sunday Comedy', category: 'COMEDY', separate: true }));
		assert.ok('message' in saved);
		assert.equal(await tx.occurrence.count({ where: { venueId: VENUE, eventName: 'ZZ Sunday Comedy', status: 'LEAD' } }), 1);
	}));

test('a new venue: made with its zone, a weekly lead from the start date, the note on the standing night', () =>
	rolledBack(async (tx) => {
		await seed(tx);
		const zone = await tx.zone.findFirstOrThrow({ where: { active: true }, select: { name: true } });
		const f = await flyer(tx, OTHER);
		const out = await leadFromFlyer(
			input({ mediaId: f.mediaId, venueId: null, newVenue: { name: 'ZZ Flyer Brand New Garden', zoneName: zone.name }, repeat: 'weekly', date: sun, source: 'FLYER', whereSeen: 'sent by a fan', price: 'Free entry before 9' })
		);
		assert.ok('message' in out);
		const v = await tx.venue.findFirstOrThrow({ where: { name: 'ZZ Flyer Brand New Garden' } });
		assert.equal(v.zoneName, zone.name);
		const r = await tx.residency.findFirstOrThrow({ where: { venueId: v.id } });
		assert.equal(r.recurrence, 'WEEKLY');
		assert.equal(r.dayOfWeek, 7);
		assert.equal(r.lastConfirmed, null); // a lead: never confirmed from a flyer
		assert.equal(r.source, 'FLYER');
		assert.equal(r.eventName, 'Live band at ZZ Flyer Brand New Garden');
		assert.equal(r.notes, 'From a flyer (flyer) — sent by a fan. Needs a call.\nPrice as advertised: Free entry before 9');
		assert.equal(out.href, `/residencies/${r.id}`);
		const s = await tx.inboxSettlement.findFirstOrThrow({ where: { residencyId: r.id } });
		assert.equal(s.action, 'ADD');
		assert.equal(s.date.toISOString().slice(0, 10), sun);
	}));

test('refused: a flyer not stored, a bad time, no venue', () =>
	rolledBack(async (tx) => {
		await seed(tx);
		const failed = await flyer(tx, OTHER, 'FAILED');
		await assert.rejects(leadFromFlyer(input({ mediaId: failed.mediaId })), /isn’t stored/);
		const f = await flyer(tx, OTHER);
		await assert.rejects(leadFromFlyer(input({ mediaId: f.mediaId, startTime: '9pm' })), /A time like 21:00/);
		await assert.rejects(leadFromFlyer(input({ mediaId: f.mediaId, venueId: null })), /Which venue/);
		assert.equal(await tx.inboxSettlement.count({ where: { messageIds: { has: f.messageId } } }), 0);
	}));

test('a collector: not an unknown sender, not a week to settle — its flyers still counted', () =>
	rolledBack(async (tx) => {
		await seed(tx);
		const unknownNow = (await loadReview(week, {}, tx)).unknown;
		const thisWeek = new Date(`${week}T09:00:00+03:00`); // inside the review week
		await tx.inboxMessage.create({ data: { telnyxEventId: `zz-flyer-txt-${Date.now()}`, direction: 'IN', contactPhone: OWN, eventType: 'message.received', kind: 'TEXT', text: 'look at this one', sentAt: thisWeek, receivedAt: thisWeek, raw: {} } });
		await flyer(tx, OWN);
		const threads = await loadThreads('all', tx);
		assert.equal(threads.find((t) => t.phone === OWN)?.match.status, 'collector');
		assert.equal((await loadThreads('unknown', tx)).some((t) => t.phone === OWN), false);
		const review = await loadReview(week, {}, tx);
		assert.equal(review.blocks.some((b) => b.sender.phone === OWN), false);
		assert.equal(review.unknown, unknownNow); // not counted as an unknown sender
		assert.equal((await unhandledFlyers(await ownPhones(tx), tx))[OWN], 1);
		// Turned off: the same number is just unknown again, and no longer ours.
		await tx.inboxContact.update({ where: { phone: OWN }, data: { collector: false } });
		assert.equal((await loadThreads('unknown', tx)).some((t) => t.phone === OWN), true);
		assert.equal((await ownPhones(tx)).includes(OWN), false);
	}));

test('skip — not listing: a SKIP with no night and its reason; drops out of the count; undo puts it back', () =>
	rolledBack(async (tx) => {
		await seed(tx);
		const f = await flyer(tx, OWN);
		const g = await flyer(tx, OWN);
		assert.equal((await unhandledFlyers([OWN], tx))[OWN], 2);

		assert.equal((await skipFlyer(f.mediaId, '  past date ')).message, 'Flyer skipped: past date.');
		const s = await tx.inboxSettlement.findFirstOrThrow({ where: { messageIds: { has: f.messageId } } });
		assert.deepEqual([s.action, s.senderKind, s.residencyId, s.occurrenceId], ['SKIP', 'flyer', null, null]);
		assert.deepEqual(s.messageIds, [f.messageId]);
		assert.deepEqual([(s.value as { mediaId: string }).mediaId, (s.value as { reason: string }).reason], [f.mediaId, 'past date']);
		assert.deepEqual((await flyerMarks([f.messageId], tx))[f.mediaId], { line: '→ skipped: past date', href: '', skipped: true });
		assert.equal((await unhandledFlyers([OWN], tx))[OWN], 1); // the other one still to log

		await skipFlyer(g.mediaId, null); // no reason
		assert.equal((await flyerMarks([g.messageId], tx))[g.mediaId].line, '→ skipped');
		assert.equal((await unhandledFlyers([OWN], tx))[OWN], undefined);

		// Skipped: no lead from it, nor a second skip, until it's undone.
		await assert.rejects(leadFromFlyer(input({ mediaId: f.mediaId })), /was skipped — undo the skip first/);
		await assert.rejects(skipFlyer(f.mediaId, 'again'), /was skipped/);

		await unskipFlyer(f.mediaId);
		assert.equal((await flyerMarks([f.messageId], tx))[f.mediaId], undefined);
		assert.equal((await unhandledFlyers([OWN], tx))[OWN], 1);
		await assert.rejects(unskipFlyer(f.mediaId), /isn’t skipped/);
		assert.ok('message' in (await leadFromFlyer(input({ mediaId: f.mediaId })))); // now it can be a lead
		await assert.rejects(unskipFlyer(f.mediaId), /isn’t skipped/); //               and undo never touches a lead

		// The one-night rule still holds for everything but a skip.
		await assert.rejects(
			tx.inboxSettlement.create({ data: { week: new Date(`${week}T00:00:00Z`), senderPhone: OWN, senderKind: 'flyer', date: new Date(`${week}T00:00:00Z`), action: 'ADD', appliedBy: 'TEST' } }),
			/inbox_settlement_one_night/
		);
	}));

test('attach + add, a one-off: the act it lacks joins; its start and price stay, and what differs goes to its call note', () =>
	rolledBack(async (tx) => {
		await seed(tx);
		const id = 'zz-flyer-saturday-gig';
		await tx.occurrence.create({
			data: { id, venueId: VENUE, date: new Date(`${sat}T00:00:00Z`), eventName: 'ZZ Saturday Gig', category: 'LIVE_BAND', lineup: ['ZZ Flyer Band'], startTime: '20:00', priceNote: 'Entry 20K', callNote: 'Ask about parking.', source: 'OWNER', status: 'CONFIRMED', prices: { create: [{ label: 'Entry', amount: 20000 }] } }
		});
		const f = await flyer(tx, OWN);
		const form = { mediaId: f.mediaId, lineup: ['ZZ Flyer Band', 'ZZ Heaven Sam'], startTime: '22:00', price: 'Entry 30K' };

		const asked = await leadFromFlyer(input(form));
		assert.ok('duplicates' in asked);
		const d = asked.duplicates.find((x) => x.key === `occurrence:${id}`)!;
		assert.equal(d.href, `/occurrences/${id}`);
		assert.equal(d.name, 'ZZ Saturday Gig');
		assert.equal(d.addLabel, 'Attach + add ZZ Heaven Sam to the lineup, and note what differs');
		assert.deepEqual(d.differs, ['starts 22:00 on the flyer, 20:00 on file', 'price on the flyer: Entry 30K (on file: Entry 20K)']);

		const out = await leadFromFlyer(input({ ...form, attachTo: `occurrence:${id}`, addToNight: true }));
		assert.ok('message' in out);
		assert.equal(out.message, 'Flyer attached as evidence for ZZ Saturday Gig — added ZZ Heaven Sam to the lineup; what differs is in its call note.');
		assert.equal(out.href, `/occurrences/${id}`);

		const o = await tx.occurrence.findUniqueOrThrow({ where: { id }, include: { prices: true } });
		assert.deepEqual(o.lineup, ['ZZ Flyer Band', 'ZZ Heaven Sam']);
		assert.equal(o.startTime, '20:00'); //            never over what it has
		assert.equal(o.priceNote, 'Entry 20K');
		assert.deepEqual(o.prices.map((p) => [p.label, p.amount]), [['Entry', 20000]]);
		assert.equal(o.status, 'CONFIRMED'); //           its status and source stay
		assert.equal(o.source, 'OWNER');
		assert.equal(o.callNote, 'Ask about parking.\nFlyer (social media) differs: starts 22:00 on the flyer, 20:00 on file; price on the flyer: Entry 30K (on file: Entry 20K). Needs a call.');
		assert.equal(await tx.occurrence.count({ where: { venueId: VENUE } }), 1); // no new row

		const s = await tx.inboxSettlement.findFirstOrThrow({ where: { messageIds: { has: f.messageId } } });
		assert.equal(s.action, 'EVIDENCE');
		assert.equal(s.occurrenceId, id);
		const v = s.value as { source: string; added: unknown; noted: string };
		assert.equal(v.source, 'SOCIAL_MEDIA');
		assert.deepEqual(v.added, { acts: ['ZZ Heaven Sam'], startTime: null, price: null, offer: null });
		assert.match(v.noted, /^Flyer \(social media\) differs: /);
		// A one-off: “Use as poster” offered, this date only.
		assert.deepEqual(await flyerMarks([f.messageId], tx).then((m) => m[f.mediaId]), { line: '→ evidence for: ZZ Saturday Gig', href: `/occurrences/${id}`, poster: { standing: false, done: null } });
	}));

test('attach + add, a standing night from a dated flyer: the act on that date’s row, the start and price it lacked on the night', () =>
	rolledBack(async (tx) => {
		await seed(tx);
		const f = await flyer(tx, OWN);
		const form = { mediaId: f.mediaId, date: sun, eventName: 'ZZ Live Band Sundays', lineup: ['ZZ Heaven Sam'], startTime: '21:00', price: 'Entry 10K' };
		const asked = await leadFromFlyer(input(form));
		assert.ok('duplicates' in asked);
		assert.equal(asked.duplicates[0].addLabel, 'Attach + add ZZ Heaven Sam to the lineup, the start time (21:00) and the price (Entry 10K)');

		const out = await leadFromFlyer(input({ ...form, attachTo: `residency:${SUNDAYS}`, addToNight: true }));
		assert.ok('message' in out);
		assert.equal(out.href, `/residencies/${SUNDAYS}`);

		const r = await tx.residency.findUniqueOrThrow({ where: { id: SUNDAYS }, include: { prices: true } });
		assert.deepEqual(r.lineup, ['ZZ Flyer Band']); //   that date only: the standing billing stays
		assert.equal(r.startTime, '21:00');
		assert.deepEqual(r.prices.map((p) => [p.label, p.amount]), [['Entry', 10000]]);
		assert.equal(r.notes, 'Price as advertised: Entry 10K');
		assert.equal(r.source, null); //                   not a confirmation
		const row = await tx.occurrence.findFirstOrThrow({ where: { residencyId: SUNDAYS, date: new Date(`${sun}T00:00:00Z`) } });
		assert.deepEqual(row.lineup, ['ZZ Flyer Band', 'ZZ Heaven Sam']);
		assert.equal(row.status, 'LEAD'); //               made in the state the date reads: unconfirmed

		const s = await tx.inboxSettlement.findFirstOrThrow({ where: { messageIds: { has: f.messageId } } });
		assert.equal(s.residencyId, SUNDAYS);
		assert.equal(s.date.toISOString().slice(0, 10), sun);
		assert.deepEqual((s.value as { added: unknown }).added, { acts: ['ZZ Heaven Sam'], startTime: '21:00', price: 'Entry 10K', offer: null });
		assert.equal((s.value as { noted?: string }).noted, undefined);
	}));

test('offers: a new lead carries the flyer’s offer (not heard); attach + add puts one the night lacks on that date, never twice', () =>
	rolledBack(async (tx) => {
		await seed(tx);
		const f = await flyer(tx, OWN);
		const out = await leadFromFlyer(input({ mediaId: f.mediaId, lineup: ['ZZ Guest Band'], offer: { kind: 'DRINK', label: 'Two-for-one cocktails', condition: 'before 10pm', until: null } }));
		assert.ok('message' in out);
		const o = await tx.occurrence.findFirstOrThrow({ where: { venueId: VENUE, date: new Date(`${sat}T00:00:00Z`) }, include: { perks: true } });
		assert.deepEqual(o.perks.map((p) => [p.kind, p.label, p.condition, p.confirmedOn]), [['DRINK', 'Two-for-one cocktails', 'before 10pm', null]]);

		// The standing Sunday has no offers: attach + add offers the theme, on that Sunday only.
		const g = await flyer(tx, OWN);
		const form = { mediaId: g.mediaId, date: sun, eventName: 'ZZ Live Band Sundays', startTime: null, offer: { kind: 'THEME', label: 'All-white party', condition: null, until: null } };
		const asked = await leadFromFlyer(input(form));
		assert.ok('duplicates' in asked);
		assert.equal(asked.duplicates[0].addLabel, 'Attach + add the theme (All-white party)');
		const done = await leadFromFlyer(input({ ...form, attachTo: `residency:${SUNDAYS}`, addToNight: true }));
		assert.ok('message' in done);
		assert.match(done.message, /added the theme “All-white party”/);
		const row = await tx.occurrence.findFirstOrThrow({ where: { residencyId: SUNDAYS, date: new Date(`${sun}T00:00:00Z`) }, include: { perks: true } });
		assert.equal(row.status, 'LEAD');
		assert.deepEqual(row.perks.map((p) => [p.kind, p.label, p.confirmedOn]), [['THEME', 'All-white party', null]]);
		assert.equal(await tx.perk.count({ where: { residencyId: SUNDAYS } }), 0, 'a dated flyer: that date only');
		const s = await tx.inboxSettlement.findFirstOrThrow({ where: { messageIds: { has: g.messageId } } });
		assert.deepEqual((s.value as { added: { offer: unknown } }).added.offer, form.offer);
		assert.equal((s.value as { source: string }).source, 'SOCIAL_MEDIA');
	}));
