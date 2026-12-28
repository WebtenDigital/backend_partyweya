// npm run test:db — posters (carousel fix 2). First, the migration's own rules,
// straight against the tables: what a poster may belong to, a standing poster
// names no date or guest, one live poster per night / date, one Drive grant.
// Each test runs in a transaction that is rolled back.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { createPrisma, type Tx } from '../src/lib/server/db.ts';
import { guard } from './support/guard.ts';

const db = createPrisma(process.env.DIRECT_URL ?? process.env.DATABASE_URL!);
after(() => db.$disconnect());

class Rollback extends Error {}
async function rolledBack(fn: (tx: Tx) => Promise<void>) {
	await db
		.$transaction(
			async (tx) => {
				await guard(tx);
				await fn(tx);
				throw new Rollback();
			},
			{ timeout: 60_000, maxWait: 20_000 }
		)
		.catch((e) => {
			if (!(e instanceof Rollback)) throw e;
		});
}

const day = (d: string) => new Date(`${d}T00:00:00Z`);
async function nights(tx: Tx) {
	await tx.venue.create({ data: { id: 'zz-poster-venue', name: 'ZZ Poster Venue' } });
	await tx.residency.create({ data: { id: 'zz-poster-taboo', venueId: 'zz-poster-venue', eventName: 'ZZ Taboo Tuesdays', category: 'THEMED_NIGHT', dayOfWeek: 2, register: 'HIGH_ENERGY' } });
	await tx.occurrence.create({ data: { id: 'zz-poster-nye', venueId: 'zz-poster-venue', date: day('2026-12-31'), eventName: 'ZZ NYE', category: 'THEMED_NIGHT' } });
}
const file = { storagePath: 'sha256/ab.jpg', sha256: 'ab', mimeType: 'image/jpeg', bytes: 1000, source: 'UPLOAD' as const, showsDate: false, showsGuest: false, addedBy: 'TEST' };
/** Inside a savepoint, so a refused insert doesn't end the test's transaction. */
async function refused(tx: Tx, data: object, why: RegExp) {
	await tx.$executeRawUnsafe('SAVEPOINT p');
	await assert.rejects(tx.poster.create({ data: { ...file, ...data } as never }), why);
	await tx.$executeRawUnsafe('ROLLBACK TO SAVEPOINT p');
}

test('a poster belongs to exactly one of: a standing night, one date of it, a dated night', () =>
	rolledBack(async (tx) => {
		await nights(tx);
		await tx.poster.create({ data: { ...file, residencyId: 'zz-poster-taboo' } });
		await tx.poster.create({ data: { ...file, residencyId: 'zz-poster-taboo', date: day('2027-01-05'), showsDate: true } });
		await tx.poster.create({ data: { ...file, occurrenceId: 'zz-poster-nye', showsDate: true, showsGuest: true } });
		await refused(tx, {}, /Poster_belongs_to_one/);
		await refused(tx, { residencyId: 'zz-poster-taboo', occurrenceId: 'zz-poster-nye' }, /Poster_belongs_to_one/);
		await refused(tx, { occurrenceId: 'zz-poster-nye', date: day('2026-12-31') }, /Poster_belongs_to_one/);
	}));

test('a standing poster names no date and no guest; one date’s may', () =>
	rolledBack(async (tx) => {
		await nights(tx);
		await refused(tx, { residencyId: 'zz-poster-taboo', showsGuest: true }, /Poster_standing_is_generic/);
		await refused(tx, { residencyId: 'zz-poster-taboo', showsDate: true }, /Poster_standing_is_generic/);
		await tx.poster.create({ data: { ...file, residencyId: 'zz-poster-taboo', date: day('2027-01-05'), showsGuest: true } });
	}));

test('one live poster per standing night, per date and per dated night — a retired one makes room, and stays', () =>
	rolledBack(async (tx) => {
		await nights(tx);
		const first = await tx.poster.create({ data: { ...file, residencyId: 'zz-poster-taboo' } });
		await refused(tx, { residencyId: 'zz-poster-taboo' }, /Unique constraint|Poster_one_live_standing/);
		await tx.poster.update({ where: { id: first.id }, data: { retiredAt: new Date() } });
		await tx.poster.create({ data: { ...file, residencyId: 'zz-poster-taboo' } });
		assert.equal(await tx.poster.count({ where: { residencyId: 'zz-poster-taboo', date: null } }), 2, 'the retired one is history, not gone');

		await tx.poster.create({ data: { ...file, residencyId: 'zz-poster-taboo', date: day('2027-01-05') } });
		await tx.poster.create({ data: { ...file, residencyId: 'zz-poster-taboo', date: day('2027-01-12') } }); // another date: fine
		await refused(tx, { residencyId: 'zz-poster-taboo', date: day('2027-01-05') }, /Unique constraint|Poster_one_live_per_date/);

		await tx.poster.create({ data: { ...file, occurrenceId: 'zz-poster-nye' } });
		await refused(tx, { occurrenceId: 'zz-poster-nye' }, /Unique constraint|Poster_one_live_per_occurrence/);
	}));

test('a night with a poster can’t be deleted out from under it; one Drive grant per database', () =>
	rolledBack(async (tx) => {
		await nights(tx);
		await tx.poster.create({ data: { ...file, occurrenceId: 'zz-poster-nye' } });
		await tx.$executeRawUnsafe('SAVEPOINT d');
		await assert.rejects(tx.occurrence.delete({ where: { id: 'zz-poster-nye' } }), /Foreign key|foreign key|violates/);
		await tx.$executeRawUnsafe('ROLLBACK TO SAVEPOINT d');

		await tx.driveGrant.deleteMany({});
		await tx.driveGrant.create({ data: { email: 'owner@example.test', refreshToken: 'x' } });
		await tx.$executeRawUnsafe('SAVEPOINT g');
		await assert.rejects(tx.driveGrant.create({ data: { id: 'second', email: 'owner@example.test', refreshToken: 'y' } }), /DriveGrant_one_row/);
		await tx.$executeRawUnsafe('ROLLBACK TO SAVEPOINT g');
	}));
