// npm run test:db — a venue's pin and its zone, through the app's own write paths
// (createVenue for /add and the venue list, saveVenue for the venue page and the
// list's zone dropdown). Every test runs in a transaction that is rolled back.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { createPrisma, type Tx } from '../src/lib/server/db.ts';
import { createVenue, saveVenue } from '../src/lib/server/venues.ts';
import { acceptPinZones, pinDisagreements } from '../src/lib/server/pins.ts';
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

// DSTRKT24: in KOLOLO, 39 m from the MULAGO–MAKERERE line. And a point deep in KOLOLO, and one in CBD.
const NEAR = { lat: 0.335979, lng: 32.5788914, source: 'MANUAL' as const };
const KOLOLO = { lat: 0.329, lng: 32.59, source: 'MANUAL' as const };
const CBD = '0.3136, 32.5811';

const pinOf = (tx: Tx, id: string) =>
	tx.venue.findUniqueOrThrow({ where: { id }, select: { lat: true, lng: true, pinSource: true, parish: true, district: true, zoneName: true, zoneSource: true, nearLine: true, updatedAt: true } });

/** The venue page's place form, as the browser sends it. */
async function save(tx: Tx, id: string, fields: Record<string, string>) {
	const { updatedAt } = await pinOf(tx, id);
	const f = new FormData();
	f.set('id', id);
	f.set('updatedAt', updatedAt.toISOString());
	for (const [k, v] of Object.entries(fields)) f.set(k, v);
	return saveVenue(f);
}

test('a new venue with a pin clear of every line gets the pin’s zone, COMPUTED', async () => {
	await rolledBack(async (tx) => {
		const v = await createVenue(tx, { name: 'ZZ Pin Kololo', pin: KOLOLO });
		const p = await pinOf(tx, v.id);
		assert.deepEqual(
			{ ...p, updatedAt: undefined },
			{ lat: 0.329, lng: 32.59, pinSource: 'MANUAL', parish: 'KOLOLO II', district: 'KAMPALA', zoneName: 'KOLOLO', zoneSource: 'COMPUTED', nearLine: [], updatedAt: undefined }
		);
	});
});

test('a new venue near a line gets no zone, and is flagged with both', async () => {
	await rolledBack(async (tx) => {
		const v = await createVenue(tx, { name: 'ZZ Pin Near', pin: NEAR });
		const p = await pinOf(tx, v.id);
		assert.deepEqual([p.zoneName, p.zoneSource, p.nearLine, p.parish], [null, null, ['KOLOLO', 'MULAGO–MAKERERE'], 'KOLOLO III']);
		// …and a zone picked on /add as well is YSM's: OVERRIDE, flag cleared.
		const w = await createVenue(tx, { name: 'ZZ Pin Near Picked', pin: NEAR, zoneName: 'MULAGO–MAKERERE' });
		const q = await pinOf(tx, w.id);
		assert.deepEqual([q.zoneName, q.zoneSource, q.nearLine], ['MULAGO–MAKERERE', 'OVERRIDE', []]);
	});
});

test('a zone picked against a clear pin is kept as OVERRIDE; with no pin it is a legacy zone', async () => {
	await rolledBack(async (tx) => {
		const v = await createVenue(tx, { name: 'ZZ Pin Override', pin: KOLOLO, zoneName: 'CBD' });
		assert.deepEqual([(await pinOf(tx, v.id)).zoneName, (await pinOf(tx, v.id)).zoneSource], ['CBD', 'OVERRIDE']);
		const w = await createVenue(tx, { name: 'ZZ No Pin', zoneName: 'CBD' });
		const q = await pinOf(tx, w.id);
		assert.deepEqual([q.zoneName, q.zoneSource, q.lat], ['CBD', null, null]);
	});
});

test('a legacy zone the pin agrees with stays, now COMPUTED', async () => {
	await rolledBack(async (tx) => {
		const v = await createVenue(tx, { name: 'ZZ Legacy Agrees', zoneName: 'KOLOLO' });
		assert.equal((await pinOf(tx, v.id)).zoneSource, null, 'a zone with no pin behind it is legacy');
		await save(tx, v.id, { pin: '0.329, 32.59', zoneName: 'KOLOLO' });
		const p = await pinOf(tx, v.id);
		assert.deepEqual([p.zoneName, p.zoneSource, p.nearLine], ['KOLOLO', 'COMPUTED', []]);
		assert.deepEqual(await pinDisagreements(tx), []);
	});
});

test('a legacy zone the pin disagrees with is not changed, not an override, and goes on "Pin disagrees"', async () => {
	await rolledBack(async (tx) => {
		const v = await createVenue(tx, { name: 'ZZ Legacy Disagrees', zoneName: 'MULAGO–MAKERERE' });
		// The form sends the untouched zone select with the pin: that is not a choice.
		await save(tx, v.id, { pin: '0.329, 32.59', zoneName: 'MULAGO–MAKERERE' });
		let p = await pinOf(tx, v.id);
		assert.deepEqual([p.zoneName, p.zoneSource, p.nearLine, p.parish], ['MULAGO–MAKERERE', null, [], 'KOLOLO II']);
		assert.deepEqual(await pinDisagreements(tx), [{ id: v.id, name: 'ZZ Legacy Disagrees', from: 'MULAGO–MAKERERE', to: 'KOLOLO' }]);
		// "Use KOLOLO" on the venue page: the pin's zone, picked → COMPUTED, off the list.
		await save(tx, v.id, { pin: '0.329, 32.59', zoneName: 'KOLOLO', zonePicked: '1' });
		p = await pinOf(tx, v.id);
		assert.deepEqual([p.zoneName, p.zoneSource], ['KOLOLO', 'COMPUTED']);
		assert.deepEqual(await pinDisagreements(tx), []);
		// A computed zone follows the pin when it moves.
		await save(tx, v.id, { pin: CBD, zoneName: 'KOLOLO' });
		p = await pinOf(tx, v.id);
		assert.deepEqual([p.zoneName, p.zoneSource], ['CBD', 'COMPUTED']);
	});
});

test('keeping the old zone against the pin, by hand, after the pin: that is an OVERRIDE', async () => {
	await rolledBack(async (tx) => {
		const v = await createVenue(tx, { name: 'ZZ Legacy Kept', zoneName: 'MULAGO–MAKERERE' });
		await save(tx, v.id, { pin: '0.329, 32.59', zoneName: 'MULAGO–MAKERERE' });
		await save(tx, v.id, { pin: '0.329, 32.59', zoneName: 'MULAGO–MAKERERE', zonePicked: '1' });
		const p = await pinOf(tx, v.id);
		assert.deepEqual([p.zoneName, p.zoneSource], ['MULAGO–MAKERERE', 'OVERRIDE']);
		assert.deepEqual(await pinDisagreements(tx), [], 'an override is not on the list');
	});
});

test('"Accept the pin’s zone for all" moves only the venues shown, whose pin still says the zone shown', async () => {
	await rolledBack(async (tx) => {
		const a = await createVenue(tx, { name: 'ZZ Bulk A', zoneName: 'MULAGO–MAKERERE' });
		const b = await createVenue(tx, { name: 'ZZ Bulk B', zoneName: 'KAWEMPE' });
		const c = await createVenue(tx, { name: 'ZZ Bulk C', zoneName: 'KOLOLO' });
		const d = await createVenue(tx, { name: 'ZZ Bulk D', zoneName: 'KOLOLO' });
		for (const id of [a.id, b.id]) await save(tx, id, { pin: '0.329, 32.59' }); // KOLOLO
		await save(tx, c.id, { pin: CBD }); // CBD
		await save(tx, d.id, { pin: CBD });
		const listed = await pinDisagreements(tx);
		assert.deepEqual(listed.map((l) => [l.name, l.from, l.to]), [['ZZ Bulk A', 'MULAGO–MAKERERE', 'KOLOLO'], ['ZZ Bulk B', 'KAWEMPE', 'KOLOLO'], ['ZZ Bulk C', 'KOLOLO', 'CBD'], ['ZZ Bulk D', 'KOLOLO', 'CBD']]);
		// The page showed A, B and C. Since then C's pin moved; D was never shown.
		const shown = listed.slice(0, 3).map((l) => ({ id: l.id, to: l.to! }));
		await save(tx, c.id, { pin: '0.329, 32.59' });
		const moved = await acceptPinZones(tx, shown);
		assert.deepEqual(moved.sort(), [a.id, b.id].sort());
		for (const id of [a.id, b.id]) assert.deepEqual([(await pinOf(tx, id)).zoneName, (await pinOf(tx, id)).zoneSource], ['KOLOLO', 'COMPUTED']);
		assert.deepEqual([(await pinOf(tx, c.id)).zoneName, (await pinOf(tx, c.id)).zoneSource], ['KOLOLO', 'COMPUTED'], 'C agreed once its pin moved');
		assert.deepEqual([(await pinOf(tx, d.id)).zoneName, (await pinOf(tx, d.id)).zoneSource], ['KOLOLO', null], 'D untouched');
		assert.deepEqual((await pinDisagreements(tx)).map((l) => l.name), ['ZZ Bulk D']);
	});
});

test('near the line: YSM’s pick is saved as OVERRIDE, even when it is the zone already set', async () => {
	await rolledBack(async (tx) => {
		const v = await createVenue(tx, { name: 'ZZ Near Typed', zoneName: 'KOLOLO' });
		await save(tx, v.id, { pin: '0.335979, 32.5788914', zoneName: 'KOLOLO' });
		let p = await pinOf(tx, v.id);
		assert.deepEqual([p.zoneName, p.zoneSource, p.nearLine], ['KOLOLO', null, ['KOLOLO', 'MULAGO–MAKERERE']], 'kept, and flagged');
		// Saving the form again without a pick changes nothing.
		await save(tx, v.id, { pin: '0.335979, 32.5788914', zoneName: 'KOLOLO', name: 'ZZ Near Typed' });
		assert.deepEqual((await pinOf(tx, v.id)).nearLine, ['KOLOLO', 'MULAGO–MAKERERE']);
		// He taps KOLOLO.
		await save(tx, v.id, { pin: '0.335979, 32.5788914', zoneName: 'KOLOLO', zonePicked: '1' });
		p = await pinOf(tx, v.id);
		assert.deepEqual([p.zoneName, p.zoneSource, p.nearLine], ['KOLOLO', 'OVERRIDE', []]);
		// The same pin re-saved (as a link this time): unchanged, not re-flagged.
		await save(tx, v.id, { pin: 'https://www.google.com/maps/search/?api=1&query=0.335979,32.5788914', zoneName: 'KOLOLO' });
		assert.deepEqual((await pinOf(tx, v.id)).nearLine, []);
	});
});

test('the venue list’s zone dropdown on a pinned venue goes through the same rules', async () => {
	await rolledBack(async (tx) => {
		const v = await createVenue(tx, { name: 'ZZ List', pin: KOLOLO });
		await save(tx, v.id, { zoneName: 'CBD' }); // the list sends the zone alone
		let p = await pinOf(tx, v.id);
		assert.deepEqual([p.zoneName, p.zoneSource, p.lat], ['CBD', 'OVERRIDE', 0.329]);
		await save(tx, v.id, { zoneName: 'KOLOLO' });
		p = await pinOf(tx, v.id);
		assert.deepEqual([p.zoneName, p.zoneSource], ['KOLOLO', 'COMPUTED']);
	});
});

test('taking a pin off keeps the zone; a bad pin is refused and writes nothing', async () => {
	await rolledBack(async (tx) => {
		const v = await createVenue(tx, { name: 'ZZ Unpin', pin: KOLOLO });
		await assert.rejects(save(tx, v.id, { pin: '32.59, 0.329', zoneName: 'KOLOLO', name: 'ZZ Renamed' }), /Pin: .*wrong way round/);
		assert.equal((await tx.venue.findUniqueOrThrow({ where: { id: v.id } })).name, 'ZZ Unpin');
		await save(tx, v.id, { pin: '', zoneName: 'KOLOLO' });
		const p = await pinOf(tx, v.id);
		assert.deepEqual({ ...p, updatedAt: undefined }, { lat: null, lng: null, pinSource: null, parish: null, district: null, zoneName: 'KOLOLO', zoneSource: null, nearLine: [], updatedAt: undefined });
	});
});

test('the database refuses half a pin', async () => {
	await rolledBack(async (tx) => {
		const v = await createVenue(tx, { name: 'ZZ Half Pin' });
		await tx.$executeRawUnsafe('SAVEPOINT half');
		await assert.rejects(tx.venue.update({ where: { id: v.id }, data: { lat: 0.33 } }), /Venue_pin_whole/);
		await tx.$executeRawUnsafe('ROLLBACK TO SAVEPOINT half');
		await assert.rejects(tx.venue.update({ where: { id: v.id }, data: { lat: 0.33, lng: 200, pinSource: 'MANUAL' } }), /Venue_pin_range/);
		await tx.$executeRawUnsafe('ROLLBACK TO SAVEPOINT half');
	});
});
