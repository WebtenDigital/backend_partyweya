// npm run test:db — acts that take turns on a standing night, against the dev
// database: saving the order on the residency page and /add, the call's
// "swap this week only" vs "the order has moved", the week review's rows per
// act's turn and the off-turn disagreement on the callNote, the claim trigger,
// and what Build bills over the next four weeks. Every test builds its own
// rows inside a transaction and rolls it back.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { createPrisma, type Tx } from '../src/lib/server/db.ts';
import { addDays, kampalaToday, nextMonday } from '../src/lib/build/week.ts';
import { loadWeek } from '../src/lib/server/register.ts';
import { applyBlock, addNight, loadReview, type AddInput } from '../src/lib/server/weekreview.ts';
import { noChoice, type Choice, type Status } from '../src/lib/inbox/weekreview.ts';
import { use, reset, disconnect } from './support/prisma.ts';
import { actions as residencyActions, load as residencyLoad } from '../src/routes/(app)/residencies/[id]/+page.server.ts';
import { actions as addActions } from '../src/routes/(app)/add/+page.server.ts';
import { actions as callActions } from '../src/routes/(app)/calls/[venueId]/+page.server.ts';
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
			{ timeout: 240_000, maxWait: 20_000 }
		)
		.catch((e) => {
			if (!(e instanceof Rollback)) throw e;
		});
}

const week = nextMonday(kampalaToday());
const sun = addDays(week, 6); // the review week's Sunday: Quintet's turn, by the anchor
const asDate = (d: string) => new Date(`${d}T00:00:00Z`);
const iso = (d: Date | null) => d?.toISOString().slice(0, 10) ?? null;

const VENUE = 'zz-alt-club';
const R = 'zz-alt-sundays';
const Q = 'ZZ Alt Quintet';
const V = 'ZZ Alt Vipi';
const DJ = 'ZZ Alt DJ';
// Numbers no real contact has (+999 is no country).
const QUINTET = '+999200000091';
const VIPI = '+999200000092';
const OWNER = '+999200000093';

async function seed(tx: Tx, rule: Record<string, unknown> = {}) {
	await tx.venue.create({ data: { id: VENUE, name: 'ZZ Alt Club', zoneName: 'KOLOLO', phones: ['0772 000002'], conversationTest: 'NO' } });
	await tx.act.create({ data: { id: 'zz-alt-quintet', name: Q } });
	await tx.act.create({ data: { id: 'zz-alt-vipi', name: V } });
	return tx.residency.create({
		data: {
			id: R, venueId: VENUE, eventName: 'ZZ Live Band Sundays', category: 'LIVE_BAND', dayOfWeek: 7, register: 'SOCIAL', startTime: '20:30',
			lineup: [DJ], rotation: [Q, V], rotationAnchor: asDate(sun), ...rule
		}
	});
}

let sent = 0;
async function inbox(tx: Tx) {
	await tx.inboxContact.createMany({
		data: [
			{ phone: QUINTET, actId: 'zz-alt-quintet', person: 'Joe', personRole: 'BAND_LEADER' },
			{ phone: VIPI, actId: 'zz-alt-vipi', person: 'Vincent', personRole: 'BAND_LEADER' },
			{ phone: OWNER, venueId: VENUE, person: 'Grace', personRole: 'OWNER' }
		]
	});
	for (const phone of [QUINTET, VIPI, OWNER]) {
		const at = new Date(Date.parse(`${week}T09:00:00+03:00`) + sent * 1000);
		await tx.inboxMessage.create({
			data: { telnyxEventId: `zz-alt-${++sent}`, direction: 'IN', contactPhone: phone, eventType: 'message.received', kind: 'TEXT', text: 'about Sunday', sentAt: at, receivedAt: at, raw: {} }
		});
	}
}
/** A ticked row: a status — or a time or lineup, which is a Confirm carrying it. */
const pick = (k: string, action: Status | 'TIME' | 'LINEUP', value = '', scope: 'date' | 'standing' = 'date'): Choice => {
	const c: Choice = { ...noChoice(k), ticked: true, status: action === 'TIME' || action === 'LINEUP' ? 'CONFIRM' : action };
	if (action === 'TIME') c.time = { start: value, end: '', scope };
	else if (action === 'LINEUP') c.lineup = { value };
	else c.value = value;
	return c;
};
/** Apply, the nights that couldn't be written thrown as one error. */
const apply = async (w: string, phone: string, choices: Choice[]) => {
	const r = await applyBlock(w, phone, choices);
	if (Object.keys(r.errors).length) throw new Error(Object.values(r.errors).join(' '));
	return r.written;
};
const dated = (tx: Tx, date: string) => tx.occurrence.findFirst({ where: { residencyId: R, date: asDate(date) } });
const anchorOf = async (tx: Tx) => iso((await tx.residency.findUniqueOrThrow({ where: { id: R } })).rotationAnchor);
const billed = async (date: string) => (await loadWeek(nextMonday(addDays(date, -7)))).rows.find((r) => r.residencyId === R && r.date === date)?.lineup ?? null;

// ─── The residency page ──────────────────────────────────────────────────

async function residencySave(tx: Tx, fields: Record<string, string>, rotation: string[] = []) {
	const r = await tx.residency.findUniqueOrThrow({ where: { id: R } });
	const f = new FormData();
	for (const [k, v] of Object.entries({ eventName: r.eventName, category: r.category, register: r.register!, dayOfWeek: String(r.dayOfWeek), updatedAt: r.updatedAt.toISOString(), ...fields })) f.set(k, v);
	f.set('rotation_sent', '1');
	for (const n of rotation) f.append('rotation', n);
	return (residencyActions.save as any)({ params: { id: R }, request: new Request('http://x/', { method: 'POST', body: f }) });
}

test('residency page: "acts take turns" saves the order and the anchor from "On [date] it’s [act]", and loads them back', () =>
	rolledBack(async (tx) => {
		await seed(tx, { rotation: [], rotationAnchor: null });
		// Vipi first now; "on the Sunday after, it's Quintet" — so this Sunday is Vipi's.
		const res = await residencySave(tx, { actMode: 'turns', rotationOn: addDays(sun, 7), rotationAct: Q }, [V, Q]);
		assert.equal(res?.status, undefined, res?.data?.error);
		const r = await tx.residency.findUniqueOrThrow({ where: { id: R } });
		assert.deepEqual([r.rotation, iso(r.rotationAnchor), r.rotatingAct], [[V, Q], sun, false]);
		const data: any = await (residencyLoad as any)({ params: { id: R }, url: new URL(`http://x/residencies/${R}`) });
		assert.deepEqual([data.residency.rotation, data.residency.rotationAnchor, data.residency.recurrence], [[V, Q], sun, 'WEEKLY']);
		assert.deepEqual(await billed(sun), [V, DJ]);
		assert.deepEqual(await billed(addDays(sun, 7)), [Q, DJ]);
	}));

test('residency page: one act, a date the night doesn’t run, or an act outside the order is refused — nothing written', () =>
	rolledBack(async (tx) => {
		await seed(tx, { rotation: [], rotationAnchor: null });
		assert.match((await residencySave(tx, { actMode: 'turns', rotationOn: sun, rotationAct: Q }, [Q])).data.error, /at least two/);
		assert.match((await residencySave(tx, { actMode: 'turns', rotationOn: addDays(sun, 1), rotationAct: Q }, [Q, V])).data.error, /isn’t one of this night’s dates/);
		assert.match((await residencySave(tx, { actMode: 'turns', rotationOn: sun, rotationAct: 'ZZ Somebody' }, [Q, V])).data.error, /one of the acts/);
		const r = await tx.residency.findUniqueOrThrow({ where: { id: R } });
		assert.deepEqual([r.rotation, r.rotationAnchor], [[], null]);
		// And back to one act: the order is cleared, never left half-set.
		await tx.residency.update({ where: { id: R }, data: { rotation: [Q, V], rotationAnchor: asDate(sun) } });
		await residencySave(tx, { actMode: 'resident' });
		const cleared = await tx.residency.findUniqueOrThrow({ where: { id: R } });
		assert.deepEqual([cleared.rotation, cleared.rotationAnchor, cleared.rotatingAct], [[], null, false]);
	}));

test('residency page: an act in the turn order comes off "every week", and the save says so', () =>
	rolledBack(async (tx) => {
		await seed(tx, { rotation: [], rotationAnchor: null });
		const f = { actMode: 'turns', rotationOn: sun, rotationAct: Q, lineup_sent: '1' };
		const r0 = await tx.residency.findUniqueOrThrow({ where: { id: R } });
		const form = new FormData();
		for (const [k, v] of Object.entries({ eventName: r0.eventName, category: r0.category, register: r0.register!, dayOfWeek: '7', updatedAt: r0.updatedAt.toISOString(), ...f })) form.set(k, v);
		for (const n of [Q, DJ]) form.append('lineup', n);
		form.set('rotation_sent', '1');
		for (const n of [Q, V]) form.append('rotation', n);
		const res = await (residencyActions.save as any)({ params: { id: R }, request: new Request('http://x/', { method: 'POST', body: form }) });
		assert.equal(res?.status, undefined, res?.data?.error);
		assert.deepEqual(res.offTurns, [Q]);
		const r = await tx.residency.findUniqueOrThrow({ where: { id: R } });
		assert.deepEqual([r.lineup, r.rotation], [[DJ], [Q, V]]);
		assert.deepEqual(await billed(addDays(sun, 7)), [V, DJ]); // Vipi's turn no longer bills Quintet too
		// No overlap: nothing removed, nothing said.
		const again = await residencySave(tx, { actMode: 'turns', rotationOn: sun, rotationAct: Q }, [Q, V]);
		assert.deepEqual(again.offTurns, []);
	}));

// ─── /add ────────────────────────────────────────────────────────────────

test('/add: a weekly night whose acts take turns is saved with its order and anchor; the rule’s claim judged on every turn', () =>
	rolledBack(async (tx) => {
		const f = new FormData();
		const fields = {
			provenance: 'venue', new_name: 'ZZ Alt Add Venue', eventName: 'ZZ Alt Added Sundays', category: 'LIVE_BAND', day: '7', register: 'SOCIAL', start: '20:30', repeat: 'weekly',
			actMode: 'turns', rotationOn: sun, rotationAct: V
		};
		for (const [k, v] of Object.entries(fields)) f.set(k, v);
		f.set('rotation_sent', '1');
		for (const n of [Q, V, DJ]) f.append('rotation', n);
		const out = await (addActions.save as any)({ request: new Request('http://x/', { method: 'POST', body: f }), url: new URL('http://x/add') }).then(
			(r: any) => r,
			(e: any) => (e?.status === 303 ? { saved: true } : Promise.reject(e))
		);
		assert.deepEqual(out, { saved: true }, out?.data?.error);
		const r = await tx.residency.findFirstOrThrow({ where: { eventName: 'ZZ Alt Added Sundays' } });
		// Vipi (2nd) on this Sunday: the anchor, where Quintet (1st) plays, is the Sunday before.
		assert.deepEqual([r.rotation, iso(r.rotationAnchor), r.rotatingAct], [[Q, V, DJ], addDays(sun, -7), false]);
		assert.equal(r.claimType, 'FACTUAL'); // nobody in the order transfers
		// An act billed every week and also in the order: taken off every week, and /build is told.
		const g = new FormData();
		for (const [k, v] of Object.entries({ ...fields, new_name: 'ZZ Alt Add Venue 3', eventName: 'ZZ Alt Added Overlap', lineup_sent: '1' })) g.set(k, v);
		for (const n of [V, DJ]) g.append('lineup', n);
		g.set('rotation_sent', '1');
		for (const n of [Q, V]) g.append('rotation', n);
		const where = await (addActions.save as any)({ request: new Request('http://x/', { method: 'POST', body: g }), url: new URL('http://x/add') }).then(
			(r: any) => assert.fail(r?.data?.error ?? 'no redirect'),
			(e: any) => (e?.status === 303 ? e.location : Promise.reject(e))
		);
		assert.match(where, new RegExp(`offturns=${encodeURIComponent(V)}`));
		const o = await tx.residency.findFirstOrThrow({ where: { eventName: 'ZZ Alt Added Overlap' } });
		assert.deepEqual([o.lineup, o.rotation], [[DJ], [Q, V]]);
		// One act only: refused.
		f.set('new_name', 'ZZ Alt Add Venue 2');
		f.set('eventName', 'ZZ Alt Added Again');
		f.delete('rotation');
		f.append('rotation', Q);
		const bad = await (addActions.save as any)({ request: new Request('http://x/', { method: 'POST', body: f }), url: new URL('http://x/add') });
		assert.match(bad.data.error, /at least two/);
	}));

// ─── /calls ──────────────────────────────────────────────────────────────

function call(fields: Record<string, string>) {
	const f = new FormData();
	for (const [k, v] of Object.entries({ outcome: 'reached', dial: 'venue', source: 'OWNER', week, mode: 'standing', residencyId: R, s_start: '', s_end: '', s_since: '', s_category: '', ...fields })) f.set(k, v);
	return (callActions.save as any)({ params: { venueId: VENUE }, request: new Request('http://x/', { method: 'POST', body: f }) }).then(
		(r: any) => ({ error: r?.data?.error as string | undefined }),
		(e: any) => {
			if (e?.status !== 303) throw e;
			return { error: undefined };
		}
	);
}

test('/calls: the order’s act needs nothing; the other act asks — swap or moved — before anything is saved', () =>
	rolledBack(async (tx) => {
		await seed(tx);
		assert.equal((await call({ s_turn: Q })).error, undefined);
		assert.equal(await dated(tx, sun), null, 'whose turn it is: no dated row');
		assert.match((await call({ s_turn: V })).error!, /swap this week only, or has the order moved/);
	}));

test('/calls: "swap this week only" puts the other act on that date; the order stays', () =>
	rolledBack(async (tx) => {
		await seed(tx);
		assert.equal((await call({ s_turn: V, s_turnMove: 'swap' })).error, undefined);
		assert.deepEqual((await dated(tx, sun))!.lineup, [V, DJ]);
		assert.equal(await anchorOf(tx), sun, 'the anchor untouched');
		assert.deepEqual(await billed(sun), [V, DJ]);
		assert.deepEqual(await billed(addDays(sun, 7)), [V, DJ], 'next week is Vipi’s by the order, as it always was');
		assert.deepEqual(await billed(addDays(sun, 14)), [Q, DJ]);
	}));

test('/calls: "the order has moved" re-anchors; every later week follows', () =>
	rolledBack(async (tx) => {
		await seed(tx);
		assert.equal((await call({ s_turn: V, s_turnMove: 'reanchor' })).error, undefined);
		assert.equal(await anchorOf(tx), addDays(sun, -7));
		assert.deepEqual(await billed(sun), [V, DJ]);
		assert.deepEqual(await billed(addDays(sun, 7)), [Q, DJ]);
		assert.deepEqual(await billed(addDays(sun, 14)), [V, DJ]);
	}));

// ─── The week review ─────────────────────────────────────────────────────

test('week review: an act’s rows hold the night only on its own turn', () =>
	rolledBack(async (tx) => {
		await seed(tx);
		await inbox(tx);
		const { blocks } = await loadReview(week);
		const rows = (p: string) => blocks.find((b) => b.sender.phone === p)!.rows.filter((r) => r.residencyId === R);
		assert.deepEqual(rows(QUINTET).map((r) => [r.date, r.turn, r.lineup]), [[sun, Q, [Q, DJ]]]);
		assert.deepEqual(rows(VIPI), [], 'not Vipi’s turn: not Vipi’s row');
		assert.deepEqual(rows(OWNER).map((r) => r.rotation), [[Q, V]]);
		// Re-anchored so it's Vipi's turn: the rows follow.
		await tx.residency.update({ where: { id: R }, data: { rotationAnchor: asDate(addDays(sun, -7)) } });
		const again = await loadReview(week);
		assert.deepEqual(again.blocks.find((b) => b.sender.phone === VIPI)!.rows.map((r) => r.date), [sun]);
		assert.deepEqual(again.blocks.find((b) => b.sender.phone === QUINTET)!.rows, []);
	}));

test('week review: a venue naming the off-turn act is a disagreement — on the callNote, beside the swap it wrote', () =>
	rolledBack(async (tx) => {
		await seed(tx);
		await inbox(tx);
		await apply(week, OWNER, [pick(`${R}|${sun}`, 'LINEUP', `${V}, ${DJ}`)]);
		const o = (await dated(tx, sun))!;
		assert.deepEqual(o.lineup, [V, DJ]);
		assert.equal(o.callNote, `Week review: venue names ${V} — by the order it’s ${Q}’s turn`);
		assert.equal(await anchorOf(tx), sun, 'a lineup is this week only');
	}));

test('week review: Swap and The order has moved, each recorded with its evidence', () =>
	rolledBack(async (tx) => {
		await seed(tx);
		await inbox(tx);
		await apply(week, OWNER, [pick(`${R}|${sun}`, 'SWAP', V)]);
		assert.deepEqual((await dated(tx, sun))!.lineup, [V, DJ]);
		assert.equal(await anchorOf(tx), sun);
		assert.match((await dated(tx, sun))!.callNote ?? '', /by the order it’s ZZ Alt Quintet’s turn/);
		await apply(week, OWNER, [pick(`${R}|${sun}`, 'REANCHOR', V)]);
		assert.equal(await anchorOf(tx), addDays(sun, -7));
		const s = await tx.inboxSettlement.findMany({ where: { senderPhone: OWNER }, orderBy: { appliedAt: 'asc' } });
		assert.deepEqual(s.map((x) => [x.action, x.residencyId, iso(x.date), x.messageIds.length]), [['SWAP', R, sun, 1], ['REANCHOR', R, sun, 1]]);
		// Not one of the order's acts: refused.
		await assert.rejects(apply(week, OWNER, [pick(`${R}|${sun}`, 'SWAP', 'ZZ Somebody')]), /which of its acts/);
	}));

test('week review: an act saying it plays another act’s turn asks swap or moved; either is noted for Wednesday', () =>
	rolledBack(async (tx) => {
		await seed(tx);
		await inbox(tx);
		const input = (o: Partial<AddInput>): AddInput => ({
			venueId: VENUE, newVenue: null, repeat: 'once', day: null, date: sun, anchorDate: null, monthlyOrdinal: null, startTime: null, eventName: null,
			category: 'OTHER', register: 'SOCIAL', join: `residency:${R}`, separate: false, ...o
		});
		await assert.rejects(addNight(week, VIPI, input({})), /swap this week only, or has the order moved/);
		await assert.rejects(addNight(week, QUINTET, input({ turnMove: 'swap' })), /already ZZ Alt Quintet’s turn/);
		const done = await addNight(week, VIPI, input({ turnMove: 'swap' }));
		assert.match(done.message, /this week only; the order stays/);
		const o = (await dated(tx, sun))!;
		assert.deepEqual(o.lineup, [V, DJ]);
		assert.equal(o.callNote, `Week review: act names ${V} — by the order it’s ${Q}’s turn`);
		assert.equal(await anchorOf(tx), sun);
		const [s] = await tx.inboxSettlement.findMany({ where: { senderPhone: VIPI } });
		assert.deepEqual([s.action, s.residencyId, iso(s.date)], ['SWAP', R, sun]);
	}));

test('confirming a date writes that turn’s act onto its row — what public_events bills; a later re-anchor leaves it', () =>
	rolledBack(async (tx) => {
		await seed(tx);
		await inbox(tx);
		await apply(week, OWNER, [pick(`${R}|${sun}`, 'TIME', '21:00', 'date')]);
		const o = (await dated(tx, sun))!;
		assert.equal(o.status, 'CONFIRMED');
		assert.deepEqual(o.lineup, [Q, DJ]);
		// The order moves later: the confirmed date keeps its act; the unconfirmed weeks follow the new order.
		await tx.residency.update({ where: { id: R }, data: { rotationAnchor: asDate(addDays(sun, 7)) } });
		assert.deepEqual((await dated(tx, sun))!.lineup, [Q, DJ]);
		assert.deepEqual(await billed(addDays(sun, 7)), [Q, DJ]);
	}));

// ─── Build: the next four weeks ──────────────────────────────────────────

test('Build bills whose turn it is for the next four weeks; a cancelled week still uses its turn', () =>
	rolledBack(async (tx) => {
		await seed(tx);
		const next4 = [0, 7, 14, 21].map((k) => addDays(sun, k));
		assert.deepEqual(await Promise.all(next4.map(billed)), [[Q, DJ], [V, DJ], [Q, DJ], [V, DJ]]);
		// Off the second week: the third is still Quintet's.
		await tx.occurrence.create({ data: { id: 'zz-alt-off', venueId: VENUE, residencyId: R, date: asDate(next4[1]), eventName: 'ZZ Live Band Sundays', category: 'LIVE_BAND', status: 'CANCELLED' } });
		assert.deepEqual(await Promise.all(next4.map(billed)), [[Q, DJ], null, [Q, DJ], [V, DJ]]);
	}));

// ─── The claim (the TRANSFERRED trigger, as ruleTransfers) ───────────────

test('TRANSFERRED: the standing night carries it when every act in the order transfers', () =>
	rolledBack(async (tx) => {
		await seed(tx, { source: 'OWNER' });
		await tx.act.updateMany({ where: { id: { in: ['zz-alt-quintet', 'zz-alt-vipi'] } }, data: { transfers: true, transfersNote: 'test' } });
		await tx.residency.update({ where: { id: R }, data: { claimType: 'TRANSFERRED' } });
	}));

// (A refused write aborts its transaction, so each refusal gets a test of its own.)
test('…not when one act in the order doesn’t', () =>
	rolledBack(async (tx) => {
		await seed(tx, { source: 'OWNER' });
		await tx.act.update({ where: { id: 'zz-alt-quintet' }, data: { transfers: true, transfersNote: 'test' } });
		await assert.rejects(tx.residency.update({ where: { id: R }, data: { claimType: 'TRANSFERRED' } }), /transferred_needs_transferring_act/);
	}));

test('…while a date follows its own turn: Quintet’s Sunday transfers with Quintet', () =>
	rolledBack(async (tx) => {
		await seed(tx, { source: 'OWNER' });
		await tx.act.update({ where: { id: 'zz-alt-quintet' }, data: { transfers: true, transfersNote: 'test' } });
		await tx.occurrence.create({ data: { id: 'zz-alt-q-date', venueId: VENUE, residencyId: R, date: asDate(sun), eventName: 'ZZ Live Band Sundays', category: 'LIVE_BAND', source: 'OWNER', claimType: 'TRANSFERRED' } });
	}));

test('…and Vipi’s doesn’t', () =>
	rolledBack(async (tx) => {
		await seed(tx, { source: 'OWNER' });
		await tx.act.update({ where: { id: 'zz-alt-quintet' }, data: { transfers: true, transfersNote: 'test' } });
		await assert.rejects(
			tx.occurrence.create({ data: { id: 'zz-alt-v-date', venueId: VENUE, residencyId: R, date: asDate(addDays(sun, 7)), eventName: 'ZZ Live Band Sundays', category: 'LIVE_BAND', source: 'OWNER', claimType: 'TRANSFERRED' } }),
			/transferred_needs_transferring_act/
		);
	}));

// ─── One act, two venues, one date ───────────────────────────────────────

test('an act alternating between two venues: anchors set wrong → both dates noted and shown; set right → none', () =>
	rolledBack(async (tx) => {
		// Afro Club: Quintet on this Sunday, Vipi the next. Jolly: Kadongo and Quintet take turns.
		await seed(tx);
		await tx.venue.create({ data: { id: 'zz-alt-jolly', name: 'ZZ Alt Jolly Court', zoneName: 'KOLOLO', conversationTest: 'NO' } });
		const J = 'zz-alt-jolly-sundays';
		// Set wrong: Quintet is Jolly's act this Sunday too.
		await tx.residency.create({
			data: { id: J, venueId: 'zz-alt-jolly', eventName: 'ZZ Jolly Sundays', category: 'LIVE_BAND', dayOfWeek: 7, register: 'SOCIAL', rotation: ['ZZ Alt Kadongo', Q], rotationAnchor: asDate(addDays(sun, -7)) }
		});
		const { clashesOn } = await import('../src/lib/server/clashes.ts');
		const next4 = [0, 7, 14, 21].map((k) => addDays(sun, k));
		assert.deepEqual((await clashesOn(next4)).clashes.map((c) => [c.key, c.act, c.venueName]), [
			[`${R}|${sun}`, Q, 'ZZ Alt Jolly Court'], [`${J}|${sun}`, Q, 'ZZ Alt Club'],
			[`${R}|${next4[2]}`, Q, 'ZZ Alt Jolly Court'], [`${J}|${next4[2]}`, Q, 'ZZ Alt Club']
		]);
		// Saving the residency page notes it on both nights' dates, and the page shows it.
		await residencySave(tx, { actMode: 'turns', rotationOn: sun, rotationAct: Q }, [Q, V]);
		assert.equal((await dated(tx, sun))!.callNote, `Week review: ${Q} is also on at ZZ Alt Jolly Court this date`);
		const jolly = await tx.occurrence.findFirstOrThrow({ where: { residencyId: J, date: asDate(sun) } });
		assert.equal(jolly.callNote, `Week review: ${Q} is also on at ZZ Alt Club this date`);
		// A note never confirms a night: neither was confirmed, so both dates' rows are leads, their act still the rule's.
		assert.deepEqual([jolly.status, jolly.lineup, (await dated(tx, sun))!.status], ['LEAD', [], 'LEAD']);
		const data: any = await (residencyLoad as any)({ params: { id: R }, url: new URL(`http://x/residencies/${R}`) });
		assert.deepEqual(data.clashes.slice(0, 2), [{ date: sun, act: Q, venueName: 'ZZ Alt Jolly Court' }, { date: next4[2], act: Q, venueName: 'ZZ Alt Jolly Court' }]);
		// The week review's row says so too.
		const { weekNights } = await import('../src/lib/server/weekreview.ts');
		assert.deepEqual((await weekNights(week)).find((n) => n.key === `${R}|${sun}`)!.clashes, [`${Q} is also on at ZZ Alt Jolly Court this date`]);

		// Set right: Quintet at Jolly the weeks it isn't at Afro Club — no clash, nothing new noted.
		await tx.residency.update({ where: { id: J }, data: { rotationAnchor: asDate(sun) } });
		assert.deepEqual((await clashesOn(next4)).clashes, []);
		await tx.occurrence.deleteMany({ where: { residencyId: { in: [R, J] } } });
		await residencySave(tx, { actMode: 'turns', rotationOn: sun, rotationAct: Q }, [Q, V]);
		assert.equal(await tx.occurrence.count({ where: { residencyId: { in: [R, J] } } }), 0, 'no clash: no note, no dated row');
		const after: any = await (residencyLoad as any)({ params: { id: R }, url: new URL(`http://x/residencies/${R}`) });
		assert.deepEqual(after.clashes, []);
	}));
