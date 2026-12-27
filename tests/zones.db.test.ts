// npm run test:db — a venue can only be put in an active zone (venues.ts checkZone).
// Each test makes its own zones and venues inside a transaction and rolls it back.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { createPrisma, type Tx } from '../src/lib/server/db.ts';
import { checkZone, createVenue } from '../src/lib/server/venues.ts';
import { guard } from './support/guard.ts';

const db = createPrisma(process.env.DIRECT_URL ?? process.env.DATABASE_URL!);
after(() => db.$disconnect());
class Rollback extends Error {}

async function rolledBack(fn: (tx: Tx) => Promise<void>) {
	await db
		.$transaction(async (tx) => {
			await guard(tx);
			await fn(tx);
			throw new Rollback();
		}, { timeout: 120_000, maxWait: 20_000 })
		.catch((e) => {
			if (!(e instanceof Rollback)) throw e;
		});
}

const zones = (tx: Tx) =>
	tx.zone.createMany({
		data: [
			{ name: 'ZZ TEST OPEN', division: 'ZZ Test', active: true },
			{ name: 'ZZ TEST RETIRED', division: 'ZZ Test', active: false }
		]
	});

test('a new venue can go in an active zone, not a retired one', async () => {
	await rolledBack(async (tx) => {
		await zones(tx);
		const v = await createVenue(tx, { name: 'ZZ Test Open Venue', zoneName: 'ZZ TEST OPEN' });
		assert.equal(v.zoneName, 'ZZ TEST OPEN');
		await assert.rejects(createVenue(tx, { name: 'ZZ Test Retired Venue', zoneName: 'ZZ TEST RETIRED' }), /ZZ TEST RETIRED is retired/);
		await assert.rejects(createVenue(tx, { name: 'ZZ Test Nowhere', zoneName: 'ZZ TEST NOWHERE' }), /isn’t a zone/);
	});
});

test('a venue already in a retired zone keeps it; moving into one is refused', async () => {
	await rolledBack(async (tx) => {
		await zones(tx);
		assert.equal(await checkZone(tx, 'ZZ TEST RETIRED', 'ZZ TEST RETIRED'), 'ZZ TEST RETIRED');
		await assert.rejects(checkZone(tx, 'ZZ TEST RETIRED', 'ZZ TEST OPEN'), /is retired/);
		await assert.rejects(checkZone(tx, 'ZZ TEST RETIRED'), /is retired/);
		assert.equal(await checkZone(tx, null, 'ZZ TEST RETIRED'), null);
	});
});

test('KIRA–BULINDO is retired and nothing points at it', async () => {
	const z = await db.zone.findUnique({ where: { name: 'KIRA–BULINDO' } });
	assert.equal(z?.active, false);
	assert.equal(await db.venue.count({ where: { zoneName: 'KIRA–BULINDO' } }), 0);
	assert.equal(await db.areaZone.count({ where: { zoneName: 'KIRA–BULINDO' } }), 0);
});
