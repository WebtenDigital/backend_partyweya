// npm run test:db — the sheet import against the real database. Every test
// runs inside a transaction that is rolled back; the names are ZZ-prefixed so
// nothing can collide with the register.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { createPrisma, type Tx } from '../src/lib/server/db.ts';
import { commitImport, planImport } from '../src/lib/server/import.ts';
import { addDays, kampalaToday } from '../src/lib/build/week.ts';
import { isoDay } from '../src/lib/build/add.ts';
import { use, reset, disconnect } from './support/prisma.ts';

const db = createPrisma(process.env.DIRECT_URL ?? process.env.DATABASE_URL!);
after(async () => {
	await db.$disconnect();
	await disconnect();
});

const today = kampalaToday();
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

const asDate = (d: string) => new Date(`${d}T00:00:00Z`);
const day = addDays(today, 5);
const shown = (d: string) => new Date(`${d}T00:00:00Z`).toUTCString().slice(0, 16).replace(',', ''); // "Sat 28 Nov 2026"

const HEADER = 'Status,Needs,Date,Event,Venue,Venue check,Start,Register,Category,Prices,Zone,Venue type,Venue address,Venue phone,End,Source,Source link,Lineup,Booking phone,Notes,Claim';
const line = (o: Partial<Record<string, string>>) =>
	HEADER.split(',')
		.map((h) => {
			const v = { Status: 'Ready', Date: shown(day), Start: '21:00', Register: 'Social', Category: 'DJ', Prices: 'Entry 20K', Source: 'Ticketing', ...o }[h] ?? '';
			return /[",]/.test(v) ? `"${v.replaceAll('"', '""')}"` : v;
		})
		.join(',');
const csv = (...rows: string[]) => [HEADER, ...rows].join('\n');

async function seed(tx: Tx) {
	await tx.venue.create({ data: { id: 'zz-imp-known', name: 'ZZ Import Known Lounge', zoneName: 'BUGOLOBI' } });
	await tx.venue.create({ data: { id: 'zz-imp-kickoff', name: 'ZZ Kickoff Sports Bar', zoneName: 'KOLOLO' } });
	await tx.occurrence.create({ data: { id: 'zz-imp-onfile', venueId: 'zz-imp-known', date: asDate(day), eventName: 'ZZ Already Here', category: 'DJ' } });
	await tx.residency.create({ data: { id: 'zz-imp-standing', venueId: 'zz-imp-known', eventName: 'ZZ Weekly', category: 'DJ', dayOfWeek: isoDay(day), register: 'SOCIAL' } });
}

const counts = async (tx: Tx) => ({ venues: await tx.venue.count(), nights: await tx.occurrence.count(), prices: await tx.price.count() });

test('preview reads only, and says what each row would do', () =>
	rolledBack(async (tx) => {
		await seed(tx);
		const before = await counts(tx);
		const file = csv(
			line({ Event: 'ZZ Known Night', Venue: 'zz import known lounge' }),
			line({ Event: 'ZZ Already Here', Venue: 'ZZ Import Known Lounge' }),
			line({ Event: 'ZZ Fresh', Venue: 'ZZ Brand New Hall', Zone: 'CBD', 'Venue type': 'Event host' }),
			line({ Event: 'ZZ No Zone', Venue: 'ZZ Nowhere Hall', 'Venue type': 'Nightlife' }),
			line({ Event: 'ZZ Near', Venue: 'ZZ Kickoff Sports Bar & Grill' }),
			line({ Status: 'To check', Event: 'ZZ Not Ready', Venue: 'X' })
		);
		const plan = await planImport(file, today, tx);
		assert.deepEqual(await counts(tx), before, 'preview wrote something');
		assert.equal(plan.skipped, 1);
		assert.deepEqual(plan.ignoredColumns, ['Claim']);
		const [known, onFile, fresh, noZone, near] = plan.rows;
		assert.equal(known.plan.kind, 'existing');
		assert.deepEqual(known.errors, []);
		assert.ok(known.warnings.some((w) => w.includes('ZZ Weekly runs here')), 'standing-night warning');
		assert.ok(known.warnings.some((w) => w.includes('ZZ Already Here is already on file')));
		assert.deepEqual(onFile.exists, { id: 'zz-imp-onfile' });
		assert.equal(fresh.plan.kind, 'new');
		assert.deepEqual(fresh.errors, []);
		assert.ok(noZone.errors.some((e) => e.includes('give it a zone')));
		assert.equal(near.plan.kind, 'new');
		// Among the choices — the live register may offer more (it has a real Kickoff).
		assert.ok(near.plan.kind === 'new' && near.plan.near.some((v) => v.id === 'zz-imp-kickoff'));
		assert.deepEqual(near.errors, [], 'a near match is a question, not an error');
		// No zone and no type: if it turns out to be new, it's an event host with no zone — nothing blocks it.
		assert.equal(near.newVenueNeeds.length, 0);
		assert.equal(near.zoneNeeded, true);
	}));

test('import: writes through /add’s rules, skips what’s on file, creates a new venue once', () =>
	rolledBack(async (tx) => {
		await seed(tx);
		const file = csv(
			line({ Event: 'ZZ Listing Night', Venue: 'ZZ Import Known Lounge', Prices: 'Early bird 15K; Gate 20K; VIP table 500K per table', Lineup: 'ZZ Nobody Act', Source: 'Social media' }),
			line({ Event: 'ZZ Promoter Night', Venue: 'ZZ Import Known Lounge', Source: 'Promoter', 'Booking phone': '0772 123456' }),
			line({ Event: 'ZZ Already Here', Venue: 'ZZ Import Known Lounge' }),
			line({ Event: 'ZZ Hall One', Venue: 'ZZ Brand New Hall', Zone: 'CBD', 'Venue type': 'Event host', 'Venue address': '1 Test Rd', 'Venue phone': '0700 111222 / 0700 333444' }),
			line({ Event: 'ZZ Hall Two', Venue: 'zz brand new hall', Zone: 'CBD', 'Venue type': 'Event host' }),
			line({ Event: 'ZZ Broken', Venue: 'ZZ Import Known Lounge', Register: 'Loud' })
		);
		const before = await counts(tx);
		const out = await commitImport(file, new Map(), { today, caller: 'TEST' });
		assert.equal(out.created.length, 4);
		assert.equal(out.alreadyOnFile, 1);
		assert.equal(out.refused, 1);
		assert.equal(out.venuesCreated.length, 1, 'two rows, one new venue');

		const listing = await tx.occurrence.findFirstOrThrow({ where: { eventName: 'ZZ Listing Night' }, include: { prices: { orderBy: { sortOrder: 'asc' } } } });
		assert.equal(listing.status, 'LEAD', 'a social post stays a lead');
		assert.equal(listing.source, 'SOCIAL_MEDIA');
		assert.equal(listing.priceNote, 'Early bird 15K; Gate 20K; VIP table 500K per table'); // verbatim, beside the rows
		assert.equal(listing.claimType, 'FACTUAL');
		assert.equal(listing.confirmedOn, null);
		assert.deepEqual(
			listing.prices.map((p) => [p.label, p.amount, p.timing, p.perTable]),
			[['Early bird', 15000, 'ADVANCE', false], ['Gate', 20000, 'GATE', false], ['VIP table', 500000, null, true]]
		);

		const promoter = await tx.occurrence.findFirstOrThrow({ where: { eventName: 'ZZ Promoter Night' } });
		assert.equal(promoter.status, 'CONFIRMED', 'a promoter confirms');
		assert.equal(promoter.confirmedBy, 'TEST');
		assert.equal(promoter.bookingPhone, '0772 123456');

		const hall = await tx.venue.findUniqueOrThrow({ where: { id: out.venuesCreated[0].id }, include: { occurrences: true } });
		assert.equal(hall.zoneName, 'CBD');
		assert.equal(hall.location, '1 Test Rd');
		assert.deepEqual(hall.phones, ['0700 111222', '0700 333444']);
		assert.match(hall.notes ?? '', /^Event host/);
		assert.equal(hall.occurrences.length, 2);

		const after1 = await counts(tx);
		assert.equal(after1.nights - before.nights, 4);

		// The same file again: everything is on file now, nothing new is written.
		const again = await commitImport(file, new Map(), { today, caller: 'TEST' });
		assert.equal(again.created.length, 0);
		assert.equal(again.alreadyOnFile, 5);
		assert.deepEqual(await counts(tx), after1);
	}));

test('a near match must be answered; "yes" links to that venue and checks it for the same night', () =>
	rolledBack(async (tx) => {
		await seed(tx);
		const file = csv(line({ Event: 'ZZ Afrohouse', Venue: 'ZZ Kickoff Sports Bar & Grill' }));
		await assert.rejects(commitImport(file, new Map(), { today, caller: 'TEST' }), /say whether ZZ Kickoff Sports Bar & Grill is (.+ or )?ZZ Kickoff Sports Bar(,| or)/); // the register may hold other near matches
		await assert.rejects(commitImport(file, new Map([[2, 'zz-imp-known']]), { today, caller: 'TEST' }), /isn’t one of the matches/);

		const out = await commitImport(file, new Map([[2, 'zz-imp-kickoff']]), { today, caller: 'TEST' });
		assert.equal(out.venuesCreated.length, 0);
		assert.equal(out.created[0].venue, 'ZZ Kickoff Sports Bar');
		assert.equal((await tx.occurrence.findFirstOrThrow({ where: { eventName: 'ZZ Afrohouse' } })).venueId, 'zz-imp-kickoff');

		const again = await commitImport(file, new Map([[2, 'zz-imp-kickoff']]), { today, caller: 'TEST' });
		assert.equal(again.created.length, 0);
		assert.equal(again.alreadyOnFile, 1);
	}));

test('a failed import writes nothing', () =>
	rolledBack(async (tx) => {
		await seed(tx);
		const before = await counts(tx);
		const file = csv(line({ Event: 'ZZ Good', Venue: 'ZZ Import Known Lounge' }), line({ Event: 'ZZ Unanswered', Venue: 'ZZ Kickoff Sports Bar & Grill' }));
		await assert.rejects(commitImport(file, new Map(), { today, caller: 'TEST' }));
		assert.deepEqual(await counts(tx), before);
	}));

// ─── The weekly sweep ─────────────────────────────────────────────────────

import { load as buildLoad } from '../src/routes/(app)/build/+page.server.ts';
import { actions as callActions } from '../src/routes/(app)/calls/[venueId]/+page.server.ts';
import { nextMonday } from '../src/lib/build/week.ts';
import { guard } from './support/guard.ts';

const TAB = 'EVENT,DATE,START TIME,VENUE AS ANNOUNCED,ACT(S),ADVERTISED PRICE,DEADLINE (WHAT AND WHEN),LINK,SOURCE,SOURCE HANDLE,IMPORTED,CATEGORY,NEEDS A CALL';
const week = nextMonday(today);
const inWindow = addDays(week, 4); // inside the build window
const tabLine = (o: Record<string, string>) =>
	TAB.split(',')
		.map((h) => {
			const v = { DATE: shown(inWindow), 'START TIME': '20:00', SOURCE: 'Quicket', CATEGORY: 'Concert', 'ADVERTISED PRICE': 'Ordinary 50K', ...o }[h] ?? '';
			return /[",]/.test(v) ? `"${v.replaceAll('"', '""')}"` : v;
		})
		.join(',');
const tabFile = (...rows: string[]) => [TAB, ...rows].join('\n');

test('sweep: each line reported; new venues with no zone become event hosts; notes kept', () =>
	rolledBack(async (tx) => {
		await seed(tx);
		const out = await commitImport(
			tabFile(
				tabLine({ EVENT: 'ZZ Sold On Quicket', 'VENUE AS ANNOUNCED': 'ZZ Show Grounds Kampala' }),
				tabLine({ EVENT: 'ZZ Clashing Times', 'VENUE AS ANNOUNCED': 'ZZ Show Grounds Kampala', 'NEEDS A CALL': 'Quicket says 17:00, Instagram says midnight' }),
				tabLine({ EVENT: 'ZZ Seen On Instagram', 'VENUE AS ANNOUNCED': 'ZZ Import Known Lounge', SOURCE: 'Instagram', 'ADVERTISED PRICE': '50K at the door, more inside' }),
				tabLine({ EVENT: 'ZZ Already Here', 'VENUE AS ANNOUNCED': 'ZZ Import Known Lounge', DATE: shown(day) }),
				tabLine({ EVENT: 'ZZ Venue Unknown', 'VENUE AS ANNOUNCED': 'TBA' })
			),
			new Map(),
			{ today, caller: 'TEST' }
		);
		assert.deepEqual(
			out.lines.map((l) => [l.line, l.outcome, l.status]),
			[[2, 'created', 'CONFIRMED'], [3, 'created', 'LEAD'], [4, 'created', 'LEAD'], [5, 'already_on_file', null], [6, 'refused', null]]
		);
		assert.match(out.lines[4].reason!, /Venue not announced yet/);

		// The show ground: one new venue for two rows, an event host, no zone — and listed for placing.
		assert.equal(out.venuesCreated.length, 1);
		assert.deepEqual([out.venuesCreated[0].eventHost, out.venuesCreated[0].zoneNeeded], [true, true]);
		const ground = await tx.venue.findUniqueOrThrow({ where: { id: out.venuesCreated[0].id } });
		assert.equal(ground.zoneName, null);
		assert.match(ground.notes ?? '', /^Event host/);

		const clash = await tx.occurrence.findFirstOrThrow({ where: { eventName: 'ZZ Clashing Times' } });
		assert.deepEqual([clash.status, clash.source, clash.callNote], ['LEAD', 'TICKETING', 'Quicket says 17:00, Instagram says midnight']);
		const ig = await tx.occurrence.findFirstOrThrow({ where: { eventName: 'ZZ Seen On Instagram' }, include: { prices: true } });
		assert.deepEqual([ig.status, ig.prices.length, ig.priceNote], ['LEAD', 0, '50K at the door, more inside']);
		const sold = await tx.occurrence.findFirstOrThrow({ where: { eventName: 'ZZ Sold On Quicket' } });
		assert.deepEqual([sold.status, sold.claimType, sold.register], ['CONFIRMED', 'FACTUAL', null]); // register set by hand later
	}));

test('sweep: an imported lead with no standing night is on the Sunday Build’s “Due a call” as tier C; a confirmed one is not', () =>
	rolledBack(async (tx) => {
		const out = await commitImport(
			tabFile(
				tabLine({ EVENT: 'ZZ Lead One-off', 'VENUE AS ANNOUNCED': 'ZZ Lead Hall', SOURCE: 'Instagram' }),
				tabLine({ EVENT: 'ZZ Confirmed One-off', 'VENUE AS ANNOUNCED': 'ZZ Sold Hall' })
			),
			new Map(),
			{ today, caller: 'TEST' }
		);
		assert.deepEqual(out.lines.map((l) => l.status), ['LEAD', 'CONFIRMED']);
		const page: any = await (buildLoad as any)({ url: new URL(`http://x/build?week=${week}`) });
		const call = (name: string) => page.calls.find((c: any) => c.venue === name);
		assert.ok(call('ZZ Lead Hall'), 'the lead one-off’s venue is due a call');
		assert.match(call('ZZ Lead Hall').reasons.join(' '), /Tier C/);
		assert.equal(call('ZZ Sold Hall'), undefined, 'a confirmed one-off is not');
	}));

test('sweep: a call that confirms the night clears its NEEDS A CALL note', () =>
	rolledBack(async (tx) => {
		const out = await commitImport(tabFile(tabLine({ EVENT: 'ZZ Unclear', 'VENUE AS ANNOUNCED': 'ZZ Unclear Hall', 'NEEDS A CALL': 'Two start times online' })), new Map(), { today, caller: 'TEST' });
		const o = await tx.occurrence.findFirstOrThrow({ where: { eventName: 'ZZ Unclear' } });
		assert.equal(o.callNote, 'Two start times online');
		const f = new FormData();
		for (const [k, v] of Object.entries({ outcome: 'reached', dial: 'venue', source: 'PROMOTER', week, mode: 'dated', occurrenceId: o.id, d_date: inWindow, d_name: o.eventName, d_category: 'CONCERT', d_start: '20:00', d_end: '', d_register: 'HIGH_ENERGY' }))
			f.set(k, v);
		await (callActions.save as any)({ params: { venueId: out.venuesCreated[0].id }, request: new Request('http://x/', { method: 'POST', body: f }) }).catch((e: any) => {
			if (e?.status !== 303) throw e;
		});
		const after = await tx.occurrence.findUniqueOrThrow({ where: { id: o.id } });
		assert.deepEqual([after.status, after.callNote], ['CONFIRMED', null]);
	}));

test('sweep: a ticketing row with a blank register imports CONFIRMED, register null, and is not due a call', () =>
	rolledBack(async (tx) => {
		const out = await commitImport(tabFile(tabLine({ EVENT: 'ZZ No Register Yet', 'VENUE AS ANNOUNCED': 'ZZ Register Hall', 'START TIME': '12:00' })), new Map(), { today, caller: 'TEST' });
		assert.deepEqual(out.lines.map((l) => [l.outcome, l.status]), [['created', 'CONFIRMED']]);
		const o = await tx.occurrence.findFirstOrThrow({ where: { eventName: 'ZZ No Register Yet' } });
		assert.deepEqual([o.status, o.register, o.source], ['CONFIRMED', null, 'TICKETING']);
		const page: any = await (buildLoad as any)({ url: new URL(`http://x/build?week=${week}`) });
		assert.equal(page.calls.find((c: any) => c.venue === 'ZZ Register Hall'), undefined);
		// …and the gate still holds it out of a round-up until a register is set.
		const row = page.rows.find((r: any) => r.key === o.id);
		assert.notEqual(row?.state, 'publishable');
	}));

test('sweep: a 30-row file commits with every read done first — and how long it takes', () =>
	rolledBack(async (tx) => {
		// 30 nights across 10 new venues, a third with a lineup, as a Tuesday sweep might give.
		const rows = Array.from({ length: 30 }, (_, i) =>
			tabLine({
				EVENT: `ZZ Batch Night ${i + 1}`,
				'VENUE AS ANNOUNCED': `ZZ Batch Venue ${(i % 10) + 1}`,
				DATE: shown(addDays(inWindow, i % 3)),
				SOURCE: i % 2 ? 'Instagram' : 'Quicket',
				'ACT(S)': i % 3 ? '' : 'ZZ Batch Act, ZZ Other Act',
				'ADVERTISED PRICE': i % 4 ? 'Ordinary 30K; VIP 80K' : 'UGX 20,000-600,000'
			})
		);
		const started = performance.now();
		const out = await commitImport(tabFile(...rows), new Map(), { today, caller: 'TEST' });
		const ms = Math.round(performance.now() - started);
		console.log(`# 30-row commit: ${ms} ms (reads ${'first'}, then 3 batched inserts)`);
		assert.equal(out.created.length, 30);
		assert.equal(out.venuesCreated.length, 10);
		assert.deepEqual(new Set(out.lines.map((l) => l.outcome)), new Set(['created']));
		const made = await tx.occurrence.findMany({ where: { eventName: { startsWith: 'ZZ Batch Night' } }, include: { prices: true } });
		assert.equal(made.length, 30);
		assert.ok(made.every((o) => o.claimType === 'FACTUAL')); // no act on file transfers
		assert.equal(made.filter((o) => o.status === 'CONFIRMED').length, 15);
		assert.equal(made.reduce((n, o) => n + o.prices.length, 0), 8 * 1 + 22 * 2);
	}));

test('sweep: a transferring act billed on a row makes its claim TRANSFERRED — from the one up-front query', () =>
	rolledBack(async (tx) => {
		await tx.act.create({ data: { id: 'zz-imp-star', name: 'ZZ Imp Star', transfers: true, transfersNote: 'test' } });
		await commitImport(tabFile(tabLine({ EVENT: 'ZZ Star Night', 'VENUE AS ANNOUNCED': 'ZZ Star Hall', 'ACT(S)': 'ZZ Imp Star, ZZ Support' })), new Map(), { today, caller: 'TEST' });
		assert.equal((await tx.occurrence.findFirstOrThrow({ where: { eventName: 'ZZ Star Night' } })).claimType, 'TRANSFERRED');
	}));

