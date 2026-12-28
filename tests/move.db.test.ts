// npm run test:db — moving a one-off to another date from its page. The night
// moves whole (poster, prices, lineup, offers, contact, reminders, a planned
// visit), its id takes the new date and the old URL redirects; the old date
// shows nothing; a night already at the venue on the new date refuses the move;
// a standing night's date doesn't move. Every test builds its own rows inside a
// transaction and rolls it back.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { createPrisma, type Tx } from '../src/lib/server/db.ts';
import { addDays, kampalaToday, nextMonday } from '../src/lib/build/week.ts';
import { loadWeek } from '../src/lib/server/register.ts';
import { moveOneOff, currentIds, movedFrom } from '../src/lib/server/move.ts';
import { actions, load } from '../src/routes/(app)/occurrences/[id]/+page.server.ts';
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

const week = nextMonday(kampalaToday());
const mon = week;
const wed = addDays(week, 2);
const fri = addDays(week, 4);
const nextWed = addDays(week, 9);
const asDate = (d: string) => new Date(`${d}T00:00:00Z`);
const VENUE = 'zz-move-venue';
const OTHER = 'zz-move-other-venue';
const ID = `zz-rise-rave-${mon}`;

async function seed(tx: Tx) {
	await tx.venue.create({ data: { id: VENUE, name: 'ZZ Move Lounge', zoneName: 'KOLOLO' } });
	await tx.venue.create({ data: { id: OTHER, name: 'ZZ Elsewhere', zoneName: 'KOLOLO' } });
	await tx.occurrence.create({
		data: { id: ID, venueId: VENUE, date: asDate(mon), eventName: 'ZZ Rise & Rave', category: 'DJ', register: 'HIGH_ENERGY', startTime: '05:00', endTime: '10:00', lineup: ['ZZ DJ Sunrise'], status: 'CONFIRMED', confirmedOn: new Date(), confirmedBy: 'YSM', source: 'PROMOTER', bookingPhone: '0700000000', bookingPhoneNote: 'for reservations', callNote: 'ask about parking' }
	});
	await tx.price.create({ data: { occurrenceId: ID, label: 'Entry', amount: 50000, sortOrder: 0 } });
	await tx.perk.create({ data: { occurrenceId: ID, kind: 'DRINK', label: 'Free mimosa before 6' } });
	await tx.poster.create({ data: { occurrenceId: ID, storagePath: 'sha256/zz.jpg', sha256: 'zz', mimeType: 'image/jpeg', bytes: 1, source: 'UPLOAD', showsDate: true, showsGuest: false, addedBy: 'TEST' } });
	await tx.reminder.create({ data: { occurrenceId: ID, body: 'ZZ get the flyer' } });
	await tx.visit.create({ data: { occurrenceId: ID, date: asDate(mon) } });
	await tx.publication.create({ data: { occurrenceId: ID, nightDate: asDate(mon), postType: 'ROUND_UP', platform: 'instagram', postedAt: new Date() } });
}

type Result = { status?: number; data?: Record<string, unknown> } & Record<string, unknown>;
async function save(id: string, fields: Record<string, string>): Promise<Result | { redirect: string; status: number }> {
	const o = await (await import('./support/prisma.ts')).prisma.occurrence.findUniqueOrThrow({ where: { id } });
	const f = new FormData();
	for (const [k, v] of Object.entries({ eventName: o.eventName, category: o.category, startTime: o.startTime ?? '', endTime: o.endTime ?? '', register: o.register ?? '', updatedAt: o.updatedAt.toISOString(), wasDate: o.date.toISOString().slice(0, 10), bookingPhone: o.bookingPhone ?? '', bookingPhoneNote: o.bookingPhoneNote ?? '', ...fields })) f.set(k, v);
	try {
		return await (actions.save as (e: unknown) => Promise<Result>)({ params: { id }, request: new Request('http://x/', { method: 'POST', body: f }) });
	} catch (e) {
		const r = e as { location?: string; status: number };
		if (r.location) return { redirect: r.location, status: r.status };
		throw e;
	}
}
const ids = (rows: { key: string }[]) => rows.map((r) => r.key);

test('a move from the page: the id takes the new date, everything goes with it, the old date shows nothing, the old URL redirects', () =>
	rolledBack(async (tx) => {
		await seed(tx);
		assert.ok(ids((await loadWeek(week, tx)).rows).includes(ID), 'on Monday before the move');

		// Save with a new date, unconfirmed: refused, nothing written.
		const asked = (await save(ID, { date: nextWed })) as Result;
		assert.equal(asked.status, 400);
		assert.match(String((asked.data as { error: string }).error), /Confirm the move first/);
		assert.equal((await tx.occurrence.findUniqueOrThrow({ where: { id: ID } })).date.toISOString().slice(0, 10), mon);

		// Move confirmed: redirected to the new id.
		const NEW = `zz-rise-rave-${nextWed}`;
		assert.deepEqual(await save(ID, { date: nextWed, move: nextWed }), { redirect: `/occurrences/${NEW}?moved=1`, status: 303 });
		assert.equal(await tx.occurrence.findUnique({ where: { id: ID } }), null, 'no row left on the old id');
		const o = await tx.occurrence.findUniqueOrThrow({ where: { id: NEW } });
		assert.equal(o.date.toISOString().slice(0, 10), nextWed);
		assert.deepEqual(
			[o.eventName, o.startTime, o.endTime, o.lineup, o.status, o.confirmedBy, o.bookingPhone, o.bookingPhoneNote, o.callNote],
			['ZZ Rise & Rave', '05:00', '10:00', ['ZZ DJ Sunrise'], 'CONFIRMED', 'YSM', '0700000000', 'for reservations', 'ask about parking'],
			'facts, contact and notes as they were'
		);
		for (const [what, n] of [
			['price', await tx.price.count({ where: { occurrenceId: NEW } })],
			['offer', await tx.perk.count({ where: { occurrenceId: NEW } })],
			['poster', await tx.poster.count({ where: { occurrenceId: NEW } })],
			['reminder', await tx.reminder.count({ where: { occurrenceId: NEW } })],
			['publication', await tx.publication.count({ where: { occurrenceId: NEW } })]
		] as const)
			assert.equal(n, 1, `its ${what} went with it`);
		assert.equal((await tx.visit.findFirstOrThrow({ where: { occurrenceId: NEW } })).date.toISOString().slice(0, 10), nextWed, 'the planned visit moved too');
		assert.equal((await tx.publication.findFirstOrThrow({ where: { occurrenceId: NEW } })).nightDate.toISOString().slice(0, 10), mon, 'a past post still says what it said');
		assert.equal(await tx.dateOff.count({ where: { occurrenceId: NEW } }), 0, 'no Off: the old date shows nothing, not "off"');

		const before = (await loadWeek(week, tx)).rows;
		assert.ok(!ids(before).includes(ID) && !ids(before).includes(NEW), 'the old week shows nothing on Monday');
		const after = (await loadWeek(addDays(week, 7), tx)).rows.find((r) => r.key === NEW);
		assert.equal(after?.date, nextWed, 'the new week has it on the new date');

		const m = await tx.occurrenceMove.findFirstOrThrow({ where: { fromId: ID } });
		assert.deepEqual([m.occurrenceId, m.fromDate.toISOString().slice(0, 10), m.toDate.toISOString().slice(0, 10), m.movedBy], [NEW, mon, nextWed, 'TEST']);

		// The old URL redirects, keeping its query.
		await assert.rejects((load as (e: unknown) => Promise<unknown>)({ params: { id: ID }, url: new URL(`http://x/occurrences/${ID}?attended=1`) }), (e: { status: number; location: string }) => {
			assert.deepEqual([e.status, e.location], [308, `/occurrences/${NEW}?attended=1`]);
			return true;
		});
		await assert.rejects((load as (e: unknown) => Promise<unknown>)({ params: { id: 'zz-never-was' }, url: new URL('http://x/') }), (e: { status: number }) => e.status === 404);
	}));

test('moved twice: the first URL still finds it, and the inbox rows naming an old id find it too', () =>
	rolledBack(async (tx) => {
		await seed(tx);
		const a = await moveOneOff(tx, ID, wed, 'TEST');
		const b = await moveOneOff(tx, a, fri, 'TEST');
		assert.deepEqual([a, b], [`zz-rise-rave-${wed}`, `zz-rise-rave-${fri}`]);
		assert.equal(await movedFrom(ID, tx), b, 'the first id goes to where it is now');
		assert.equal(await movedFrom(a, tx), b);
		assert.deepEqual([...(await currentIds([ID, a, 'zz-unmoved', null], tx))].sort(), [[ID, b], [a, b]].sort());
		// An old id on file again (a new night) is that night's, not the moved one's.
		await tx.occurrence.create({ data: { id: ID, venueId: OTHER, date: asDate(mon), eventName: 'ZZ Rise & Rave', category: 'DJ' } });
		assert.deepEqual([...(await currentIds([ID], tx))], []);
	}));

test('a night already at that venue on the new date: refused, named, nothing moved — never merged', () =>
	rolledBack(async (tx) => {
		await seed(tx);
		await tx.occurrence.create({ data: { id: `zz-quiz-${wed}`, venueId: VENUE, date: asDate(wed), eventName: 'ZZ Quiz', category: 'QUIZ' } });
		await assert.rejects(moveOneOff(tx, ID, wed, 'TEST'), /ZZ Move Lounge already has ZZ Quiz on Wed .*Nothing moved/);
		// A standing night that runs there that day counts too.
		await tx.residency.create({ data: { id: 'zz-move-fridays', venueId: VENUE, eventName: 'ZZ Fridays', category: 'DJ', dayOfWeek: 5, register: 'SOCIAL', startTime: '22:00' } });
		await assert.rejects(moveOneOff(tx, ID, fri, 'TEST'), /already has ZZ Fridays on Fri/);
		// Another venue's night that day is no clash.
		await tx.occurrence.create({ data: { id: `zz-elsewhere-${nextWed}`, venueId: OTHER, date: asDate(nextWed), eventName: 'ZZ Elsewhere Night', category: 'DJ' } });
		assert.equal(await moveOneOff(tx, ID, nextWed, 'TEST'), `zz-rise-rave-${nextWed}`);
		assert.equal(await tx.occurrenceMove.count({ where: { fromId: ID } }), 1, 'only the move that went through is recorded');
	}));

test('refused: a standing night’s date, a date that’s off, an attended night, a date that isn’t one', () =>
	rolledBack(async (tx) => {
		await seed(tx);
		await tx.residency.create({ data: { id: 'zz-move-mondays', venueId: OTHER, eventName: 'ZZ Mondays', category: 'DJ', dayOfWeek: 1, register: 'SOCIAL', startTime: '21:00' } });
		const OV = `zz-mondays-${mon}`;
		await tx.occurrence.create({ data: { id: OV, venueId: OTHER, residencyId: 'zz-move-mondays', date: asDate(mon), eventName: 'ZZ Mondays', category: 'DJ' } });
		await assert.rejects(moveOneOff(tx, OV, wed, 'TEST'), /Only a one-off can move/);
		await tx.occurrence.update({ where: { id: ID }, data: { status: 'CANCELLED' } });
		await assert.rejects(moveOneOff(tx, ID, wed, 'TEST'), /It’s off on Mon .*Undo the Off first/);
		await tx.occurrence.update({ where: { id: ID }, data: { status: 'CONFIRMED', attendedAt: asDate(mon), source: 'ATTENDED' } });
		await assert.rejects(moveOneOff(tx, ID, wed, 'TEST'), /attended on Mon/);
		await tx.occurrence.update({ where: { id: ID }, data: { attendedAt: null } });
		await assert.rejects(moveOneOff(tx, ID, '2026-02-30', 'TEST'), /isn’t a real date/);
		assert.equal(await moveOneOff(tx, ID, mon, 'TEST'), ID, 'the same date: nothing to move');
		assert.equal(await tx.occurrenceMove.count(), 0);
	}));

test('an id without the date keeps its id; the date moves, and the move is recorded', () =>
	rolledBack(async (tx) => {
		await seed(tx);
		await tx.occurrence.create({ data: { id: 'zz-plain-id', venueId: OTHER, date: asDate(mon), eventName: 'ZZ Plain', category: 'DJ' } });
		assert.equal(await moveOneOff(tx, 'zz-plain-id', wed, 'TEST'), 'zz-plain-id');
		assert.equal((await tx.occurrence.findUniqueOrThrow({ where: { id: 'zz-plain-id' } })).date.toISOString().slice(0, 10), wed);
		assert.equal(await tx.occurrenceMove.count({ where: { fromId: 'zz-plain-id', occurrenceId: 'zz-plain-id' } }), 1);
		assert.equal(await movedFrom('zz-plain-id', tx), 'zz-plain-id');
	}));

test('the new id is taken: prefixed with the venue, like a new night’s on a clash', () =>
	rolledBack(async (tx) => {
		await seed(tx);
		await tx.occurrence.create({ data: { id: `zz-rise-rave-${wed}`, venueId: OTHER, date: asDate(wed), eventName: 'ZZ Rise & Rave', category: 'DJ' } });
		assert.equal(await moveOneOff(tx, ID, wed, 'TEST'), `${VENUE}-zz-rise-rave-${wed}`);
	}));
