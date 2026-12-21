// npm run test:db — the nav's search against the dev database: a dated
// one-off comes back with its date and state, and a night whose acts take
// turns shows the right act on each date (and an act lists only its own
// turns). Every test builds its own rows inside a transaction and rolls it back.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { createPrisma, type Tx } from '../src/lib/server/db.ts';
import { addDays, kampalaToday } from '../src/lib/build/week.ts';
import { nextOn, mondayOf } from '../src/lib/build/add.ts';
import { search } from '../src/lib/server/search.ts';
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

const today = kampalaToday();
const asDate = (d: string) => new Date(`${d}T00:00:00Z`);
const VENUE = 'zz-srch-cafe';

const venue = (tx: Tx) => tx.venue.create({ data: { id: VENUE, name: 'ZZ Srch Café Kolo', zoneName: 'KOLOLO' } });

test('a dated one-off: found by its name and by its venue (accents ignored), with its date, how far, its state and its Build link', () =>
	rolledBack(async (tx) => {
		await venue(tx);
		const date = addDays(today, 5);
		await tx.occurrence.create({
			data: { id: 'zz-srch-countdown', venueId: VENUE, date: asDate(date), eventName: 'ZZ Srch Countdown', category: 'THEMED_NIGHT', status: 'CONFIRMED', confirmedOn: new Date(), startTime: '21:00', register: 'HIGH_ENERGY', source: 'OWNER' }
		});
		await tx.occurrence.create({
			data: { id: 'zz-srch-countdown-old', venueId: VENUE, date: asDate(addDays(today, 3)), eventName: 'ZZ Srch Countdown Warm-up', category: 'THEMED_NIGHT', status: 'CANCELLED' }
		});

		const r = await search('zz SRCH countdown', { today, db: tx });
		const [live, cancelled] = r.nights.items;
		assert.deepEqual(
			[live.kind, live.href, live.venue, live.zone, live.status, live.dates[0].date, live.dates[0].rel, live.dates[0].state],
			['one-off', '/occurrences/zz-srch-countdown', 'ZZ Srch Café Kolo', 'KOLOLO', 'active', date, 'in 5 days', 'confirmed']
		);
		assert.equal(live.dates[0].href, `/build?week=${mondayOf(date)}&highlight=zz-srch-countdown`);
		// Cancelled: still found, labelled, below the live one, and off.
		assert.deepEqual([cancelled.status, cancelled.dates[0].state], ['cancelled', 'off']);

		// The venue's name finds the night too ("cafe" for "Café"), and the venue itself.
		const byVenue = await search('srch cafe countdown', { today, db: tx });
		assert.equal(byVenue.nights.items[0].key, 'o:zz-srch-countdown');
		const venues = await search('zz srch cafe', { today, db: tx });
		assert.deepEqual(venues.venues.items, [{ id: VENUE, name: 'ZZ Srch Café Kolo', zone: 'KOLOLO', href: `/venues/${VENUE}` }]);

		// Two weeks back is in the window; five weeks back only under "show all".
		await tx.occurrence.update({ where: { id: 'zz-srch-countdown' }, data: { date: asDate(addDays(today, -35)) } });
		assert.equal((await search('zz srch countdown', { today, db: tx })).nights.items.some((n) => n.key === 'o:zz-srch-countdown'), false);
		const all = await search('zz srch countdown', { today, db: tx, all: 'nights' });
		assert.deepEqual(all.nights.items.find((n) => n.key === 'o:zz-srch-countdown')?.status, 'past');
	}));

test('acts taking turns: each date shows its own act, a swap wins its week, and an act lists only its turns', () =>
	rolledBack(async (tx) => {
		await venue(tx);
		await tx.act.create({ data: { id: 'zz-srch-quintet', name: 'ZZ Srch Quintet', aliases: ['ZZ Srch Quintette'], role: 'BAND' } });
		await tx.act.create({ data: { id: 'zz-srch-vipi', name: 'ZZ Srch Vipi', role: 'BAND' } });
		const first = nextOn(today, 7); // the next Sunday from today
		await tx.residency.create({
			data: {
				id: 'zz-srch-sundays', venueId: VENUE, eventName: 'ZZ Srch Live Sundays', category: 'LIVE_BAND', dayOfWeek: 7, register: 'SOCIAL', startTime: '20:30',
				rotation: ['ZZ Srch Quintet', 'ZZ Srch Vipi'], rotationAnchor: asDate(first)
			}
		});
		const third = addDays(first, 14);
		// Third Sunday is Quintet's turn; Vipi swaps in for that week only.
		await tx.occurrence.create({
			data: { id: 'zz-srch-sundays-swap', venueId: VENUE, residencyId: 'zz-srch-sundays', date: asDate(third), eventName: 'ZZ Srch Live Sundays', category: 'LIVE_BAND', status: 'CONFIRMED', confirmedOn: new Date(), lineup: ['ZZ Srch Vipi'] }
		});

		const r = await search('zz srch live sundays', { today, db: tx });
		const n = r.nights.items.find((x) => x.key === 'r:zz-srch-sundays')!;
		assert.deepEqual([n.kind, n.pattern, n.href], ['standing', 'Every Sunday', '/residencies/zz-srch-sundays']);
		assert.deepEqual(
			n.dates.map((d) => [d.date, d.acts, d.state]),
			[
				[first, ['ZZ Srch Quintet'], 'lead'],
				[addDays(first, 7), ['ZZ Srch Vipi'], 'lead'],
				[third, ['ZZ Srch Vipi'], 'confirmed']
			]
		);
		assert.equal(n.dates[0].href, `/build?week=${mondayOf(first)}&highlight=${encodeURIComponent(`zz-srch-sundays|${first}`)}`);
		assert.equal(n.dates[2].href, `/build?week=${mondayOf(third)}&highlight=${encodeURIComponent(`zz-srch-sundays|${third}`)}`); // the swap's row too: night|date
		// The swap is one of the night's shown dates: not listed again on its own.
		assert.equal(r.nights.items.some((x) => x.key === 'o:zz-srch-sundays-swap'), false);

		// An act, by its alias: its own turns only — the swapped week isn't Quintet's.
		const q = await search('srch quintette', { today, db: tx });
		const act = q.acts.items[0];
		assert.deepEqual([act.name, act.role, act.href], ['ZZ Srch Quintet', 'Band', '/acts/zz-srch-quintet']);
		assert.deepEqual(act.dates.map((d) => d.date), [first, addDays(first, 28), addDays(first, 42)]);
		// …and the nights that bill it come with the act.
		assert.equal(q.nights.items.find((x) => x.key === 'r:zz-srch-sundays')?.note, 'bills ZZ Srch Quintet');
		const v = await search('zz srch vipi', { today, db: tx });
		assert.deepEqual(v.acts.items[0].dates.map((d) => d.date), [addDays(first, 7), third, addDays(first, 21)]);
	}));
