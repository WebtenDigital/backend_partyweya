// npm run test:db — the morning read (readWeek, scheduled): against the dev
// database with the Anthropic API faked, inside a transaction that's rolled
// back. Who's read (only senders with something new, each once per batch),
// the slot (a double delivery exits), the time budget and the cost cap (the
// rest left for the catch-up), a 429 (retried once, then left — not failed),
// one sender failing (the rest finish; the footer says so), and the button and
// Re-read going through the same function. No real API call is made here.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import type Anthropic from '@anthropic-ai/sdk';
import { createPrisma, type Tx } from '../src/lib/server/db.ts';
import { readers, toRead, type MessagesApi, type ReadDeps } from '../src/lib/server/suggest/run.ts';
import { readWeek, footerReads, SCHEDULED, type FooterKind } from '../src/lib/server/suggest/readweek.ts';
import { morningLine } from '../src/lib/inbox/suggest.ts';
import type { FileStore } from '../src/lib/server/storage.ts';
import { seedCases, clearCases, resetBilledDates, PHONE, WEEK, type Seeded } from '../scripts/inbox-cases.ts';
import { use, reset, disconnect, prisma as appPrisma } from './support/prisma.ts';

/** One of the footer's lines' views: the morning batch, its catch-up, the latest WhatsApp review. */
const footer = async (tx: Parameters<typeof footerReads>[1], kind: FooterKind = 'morning') => (await footerReads(WEEK, tx)).find((v) => v.kind === kind);
import { guard } from './support/guard.ts';

const db = createPrisma(process.env.DIRECT_URL ?? process.env.DATABASE_URL!);
after(async () => {
	await db.$disconnect();
	await disconnect();
});

class Rollback extends Error {}
async function rolledBack(fn: (tx: Tx, seeded: Seeded) => Promise<void>) {
	await db
		.$transaction(
			async (tx) => {
				await guard(tx);
				use(tx);
				try {
					await clearCases(tx);
					await resetBilledDates(tx); // the cases' dates as the seed describes them — rolled back too
					await fn(tx, await seedCases(tx));
				} finally {
					reset();
				}
				throw new Rollback();
			},
			{ timeout: 600_000, maxWait: 20_000 } // reading all 17 cases one after another, each query a round trip to dev: near 300 s on a slow line
		)
		.catch((e) => {
			if (!(e instanceof Rollback)) throw e;
		});
}

// ─── A fake API: an empty reading for everyone, unless a test says otherwise ──

const nameIn = (p: Anthropic.Beta.MessageCreateParamsNonStreaming) => {
	const c = p.messages[0].content as Anthropic.Beta.BetaContentBlockParam[];
	return (c[0] as { text: string }).text.match(/· name: (.+?) · person/)![1];
};
const reply = (usage: Partial<{ input_tokens: number; output_tokens: number }> = {}) =>
	({
		id: 'msg_test',
		type: 'message',
		role: 'assistant',
		model: 'claude-sonnet-5-5',
		content: [{ type: 'tool_use', id: 'toolu_test', name: 'suggest', input: { suggestions: [], forYsm: [] } }],
		stop_reason: 'tool_use',
		stop_sequence: null,
		usage: { input_tokens: 1500, output_tokens: 400, cache_read_input_tokens: 9000, cache_creation_input_tokens: 0, ...usage }
	}) as unknown as Anthropic.Beta.BetaMessage;
type Answer = (name: string) => Anthropic.Beta.BetaMessage | Promise<Anthropic.Beta.BetaMessage>;
function fakeApi(answer: Answer = () => reply()) {
	const calls: string[] = [];
	const api: MessagesApi = { beta: { messages: { create: async (p) => (calls.push(nameIn(p)), answer(nameIn(p))) } } };
	return { api, calls };
}
const fakeFiles = (seeded: Seeded): FileStore => ({
	put: async () => {},
	remove: async () => {},
	sign: async () => '',
	get: async (path) => {
		const f = seeded.flyers.find((x) => x.storagePath === path);
		return f ? { body: new Response(f.bytes).body!, length: f.bytes.length } : null;
	}
});
const deps = (seeded: Seeded, api: MessagesApi): ReadDeps => ({ db: appPrisma as never, files: fakeFiles(seeded), client: api, model: 'claude-sonnet-5-5' });
const scheduled = (slot: string, extra: Partial<Parameters<typeof readWeek>[0]> = {}) => ({
	week: WEEK,
	trigger: 'SCHEDULED' as const,
	slot,
	...SCHEDULED,
	sleep: async () => {}, // no real back-off in tests
	...extra
});
const tooMany = () => Object.assign(new Error('429 rate_limit_error'), { status: 429 });

/** Everyone read once (as the button would), then a new message from each of `phones`. */
async function readThenWrite(tx: Tx, seeded: Seeded, phones: string[]) {
	// "Already read": a last-read record at each sender's newest message — what a read leaves, in one write,
	// instead of 17 full reads (~17 s each inside the test's transaction).
	const now = new Date();
	await tx.inboxSuggestionRun.createMany({
		data: (await readers(WEEK, tx)).map((r) => ({
			contactPhone: r.phone,
			week: new Date(`${WEEK}T00:00:00Z`),
			lastMessageId: r.lastInId,
			lastMessageAt: r.lastInAt ? new Date(r.lastInAt) : null,
			model: 'claude-sonnet-5-5',
			trigger: 'BUTTON' as const,
			startedAt: now,
			finishedAt: now
		}))
	});
	assert.equal((await toRead(WEEK, tx)).length, 0, 'everyone read');
	for (const [i, phone] of phones.entries())
		await tx.inboxMessage.create({
			data: { telnyxEventId: `seed-rw-${i}`, direction: 'IN', contactPhone: phone, eventType: 'message.received', kind: 'TEXT', text: 'Sunday evening: all on for this week', sentAt: new Date('2026-12-27T20:00:00+03:00'), receivedAt: new Date(), raw: {} }
		});
}
const runsIn = (tx: Tx, batchId: string) => tx.inboxSuggestionRun.findMany({ where: { batchId }, select: { contactPhone: true, trigger: true, error: true } });

test('1 two senders wrote since their last read, one didn’t: the morning run reads the two; the third and its suggestions are untouched', () =>
	rolledBack(async (tx, seeded) => {
		await readThenWrite(tx, seeded, [PHONE.vipi, PHONE.zawee]);
		// Lysha has a suggestion open and one decided: neither may change.
		const lyshaRun = (await tx.inboxSuggestionRun.findFirst({ where: { contactPhone: PHONE.lysha }, orderBy: { startedAt: 'desc' } }))!;
		const base = { week: new Date(`${WEEK}T00:00:00Z`), contactPhone: PHONE.lysha, runId: lyshaRun.id, action: 'CONFIRM' as const, payload: {}, confidence: 'EXACT' as const, reason: 'test', evidenceMessageIds: [] };
		await tx.inboxSuggestion.createMany({ data: [{ ...base, status: 'OPEN' }, { ...base, status: 'DISMISSED' }] });
		const lyshaBefore = await tx.inboxSuggestion.findMany({ where: { contactPhone: PHONE.lysha }, orderBy: { id: 'asc' } });

		const { api, calls } = fakeApi();
		const r = await readWeek(scheduled('morning:2026-12-28'), deps(seeded, api));
		assert.equal(r.status, 'done');
		assert.deepEqual(calls.sort(), ['Vipi Band', 'Zawee Band']);
		const batch = await tx.inboxReadBatch.findUniqueOrThrow({ where: { slot: 'morning:2026-12-28' } });
		assert.deepEqual([batch.due, batch.read, batch.failed, batch.left, batch.trigger, batch.stoppedBy], [2, 2, 0, [], 'SCHEDULED', null]);
		assert.ok(batch.finishedAt && batch.costUsd > 0);
		assert.deepEqual((await runsIn(tx, batch.id)).map((x) => [x.contactPhone, x.trigger]).sort(), [[PHONE.vipi, 'SCHEDULED'], [PHONE.zawee, 'SCHEDULED']]);
		assert.deepEqual(await tx.inboxSuggestion.findMany({ where: { contactPhone: PHONE.lysha }, orderBy: { id: 'asc' } }), lyshaBefore, 'Lysha’s suggestions untouched');
		const m = morningLine((await footer(tx))!);
		assert.match(m.line, /^Morning read · \w{3} \d\d:\d\d · 2 senders · \$0\.\d\d$/);
		assert.equal(m.partial, null);
	}));

test('2 nothing new anywhere: no API call, the batch says "nothing new"', () =>
	rolledBack(async (tx, seeded) => {
		await readThenWrite(tx, seeded, []);
		const { api, calls } = fakeApi();
		const r = await readWeek(scheduled('morning:2026-12-28'), deps(seeded, api));
		assert.equal(r.status, 'nothing-new');
		assert.equal(calls.length, 0);
		const batch = await tx.inboxReadBatch.findUniqueOrThrow({ where: { slot: 'morning:2026-12-28' } });
		assert.deepEqual([batch.due, batch.read, batch.costUsd], [0, 0, 0]);
		assert.ok(batch.finishedAt);
		assert.match(morningLine((await footer(tx))!).line, /^Morning read · \w{3} \d\d:\d\d · nothing new$/);
	}));

test('the same job delivered twice: the second exits without reading anyone; the catch-up still runs', () =>
	rolledBack(async (tx, seeded) => {
		await readThenWrite(tx, seeded, [PHONE.vipi]);
		const first = fakeApi();
		assert.equal((await readWeek(scheduled('morning:2026-12-28'), deps(seeded, first.api))).status, 'done');
		await tx.inboxMessage.create({ data: { telnyxEventId: 'seed-rw-late', direction: 'IN', contactPhone: PHONE.zawee, eventType: 'message.received', kind: 'TEXT', text: 'and Tuesday', sentAt: new Date('2026-12-27T21:00:00+03:00'), receivedAt: new Date(), raw: {} } });
		const again = fakeApi();
		const dup = await readWeek(scheduled('morning:2026-12-28'), deps(seeded, again.api));
		assert.equal(dup.status, 'duplicate');
		assert.equal(again.calls.length, 0);
		assert.equal(await tx.inboxReadBatch.count({ where: { slot: 'morning:2026-12-28' } }), 1);
		// The catch-up has its own slot: it runs, and reads the one who wrote since.
		const catchUp = fakeApi();
		const c = await readWeek(scheduled('catch-up:2026-12-28', { after: 'morning:2026-12-28' }), deps(seeded, catchUp.api));
		assert.equal(c.status, 'done');
		assert.deepEqual(catchUp.calls, ['Zawee Band']);
		const twice = fakeApi();
		assert.equal((await readWeek(scheduled('catch-up:2026-12-28', { after: 'morning:2026-12-28' }), deps(seeded, twice.api))).status, 'duplicate');
		assert.equal(twice.calls.length, 0);
	}));

test('4 one sender’s read throws: the others still complete, and the footer shows the failure', () =>
	rolledBack(async (tx, seeded) => {
		await readThenWrite(tx, seeded, [PHONE.vipi, PHONE.zawee, PHONE.lysha]);
		const { api } = fakeApi((name) => {
			if (name === 'Zawee Band') throw new Error('invalid_request_error: bad image');
			return reply();
		});
		const r = await readWeek(scheduled('morning:2026-12-28'), deps(seeded, api));
		assert.equal(r.status, 'done');
		const batch = await tx.inboxReadBatch.findUniqueOrThrow({ where: { slot: 'morning:2026-12-28' } });
		assert.deepEqual([batch.read, batch.failed, batch.left], [2, 1, []]);
		const view = (await footer(tx))!;
		assert.deepEqual(view.failed.map((f) => f.phone), [PHONE.zawee]);
		const m = morningLine(view, (p) => (p === PHONE.zawee ? 'Zawee Band' : p));
		assert.match(m.line, /2 senders · \$0\.\d\d · couldn’t read Zawee Band: Error: invalid_request_error: bad image$/);
		assert.equal(m.failed, true);
		// Everyone failing: the line says the morning read failed.
		const all = morningLine({ ...view, read: 0 }, () => 'Zawee Band');
		assert.match(all.line, /^Morning read failed — Read replies to retry · Zawee Band: /);
	}));

test('5 time budget reached mid-run: stops cleanly, records who’s left; the catch-up reads only them; nobody read twice', () =>
	rolledBack(async (tx, seeded) => {
		const wrote = [PHONE.vipi, PHONE.zawee, PHONE.lysha, PHONE.quintet];
		await readThenWrite(tx, seeded, wrote);
		// A clock that moves only with the reads, not with dev's round trips: a millisecond a look, a second a call.
		let t = Date.now();
		const now = () => new Date(++t);
		const slow = fakeApi(async () => {
			t += 1_000; // a slow sender: the budget runs out while it's read
			return reply();
		});
		const clocked = (api: MessagesApi): ReadDeps => ({ ...deps(seeded, api), now });
		const r = await readWeek(scheduled('morning:2026-12-28', { concurrency: 1, budget: { startByMs: 300, stopByMs: 5_000, callMs: 1_000 } }), clocked(slow.api));
		assert.equal(r.status, 'partial');
		assert.equal(slow.calls.length, 1, 'one read, then no new sender past the budget');
		const morning = await tx.inboxReadBatch.findUniqueOrThrow({ where: { slot: 'morning:2026-12-28' } });
		assert.deepEqual([morning.read, morning.left.length, morning.stoppedBy], [1, 3, 'time']);
		assert.match(morningLine((await footer(tx))!).partial!, /^3 senders still unread — out of time$/);

		const catchUp = fakeApi();
		const c = await readWeek(scheduled('catch-up:2026-12-28', { after: 'morning:2026-12-28' }), clocked(catchUp.api));
		assert.equal(c.status, 'done');
		assert.equal(catchUp.calls.length, 3, 'the catch-up reads only what the morning left');
		assert.deepEqual([...slow.calls, ...catchUp.calls].sort(), ['Lysha N Band', 'Quintet Band', 'Vipi Band', 'Zawee Band'], 'each sender read once');
		// A line each: the morning read 1 and left none (the catch-up read them since); the catch-up read 3.
		const [m, c2] = [(await footer(tx))!, (await footer(tx, 'catch-up'))!];
		assert.deepEqual([m.read, m.left, c2.read, c2.left], [1, [], 3, []]);
		assert.match(morningLine(m).line, /^Morning read · .* · 1 sender · /);
		assert.match(morningLine(c2).line, /^Catch-up · .* · 3 senders · /);
		assert.equal((await footerReads(WEEK, tx)).length, 2, 'no WhatsApp line without a review');
	}));

test('6 cost guard: past the $2 cap no further sender starts, and the batch says why', () =>
	rolledBack(async (tx, seeded) => {
		await readThenWrite(tx, seeded, [PHONE.vipi, PHONE.zawee, PHONE.lysha]);
		const dear = fakeApi(() => reply({ output_tokens: 300_000 })); // $3 a read at Sonnet 5.5's $10 / M out
		const r = await readWeek(scheduled('morning:2026-12-28', { concurrency: 1 }), deps(seeded, dear.api));
		assert.equal(r.status, 'partial');
		assert.equal(dear.calls.length, 1);
		const batch = await tx.inboxReadBatch.findUniqueOrThrow({ where: { slot: 'morning:2026-12-28' } });
		assert.deepEqual([batch.read, batch.left.length, batch.stoppedBy], [1, 2, 'cost']);
		assert.ok(batch.costUsd > 2);
		assert.match(morningLine((await footer(tx))!).partial!, /^2 senders still unread — stopped at the \$2 cap$/);
	}));

test('a 429 on one sender: retried once, then left for the catch-up (not failed); the others finish', () =>
	rolledBack(async (tx, seeded) => {
		await readThenWrite(tx, seeded, [PHONE.vipi, PHONE.zawee, PHONE.lysha]);
		const busy = fakeApi((name) => {
			if (name === 'Zawee Band') throw tooMany();
			return reply();
		});
		const r = await readWeek(scheduled('morning:2026-12-28'), deps(seeded, busy.api));
		assert.equal(r.status, 'partial');
		assert.equal(busy.calls.filter((n) => n === 'Zawee Band').length, 2, 'one retry');
		const batch = await tx.inboxReadBatch.findUniqueOrThrow({ where: { slot: 'morning:2026-12-28' } });
		assert.deepEqual([batch.read, batch.failed, batch.left], [2, 0, [PHONE.zawee]]);
		assert.deepEqual((await runsIn(tx, batch.id)).map((x) => x.contactPhone).sort(), [PHONE.vipi, PHONE.lysha].sort(), 'no run recorded for Zawee');
		const m = morningLine((await footer(tx))!);
		assert.equal(m.failed, false);
		assert.match(m.partial!, /^1 sender still unread$/);
		// The catch-up reads Zawee, and only Zawee.
		const later = fakeApi();
		await readWeek(scheduled('catch-up:2026-12-28', { after: 'morning:2026-12-28' }), deps(seeded, later.api));
		assert.deepEqual(later.calls, ['Zawee Band']);
		assert.equal(morningLine((await footer(tx))!).partial, null);
	}));

test('7 the button and Re-read go through readWeek as before: that one sender, new messages or not; no batch', () =>
	rolledBack(async (tx, seeded) => {
		const since = new Date();
		await readThenWrite(tx, seeded, []);
		const { api, calls } = fakeApi();
		const r = await readWeek({ week: WEEK, trigger: 'REREAD', phones: [PHONE.vipi] }, deps(seeded, api));
		assert.equal(r.status, 'done');
		assert.deepEqual(calls, ['Vipi Band'], 'read though nothing is new');
		const run = (await tx.inboxSuggestionRun.findFirst({ where: { contactPhone: PHONE.vipi }, orderBy: { startedAt: 'desc' } }))!;
		assert.deepEqual([run.trigger, run.batchId], ['REREAD', null]);
		// The button: a 429 is the read's own error, as before — no retry, no "left".
		const busy = fakeApi(() => {
			throw tooMany();
		});
		const b = await readWeek({ week: WEEK, trigger: 'BUTTON', phones: [PHONE.zawee] }, deps(seeded, busy.api));
		assert.equal(b.status, 'done');
		assert.equal(b.results[0].ok, false);
		assert.equal(busy.calls.length, 1);
		assert.equal(await tx.inboxReadBatch.count({ where: { startedAt: { gte: since } } }), 0, 'the button keeps no batch');
	}));

test('8 the cache: the first sender is read alone, so its prompt is cached before the rest start three at a time', () =>
	rolledBack(async (tx, seeded) => {
		await readThenWrite(tx, seeded, [PHONE.vipi, PHONE.zawee, PHONE.lysha, PHONE.quintet]);
		const log: string[] = [];
		let open = 0;
		let widest = 0;
		const api = fakeApi(async (name) => {
			log.push(`start ${name}`);
			widest = Math.max(widest, ++open);
			await new Promise((r) => setTimeout(r, 50));
			open--;
			log.push(`end ${name}`);
			return reply();
		});
		const r = await readWeek(scheduled('morning:2026-12-28'), deps(seeded, api.api));
		assert.equal(r.status, 'done');
		assert.equal(api.calls.length, 4);
		assert.deepEqual([log[0].split(' ')[0], log[1].split(' ')[0]], ['start', 'end'], 'the first ends before any other starts');
		assert.equal(log[1], log[0].replace('start', 'end'));
		assert.ok(widest > 1 && widest <= 3, `then up to three at a time (widest ${widest})`);
	}));
