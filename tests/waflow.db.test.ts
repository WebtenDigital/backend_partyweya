// npm run test:db — the WhatsApp review, step 2 ([Go through them]) and the
// "same" rule, against the local test database inside a transaction that's
// rolled back, with Telnyx and the Anthropic API both faked: nothing is sent
// and no API call is made. The week is the week of 28 Dec as tonight's list
// describes it (scripts/inbox-cases-28dec.ts) — never production's data.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, sign } from 'node:crypto';
import type Anthropic from '@anthropic-ai/sdk';
import { createPrisma, type Tx } from '../src/lib/server/db.ts';
import { weekSuggestions, type MessagesApi, type ReadDeps } from '../src/lib/server/suggest/run.ts';
import type { RawOutput, RawSuggestion } from '../src/lib/server/suggest/schema.ts';
import { handleTelnyx, type CommandIn } from '../src/lib/server/telnyx-webhook.ts';
import { dbStore } from '../src/lib/server/inbox.ts';
import { reply, runApply, runReview, waiting, WindowClosed, type ReviewDeps } from '../src/lib/server/wa-review.ts';
import { flowPlan, runAnswer, runGo } from '../src/lib/server/wa-flow.ts';
import { flowOrder, FLOW_RUNNING, STEP_ANSWERED, STEP_OUT_OF_DATE } from '../src/lib/inbox/wa-flow.ts';
import { weekNights } from '../src/lib/server/weekreview.ts';
import { SAME_MODEL } from '../src/lib/inbox/same.ts';
import type { Outbound } from '../src/lib/server/whatsapp.ts';
import type { FileStore } from '../src/lib/server/storage.ts';
import { clearCases, resetBilledDates } from '../scripts/inbox-cases.ts';
import { clearCases28, seedCases28, stageWeek28, PHONE28, WEEK28, type Seeded28 } from '../scripts/inbox-cases-28dec.ts';
import { use, reset, disconnect, prisma as appPrisma } from './support/prisma.ts';
import { guard } from './support/guard.ts';

const db = createPrisma(process.env.DIRECT_URL ?? process.env.DATABASE_URL!);
after(async () => {
	await db.$disconnect();
	await disconnect();
});

class Rollback extends Error {}
async function rolledBack(fn: (tx: Tx, seeded: Seeded28) => Promise<void>) {
	await db
		.$transaction(
			async (tx) => {
				await guard(tx);
				use(tx);
				try {
					await clearCases(tx);
					await resetBilledDates(tx);
					await clearCases28(tx);
					await stageWeek28(tx);
					await fn(tx, await seedCases28(tx));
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

const ME = '+999200000009'; //               the review number (a collector of mine, as on production)
const US = '+256704398395';
const NOW = new Date('2026-12-29T10:00:00+03:00'); // Tue 29 Dec: inside the week, after every message
const LINK = `https://backend.example/inbox/week?week=${WEEK28}`;
const unix = (d: Date) => String(Math.floor(+d / 1000));
const day = (d: Date | null) => d?.toISOString().slice(0, 10) ?? null;

// ─── The fake model: what tonight's read said, sender by sender ──────────

const textOf = (p: Anthropic.Beta.MessageCreateParamsNonStreaming) => ((p.messages[0].content as Anthropic.Beta.BetaContentBlockParam[])[0] as { text: string }).text;
const nameIn = (t: string) => t.match(/· name: (.+?) · person/)![1];
function night(t: string, date: string, venue: string) {
	const m = [...t.matchAll(/^(N\d+) · \w{3} (\S+) · "[^"]*" at ([^(·]+)/gm)].find((x) => x[2] === date && x[3].trim().toLowerCase().startsWith(venue.toLowerCase()));
	if (!m) throw new Error(`no night ${date} ${venue}`);
	return m[1];
}
const msg = (t: string, snippet: string) => [...t.slice(0, t.indexOf(snippet)).matchAll(/^(M\d+) · /gm)].at(-1)![1];
const flyers = (t: string) => [...t.matchAll(/^(M\d+) · .* · sender: image/gm)].map((x) => x[1]);
const none = { startTime: null, endTime: null, price: null, lineup: [], offer: null, night: null, flyer: null };
const s = (o: Partial<RawSuggestion> & Pick<RawSuggestion, 'action'>): RawSuggestion => ({ target: null, confidence: 'LIKELY', reason: 'test', evidence: [], ...o, payload: { ...none, ...(o.payload ?? {}) } });
const add = (date: string, venueName: string, venueMatch: string | null, o: { place?: string; location?: string; start?: string; category?: 'LIVE_BAND' } = {}) => ({
	...none,
	startTime: o.start ?? null,
	night: { venueName, venueMatch, venuePlace: o.place ?? null, venueLocation: o.location ?? null, date, repeat: 'once' as const, name: null, acts: [], category: o.category ?? 'LIVE_BAND' }
});
const lead = (t: string, ref: string, date: string, venueName: string) =>
	s({ action: 'FLYER_LEAD', confidence: 'LIKELY', evidence: [ref], payload: { ...none, flyer: ref, night: { venueName, venueMatch: null, venuePlace: null, date, repeat: 'once', name: null, acts: [], category: 'LIVE_BAND' } } });

/** Where the Gang Band said Palms Arena is — word for word, as the model is told to copy it. */
let GANG_LOCATION = 'Namugongo - off Serwanga Musoke Rd';

function answer(t: string): RawOutput {
	switch (nameIn(t)) {
		case 'Vanessa and the Band': {
			const same = msg(t, 'Same apart from 30th Dec');
			const off = msg(t, 'We’re off on the 30th');
			return {
				suggestions: [
					s({ action: 'OFF', confidence: 'EXACT', target: night(t, '2026-12-30', 'Pearl Liquors'), evidence: [off] }),
					s({ action: 'CONFIRM', target: night(t, '2026-12-31', 'Belle Ville'), evidence: [same] }),
					s({ action: 'CONFIRM', target: night(t, '2027-01-01', 'Kings Park'), evidence: [same] }),
					s({ action: 'CONFIRM', target: night(t, '2027-01-02', 'Cafesserie'), evidence: [same] })
				],
				forYsm: ['No prices given for 31 Dec, 1 Jan or 2 Jan.']
			};
		}
		case 'Lysha N Band': {
			const m = msg(t, '31st Mediterraneo');
			return {
				suggestions: [s({ action: 'CONFIRM', target: night(t, '2026-12-31', 'Mediterraneo'), evidence: [m] }), s({ action: 'CONFIRM', target: night(t, '2027-01-01', 'Protea Skyz'), evidence: [m] })],
				forYsm: ['“Tonight ONOMO from 8pm” was Sun 27 Dec — before this week.']
			};
		}
		case 'D Maestroz Band':
			return {
				suggestions: [s({ action: 'ADD', evidence: [msg(t, 'Sunday 3rd we are at Happy Boys')], payload: add('2027-01-03', 'Happy Boys Nakulabye', 'Happy Boys - Nakulabye') })],
				forYsm: ['Two NYE flyers for Protea Skyz with different prices (50K and 80K) — which is it?']
			};
		case 'The Gang Band': {
			const m = msg(t, 'Thursday 31st Palms Arena');
			return {
				suggestions: [
					s({ action: 'ADD', evidence: [m], payload: add('2026-12-31', 'Palms Arena', null, { place: 'Namugongo', location: GANG_LOCATION, start: '21:00' }) }),
					s({ action: 'OFF', confidence: 'UNSURE', target: night(t, '2026-12-31', 'Naguru Gardens'), evidence: [m] })
				],
				forYsm: ['The Gang Band says Palms Arena Thu 31 Dec; register has Naguru Gardens.']
			};
		}
		case 'Yeffe Band':
			return {
				suggestions: [s({ action: 'ADD', evidence: [msg(t, 'Thursday 31st Kebab House')], payload: add('2026-12-31', 'Kebab House', 'Kebab House', { start: '18:00' }) })],
				forYsm: ['Yeffe says Kebab House Thu 31 Dec; register has Arrow’s Bar that night, billing Abeeka Band.']
			};
		case 'Zawee Band':
			return { suggestions: [], forYsm: ['Said “Let me share” and sent nothing yet.'] };
		case 'ROMANNI': {
			const f = flyers(t);
			return {
				suggestions: [lead(t, f[0], '2026-12-31', 'Big Mike'), lead(t, f[1], '2026-12-31', 'Bubbles O’Leary'), lead(t, f[2], '2027-01-01', 'Cayenne'), lead(t, f[3], '2027-01-02', 'Fuego')],
				forYsm: ['Says Thee Unnamed Band no longer plays at Infinity Hotel.']
			};
		}
		case 'Flyers': {
			const f = flyers(t);
			return { suggestions: [lead(t, f[0], '2026-12-31', 'Guvnor'), lead(t, f[1], '2027-01-01', 'Club Venom'), lead(t, f[2], '2027-01-02', 'Silk Lounge')], forYsm: [] };
		}
	}
	return { suggestions: [], forYsm: [] };
}
const replyOf = (input: RawOutput) =>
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
function fakeApi() {
	const calls: string[] = [];
	const api: MessagesApi = { beta: { messages: { create: async (p) => (calls.push(nameIn(textOf(p))), replyOf(answer(textOf(p)))) } } };
	return { api, calls };
}
const fakeFiles = (seeded: Seeded28): FileStore => ({
	put: async () => {},
	remove: async () => {},
	sign: async () => '',
	get: async (path) => {
		const f = seeded.flyers.find((x) => x.storagePath === path);
		return f ? { body: new Response(f.bytes).body!, length: f.bytes.length } : null;
	}
});
function fakeWhatsApp(failFrom = Infinity) {
	const sent: ({ to: string } & Outbound)[] = [];
	let n = 0;
	return {
		sent,
		send: {
			send: async (to: string, m: Outbound) => {
				if (++n >= failFrom) throw new Error('Telnyx refused the message (500)');
				sent.push({ to, ...m });
				return { id: `wa-test-${n}-${Math.random().toString(36).slice(2)}` };
			}
		}
	};
}

function rig(seeded: Seeded28, o: { failFrom?: number; now?: Date } = {}) {
	const api = fakeApi();
	const wa = fakeWhatsApp(o.failFrom);
	let now = o.now ?? NOW;
	const d: ReviewDeps = {
		send: wa.send,
		reader: () => ({ db: appPrisma as never, files: fakeFiles(seeded), client: api.api, model: 'claude-sonnet-5-5' }) as ReadDeps,
		reviewPhone: ME,
		link: (w) => `https://backend.example/inbox/week?week=${w}`,
		db: appPrisma as never,
		now: () => now,
		read: { sleep: async () => {} }
	};
	const { publicKey, privateKey } = generateKeyPairSync('ed25519');
	const key = (publicKey.export({ format: 'der', type: 'spki' }) as Buffer).toString('base64');
	const started: CommandIn[] = [];
	async function deliver(json: unknown) {
		const raw = JSON.stringify(json);
		const t = new Date();
		const ts = unix(t);
		const pending: Promise<unknown>[] = [];
		const r = await handleTelnyx({
			rawBody: raw,
			signature: sign(null, Buffer.from(`${ts}|${raw}`), privateKey).toString('base64'),
			timestamp: ts,
			publicKey: key,
			store: dbStore(appPrisma as never),
			now: t,
			reviewPhone: ME,
			onCommand: (c) => {
				started.push(c);
				const run = { review: () => runReview(d, c.messageId), apply: () => runApply(d, c.buttonId), go: () => runGo(d, c.buttonId), answer: () => runAnswer(d, c.buttonId) }[c.command];
				pending.push(run());
			}
		});
		assert.equal(r.status, 200);
		await Promise.all(pending);
	}
	return { d, api, wa, started, deliver, setNow: (t: Date) => (now = t) };
}

let seq = 0;
const inbound = (from: string, body: object, at = new Date(+NOW - 5 * 60_000)) => {
	const id = `wa-evt-${++seq}-${Math.random().toString(36).slice(2)}`;
	return { data: { id, event_type: 'message.received', occurred_at: at.toISOString(), payload: { id: `msg-${id}`, from: { phone_number: from }, to: US, body: { foreign_id: `wamid.${id}`, timestamp: unix(at), ...body } } } };
};
const text = (t: string, from = ME, at?: Date) => inbound(from, { type: 'text', text: { body: t } }, at);
const tap = (id: string, title = 'tap', from = ME) => inbound(from, { type: 'interactive', interactive: { type: 'button_reply', button_reply: { id, title } } });
const pick = (id: string, title = 'row', from = ME) => inbound(from, { type: 'interactive', interactive: { type: 'list_reply', list_reply: { id, title } } });

const choices = (m: Outbound) => [...(m.buttons ?? []), ...(m.list?.rows ?? [])];
const button = (m: Outbound, title: string | RegExp) => {
	const b = choices(m).find((x) => (typeof title === 'string' ? x.title === title : title.test(x.title)));
	if (!b) throw new Error(`no ${title} in: ${m.text}\n${choices(m).map((x) => x.title).join(' | ')}`);
	return b.id;
};
const viaWhatsApp = (tx: Tx) => tx.inboxSettlement.findMany({ where: { via: 'WHATSAPP' }, orderBy: [{ appliedAt: 'asc' }, { date: 'asc' }] });
const open = (tx: Tx, phone: string) => tx.inboxSuggestion.findMany({ where: { contactPhone: phone, status: 'OPEN' } });

/** The read and the summary: "review" at NOW. */
async function reviewed(r: ReturnType<typeof rig>) {
	await r.deliver(text('review'));
	return r.wa.sent.at(-1)!;
}

// ─── The "same" rule ────────────────────────────────────────────────────

test('"same": Revamp’s “Same 👍” after the week’s message is an EXACT plain confirm of all 5 nights — no call; “Same apart from 30th Dec” is the model’s, LIKELY', () =>
	rolledBack(async (tx, seeded) => {
		const r = rig(seeded);
		const summary = await reviewed(r);
		assert.ok(!r.api.calls.includes('Revamp Band'), 'no call for a plain “same”');
		assert.ok(r.api.calls.includes('Vanessa and the Band'), 'anything more than “same” is read');
		const run = await tx.inboxSuggestionRun.findFirstOrThrow({ where: { contactPhone: PHONE28.revamp } });
		assert.deepEqual([run.model, run.costUsd, run.inputTokens], [SAME_MODEL, 0, 0]);
		const revamp = await open(tx, PHONE28.revamp);
		const rows = (await weekNights(WEEK28, tx)).filter((n) => n.lineup.includes('Revamp Band'));
		assert.equal(rows.length, 5, 'the register bills Revamp five nights that week');
		assert.equal(revamp.length, 5);
		assert.ok(revamp.every((x) => x.action === 'CONFIRM' && x.confidence === 'EXACT' && JSON.stringify(x.payload) === '{}'));
		assert.deepEqual(revamp.map((x) => day(x.date)).sort(), rows.map((n) => n.date).sort(), 'every night billing them — leads included');
		// Pre-ticked: all five are in [Apply plain confirms]; Vanessa's three are not.
		const w = await waiting(WEEK28, tx);
		assert.equal(w.rows.filter((x) => x.phone === PHONE28.revamp).length, 5);
		assert.equal(w.rows.filter((x) => x.phone === PHONE28.vanessa).length, 0);
		assert.deepEqual((await open(tx, PHONE28.vanessa)).filter((x) => x.action === 'CONFIRM').map((x) => x.confidence), ['LIKELY', 'LIKELY', 'LIKELY']);
		assert.match(summary.text, /^Read 9 senders · \$\d+\.\d\d\.\n5 plain confirms ready\.\n8 need you \(D Maestroz Band, Flyers, Lysha N Band, ROMANNI, The Gang Band, Vanessa and the Band, Yeffe Band, Zawee Band\)\./);
	}));

test('"same" only when that’s all: a “same” sent before the week’s message, or with a voice note, goes to the model', () =>
	rolledBack(async (tx, seeded) => {
		// Revamp's "Same" moved before the broadcast: same as what? Read by the model.
		await tx.inboxMessage.updateMany({ where: { contactPhone: PHONE28.revamp, direction: 'IN' }, data: { sentAt: new Date('2026-12-27T08:00:00+03:00') } });
		const r = rig(seeded);
		await reviewed(r);
		assert.ok(r.api.calls.includes('Revamp Band'));
		assert.equal((await open(tx, PHONE28.revamp)).length, 0, 'the fake model said nothing for them');
	}));

// ─── The 22, through the flow ───────────────────────────────────────────

test('the 22: who comes first, each sender’s lines and [Accept all (n)], and the notes for the closing “Also”', () =>
	rolledBack(async (tx, seeded) => {
		const r = rig(seeded);
		await reviewed(r);
		const all = await tx.inboxSuggestion.findMany({ where: { week: new Date(`${WEEK28}T00:00:00Z`), status: 'OPEN' } });
		assert.equal(all.length, 22, 'the list’s 22 open suggestions');
		const { tap: senders, also } = flowOrder(await flowPlan(WEEK28, tx));
		const shape = senders.map((x) => [x.name, x.items.length, x.items.filter((i) => i.inAll).length]);
		assert.deepEqual(shape, [
			['The Gang Band', 1, 0], //            a clash (its UNSURE off folded in) — clashes first
			['Yeffe Band', 1, 0],
			['Revamp Band', 5, 5], //               not yet applied as plain confirms
			['Vanessa and the Band', 4, 3], //      3 confirms in Accept all; the off asked on its own
			['Lysha N Band', 2, 2],
			['D Maestroz Band', 1, 1]
		]);
		assert.deepEqual(also.map((x) => x.name), ['Flyers', 'ROMANNI', 'Zawee Band']);
		const gang = senders[0].items[0];
		assert.equal(gang.line, 'The Gang Band says Thu 31 Dec Palms Arena 21:00; register has Naguru Gardens');
		assert.equal(senders[1].items[0].line, 'Yeffe Band says Thu 31 Dec Kebab House 18:00; register has Arrow\'s Bar & Restaurant (billing Abeeka Band)');
		const vanessa = senders[3].items.map((i) => i.line);
		assert.match(vanessa[0], /^Confirm Thu 31 Dec Belle Ville Bar & Restaurant/);
		assert.equal(vanessa[3], 'Off Wed 30 Dec Pearl Liquors Hub & Lounge');
		assert.equal(senders[5].items[0].line, 'Add Sun 3 Jan Happy Boys - Nakulabye (lead)');
		assert.ok(also.find((x) => x.name === 'ROMANNI')!.notes.some((n) => /no longer plays at Infinity Hotel/.test(n)));
		assert.ok(also.find((x) => x.name === 'ROMANNI')!.notes.includes('4 flyers for Lead from this flyer / Skip, on the page: Thu 31 Dec Big Mike; Thu 31 Dec Bubbles O’Leary; Fri 1 Jan Cayenne; Sat 2 Jan Fuego.'));
	}));

/** Answer every question the way tonight would: Accept all; Gang Band on the band's word; Yeffe to Wednesday's call. */
function policy(m: Outbound): string {
	const t = m.text.split('\n\n').find((p) => !p.startsWith('✓'))!; // the question: after any acks, before any notes
	if (/Accept all/.test(choices(m).map((c) => c.title).join())) return button(m, /^Accept all/);
	if (choices(m).some((c) => c.title === 'One by one')) return button(m, 'One by one');
	if (/^The Gang Band says/.test(t)) return button(m, 'Band’s word');
	if (/^Yeffe Band says/.test(t)) return button(m, 'Wednesday call');
	if (/^Is Palms Arena/.test(t)) return button(m, 'New venue');
	if (/has no register yet/.test(t)) return button(m, 'Social');
	if (/already has/.test(t)) return button(m, 'Separate night');
	if (/^Mark /.test(t)) return button(m, 'Yes');
	return button(m, /^(Confirm|Add as lead)$/);
}

test('the 22 on fixtures: [Apply plain confirms], then [Go through them] answered as tonight would — every write a tap’s, via WhatsApp', () =>
	rolledBack(async (tx, seeded) => {
		const r = rig(seeded);
		const summary = await reviewed(r);
		assert.deepEqual(choices(summary).map((c) => c.title), ['Apply plain confirms', 'Go through them']);
		await r.deliver(tap(button(summary, 'Apply plain confirms')));
		assert.match(r.wa.sent.at(-1)!.text, /^Applied 5 · 0 failed\./);
		const before = r.wa.sent.length;
		await r.deliver(tap(button(summary, 'Go through them')));
		const flow: string[] = [];
		for (let guard = 0; guard < 40; guard++) {
			const m = r.wa.sent.at(-1)!;
			flow.push(m.text);
			if (!choices(m).length) break;
			for (const c of choices(m)) assert.ok(c.title.length <= 20, `title ${c.title} ≤ 20`);
			if (m.list) assert.ok(choices(m).length > 3, 'a list only for more than three choices');
			await r.deliver(m.list ? pick(policy(m)) : tap(policy(m)));
		}
		assert.equal(flow.length, 10, 'one-item senders: their item straight away, no sender message');
		assert.match(flow[0], /^The Gang Band says Thu 31 Dec Palms Arena 21:00; register has Naguru Gardens\.\n\nThe Gang Band says Palms Arena/);
		const last = flow.at(-1)!;
		assert.match(last, /Done · applied 9 · left 0 · Wednesday call 1\n\nAlso:\n• Flyers: .+\n• ROMANNI: .+\n• Zawee Band: Said “Let me share” and sent nothing yet\.\n\nReview: /);
		assert.equal(r.wa.sent.length - before, flow.length);
		// What was written: Vanessa's 3 + her off; Lysha's 2; D Maestroz's lead; the Gang Band's lead and Naguru off; Revamp's 5 from the Apply.
		const set = await viaWhatsApp(tx);
		const by = (phone: string) => set.filter((x) => x.senderPhone === phone).map((x) => `${x.action} ${day(x.date)}`);
		assert.deepEqual(by(PHONE28.revamp).length, 5);
		assert.deepEqual(by(PHONE28.vanessa).sort(), ['CONFIRM 2026-12-31', 'CONFIRM 2027-01-01', 'CONFIRM 2027-01-02', 'OFF 2026-12-30']);
		assert.deepEqual(by(PHONE28.lysha).sort(), ['CONFIRM 2026-12-31', 'CONFIRM 2027-01-01']);
		assert.deepEqual(by(PHONE28.maestroz), ['ADD 2027-01-03']);
		assert.deepEqual(by(PHONE28.gang).sort(), ['ADD 2026-12-31', 'OFF 2026-12-31']);
		assert.deepEqual(by(PHONE28.yeffe), ['CALL 2026-12-31']);
		// The Gang Band's new venue: as they gave it, a lead, no zone (zone from a pin only).
		const palms = await tx.venue.findFirstOrThrow({ where: { name: 'Palms Arena' } });
		// The location is the band's own words, exactly — what the pin is found from.
		assert.deepEqual([palms.zoneName, palms.lat, palms.location], [null, null, 'Namugongo - off Serwanga Musoke Rd']);
		const palmsNight = await tx.occurrence.findFirstOrThrow({ where: { venueId: palms.id } });
		assert.deepEqual([palmsNight.status === 'CONFIRMED', palmsNight.lineup, palmsNight.startTime], [false, ['The Gang Band'], '21:00']);
		// Yeffe: Arrow's Bar's night that date (Abeeka's) has the call note — and nothing else changed on it.
		const arrows = (await weekNights(WEEK28, tx)).find((n) => n.date === '2026-12-31' && n.rotation.includes('Yeffe Band'))!;
		assert.deepEqual(arrows.lineup, ['Abeeka Band']);
		assert.notEqual(arrows.state, 'off');
		const callRow = await tx.occurrence.findFirstOrThrow({ where: { residencyId: arrows.residencyId!, date: new Date('2026-12-31T00:00:00Z') } });
		assert.match(callRow.callNote ?? '', /WhatsApp review: Yeffe Band says Thu 31 Dec Kebab House 18:00; register has Arrow's Bar & Restaurant \(billing Abeeka Band\) — call/);
		assert.equal((await tx.inboxSuggestion.findFirstOrThrow({ where: { contactPhone: PHONE28.yeffe } })).dismissReason, 'Wednesday’s call');
		// Every question asked is a stored step, answered once.
		const steps = await tx.inboxReviewStep.findMany({ where: { kind: { not: 'flow' } } });
		assert.ok(steps.every((x) => x.answeredAt), 'each answered');
		console.log(`  flow: ${flow.length} messages after [Go through them]\n${flow.map((t, i) => `  ── ${i + 1}\n${t.replace(/^/gm, '     ')}`).join('\n')}`);
	}));

test('One by one, Leave, No and Skip sender write nothing; Keep register settles the clash as dismissed', () =>
	rolledBack(async (tx, seeded) => {
		const r = rig(seeded);
		const summary = await reviewed(r);
		await r.deliver(tap(button(summary, 'Go through them')));
		// The Gang Band (one item: its clash straight away): Keep register.
		assert.deepEqual(choices(r.wa.sent.at(-1)!).map((c) => c.title), ['Band’s word', 'Keep register', 'Wednesday call']);
		await r.deliver(tap(button(r.wa.sent.at(-1)!, 'Keep register')));
		assert.deepEqual((await tx.inboxSuggestion.findMany({ where: { contactPhone: PHONE28.gang } })).map((x) => [x.status, x.dismissReason]), [
			['DISMISSED', 'Keep register (WhatsApp review)'],
			['DISMISSED', 'Keep register (WhatsApp review)']
		]);
		// Yeffe (one item): Keep register too. Revamp (five): Skip sender.
		assert.match(r.wa.sent.at(-1)!.text, /^✓ Kept the register: Thu 31 Dec Naguru Gardens\n\nYeffe Band says Thu 31 Dec Kebab House 18:00/);
		await r.deliver(tap(button(r.wa.sent.at(-1)!, 'Keep register')));
		assert.match(r.wa.sent.at(-1)!.text, /\n\nRevamp Band · 5\n/);
		await r.deliver(tap(button(r.wa.sent.at(-1)!, 'Skip sender')));
		// Vanessa: One by one — Confirm, Leave, Leave, then her off: No.
		const v = r.wa.sent.at(-1)!;
		assert.deepEqual(choices(v).map((c) => c.title), ['Accept all (3)', 'One by one', 'Skip sender']);
		await r.deliver(tap(button(v, 'One by one')));
		assert.deepEqual(choices(r.wa.sent.at(-1)!).map((c) => c.title), ['Confirm', 'Leave']);
		await r.deliver(tap(button(r.wa.sent.at(-1)!, 'Confirm')));
		await r.deliver(tap(button(r.wa.sent.at(-1)!, 'Leave')));
		await r.deliver(tap(button(r.wa.sent.at(-1)!, 'Leave')));
		const off = r.wa.sent.at(-1)!;
		assert.equal(off.text, 'Mark Wed 30 Dec Pearl Liquors Hub & Lounge off for Vanessa and the Band?');
		assert.deepEqual(choices(off).map((c) => c.title), ['Yes', 'No']);
		await r.deliver(tap(button(off, 'No')));
		const set = await viaWhatsApp(tx);
		assert.deepEqual(set.map((x) => `${x.senderPhone === PHONE28.vanessa ? 'Vanessa' : x.senderPhone} ${x.action} ${day(x.date)}`), ['Vanessa CONFIRM 2026-12-31']);
		assert.equal((await open(tx, PHONE28.vanessa)).length, 3, 'what was left stays open for the page');
		assert.equal((await open(tx, PHONE28.revamp)).length, 5, 'a skipped sender: nothing written');
	}));

test('a second tap does nothing and says so; a tap from an older read is out of date; a tap from another number is no command', () =>
	rolledBack(async (tx, seeded) => {
		const r = rig(seeded);
		const summary = await reviewed(r);
		await r.deliver(tap(button(summary, 'Go through them')));
		await r.deliver(tap(button(summary, 'Go through them')));
		assert.equal(r.wa.sent.at(-1)!.text, FLOW_RUNNING);
		const gang = r.wa.sent.at(-2)!;
		await r.deliver(tap(button(gang, 'Keep register')));
		await r.deliver(tap(button(gang, 'Keep register')));
		assert.equal(r.wa.sent.at(-1)!.text, STEP_ANSWERED);
		// Someone else tapping my button: stored as their message, nothing started, nothing sent.
		const n = r.wa.sent.length;
		const clash = r.wa.sent.at(-2)!;
		await r.deliver(tap(button(clash, 'Wednesday call'), 'Wednesday call', PHONE28.gang));
		assert.equal(r.wa.sent.length, n);
		assert.equal(r.started.filter((c) => c.command === 'answer').length, 2);
		// A newer read: every step of the older summary is out of date — nothing written.
		await tx.inboxMessage.create({ data: { telnyxEventId: 'seed-s2b-new', direction: 'IN', contactPhone: PHONE28.yeffe, eventType: 'message.received', kind: 'TEXT', text: 'Also Friday Golden Hill', sentAt: new Date(+NOW - 60_000), receivedAt: NOW, raw: {} } });
		await reviewed(r);
		await r.deliver(tap(button(clash, 'Wednesday call')));
		assert.equal(r.wa.sent.at(-1)!.text, STEP_OUT_OF_DATE);
		assert.equal(STEP_OUT_OF_DATE, 'Out of date: send review again.');
		assert.equal((await viaWhatsApp(tx)).length, 0);
		assert.equal((await tx.inboxSuggestion.findMany({ where: { contactPhone: PHONE28.yeffe, status: 'OPEN' } })).length, 1, 'Yeffe’s clash untouched');
		await r.deliver(tap('rv:nope:nope:w'));
		assert.equal(r.wa.sent.at(-1)!.text, STEP_OUT_OF_DATE);
	}));

test('a failed send stops the flow, and the next message says so; nothing is sent outside the 24-hour window', () =>
	rolledBack(async (tx, seeded) => {
		// The summary is the 2nd message; the 3rd (the first sender) fails.
		const r = rig(seeded, { failFrom: 3 });
		const summary = await reviewed(r);
		await r.deliver(tap(button(summary, 'Go through them')));
		const flow = await tx.inboxReviewStep.findFirstOrThrow({ where: { kind: 'flow' } });
		assert.equal(flow.answer, 'stopped');
		// The next message, on a new rig whose sends go through: it opens with the stop.
		const again = rig(seeded);
		await again.deliver(text('review'));
		assert.match(again.wa.sent[0].text, /^The review stopped: a message didn’t send \(Telnyx refused the message \(500\)\)\. Nothing more was written\. Send review to start again\.\n\n/);
		assert.ok(!again.wa.sent.slice(1).some((m) => m.text.startsWith('The review stopped')), 'said once');
		// The window: no message from my number in the last 24 hours — nothing goes out.
		const sent = again.wa.sent.length;
		await assert.rejects(reply(appPrisma as never, again.d.send, ME, { text: 'hello' }, new Date(+NOW + 25 * 3600_000)), WindowClosed);
		assert.equal(again.wa.sent.length, sent);
	}));

test('a new venue: a close match is asked first — one match as buttons, several as a list; New venue makes it with no zone', () =>
	rolledBack(async (tx, seeded) => {
		await tx.venue.create({ data: { id: 'seed-s2b-palms-lounge', name: 'Palms Lounge', zoneName: null, areas: ['Namugongo'], location: 'Namugongo' } });
		const r = rig(seeded);
		const summary = await reviewed(r);
		await r.deliver(tap(button(summary, 'Go through them')));
		await r.deliver(tap(button(r.wa.sent.at(-1)!, 'Band’s word')));
		const q = r.wa.sent.at(-1)!;
		assert.equal(q.text, 'Is Palms Arena = Palms Lounge (Namugongo)?');
		assert.deepEqual(choices(q).map((c) => c.title), ['That one', 'New venue', 'Leave']);
		await r.deliver(tap(button(q, 'That one')));
		// Palms Lounge has no register: asked.
		assert.match(r.wa.sent.at(-1)!.text, /^Palms Lounge has no register yet/);
		await r.deliver(tap(button(r.wa.sent.at(-1)!, 'Chill')));
		const night = await tx.occurrence.findFirstOrThrow({ where: { venueId: 'seed-s2b-palms-lounge' } });
		assert.deepEqual([night.register, night.lineup, day(night.date)], ['CHILL', ['The Gang Band'], '2026-12-31']);
		// The band's word on a night of their own elsewhere: asked before it's marked off.
		assert.equal(r.wa.sent.at(-1)!.text.split('\n\n').at(-1), 'Mark Thu 31 Dec Naguru Gardens off for The Gang Band?');
	}));

test('several close matches: a list of up to ten rows, and the row picked is the venue', () =>
	rolledBack(async (tx, seeded) => {
		for (const [id, name] of [
			['seed-s2b-palms-lounge', 'Palms Lounge'],
			['seed-s2b-the-palms', 'The Palms Namugongo'],
			['seed-s2b-palms-gardens', 'Palms Gardens']
		])
			await tx.venue.create({ data: { id, name, zoneName: null, areas: ['Namugongo'], register: 'SOCIAL' } });
		const r = rig(seeded);
		const summary = await reviewed(r);
		await r.deliver(tap(button(summary, 'Go through them')));
		await r.deliver(tap(button(r.wa.sent.at(-1)!, 'Band’s word')));
		const q = r.wa.sent.at(-1)!;
		assert.ok(q.list, 'a list message');
		assert.equal(q.buttons, undefined);
		assert.ok(q.list!.rows.length > 3 && q.list!.rows.length <= 10);
		assert.deepEqual(q.list!.rows.slice(-2).map((x) => x.title), ['New venue', 'Leave']);
		const row = q.list!.rows.find((x) => /The Palms Namugongo/.test(x.title))!;
		await r.deliver(pick(row.id, row.title));
		const night = await tx.occurrence.findFirstOrThrow({ where: { venueId: 'seed-s2b-the-palms' } });
		assert.deepEqual([night.register, day(night.date)], ['SOCIAL', '2026-12-31']);
	}));

test('a new venue from WhatsApp carries the band’s location text exactly — their spelling, from their message', () =>
	rolledBack(async (tx, seeded) => {
		const said = async (location: string) => {
			GANG_LOCATION = location;
			const r = rig(seeded);
			const summary = await reviewed(r);
			await r.deliver(tap(button(summary, 'Go through them')));
			await r.deliver(tap(button(r.wa.sent.at(-1)!, 'Band’s word')));
			await r.deliver(tap(button(r.wa.sent.at(-1)!, 'Social')));
			return tx.venue.findFirstOrThrow({ where: { name: 'Palms Arena' }, orderBy: { createdAt: 'desc' } });
		};
		try {
			// The model's copy, case and spacing aside: stored as the band wrote it.
			const v = await said('namugongo  -  off serwanga musoke rd');
			assert.equal(v.location, 'Namugongo - off Serwanga Musoke Rd');
			assert.equal(v.zoneName, null);
		} finally {
			GANG_LOCATION = 'Namugongo - off Serwanga Musoke Rd';
		}
	}));

test('a reworded location is not the band’s words: left out with a note, the venue made without one', () =>
	rolledBack(async (tx, seeded) => {
		GANG_LOCATION = 'Namugongo, off Serwanga Musoke Road';
		try {
			const r = rig(seeded);
			await reviewed(r);
			const sugg = await tx.inboxSuggestion.findFirstOrThrow({ where: { contactPhone: PHONE28.gang, action: 'ADD' } });
			assert.equal((sugg.payload as { night: { location: string | null } }).night.location, null);
			const run = await tx.inboxSuggestionRun.findFirstOrThrow({ where: { contactPhone: PHONE28.gang } });
			assert.ok(run.notes.some((n) => /location “Namugongo, off Serwanga Musoke Road” left out — not in their words/.test(n)));
		} finally {
			GANG_LOCATION = 'Namugongo - off Serwanga Musoke Rd';
		}
	}));
