// npm run test:db — the WhatsApp review (step 1), against the dev database
// inside a transaction that's rolled back, with Telnyx and the Anthropic API
// both faked: nothing is sent and no API call is made. Through the real
// webhook handler (signed with a key made here) and the real store: "review"
// reads and replies once; anything else from the number stays an ordinary
// message; [Apply plain confirms] applies the pre-ticked plain confirms
// through settle.ts, once, and refuses an out-of-date summary.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, sign } from 'node:crypto';
import type Anthropic from '@anthropic-ai/sdk';
import { createPrisma, type Tx } from '../src/lib/server/db.ts';
import { readers, toRead, weekSuggestions, weekTally, type MessagesApi, type ReadDeps } from '../src/lib/server/suggest/run.ts';
import type { RawOutput, RawSuggestion } from '../src/lib/server/suggest/schema.ts';
import { handleTelnyx, type CommandIn } from '../src/lib/server/telnyx-webhook.ts';
import { dbStore } from '../src/lib/server/inbox.ts';
import { runApply, runReview, waiting, type ReviewDeps } from '../src/lib/server/wa-review.ts';
import { weekCollectors } from '../src/lib/server/collectors.ts';
import { ATTENTION_ORDER, attentionOf, byAttention, counts, reviewLink, unattached } from '../src/lib/inbox/attention.ts';
import { applyBlock, loadReview } from '../src/lib/server/weekreview.ts';
import { ALREADY_APPLIED, OUT_OF_DATE, READING } from '../src/lib/inbox/wa-review.ts';
import { footerReads } from '../src/lib/server/suggest/readweek.ts';
import { morningLine } from '../src/lib/inbox/suggest.ts';
import type { Outbound } from '../src/lib/server/whatsapp.ts';
import type { FileStore } from '../src/lib/server/storage.ts';
import { seedCases, clearCases, resetBilledDates, PHONE, WEEK, type Seeded } from '../scripts/inbox-cases.ts';
import { use, reset, disconnect, prisma as appPrisma } from './support/prisma.ts';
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
					await resetBilledDates(tx);
					await fn(tx, await seedCases(tx));
				} finally {
					reset();
				}
				throw new Rollback();
			},
			{ timeout: 600_000, maxWait: 20_000 }
		)
		.catch((e) => {
			if (!(e instanceof Rollback)) throw e;
		});
}

const ME = PHONE.collector; //   my number: a hand-attached collector, as on production
const US = '+256704398395'; //   the PartyWeya number
const NOW = new Date('2026-12-23T10:00:00+03:00'); // inside the seeded week, after its messages
const LINK = `https://backend.example/inbox/week?week=${WEEK}`;
const unix = (d: Date) => String(Math.floor(+d / 1000));

// ─── Fakes: the API, Storage, Telnyx ─────────────────────────────────────

const textOf = (p: Anthropic.Beta.MessageCreateParamsNonStreaming) => ((p.messages[0].content as Anthropic.Beta.BetaContentBlockParam[])[0] as { text: string }).text;
const nameIn = (p: Anthropic.Beta.MessageCreateParamsNonStreaming) => textOf(p).match(/· name: (.+?) · person/)![1];
function night(t: string, date: string, venue: string) {
	const m = [...t.matchAll(/^(N\d+) · \w{3} (\S+) · "[^"]*" at ([^(·]+)/gm)].find((x) => x[2] === date && x[3].trim().toLowerCase().startsWith(venue.toLowerCase()));
	if (!m) throw new Error(`no night ${date} ${venue}`);
	return m[1];
}
function msg(t: string, snippet: string) {
	const i = t.indexOf(snippet);
	return [...t.slice(0, i).matchAll(/^(M\d+) · /gm)].at(-1)![1];
}
const none = { startTime: null, endTime: null, price: null, lineup: [], offer: null, night: null, flyer: null };
const s = (o: Partial<RawSuggestion> & Pick<RawSuggestion, 'action'>): RawSuggestion => ({ target: null, confidence: 'EXACT', reason: 'test', evidence: [], ...o, payload: { ...none, ...(o.payload ?? {}) } });

/** Vipi: three plain EXACT confirms (they arrive ticked) and Sunday with a new time (it doesn't). Zawee: LIKELY confirms only. */
function answer(t: string): RawOutput {
	const who = t.match(/· name: (.+?) · person/)![1];
	if (who === 'Vipi Band') {
		const m = msg(t, 'Wednesday – The Villa');
		return {
			suggestions: [
				s({ action: 'CONFIRM', target: night(t, '2026-12-24', 'Georgia'), evidence: [m] }),
				s({ action: 'CONFIRM', target: night(t, '2026-12-25', 'Moritz'), evidence: [m] }),
				s({ action: 'CONFIRM', target: night(t, '2026-12-26', 'Xanda'), evidence: [m] }),
				s({ action: 'CONFIRM', target: night(t, '2026-12-27', 'Afro Club'), payload: { ...none, startTime: '20:00' }, evidence: [m] })
			],
			forYsm: []
		};
	}
	if (who === 'Zawee Band') {
		const m = msg(t, 'Tuesday – Fyesta Seeta');
		return { suggestions: [s({ action: 'CONFIRM', confidence: 'LIKELY', target: night(t, '2026-12-22', 'Fyesta'), evidence: [m] })], forYsm: [] };
	}
	return { suggestions: [], forYsm: [] };
}
const reply = (input: RawOutput) =>
	({
		id: 'msg_test',
		type: 'message',
		role: 'assistant',
		model: 'claude-sonnet-5-5',
		content: [{ type: 'tool_use', id: 'toolu_test', name: 'suggest', input }],
		stop_reason: 'tool_use',
		stop_sequence: null,
		usage: { input_tokens: 1500, output_tokens: 400, cache_read_input_tokens: 9000, cache_creation_input_tokens: 0 }
	}) as unknown as Anthropic.Beta.BetaMessage;
function fakeApi(fail = false) {
	const calls: string[] = [];
	const api: MessagesApi = {
		beta: {
			messages: {
				create: async (p) => {
					calls.push(nameIn(p));
					if (fail) throw Object.assign(new Error('500 api_error'), { status: 500 });
					return reply(answer(textOf(p)));
				}
			}
		}
	};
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
function fakeWhatsApp() {
	const sent: ({ to: string } & Outbound)[] = [];
	let n = 0;
	return { sent, send: { send: async (to: string, m: Outbound) => (sent.push({ to, ...m }), { id: `wa-test-${++n}-${Math.random().toString(36).slice(2)}` }) } };
}

/** Everything one test needs: the review's deps over the fakes, and the webhook, signed and delivered for real. */
function rig(seeded: Seeded, o: { failApi?: boolean; reader?: () => ReadDeps; apply?: ReviewDeps['apply']; now?: Date } = {}) {
	const api = fakeApi(o.failApi);
	const wa = fakeWhatsApp();
	const d: ReviewDeps = {
		send: wa.send,
		reader: o.reader ?? (() => ({ db: appPrisma as never, files: fakeFiles(seeded), client: api.api, model: 'claude-sonnet-5-5' })),
		reviewPhone: ME,
		link: (w) => `https://backend.example/inbox/week?week=${w}`,
		db: appPrisma as never,
		now: () => o.now ?? NOW,
		read: { sleep: async () => {} },
		apply: o.apply
	};
	const { publicKey, privateKey } = generateKeyPairSync('ed25519');
	const key = (publicKey.export({ format: 'der', type: 'spki' }) as Buffer).toString('base64');
	const started: CommandIn[] = [];
	/** Deliver an event as Telnyx would; then wait for whatever it started (the route's waitUntil). */
	async function deliver(json: unknown) {
		const raw = JSON.stringify(json);
		const now = new Date();
		const ts = unix(now);
		const pending: Promise<unknown>[] = [];
		const r = await handleTelnyx({
			rawBody: raw,
			signature: sign(null, Buffer.from(`${ts}|${raw}`), privateKey).toString('base64'),
			timestamp: ts,
			publicKey: key,
			store: dbStore(appPrisma as never),
			now,
			reviewPhone: ME,
			onCommand: (c) => {
				started.push(c);
				pending.push(c.command === 'review' ? runReview(d, c.messageId) : runApply(d, c.buttonId));
			}
		});
		assert.equal(r.status, 200);
		await Promise.all(pending);
		return r;
	}
	return { d, api, wa, started, deliver };
}

let seq = 0;
const inbound = (from: string, body: object, at = new Date('2026-12-23T09:30:00+03:00')) => {
	const id = `wa-evt-${++seq}-${Math.random().toString(36).slice(2)}`;
	return { data: { id, event_type: 'message.received', occurred_at: at.toISOString(), payload: { id: `msg-${id}`, from: { phone_number: from }, to: US, body: { foreign_id: `wamid.${id}`, timestamp: unix(at), ...body } } } };
};
const text = (t: string, from = ME, at?: Date) => inbound(from, { type: 'text', text: { body: t } }, at);
const tap = (buttonId: string, from = ME) => inbound(from, { type: 'interactive', interactive: { type: 'button_reply', button_reply: { id: buttonId, title: 'Apply plain confirms' } } });

/** Everyone read once, then a new message from each of `phones` — dated before NOW, after the seed. */
async function readThenWrite(tx: Tx, phones: string[], at = new Date('2026-12-23T09:00:00+03:00')) {
	const when = new Date(Date.now() - 60_000);
	await tx.inboxSuggestionRun.createMany({
		data: (await readers(WEEK, tx)).map((r) => ({
			contactPhone: r.phone,
			week: new Date(`${WEEK}T00:00:00Z`),
			lastMessageId: r.lastInId,
			lastMessageAt: r.lastInAt ? new Date(r.lastInAt) : null,
			model: 'claude-sonnet-5-5',
			trigger: 'BUTTON' as const,
			startedAt: when,
			finishedAt: when
		}))
	});
	assert.equal((await toRead(WEEK, tx)).length, 0, 'everyone read');
	await write(tx, phones, at);
}
async function write(tx: Tx, phones: string[], at: Date) {
	for (const phone of phones)
		await tx.inboxMessage.create({
			data: { telnyxEventId: `seed-wa-${++seq}`, direction: 'IN', contactPhone: phone, eventType: 'message.received', kind: 'TEXT', text: 'All on this week', sentAt: at, receivedAt: at, raw: {} }
		});
}
const batches = (tx: Tx) => tx.inboxReadBatch.findMany({ where: { trigger: 'WHATSAPP' }, orderBy: { startedAt: 'asc' } });
const viaWhatsApp = (tx: Tx) => tx.inboxSettlement.findMany({ where: { via: 'WHATSAPP' }, orderBy: { date: 'asc' } });
const openOf = (tx: Tx, phone: string) => tx.inboxSuggestion.findMany({ where: { contactPhone: phone, status: 'OPEN' }, orderBy: { date: 'asc' } });

// ─── The tests ───────────────────────────────────────────────────────────

test('1 "review" from my number: "Reading replies…", one read (WHATSAPP), a summary with the counts, [Apply plain confirms] and [Go through them]', () =>
	rolledBack(async (tx, seeded) => {
		await readThenWrite(tx, [PHONE.vipi, PHONE.zawee]);
		const r = rig(seeded);
		await r.deliver(text('review'));
		assert.deepEqual(r.api.calls.sort(), ['Vipi Band', 'Zawee Band'], 'the two who wrote — not my own number: "review" makes nobody due');
		const [b, ...more] = await batches(tx);
		assert.equal(more.length, 0);
		const cmd = await tx.inboxMessage.findFirstOrThrow({ where: { contactPhone: ME, command: 'review' } });
		assert.ok(cmd.reviewedAt, 'a command needs no reviewing');
		assert.deepEqual([b.slot, b.read, b.failed], [`whatsapp:${cmd.id}`, 2, 0]);
		const runs = await tx.inboxSuggestionRun.findMany({ where: { batchId: b.id }, select: { trigger: true } });
		assert.deepEqual(runs.map((x) => x.trigger), ['WHATSAPP', 'WHATSAPP']);
		assert.equal(r.wa.sent.length, 2);
		assert.deepEqual([r.wa.sent[0].to, r.wa.sent[0].text, r.wa.sent[0].buttons], [ME, READING, undefined]);
		assert.match(r.wa.sent[1].text, /^Read 2 senders · \$\d+\.\d\d\.\n3 plain confirms ready\.\n2 need you \(Vipi Band, Zawee Band\)\.\n\nReview: https:\/\/backend\.example\/inbox\/week\?week=2026-12-21$/);
		assert.deepEqual(r.wa.sent[1].buttons, [
			{ id: `apply:${b.id}`, title: 'Apply plain confirms' },
			{ id: `go:${b.id}`, title: 'Go through them' }
		]);
		// Both replies stored in my thread as the system's.
		const out = await tx.inboxMessage.findMany({ where: { contactPhone: ME, direction: 'OUT_SYSTEM' }, orderBy: { createdAt: 'asc' } });
		assert.deepEqual(out.map((m) => m.text), [READING, `${r.wa.sent[1].text}\n[Apply plain confirms] [Go through them]`]);
		// The footer counts it with the others, and gives it its own line.
		assert.ok((await weekTally(WEEK, tx)).runs >= 2);
		const line = (await footerReads(WEEK, tx)).find((v) => v.kind === 'whatsapp');
		assert.match(morningLine(line!).line, /^WhatsApp review · \w{3} \d\d:\d\d · 2 senders · \$\d+\.\d\d$/);
	}));

test('2 "Review " (case, spaces) is a review; "review please" is an ordinary message — stored, no read, nothing sent', () =>
	rolledBack(async (tx, seeded) => {
		await readThenWrite(tx, [PHONE.vipi]);
		const r = rig(seeded);
		await r.deliver(text('review please'));
		const plain = await tx.inboxMessage.findFirstOrThrow({ where: { contactPhone: ME, text: 'review please' } });
		assert.deepEqual([plain.command, plain.reviewedAt, r.started.length, r.wa.sent.length, (await batches(tx)).length], [null, null, 0, 0, 0]);
		await r.deliver(text('  Review '));
		assert.equal(r.started.length, 1);
		assert.equal((await batches(tx)).length, 1);
		// "review please" was an ordinary message from a collector: it's read like any (here, for flyers).
		assert.deepEqual(r.api.calls.sort(), ['Vipi Band', 'YSM (seed)']);
	}));

test('3 "review" from any other number — a sender, or the PartyWeya number’s own echo — sends nothing and reads nothing', () =>
	rolledBack(async (tx, seeded) => {
		await readThenWrite(tx, []);
		const r = rig(seeded);
		await r.deliver(text('review', PHONE.vipi));
		const echoId = `wa-echo-${Math.random().toString(36).slice(2)}`;
		await r.deliver({
			data: { id: echoId, event_type: 'message.echo', occurred_at: NOW.toISOString(), payload: { id: `msg-${echoId}`, origin: 'whatsapp_business_app', from: { phone_number: US }, to: ME, body: { foreign_id: `wamid.${echoId}`, type: 'text', text: { body: 'review' } } } }
		});
		assert.deepEqual([r.started.length, r.wa.sent.length, r.api.calls.length, (await batches(tx)).length], [0, 0, 0, 0]);
		assert.equal(await tx.inboxMessage.count({ where: { command: { not: null } } }), 0);
	}));

test('4 the same "review" delivered twice (and started twice): one read, one set of replies', () =>
	rolledBack(async (tx, seeded) => {
		await readThenWrite(tx, [PHONE.vipi]);
		const r = rig(seeded);
		const e = text('review');
		await r.deliver(e);
		await r.deliver(e); // Telnyx's retry: the same event
		const copy = structuredClone(e);
		copy.data.id = `${e.data.id}-waba`; // the same message under another event id
		await r.deliver(copy);
		assert.equal(r.started.length, 1);
		// Even started again by hand for the same message, the slot stops it.
		const cmd = await tx.inboxMessage.findFirstOrThrow({ where: { command: 'review' } });
		assert.deepEqual(await runReview(r.d, cmd.id), { status: 'duplicate' });
		assert.deepEqual([r.api.calls.length, r.wa.sent.length, (await batches(tx)).length], [1, 2, 1]);
	}));

test('5 nothing new: no Claude call, no "Reading replies…" — the "nothing new" reply, with what’s still waiting and the button', () =>
	rolledBack(async (tx, seeded) => {
		await readThenWrite(tx, [PHONE.vipi]);
		const r = rig(seeded);
		await r.deliver(text('review'));
		assert.equal(r.api.calls.length, 1);
		r.wa.sent.length = 0;
		await r.deliver(text('review'));
		assert.equal(r.api.calls.length, 1, 'no second call');
		assert.equal(r.wa.sent.length, 1, 'only the answer');
		assert.equal(r.wa.sent[0].text, `Nothing new since the last read.\n3 plain confirms still waiting.\n1 needs you (Vipi Band).\n\nReview: ${LINK}`);
		const [, second] = await batches(tx);
		assert.deepEqual([second.due, second.read, r.wa.sent[0].buttons?.[0].id], [0, 0, `apply:${second.id}`]);
	}));

test('6 [Apply plain confirms]: exactly the pre-ticked plain confirms, through settle.ts, marked WhatsApp; the reply counts them', () =>
	rolledBack(async (tx, seeded) => {
		await readThenWrite(tx, [PHONE.vipi, PHONE.zawee]);
		const r = rig(seeded);
		await r.deliver(text('review'));
		const button = r.wa.sent[1].buttons![0].id;
		const zaweeBefore = await openOf(tx, PHONE.zawee);
		await r.deliver(tap(button));
		assert.equal((await tx.inboxMessage.findFirstOrThrow({ where: { command: 'apply' } })).text, 'Apply plain confirms');
		assert.equal(r.wa.sent.at(-1)!.text, `Applied 3 · 0 failed.\nOpen review for the 2 that need you: ${LINK}`);
		const set = await viaWhatsApp(tx);
		assert.deepEqual(set.map((x) => [x.senderPhone, x.action, x.date.toISOString().slice(0, 10)]), [
			[PHONE.vipi, 'CONFIRM', '2026-12-24'],
			[PHONE.vipi, 'CONFIRM', '2026-12-25'],
			[PHONE.vipi, 'CONFIRM', '2026-12-26']
		]);
		assert.ok(set.every((x) => x.suggestionId), 'each with the suggestion it came from');
		assert.deepEqual((await tx.inboxSuggestion.findMany({ where: { id: { in: set.map((x) => x.suggestionId!) } } })).map((x) => x.status), ['ACCEPTED', 'ACCEPTED', 'ACCEPTED']);
		// Sunday's new time and all of Zawee's stay for the page.
		assert.deepEqual((await openOf(tx, PHONE.vipi)).map((x) => x.date?.toISOString().slice(0, 10)), ['2026-12-27']);
		assert.deepEqual(await openOf(tx, PHONE.zawee), zaweeBefore);
		// The page: Vipi's block reads as applied, via WhatsApp.
		const block = (await loadReview(WEEK, { phone: PHONE.vipi })).blocks[0];
		assert.equal(block.whatsapp?.n, 3);
		assert.ok((await tx.inboxReadBatch.findFirstOrThrow({ where: { id: button.slice('apply:'.length) } })).appliedAt);
	}));

test('7 a tap on a summary older than the latest read is out of date; a second tap applies nothing and says so', () =>
	rolledBack(async (tx, seeded) => {
		await readThenWrite(tx, [PHONE.vipi]);
		const r = rig(seeded);
		await r.deliver(text('review'));
		const older = r.wa.sent.at(-1)!.buttons![0].id;
		// Vipi writes again; another review reads him: the first summary's numbers no longer hold.
		await write(tx, [PHONE.vipi], new Date('2026-12-23T09:40:00+03:00'));
		await r.deliver(text('review'));
		const newer = r.wa.sent.at(-1)!.buttons![0].id;
		assert.notEqual(older, newer);
		await r.deliver(tap(older));
		assert.equal(r.wa.sent.at(-1)!.text, OUT_OF_DATE);
		assert.equal((await viaWhatsApp(tx)).length, 0, 'nothing written from the old summary');
		await r.deliver(tap(newer));
		assert.match(r.wa.sent.at(-1)!.text, /^Applied 3 · 0 failed\./);
		await r.deliver(tap(newer));
		assert.equal(r.wa.sent.at(-1)!.text, ALREADY_APPLIED);
		assert.equal((await viaWhatsApp(tx)).length, 3, 'nothing more written on the second tap');
		await r.deliver(tap('apply:no-such-batch'));
		assert.equal(r.wa.sent.at(-1)!.text, OUT_OF_DATE);
	}));

test('8 a night failing during the apply is named in the reply; the others are applied', () =>
	rolledBack(async (tx, seeded) => {
		await readThenWrite(tx, [PHONE.vipi]);
		// The write itself, failing for Thursday's night only — as a refused or failed transaction comes back from applyBlock.
		// (A real database error can't be staged here: it would abort the test's own rolled-back transaction.)
		const apply: ReviewDeps['apply'] = async (week, phone, choices, now, opts) => {
			const thursday = choices.find((c) => c.key.includes('2026-12-24'))!;
			const r = await applyBlock(week, phone, choices.filter((c) => c !== thursday), now, opts);
			return { written: r.written, errors: { ...r.errors, [thursday.key]: 'The save failed — nothing was written for this night.' } };
		};
		const r = rig(seeded, { apply });
		await r.deliver(text('review'));
		await r.deliver(tap(r.wa.sent.at(-1)!.buttons![0].id));
		assert.match(r.wa.sent.at(-1)!.text, /^Applied 2 · 1 failed\.\nNot written: .+, Thu 24 Dec — The save failed — nothing was written for this night\.\nOpen review for the 1 that needs you: /);
		assert.deepEqual((await viaWhatsApp(tx)).map((x) => x.date.toISOString().slice(0, 10)), ['2026-12-25', '2026-12-26']);
	}));

test('9 the read fails: the failure reply with the link, and no button', () =>
	rolledBack(async (tx, seeded) => {
		await readThenWrite(tx, [PHONE.vipi, PHONE.zawee]);
		const r = rig(seeded, { failApi: true });
		await r.deliver(text('review'));
		assert.equal(r.wa.sent.at(-1)!.text, `The read failed — couldn’t read Vipi Band, Zawee Band. Open the review to retry.\n\nReview: ${LINK}`);
		assert.equal(r.wa.sent.at(-1)!.buttons, undefined);
		// No reader at all (no API key here): said the same way.
		const off = rig(seeded, {
			reader: () => {
				throw new Error('Reading replies is off here: ANTHROPIC_API_KEY isn’t set.');
			}
		});
		await off.deliver(text('review'));
		assert.match(off.wa.sent.at(-1)!.text, /^The read failed — Reading replies is off here: ANTHROPIC_API_KEY isn’t set\. Open the review to retry\.\n\nReview: /);
	}));

test('10 a forwarded flyer from my number is stored as today: no command, unreviewed, and read for “Lead from this flyer”', () =>
	rolledBack(async (tx, seeded) => {
		await readThenWrite(tx, []);
		const r = rig(seeded);
		await r.deliver(inbound(ME, { type: 'image', image: { url: 'https://x.example/f.jpg', mime_type: 'image/jpeg', caption: 'review this one' } }));
		const m = await tx.inboxMessage.findFirstOrThrow({ where: { contactPhone: ME, kind: 'IMAGE', caption: 'review this one' } });
		assert.deepEqual([m.direction, m.command, m.reviewedAt, r.started.length, r.wa.sent.length], ['IN', null, null, 0, 0]);
		assert.ok((await toRead(WEEK, tx)).some((x) => x.phone === ME), 'my number is due: its flyers are read for leads, as before');
	}));

test('11 on a Sunday from 12:00 "review" reads the coming week, and its link is that week; before 12:00, the week ending that day', () =>
	rolledBack(async (tx, seeded) => {
		const morning = rig(seeded, { now: new Date('2026-12-20T11:59:00+03:00') });
		await morning.deliver(text('review'));
		const evening = rig(seeded, { now: new Date('2026-12-20T12:00:00+03:00') });
		await evening.deliver(text('review'));
		const [a, b] = await batches(tx);
		assert.deepEqual([a.week.toISOString().slice(0, 10), b.week.toISOString().slice(0, 10)], ['2026-12-14', WEEK]);
		assert.match(morning.wa.sent.at(-1)!.text, /\?week=2026-12-14$/);
		assert.match(evening.wa.sent.at(-1)!.text, /\?week=2026-12-21$/);
	}));

test('12 the three states, and the page’s "Needs you" count is the summary’s "N need you" — one rule over the same senders', () =>
	rolledBack(async (tx, seeded) => {
		await readThenWrite(tx, [PHONE.vipi, PHONE.zawee]);
		const r = rig(seeded);
		await r.deliver(text('review'));
		// Vipi: three plain confirms and Sunday's new time — needs me. Set the time aside: only plain confirms — Ready.
		const time = (await openOf(tx, PHONE.vipi)).find((x) => (x.payload as { startTime?: string }).startTime);
		await tx.inboxSuggestion.update({ where: { id: time!.id }, data: { status: 'DISMISSED' } });
		// As /inbox/week loads it, and as WeekPanel decides it.
		const [review, read, collectors] = await Promise.all([loadReview(WEEK, {}, tx), weekSuggestions(WEEK, tx), weekCollectors(WEEK, tx)]);
		const own = new Set(review.blocks.map((b) => b.sender.phone));
		const page = [
			...review.blocks.map((b) => ({ name: b.sender.name, state: attentionOf({ rows: b.rows, suggestions: read.suggestions[b.sender.phone] ?? [], run: read.runs[b.sender.phone], appliedAt: b.appliedAt, unattached: unattached(b.sender) }).state })),
			...collectors.filter((c) => !own.has(c.phone)).map((c) => ({ name: c.name, state: attentionOf({ rows: [], suggestions: read.suggestions[c.phone] ?? [], run: read.runs[c.phone], appliedAt: null }).state }))
		].sort(byAttention);
		const state = (name: string) => page.find((x) => x.name === name)?.state;
		assert.deepEqual([state('Vipi Band'), state('Zawee Band')], ['ready', 'needs']);
		assert.ok(page.some((x) => x.state === 'done'), 'and the rest have nothing to do');
		const n = counts(page.map((x) => x.state));
		const w = await waiting(WEEK, tx);
		assert.equal(n.needs, w.needYou.length, 'the page and the summary count the same senders');
		assert.deepEqual(page.filter((x) => x.state === 'needs').map((x) => x.name).sort(), [...w.needYou].sort());
		assert.equal(w.plain, 3);
		// Needs you, then Ready, then Done; by name within each.
		const groups = page.map((x) => x.state);
		assert.deepEqual(groups, [...groups].sort((a, b) => ATTENTION_ORDER[a] - ATTENTION_ORDER[b]));
		for (const g of ['needs', 'ready', 'done'] as const) {
			const names = page.filter((x) => x.state === g).map((x) => x.name);
			assert.deepEqual(names, [...names].sort((a, b) => a.localeCompare(b, 'en', { sensitivity: 'base' })));
		}
		// The summary's link opens on what needs me.
		assert.match(reviewLink('https://backend.partyweya.com', WEEK), /\?week=2026-12-21&show=needs$/);
	}));
