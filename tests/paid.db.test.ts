// npm run test:db — paid clients, dated, against the dev database in
// rolled-back transactions: engagements for a venue, an act and an organiser
// label their nights on the build pages' rows only on dates they cover; the
// order is untouched; saving defaults the end to the month's last day, ending
// stops it today; the table is closed to the public roles and no public view
// carries paid status.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { createPrisma, type Tx } from '../src/lib/server/db.ts';
import { addDays, kampalaToday, nextMonday } from '../src/lib/build/week.ts';
import { loadWeek } from '../src/lib/server/register.ts';
import { listing, paidCounts } from '../src/lib/build/categories.ts';
import { paidLabel } from '../src/lib/build/paid.ts';
import { endEngagement, engagementsFor, saveEngagement } from '../src/lib/server/paid.ts';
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
const day = (n: number) => addDays(week, n); // 0 = Monday
const D = (d: string) => new Date(`${d}T00:00:00Z`);

async function seed(tx: Tx) {
	await tx.venue.create({ data: { id: 'zz-paid-venue', name: 'ZZ Paid Venue', tier: 'C' } });
	await tx.venue.create({ data: { id: 'zz-paid-other', name: 'ZZ Other Venue', tier: 'C' } });
	await tx.act.create({ data: { id: 'zz-paid-act', name: 'ZZ Paid Band', aliases: ['ZZ The Paid Band'] } });
	await tx.organiser.create({ data: { id: 'zz-paid-org', name: 'ZZ Paid Promotions' } });
	const night = (id: string, venueId: string, dayOfWeek: number, o: object = {}) =>
		tx.residency.create({ data: { id, venueId, eventName: id, category: 'LIVE_BAND', dayOfWeek, recurrence: 'WEEKLY', register: 'SOCIAL', startTime: '21:00', ...o } });
	await night('zz-paid-mon', 'zz-paid-venue', 1); //                           the venue's, Monday: before its engagement starts
	await night('zz-paid-thu', 'zz-paid-venue', 4); //                           the venue's, Thursday: inside
	await night('zz-paid-band', 'zz-paid-other', 5, { lineup: ['ZZ The Paid Band'] }); // the act billed (by alias), Friday
	await night('zz-paid-promo', 'zz-paid-other', 6, { organiserId: 'zz-paid-org' }); // the organiser's, Saturday
	await night('zz-paid-none', 'zz-paid-other', 7); //                          nobody paying
	// A one-week guest: the act joins Sunday's night on that date only.
	await tx.occurrence.create({ data: { id: 'zz-paid-none-guest', venueId: 'zz-paid-other', residencyId: 'zz-paid-none', date: D(day(6)), eventName: 'zz-paid-none', category: 'LIVE_BAND', lineup: ['ZZ Paid Band'], status: 'LEAD' } });
}

const labels = (rows: Awaited<ReturnType<typeof loadWeek>>['rows']) =>
	Object.fromEntries(rows.filter((r) => r.eventName.startsWith('zz-paid')).map((r) => [`${r.eventName} ${r.date}`, paidLabel(r.paid)]));

test('venue, act and organiser engagements label their nights on the dates they cover — and nothing else moves', () =>
	rolledBack(async (tx) => {
		await seed(tx);
		const before = (await loadWeek(week, tx, { paid: true })).rows.map((r) => r.key);

		await tx.paidEngagement.create({ data: { venueId: 'zz-paid-venue', product: 'Line 1 campaign', startDate: D(day(2)), endDate: D(day(30)) } }); // from Wednesday
		await tx.paidEngagement.create({ data: { actId: 'zz-paid-act', product: 'Band Night Promo — Pro', startDate: D(day(-10)), endDate: D(day(5)) } }); // to Saturday
		await tx.paidEngagement.create({ data: { organiserId: 'zz-paid-org', product: 'Bundle', startDate: D(day(0)), endDate: D(day(6)) } });

		const { rows } = await loadWeek(week, tx, { paid: true });
		assert.deepEqual(labels(rows), {
			[`zz-paid-mon ${day(0)}`]: null, //            the venue's engagement starts Wednesday
			[`zz-paid-thu ${day(3)}`]: 'PAID · venue',
			[`zz-paid-band ${day(4)}`]: 'PAID · act', //   billed by an alias
			[`zz-paid-promo ${day(5)}`]: 'PAID · organiser',
			[`zz-paid-none ${day(6)}`]: null //            the guest's engagement ended Saturday
		});
		assert.deepEqual(rows.map((r) => r.key), before); // information only: the same rows, the same order

		// Extend the act's engagement to Sunday: the one-week guest's date is paid, and only that row.
		await tx.paidEngagement.updateMany({ where: { actId: 'zz-paid-act' }, data: { endDate: D(day(6)) } });
		const again = await loadWeek(week, tx, { paid: true });
		assert.equal(labels(again.rows)[`zz-paid-none ${day(6)}`], 'PAID · act');

		// The category page's data carries it; the count beside it agrees.
		const L = listing(again.rows, 'LIVE_BAND', week, 'week');
		// Unconfirmed here, so held out — the label shows on held rows as on listed ones.
		const mine = L.days.flatMap((d) => [...d.entries, ...d.held.map((h) => h.row)]).filter((r) => r.eventName.startsWith('zz-paid'));
		assert.deepEqual(mine.map((r) => paidLabel(r.paid)), [null, 'PAID · venue', 'PAID · act', 'PAID · organiser', 'PAID · act']);
		assert.ok(paidCounts(again.rows).LIVE_BAND >= 4);

		// Without asking for it, a loader's rows carry no paid status at all.
		assert.equal((await loadWeek(week, tx)).rows.some((r) => r.paid), false);
	}));

test('saving an engagement: the end defaults to the month’s last day; one client only; ending stops it today', () =>
	rolledBack(async (tx) => {
		await seed(tx);
		const f = (o: Record<string, string>) => {
			const fd = new FormData();
			for (const [k, v] of Object.entries(o)) fd.set(k, v);
			return fd;
		};
		await saveEngagement({ venueId: 'zz-paid-venue' }, f({ product: 'Line 1 campaign', startDate: '2027-02-03', endDate: '' }), tx);
		const [e] = await engagementsFor({ venueId: 'zz-paid-venue' }, tx);
		assert.deepEqual([e.product, e.startDate, e.endDate, e.state], ['Line 1 campaign', '2027-02-03', '2027-02-28', 'upcoming']);

		// Edited only as this venue's.
		await assert.rejects(saveEngagement({ actId: 'zz-paid-act' }, f({ engagementId: e.id, product: 'x', startDate: '2027-02-03' }), tx), /isn’t this one’s/);
		await assert.rejects(saveEngagement({ venueId: 'zz-paid-venue' }, f({ product: 'x', startDate: '2027-02-03', endDate: '2027-02-01' }), tx), /ends before it starts/);

		// The database holds the rules too: exactly one client, never backwards.
		await assert.rejects(tx.$executeRawUnsafe(`INSERT INTO "PaidEngagement" (id, "venueId", "actId", product, "startDate", "endDate") VALUES ('zz-two', 'zz-paid-venue', 'zz-paid-act', 'x', '2027-01-01', '2027-01-31')`), /paid_engagement_one_client/);
	}));

test('ending: a running engagement is paid through today; one not yet started is removed', () =>
	rolledBack(async (tx) => {
		await seed(tx);
		const today = kampalaToday();
		const running = await tx.paidEngagement.create({ data: { actId: 'zz-paid-act', product: 'Pro', startDate: D(addDays(today, -3)), endDate: D(addDays(today, 20)) } });
		const later = await tx.paidEngagement.create({ data: { actId: 'zz-paid-act', product: 'Grand Master Flex', startDate: D(addDays(today, 40)), endDate: D(addDays(today, 60)) } });
		await endEngagement({ actId: 'zz-paid-act' }, running.id, tx);
		assert.equal((await tx.paidEngagement.findUniqueOrThrow({ where: { id: running.id } })).endDate.toISOString().slice(0, 10), today);
		await endEngagement({ actId: 'zz-paid-act' }, later.id, tx);
		assert.equal(await tx.paidEngagement.count({ where: { id: later.id } }), 0);
		await assert.rejects(endEngagement({ venueId: 'zz-paid-venue' }, running.id, tx), /isn’t this one’s/);
	}));

test('never public: the public roles can’t read engagements, and no public view has a paid column', async () => {
	const priv = await db.$queryRaw<{ role: string; can: boolean }[]>`
		SELECT r AS role, has_table_privilege(r, 'public."PaidEngagement"', 'SELECT') AS can FROM unnest(ARRAY['anon', 'authenticated']) r`;
	assert.deepEqual(priv.map((p) => [p.role, p.can]), [['anon', false], ['authenticated', false]]);
	const rls = await db.$queryRaw<{ on: boolean }[]>`SELECT relrowsecurity AS on FROM pg_class WHERE relname = 'PaidEngagement'`;
	assert.equal(rls[0].on, true);
	// Every view the public roles can read, and every column on them.
	const cols = await db.$queryRaw<{ view: string; col: string }[]>`
		SELECT c.table_name AS view, c.column_name AS col FROM information_schema.columns c
		JOIN information_schema.views v ON v.table_schema = c.table_schema AND v.table_name = c.table_name
		WHERE c.table_schema = 'public' AND has_table_privilege('anon', format('%I.%I', c.table_schema, c.table_name), 'SELECT')`;
	assert.ok(cols.some((c) => c.view === 'public_events'), 'public_events is readable by anon');
	assert.deepEqual(cols.filter((c) => /paid|engagement|client/i.test(c.col)), []);
	// And no table with a paid column is readable by them either.
	const tables = await db.$queryRaw<{ t: string }[]>`
		SELECT DISTINCT table_name AS t FROM information_schema.columns
		WHERE table_schema = 'public' AND column_name ILIKE '%paid%' AND has_table_privilege('anon', format('%I.%I', table_schema, table_name), 'SELECT')`;
	assert.deepEqual(tables, []);
});
