// npm run test:db — "Who is this?" when the search finds nothing: add the act,
// venue or organiser as new and attach the number. Close names in the register
// are offered first; a new venue has no zone; no night is written. Every test
// builds its own rows inside a transaction and rolls it back. Nothing is sent:
// the actions write the new record and InboxContact only.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { createPrisma, type Tx } from '../src/lib/server/db.ts';
import { use, reset, disconnect } from './support/prisma.ts';
import { actions } from '../src/routes/(app)/inbox/[phone]/+page.server.ts';
import { loadRegister } from '../src/lib/server/inbox.ts';
import { matchSender } from '../src/lib/inbox/match.ts';
import { closeNames, foldName } from '../src/lib/inbox/closenames.ts';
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

// A number no real contact has (+999 is no country), and a message from it so the thread exists.
const PHONE = '+999300000101';

type Result = { status?: number; data?: Record<string, unknown> } & Record<string, unknown>;
function post(action: 'addNew' | 'attach', fields: Record<string, string>): Promise<Result> {
	const f = new FormData();
	for (const [k, v] of Object.entries(fields)) f.set(k, v);
	return (actions[action] as (e: unknown) => Promise<Result>)({ params: { phone: PHONE }, request: new Request('http://x/', { method: 'POST', body: f }) });
}
const nights = async (tx: Tx) => [await tx.residency.count(), await tx.occurrence.count()];
const contact = (tx: Tx) => tx.inboxContact.findUnique({ where: { phone: PHONE } });

test('the close-name check: spelling, "the", "band", spacing', () => {
	const recs = ['Bizzy B', 'Busy Band', 'The Clan Band', 'Afrigo Band'].map((name, i) => ({ type: 'act' as const, id: String(i), name }));
	assert.deepEqual(
		closeNames('Bizzy Band', recs).map((r) => r.name),
		['Bizzy B', 'Busy Band']
	);
	assert.deepEqual(
		closeNames('clan', recs).map((r) => r.name),
		['The Clan Band']
	);
	assert.equal(foldName('The  Bizzy-Band'), foldName('bizzy'));
	assert.deepEqual(closeNames('Fauti Band', recs), []);
});

test('no match → add as a new act → the number is attached, and the next read takes it as that act', () =>
	rolledBack(async (tx) => {
		const before = await nights(tx);
		const r = await post('addNew', { type: 'act', name: 'ZZ Qwxv Band', role: 'BAND', person: 'Moses', personRole: 'BAND_LEADER' });
		assert.deepEqual(r, { added: { type: 'act', id: 'zz-qwxv-band', name: 'ZZ Qwxv Band' } });
		const act = await tx.act.findUnique({ where: { id: 'zz-qwxv-band' } });
		assert.equal(act?.name, 'ZZ Qwxv Band');
		assert.equal(act?.role, 'BAND');
		assert.equal(act?.phone, null, 'the act’s own number is left alone: attaching writes the inbox’s contact');
		const c = await contact(tx);
		assert.deepEqual([c?.actId, c?.venueId, c?.organiserId, c?.person, c?.personRole, c?.collector, c?.ignored], ['zz-qwxv-band', null, null, 'Moses', 'BAND_LEADER', false, false]);
		const m = matchSender(PHONE, await loadRegister(tx));
		assert.equal(m.status, 'matched');
		assert.deepEqual(m.status === 'matched' && [m.candidate.type, m.candidate.id], ['act', 'zz-qwxv-band']);
		assert.deepEqual(await nights(tx), before, 'no night written');
	}));

test('an act needs its type', () =>
	rolledBack(async (tx) => {
		const r = await post('addNew', { type: 'act', name: 'ZZ Qwxv Band', role: '' });
		assert.equal(r.status, 400);
		assert.match(String(r.data?.error), /act type/);
		assert.equal(await tx.act.count({ where: { id: 'zz-qwxv-band' } }), 0);
	}));

test('close names are shown first; choosing one attaches it and makes nothing', () =>
	rolledBack(async (tx) => {
		await tx.act.create({ data: { id: 'zz-bizzy-b', name: 'ZZ Bizzy B', role: 'BAND' } });
		await tx.venue.create({ data: { id: 'zz-busy-band-lounge', name: 'ZZ Busy Band' } });
		const r = await post('addNew', { type: 'act', name: 'ZZ Bizzy Band', role: 'BAND' });
		assert.equal(r.status, 409);
		const close = r.data?.close as { type: string; id: string; name: string }[];
		const ids = close.map((c) => c.id);
		assert.ok(ids.includes('zz-bizzy-b') && ids.includes('zz-busy-band-lounge'), JSON.stringify(close));
		assert.equal(await tx.act.count({ where: { name: 'ZZ Bizzy Band' } }), 0, 'nothing made while the close names are open');
		assert.equal(await contact(tx), null);
		// "That one": the same attach as "This is them".
		await post('attach', { type: 'act', id: 'zz-bizzy-b', person: 'Ivan', personRole: '' });
		const c = await contact(tx);
		assert.deepEqual([c?.actId, c?.person], ['zz-bizzy-b', 'Ivan']);
		assert.equal(await tx.act.count({ where: { name: 'ZZ Bizzy Band' } }), 0);
	}));

test('"No, add new" makes it anyway', () =>
	rolledBack(async (tx) => {
		await tx.act.create({ data: { id: 'zz-bizzy-b', name: 'ZZ Bizzy B', role: 'BAND' } });
		const r = await post('addNew', { type: 'act', name: 'ZZ Bizzy Band', role: 'DJ', confirmNew: 'yes' });
		assert.deepEqual(r, { added: { type: 'act', id: 'zz-bizzy-band', name: 'ZZ Bizzy Band' } });
		assert.equal((await tx.act.findUnique({ where: { id: 'zz-bizzy-band' } }))?.role, 'DJ');
		assert.equal((await contact(tx))?.actId, 'zz-bizzy-band');
	}));

test('a new venue has NO ZONE and no pin (the No pin list), its location as typed; the number attached', () =>
	rolledBack(async (tx) => {
		const before = await nights(tx);
		const r = await post('addNew', { type: 'venue', name: 'ZZ Qwxv Gardens', location: 'Off Acacia Ave', person: 'Grace' });
		assert.deepEqual(r, { added: { type: 'venue', id: 'zz-qwxv-gardens', name: 'ZZ Qwxv Gardens' } });
		const v = await tx.venue.findUnique({ where: { id: 'zz-qwxv-gardens' } });
		assert.deepEqual([v?.zoneName, v?.lat, v?.lng, v?.pinSource, v?.location, v?.phones], [null, null, null, null, 'Off Acacia Ave', []]);
		assert.deepEqual([(await contact(tx))?.venueId, (await contact(tx))?.person], ['zz-qwxv-gardens', 'Grace']);
		const m = matchSender(PHONE, await loadRegister(tx));
		assert.deepEqual(m.status === 'matched' && [m.candidate.type, m.candidate.id], ['venue', 'zz-qwxv-gardens']);
		assert.deepEqual(await nights(tx), before, 'no night written');
	}));

test('a new organiser, the number attached', () =>
	rolledBack(async (tx) => {
		const r = await post('addNew', { type: 'organiser', name: 'ZZ Qwxv Promotions' });
		assert.deepEqual(r, { added: { type: 'organiser', id: 'zz-qwxv-promotions', name: 'ZZ Qwxv Promotions' } });
		const o = await tx.organiser.findUnique({ where: { id: 'zz-qwxv-promotions' } });
		assert.deepEqual([o?.name, o?.phone], ['ZZ Qwxv Promotions', null]);
		assert.equal((await contact(tx))?.organiserId, 'zz-qwxv-promotions');
	}));

test('matches found but none is right: "None of these — add as new" doesn’t offer the listed matches again', () =>
	rolledBack(async (tx) => {
		await tx.act.create({ data: { id: 'zz-ice-prince', name: 'Ice Prince Zq', role: 'ARTIST' } });
		// "Prince Zq" sits inside "Ice Prince Zq", as "Prince" does in "Ice Prince". Without the list it was shown, the match comes back as "Did you mean …?" …
		const asked = await post('addNew', { type: 'act', name: 'Prince Zq', role: 'ARTIST' });
		assert.equal(asked.status, 409);
		assert.deepEqual((asked.data?.close as { id: string }[]).map((c) => c.id), ['zz-ice-prince']);
		// … but after "None of these" it isn't: the act is made and the number attached.
		const r = await post('addNew', { type: 'act', name: 'Prince Zq', role: 'ARTIST', shown: 'act:zz-ice-prince' });
		assert.deepEqual(r, { added: { type: 'act', id: 'prince-zq', name: 'Prince Zq' } });
		assert.equal((await contact(tx))?.actId, 'prince-zq');
		assert.equal((await tx.act.findUnique({ where: { id: 'zz-ice-prince' } }))?.name, 'Ice Prince Zq', 'the listed match is untouched');
	}));
