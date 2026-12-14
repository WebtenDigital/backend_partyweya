// Verifies the round-up slide renderer against the real register.
//
//   npm run dev                      (in one terminal)
//   node scripts/verify-slides.mjs [http://localhost:5173] [2026-10-26]
//
// READ-ONLY. Every database statement below is a SELECT; the only HTTP calls
// are GETs. It snapshots Occurrence, Residency and Venue before and after and
// fails if any row changed. Rendered PNGs go to a temp folder it prints.

import 'dotenv/config';
import { refuseProduction } from './not-production.mjs';
import { createHmac } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { readFile } from 'node:fs/promises';
import pg from 'pg';
import { unflatten } from 'devalue';
import { unzipSync } from 'fflate';

const BASE = (process.argv[2] ?? 'http://localhost:5173').replace(/\/$/, '');
const WEEK = process.argv[3] ?? '2026-10-26';
const ROOT = resolve(import.meta.dirname, '..');
const OUT = join(tmpdir(), `partyweya-slides-${WEEK}`);
mkdirSync(OUT, { recursive: true });

// The app imports '#lib/x.js' and './x.js' meaning .ts; let Node do the same.
registerHooks({
	resolve(spec, ctx, next) {
		try {
			return next(spec, ctx);
		} catch (e) {
			if (e?.code !== 'ERR_MODULE_NOT_FOUND' || !spec.endsWith('.js')) throw e;
			if (spec.startsWith('#lib/')) return next(pathToFileURL(join(ROOT, 'src/lib', spec.slice(5, -3) + '.ts')).href, ctx);
			if (spec.startsWith('.')) return next(spec.slice(0, -3) + '.ts', ctx);
			throw e;
		}
	}
});
const { renderEntry } = await import(pathToFileURL(join(ROOT, 'src/lib/server/slides.ts')).href);
const { slideFiles, REGISTER_COLOUR } = await import(pathToFileURL(join(ROOT, 'src/lib/build/slide.ts')).href);
const fromDisk = async (p) => {
	const b = await readFile(join(ROOT, 'static', p));
	return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength);
};

// A session cookie, signed the way src/lib/server/auth.ts signs one.
const expires = String(Math.floor(Date.now() / 1000) + 3600);
const cookie = `pw_session=${expires}.${createHmac('sha256', process.env.SESSION_SECRET).update(expires).digest('base64url')}`;
const get = (path) => fetch(BASE + path, { headers: { cookie }, redirect: 'manual' });

refuseProduction(); // read-only, but no script runs against production from here
const db = new pg.Client({ connectionString: process.env.DATABASE_URL });
await db.connect();
await db.query('SET default_transaction_read_only = on'); // belt and braces: this session cannot write

const TABLES = ['Occurrence', 'Residency', 'Venue'];
async function snapshot() {
	const out = {};
	for (const t of TABLES) {
		const { rows } = await db.query(`SELECT count(*)::int AS n, md5(coalesce(string_agg(x::text, '|' ORDER BY x.id), '')) AS h FROM "${t}" x`);
		out[t] = rows[0];
	}
	return out;
}

const pass = (ok, msg) => console.log(`${ok ? 'PASS' : 'FAIL'}  ${msg}`);
const hr = (n, title) => console.log(`\n── ${n}. ${title} ${'─'.repeat(Math.max(0, 60 - title.length))}`);
let failed = 0;
const check = (ok, msg) => (pass(ok, msg), ok || failed++);

console.log(`Server ${BASE} · week ${WEEK} · images in ${OUT}`);
const before = await snapshot();

// The brief, exactly as the screen loads it: entries in the decided order, with lines.
const res = await get(`/build/roundup/__data.json?week=${WEEK}&x-sveltekit-invalidated=001`);
if (res.status !== 200) throw new Error(`Brief data: HTTP ${res.status} — is the dev server up, and SESSION_SECRET right?`);
const page = (await res.json()).nodes.map((n) => (n?.type === 'data' ? unflatten(n.data) : null)).find((d) => d && 'entries' in d);
if (!page || page.blocked) throw new Error(`Week ${WEEK} is blocked by the Sunday gate — nothing to render.`);
const entries = page.entries;

// ── 1 ──
hr(1, `Render every publishable entry for ${WEEK}`);
const files = slideFiles(entries);
let ok1 = 0;
for (const f of files) {
	const path = `/build/roundup/slide/${f.key == null ? 'cover' : encodeURIComponent(f.key)}.png?week=${WEEK}`;
	const t = Date.now();
	const r = await get(path);
	const body = Buffer.from(await r.arrayBuffer());
	const good = r.status === 200 && r.headers.get('content-type') === 'image/png' && body.subarray(1, 4).toString() === 'PNG';
	if (good) (ok1++, writeFileSync(join(OUT, f.name), body));
	console.log(`  ${good ? 'ok ' : 'ERR'} ${f.name}  ${r.status}  ${body.length} B  ${Date.now() - t} ms`);
}
check(ok1 === files.length, `${entries.length} entries + cover: ${ok1} of ${files.length} rendered, ${files.length - ok1} failed`);

// ── 2 ──
hr(2, 'Longest event name and longest venue name in the register');
const { rows: [longEvent] } = await db.query(`
	SELECT x."eventName", v.name AS venue, v."zoneName" AS zone, length(x."eventName") AS n FROM (
		SELECT "eventName", "venueId" FROM "Residency" UNION ALL SELECT "eventName", "venueId" FROM "Occurrence"
	) x JOIN "Venue" v ON v.id = x."venueId" ORDER BY length(x."eventName") DESC, x."eventName" LIMIT 1`);
const { rows: [longVenue] } = await db.query(`SELECT name, "zoneName" AS zone, length(name) AS n FROM "Venue" ORDER BY length(name) DESC, name LIMIT 1`);
console.log(`  longest event name (${longEvent.n} chars): ${longEvent.eventName}`);
console.log(`  longest venue name (${longVenue.n} chars): ${longVenue.name}`);
const base = { key: 'verify', date: WEEK, kind: 'ONE-OFF', residencyId: null, paidClient: false, category: 'DJ', startTime: '22:00', price: '50K', register: 'HIGH_ENERGY', perk: null, claimType: 'FACTUAL', attendedAt: null };
const longest = { ...base, eventName: longEvent.eventName, venue: longVenue.name, zone: longVenue.zone };
const longLine = 'A line typed long on purpose, to find where the three-line clamp lands against the longest name and venue the register holds today.';
writeFileSync(join(OUT, 'check2-longest-event.png'), await renderEntry({ ...base, eventName: longEvent.eventName, venue: longEvent.venue, zone: longEvent.zone }, '', fromDisk));
writeFileSync(join(OUT, 'check2-longest-venue.png'), await renderEntry({ ...base, eventName: 'Short Name', venue: longVenue.name, zone: longVenue.zone }, '', fromDisk));
writeFileSync(join(OUT, 'check2-longest-everything.png'), await renderEntry(longest, longLine, fromDisk));
console.log(`  wrote check2-longest-event.png, check2-longest-venue.png, check2-longest-everything.png — open them: the time must sit at the bottom, uncut`);

// ── 3 ──
hr(3, 'One entry per register');
for (const reg of ['CHILL', 'SOCIAL', 'HIGH_ENERGY']) {
	const e = entries.find((x) => x.register === reg);
	if (!e) (check(false, `no ${reg} entry this week`), 0);
	else console.log(`  ${reg.padEnd(11)} ${REGISTER_COLOUR[reg]}  → ${files.find((f) => f.key === e.key).name}`);
}
console.log('  compare those three in the folder at thumbnail size');

// ── 4 ──
hr(4, 'An entry with no written line');
const bare = entries.find((e) => !e.line.trim());
if (bare) {
	const r = await get(`/build/roundup/slide/${encodeURIComponent(bare.key)}.png?week=${WEEK}`);
	check(r.status === 200, `${bare.eventName}: HTTP ${r.status}, rendered without a line (see ${files.find((f) => f.key === bare.key).name})`);
} else {
	writeFileSync(join(OUT, 'check4-no-line.png'), await renderEntry(entries[0], '', fromDisk));
	check(true, `every entry has a line this week; rendered ${entries[0].eventName} with an empty one → check4-no-line.png`);
}

// ── 5 ──
hr(5, 'Same entry twice, byte for byte');
const probe = `/build/roundup/slide/${encodeURIComponent(entries[0].key)}.png?week=${WEEK}`;
const [a, b] = [Buffer.from(await (await get(probe)).arrayBuffer()), Buffer.from(await (await get(probe)).arrayBuffer())];
check(a.length > 0 && a.equals(b), `${entries[0].eventName}: ${a.length} B vs ${b.length} B — ${a.equals(b) ? 'identical' : 'DIFFERENT'}`);
const za = Buffer.from(await (await get(`/build/roundup/slides.zip?week=${WEEK}`)).arrayBuffer());
const zb = Buffer.from(await (await get(`/build/roundup/slides.zip?week=${WEEK}`)).arrayBuffer());
check(za.equals(zb), `the zip, downloaded twice: ${za.equals(zb) ? 'identical' : 'DIFFERENT'}`);

// ── 7 ── (before 6, so 6 covers the zip too)
hr(7, 'Zip order matches the order saved on the brief');
const names = Object.keys(unzipSync(new Uint8Array(za)));
writeFileSync(join(OUT, `partyweya-roundup-${WEEK}.zip`), za);
const expected = files.map((f) => f.name);
names.forEach((n, i) => console.log(`  ${n === expected[i] ? '   ' : ' ✕ '}${n}${n === expected[i] ? '' : `   expected ${expected[i]}`}`));
check(names.length === expected.length && names.every((n, i) => n === expected[i]), `${names.length} files, in the brief's saved order`);
console.log('  (drag an entry on the brief first, then run this again: the numbers should follow it)');

// ── 6 ──
hr(6, 'No row in Occurrence, Residency or Venue changed');
const after = await snapshot();
for (const t of TABLES) check(before[t].h === after[t].h && before[t].n === after[t].n, `${t}: ${before[t].n} rows, md5 ${before[t].h} → ${after[t].h}`);

await db.end();
console.log(`\n${failed ? `${failed} check(s) FAILED` : 'All checks passed'} · images: ${OUT}`);
process.exit(failed ? 1 : 0);
