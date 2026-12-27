// npm run test:db — the zone migrations fail loudly and change nothing when
// production has drifted (an area missing or in an unexpected zone), and a
// second run changes nothing.
//
// Each test copies Zone, AreaZone and Venue into a scratch schema, puts the copy
// in the state the migration expects (or breaks it), and runs the migration file
// there exactly as written, as one query. The real tables are never touched;
// the scratch schema is dropped afterwards. Local test database only: it
// creates a schema, which shouldn't happen on PW Dev.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import pg from 'pg';

const onLocalTestDb = (() => {
	const url = process.env.TEST_DATABASE_URL;
	if (!url || process.env.DIRECT_URL !== url) return false;
	const u = new URL(url);
	return ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname) && u.port === '54329' && u.pathname === '/pwtest';
})();
const skip = onLocalTestDb ? false : 'only on the local test database (TEST_DATABASE_URL → localhost:54329/pwtest): it creates a scratch schema';

const M1 = readFileSync('prisma/migrations/20261227120000_zones_kyambogo_kira_wakiso/migration.sql', 'utf8');
const M2 = readFileSync('prisma/migrations/20261227180000_retire_kira_bulindo/migration.sql', 'utf8');
/** The (area, from zone, to zone) moves a migration lists. */
const moves = (sql: string) => [...sql.matchAll(/\('([^']+)', '([^']+)', '([^']+)'\)/g)].map(([, area, from, to]) => ({ area, from, to }));
const NEW_ZONES = ['KYAMBOGO', 'KIRA', 'WAKISO'];
const NEW_AREAS = [...M2.matchAll(/\('([^']+)', 'MUNYONYO'\)/g)].map(([, a]) => a);

async function scratch(fn: (c: pg.Client) => Promise<void>) {
	const c = new pg.Client({ connectionString: process.env.DIRECT_URL });
	await c.connect();
	const schema = `zz_migtest_${process.pid}`;
	try {
		await c.query(`CREATE SCHEMA ${schema}`);
		for (const t of ['Zone', 'AreaZone', 'Venue'])
			await c.query(`CREATE TABLE ${schema}."${t}" (LIKE public."${t}" INCLUDING ALL); INSERT INTO ${schema}."${t}" SELECT * FROM public."${t}"`);
		await c.query(`SET search_path TO ${schema}`);
		await fn(c);
	} finally {
		await c.query('RESET search_path');
		await c.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
		await c.end();
	}
}

/** Everything either migration could change. */
const snapshot = async (c: pg.Client) =>
	JSON.stringify([
		(await c.query(`SELECT * FROM "Zone" ORDER BY name`)).rows,
		(await c.query(`SELECT * FROM "AreaZone" ORDER BY area`)).rows,
		(await c.query(`SELECT id, "zoneName", "updatedAt" FROM "Venue" ORDER BY id`)).rows
	]);

/** The tables as the second migration expects them: two venues on KIRA–BULINDO, its areas not yet moved. */
async function beforeM2(c: pg.Client) {
	await c.query(`UPDATE "Zone" SET active = true WHERE name = 'KIRA–BULINDO'`);
	await c.query(`UPDATE "Zone" SET division = 'Wakiso / Kyengera TC' WHERE name = 'BULENGA–KYENGERA'`);
	await c.query(`UPDATE "Venue" SET "zoneName" = 'KIRA–BULINDO' WHERE id IN (SELECT id FROM "Venue" ORDER BY id LIMIT 2)`);
	for (const m of moves(M2)) await c.query(`UPDATE "AreaZone" SET "zoneName" = $1 WHERE area = $2`, [m.from, m.area]);
	await c.query(`DELETE FROM "AreaZone" WHERE area = ANY($1)`, [NEW_AREAS]);
}

/** The tables as the first migration expects them: no new zones, its areas not yet moved. */
async function beforeM1(c: pg.Client) {
	await beforeM2(c);
	for (const m of moves(M1)) await c.query(`UPDATE "AreaZone" SET "zoneName" = $1 WHERE area = $2`, [m.from, m.area]);
	await c.query(`UPDATE "Venue" SET "zoneName" = NULL WHERE "zoneName" = ANY($1)`, [NEW_ZONES]);
	await c.query(`DELETE FROM "Zone" WHERE name = ANY($1)`, [NEW_ZONES]);
}

for (const [name, sql, before, drop, moved] of [
	['20261227120000_zones_kyambogo_kira_wakiso', M1, beforeM1, 'Kyambogo', 'Bulindo'],
	['20261227180000_retire_kira_bulindo', M2, beforeM2, 'Kasawo', 'Kisaasi']
] as const) {
	test(`${name}: an area missing on the database → it fails, names it, and changes nothing`, { skip }, () =>
		scratch(async (c) => {
			await before(c);
			await c.query(`DELETE FROM "AreaZone" WHERE area = $1`, [drop]);
			const was = await snapshot(c);
			await assert.rejects(c.query(sql), new RegExp(`${name} changed nothing: .*area ${drop} is missing`));
			assert.equal(await snapshot(c), was);
		})
	);

	test(`${name}: an area in an unexpected zone → it fails and changes nothing`, { skip }, () =>
		scratch(async (c) => {
			await before(c);
			await c.query(`UPDATE "AreaZone" SET "zoneName" = 'CBD' WHERE area = $1`, [moved]);
			const was = await snapshot(c);
			await assert.rejects(c.query(sql), new RegExp(`area ${moved} is in CBD, expected`));
			assert.equal(await snapshot(c), was);
		})
	);

	test(`${name}: on the expected state it runs; a second run changes nothing`, { skip }, () =>
		scratch(async (c) => {
			await before(c);
			const was = await snapshot(c);
			await c.query(sql);
			const after = await snapshot(c);
			assert.notEqual(after, was);
			for (const m of moves(sql))
				assert.equal((await c.query(`SELECT "zoneName" FROM "AreaZone" WHERE area = $1`, [m.area])).rows[0]?.zoneName, m.to, m.area);
			await c.query(sql);
			assert.equal(await snapshot(c), after);
		})
	);
}

test('20261227180000_retire_kira_bulindo moves every venue off KIRA–BULINDO and retires it', { skip }, () =>
	scratch(async (c) => {
		await beforeM2(c);
		await c.query(`UPDATE "Venue" SET "zoneName" = 'KIRA–BULINDO' WHERE id IN (SELECT id FROM "Venue" ORDER BY id DESC LIMIT 5)`);
		const on = (await c.query(`SELECT id FROM "Venue" WHERE "zoneName" = 'KIRA–BULINDO'`)).rows.map((r) => r.id);
		assert.equal(on.length, 7);
		await c.query(M2);
		assert.equal((await c.query(`SELECT count(*)::int n FROM "Venue" WHERE "zoneName" = 'KIRA–BULINDO'`)).rows[0].n, 0);
		assert.equal((await c.query(`SELECT count(*)::int n FROM "Venue" WHERE id = ANY($1) AND "zoneName" = 'KIRA'`, [on])).rows[0].n, 7);
		assert.equal((await c.query(`SELECT active FROM "Zone" WHERE name = 'KIRA–BULINDO'`)).rows[0].active, false);
	})
);

test('20261227180000_retire_kira_bulindo refuses to retire KIRA–BULINDO while an area still points at it', { skip }, () =>
	scratch(async (c) => {
		await beforeM2(c);
		await c.query(`INSERT INTO "AreaZone" (area, "zoneName") VALUES ('ZZ Test Area', 'KIRA–BULINDO')`);
		const was = await snapshot(c);
		await assert.rejects(c.query(M2), /area ZZ Test Area still points at KIRA–BULINDO/);
		assert.equal(await snapshot(c), was);
	})
);
