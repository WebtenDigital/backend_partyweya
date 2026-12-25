// npm run test:db — stage 2, "Read replies", against the dev database with the
// Anthropic API mocked. The test cases (scripts/inbox-cases.ts) are seeded
// inside a transaction that is rolled back; a fake client answers each sender
// the way the spec says Claude should, and the tests check everything around
// it: what's sent (no phone numbers, the cached prefix, flyers newest first),
// the server's checks, what's stored and pre-ticked, Apply recording the
// suggestion (ACCEPTED / EDITED), Dismiss, STALE, and one failing sender never
// stopping the rest. No real API call is made here.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import type Anthropic from '@anthropic-ai/sdk';
import { createPrisma, type Tx } from '../src/lib/server/db.ts';
import { readSender, toRead, weekSuggestions, weekTally, dismissSuggestion, type MessagesApi, type ReadDeps } from '../src/lib/server/suggest/run.ts';
import { readAll, readWeek } from '../src/lib/server/suggest/readweek.ts';
import type { RawOutput, RawSuggestion } from '../src/lib/server/suggest/schema.ts';
import { applyBlock, addNight, type AddInput } from '../src/lib/server/weekreview.ts';
import { leadFromFlyer, type FlyerInput } from '../src/lib/server/flyer.ts';
import { choiceFrom, preTicked, type SuggestPayload } from '../src/lib/inbox/suggest.ts';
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
					await clearCases(tx); // the dev seed, if it's there — it comes back with the rollback
					await resetBilledDates(tx); // the cases' dates as the seed describes them, whatever's been tried on dev — rolled back too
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

// ─── Reading the request the way Claude would ───────────────────────────

const textOf = (p: Anthropic.Beta.MessageCreateParamsNonStreaming) => {
	const c = p.messages[0].content as Anthropic.Beta.BetaContentBlockParam[];
	return (c[0] as { text: string }).text;
};
const senderName = (t: string) => t.match(/· name: (.+?) · person/)![1];
/** The night ref for a date at a venue (by the start of its name). */
function night(t: string, date: string, venue: string) {
	const m = [...t.matchAll(/^(N\d+) · \w{3} (\S+) · "[^"]*" at ([^(·]+)/gm)].find((x) => x[2] === date && x[3].trim().toLowerCase().startsWith(venue.toLowerCase()));
	if (!m) throw new Error(`no night ${date} ${venue} in:\n${t}`);
	return m[1];
}
/** The ref of the message holding `snippet`. */
function msg(t: string, snippet: string) {
	const i = t.indexOf(snippet);
	if (i < 0) throw new Error(`no message with ${snippet}`);
	return [...t.slice(0, i).matchAll(/^(M\d+) · /gm)].at(-1)![1];
}
const none = { startTime: null, endTime: null, price: null, lineup: [], offer: null, night: null, flyer: null };
const s = (o: Partial<RawSuggestion> & Pick<RawSuggestion, 'action'>): RawSuggestion => ({
	target: null,
	confidence: 'EXACT',
	reason: 'test',
	evidence: [],
	...o,
	payload: { ...none, ...(o.payload ?? {}) }
});
const newNight = (o: Partial<NonNullable<RawSuggestion['payload']['night']>>) => ({ venueName: '', venueMatch: null, date: WEEK, repeat: 'once' as const, name: null, acts: [], category: null, ...o });

/** What a careful reader returns for each case — the spec's "Expect". */
function expected(t: string): RawOutput {
	const who = senderName(t);
	switch (who) {
		case 'Vipi Band': {
			const m = msg(t, 'Wednesday – The Villa');
			return {
				suggestions: [
					s({ action: 'CONFIRM', target: night(t, '2026-12-24', 'Georgia'), evidence: [m], reason: 'Says Thursday – Georgia Hotel 9pm' }),
					s({ action: 'CONFIRM', target: night(t, '2026-12-25', 'Moritz'), evidence: [m] }),
					s({ action: 'CONFIRM', target: night(t, '2026-12-26', 'Xanda'), evidence: [m] }),
					s({ action: 'CONFIRM', target: night(t, '2026-12-27', 'Afro Club'), payload: { ...none, startTime: '20:00' }, evidence: [m], reason: 'Gives 8pm for Sunday; register has 20:30' }),
					s({ action: 'ADD', confidence: 'LIKELY', payload: { ...none, startTime: '21:30', night: newNight({ venueName: 'The Villa, Bukoto', venueMatch: 'The Villa', date: '2026-12-23', acts: ['Vipi Band'], category: 'LIVE_BAND' }) }, evidence: [m] })
				],
				forYsm: []
			};
		}
		case 'Zawee Band': {
			const m = msg(t, 'Tuesday – Fyesta Seeta');
			return {
				suggestions: [
					s({ action: 'CONFIRM', confidence: 'LIKELY', target: night(t, '2026-12-22', 'Fyesta'), evidence: [m] }),
					s({ action: 'CONFIRM', confidence: 'LIKELY', target: night(t, '2026-12-23', 'Souvenir'), evidence: [m] }),
					s({ action: 'CONFIRM', confidence: 'LIKELY', target: night(t, '2026-12-24', 'Kurax'), evidence: [m] }),
					s({ action: 'CONFIRM', confidence: 'LIKELY', target: night(t, '2026-12-27', 'Happy Boys'), evidence: [m] }),
					s({ action: 'ADD', confidence: 'UNSURE', payload: { ...none, night: newNight({ venueName: 'Great Habib Buwate', date: '2026-12-26', acts: ['Zawee Band'], category: 'LIVE_BAND' }) }, evidence: [m] }),
					s({ action: 'OFF', confidence: 'UNSURE', target: night(t, '2026-12-26', 'Swings'), evidence: [m], reason: 'Says Saturday – Great Habib; register has Swings Bar' })
				],
				forYsm: ['Fri 25 Dec: “Xmas (Pending) confirmation”', 'Wednesday call: Zawee says Great Habib Sat; register has Swings Bar']
			};
		}
		case 'Quintet Band': {
			const m = msg(t, 'Friday Xmas brunch');
			return {
				suggestions: [
					s({ action: 'ADD', confidence: 'UNSURE', payload: { ...none, startTime: '15:00', endTime: '18:00', night: newNight({ venueName: 'hotel 360 Ndejje', date: '2026-12-25', name: 'Xmas Brunch', acts: ['Quintet Band'], category: 'BRUNCH' }) }, evidence: [m] }),
					s({ action: 'ADD', confidence: 'LIKELY', payload: { ...none, startTime: '22:00', night: newNight({ venueName: 'Afro Club Kasangati', venueMatch: 'Afro Club Kasangati', date: '2026-12-25', acts: ['Quintet Band'], category: 'LIVE_BAND' }) }, evidence: [m] })
				],
				forYsm: []
			};
		}
		case 'D Maestroz Band':
			return {
				suggestions: [s({ action: 'CONFIRM', confidence: 'LIKELY', target: night(t, '2026-12-25', 'The Villa'), payload: { ...none, lineup: ['D Maestroz Band', 'Kenneth Mugabi'] }, evidence: [msg(t, 'Kenneth Mugabi')] })],
				forYsm: []
			};
		case 'Pearl Music Band':
			return { suggestions: [], forYsm: ['Tue 29 Dec (next week): Mesach Semakula guests at Nomad Kampala — set it on that week’s lineup'] };
		case 'Lysha N Band': {
			const m = msg(t, 'Sheraton kla Equator');
			return {
				suggestions: [
					// The text gives 8–11pm; the flyer for that night says "Free entry": one Confirm carrying both.
					s({ action: 'CONFIRM', target: night(t, '2026-12-22', 'Sheraton Equator'), payload: { ...none, startTime: '20:00', endTime: '23:00', price: 'Free' }, evidence: [m, msg(t, 'image (attached)')] }),
					s({ action: 'ADD', confidence: 'UNSURE', payload: { ...none, startTime: '19:00', endTime: '22:00', night: newNight({ venueName: 'Méditerranéo Kololo', date: '2026-12-31', acts: ['Lysha N Band'] }) }, evidence: [msg(t, '31st Méditerranéo')] })
				],
				forYsm: ['Boxing Day flyer: a private function — nothing to list']
			};
		}
		case 'The Gang Band':
			return { suggestions: [], forYsm: [] };
		case 'Bada Bing': {
			// A careless reader confirming and pricing from a number nobody's named on: the server keeps only the lead.
			const m = msg(t, 'Friday Christmas party');
			const anyNight = t.match(/^(N\d+) · /m)?.[1] ?? 'N1';
			return {
				suggestions: [
					s({ action: 'CONFIRM', target: anyNight, evidence: [m] }),
					s({ action: 'PRICE', target: anyNight, payload: { ...none, price: 'Free' }, evidence: [m] }),
					s({ action: 'ADD', confidence: 'LIKELY', payload: { ...none, startTime: '20:00', price: 'Free', night: newNight({ venueName: 'Bada Bing', venueMatch: 'Bada Bing', date: '2026-12-25', name: 'Christmas Party', acts: ['DJ Shiru'], category: 'DJ' }) }, evidence: [m] })
				],
				forYsm: []
			};
		}
		case 'YSM (seed)': {
			const f = msg(t, 'image (attached)');
			return {
				suggestions: [
					s({
						action: 'FLYER_LEAD',
						confidence: 'LIKELY',
						payload: {
							...none,
							startTime: '20:00',
							price: 'Entry 30K · Advance 20K',
							flyer: f,
							night: newNight({ venueName: 'Lakeside Haven, Ggaba', date: '2026-12-31', name: 'NYE Beach Bash', acts: ['DJ Roja', 'DJ Shiru'], category: 'DJ' })
						},
						evidence: [f]
					})
				],
				forYsm: []
			};
		}
		// ─── Stage 2 fixes (22 Dec) ───
		case 'Kirabo Family Gardens': {
			const m = msg(t, 'Adults 125K');
			// A model still sending the confirm and the price apart, as on the 22 Dec dev run: the server merges them.
			const n = night(t, '2026-12-26', 'Kirabo');
			return {
				suggestions: [
					s({ action: 'CONFIRM', target: n, evidence: [m], reason: 'Says Saturday Boxing Day from 2pm' }),
					s({ action: 'PRICE', target: n, payload: { ...none, price: 'Adults 125K; Kids (4-10yrs) 75K' }, evidence: [m], reason: 'Gives Adults 125K; Kids 75K' })
				],
				forYsm: []
			};
		}
		case 'Nkuba Band': {
			const m = msg(t, 'Club Silk');
			return {
				suggestions: [s({ action: 'ADD', confidence: 'LIKELY', payload: { ...none, startTime: '22:00', price: 'Entry 20k, table of 8 300k', night: newNight({ venueName: 'Club Silk', date: '2026-12-25', acts: ['Nkuba Band'], category: 'LIVE_BAND' }) }, evidence: [m] })],
				forYsm: []
			};
		}
		case 'Ssese Band': {
			const m = msg(t, 'Jayden Leisure');
			return { suggestions: [s({ action: 'ADD', confidence: 'UNSURE', payload: { ...none, startTime: '16:00', night: newNight({ venueName: 'Jayden Leisure Gardens', date: '2026-12-27', acts: ['Ssese Band'], category: 'LIVE_BAND' }) }, evidence: [m] })], forYsm: [] };
		}
		case 'Kabaka Strings': {
			const m = msg(t, 'Jaiden Leisure');
			return { suggestions: [s({ action: 'ADD', confidence: 'UNSURE', payload: { ...none, startTime: '20:00', night: newNight({ venueName: 'Jaiden Leisure Garden', date: '2026-12-26', acts: ['Kabaka Strings'], category: 'LIVE_BAND' }) }, evidence: [m] })], forYsm: [] };
		}
		case 'Ndere Groove': {
			// A careless reader matching both lines to Arrow's Bar: the server keeps Friday's, and turns Saturday's into a new venue in Hoima.
			const m = msg(t, 'Arrow’s bar');
			return {
				suggestions: [
					s({ action: 'ADD', payload: { ...none, startTime: '21:00', night: newNight({ venueName: 'Arrow’s bar', venueMatch: "Arrow's Bar", date: '2026-12-25', acts: ['Ndere Groove'], category: 'LIVE_BAND' }) }, evidence: [m] }),
					s({ action: 'ADD', confidence: 'LIKELY', payload: { ...none, startTime: '21:00', night: newNight({ venueName: 'Arrows bar Hoima', venueMatch: "Arrow's Bar", date: '2026-12-26', acts: ['Ndere Groove'], category: 'LIVE_BAND' }) }, evidence: [m] })
				],
				forYsm: []
			};
		}
		// ─── A confirm carries its details (22 Dec) ───
		case 'Nsimbi Band': {
			const m = msg(t, 'Festive Sunday Dinner');
			return { suggestions: [s({ action: 'CONFIRM', target: night(t, '2026-12-27', 'Protea Skyz'), payload: { ...none, price: 'Adults 125K; Kids (4-10yrs) 75K' }, evidence: [m] })], forYsm: [] };
		}
		case 'Sabasaba Band': {
			// Off, and a careless price with it: Off only.
			const m = msg(t, 'Sorry, Saturday');
			const n = night(t, '2026-12-26', 'Kiwa');
			return {
				suggestions: [s({ action: 'OFF', target: n, payload: { ...none, price: 'Entry 20K' }, evidence: [m] }), s({ action: 'PRICE', target: n, payload: { ...none, price: 'Entry 20K' }, evidence: [m] })],
				forYsm: []
			};
		}
		case 'Kigozi Band': {
			const m = msg(t, 'entry 20k');
			return { suggestions: [s({ action: 'CONFIRM', target: night(t, '2026-12-25', 'Mama Mia'), payload: { ...none, price: 'Entry 20K' }, evidence: [m] })], forYsm: [] };
		}
	}
	throw new Error(`unexpected sender ${who}`);
}

function reply(input: RawOutput | null, o: { stop?: Anthropic.Beta.BetaStopReason } = {}): Anthropic.Beta.BetaMessage {
	return {
		id: 'msg_test',
		type: 'message',
		role: 'assistant',
		model: 'claude-sonnet-5-5',
		content: input ? [{ type: 'tool_use', id: 'toolu_test', name: 'suggest', input }] : [{ type: 'text', text: 'Here are my thoughts…' }],
		stop_reason: o.stop ?? (input ? 'tool_use' : 'end_turn'),
		stop_sequence: null,
		usage: { input_tokens: 1500, output_tokens: 400, cache_read_input_tokens: 9000, cache_creation_input_tokens: 0 }
	} as unknown as Anthropic.Beta.BetaMessage;
}
type Answer = (t: string, p: Anthropic.Beta.MessageCreateParamsNonStreaming) => Anthropic.Beta.BetaMessage | Promise<Anthropic.Beta.BetaMessage>;
function fakeApi(answer: Answer = (t) => reply(expected(t))) {
	const calls: Anthropic.Beta.MessageCreateParamsNonStreaming[] = [];
	const api: MessagesApi = { beta: { messages: { create: async (p) => (calls.push(p), answer(textOf(p), p)) } } };
	return { api, calls };
}
/** Storage holding the seeded flyers' bytes. */
const fakeFiles = (seeded: Seeded): FileStore => ({
	put: async () => {},
	remove: async () => {},
	sign: async () => '',
	get: async (path) => {
		const f = seeded.flyers.find((x) => x.storagePath === path);
		return f ? { body: new Response(f.bytes).body!, length: f.bytes.length } : null;
	}
});
const deps = (tx: Tx, seeded: Seeded, api: MessagesApi): ReadDeps => ({ db: appPrisma as never, files: fakeFiles(seeded), client: api, model: 'claude-sonnet-5-5' });
const open = (tx: Tx, phone: string) => tx.inboxSuggestion.findMany({ where: { contactPhone: phone, status: { in: ['OPEN', 'STALE'] } }, orderBy: { createdAt: 'asc' } });
const lastRun = (tx: Tx, phone: string) => tx.inboxSuggestionRun.findFirst({ where: { contactPhone: phone }, orderBy: { startedAt: 'desc' } });
const day = (d: Date | null) => d?.toISOString().slice(0, 10) ?? null;

// ─── What's sent ────────────────────────────────────────────────────────

test('what Claude is sent: no phone numbers, the rules + venue list cached, the edit’s latest text, echoes as context, flyers newest first', () =>
	rolledBack(async (tx, seeded) => {
		const { api, calls } = fakeApi();
		await readSender(WEEK, PHONE.vipi, deps(tx, seeded, api));
		await readSender(WEEK, PHONE.lysha, deps(tx, seeded, api));
		const [vipi, lysha] = calls;
		const all = JSON.stringify(calls);
		assert.ok(!/\+?999200000\d\d|\+256\d{6,}/.test(all), 'no phone number in any request');
		assert.equal(vipi.model, 'claude-sonnet-5-5');
		assert.equal(vipi.tools![0].name, 'suggest');
		assert.equal((vipi.tools![0] as { strict?: boolean }).strict, true);
		assert.deepEqual(vipi.tool_choice, { type: 'auto' });
		const system = vipi.system as Anthropic.Beta.BetaTextBlockParam[];
		assert.match(system[0].text, /An act's word settles only nights that bill that act/);
		assert.ok(system[1].text.startsWith('VENUE LIST'), 'the venue list after the rules');
		assert.deepEqual(system[1].cache_control, { type: 'ephemeral' }, 'rules + venue list: the cached prefix');
		assert.equal(JSON.stringify(system), JSON.stringify(lysha.system), 'the same prefix for every sender — it caches');
		const t = textOf(vipi);
		assert.match(t, /kind: act · name: Vipi Band · person: Vipi \(band leader\) · attached by hand with a person: yes/);
		assert.match(t, /PartyWeya \(our message — context only\)/);
		assert.match(t, /sender · edited: "Wednesday[\s\S]*Sunday – Afro Club Kasangati 8pm"/, 'the edit’s text, flagged');
		assert.ok(!t.includes('8:30pm'), 'not the text before the edit');
		assert.match(t, /Message window: from Sun 2026-12-20 00:00 to the end of Sun 2026-12-27/);
		// Lysha: six flyers as image blocks, newest first, each labelled with its message.
		const blocks = lysha.messages[0].content as Anthropic.Beta.BetaContentBlockParam[];
		const images = blocks.filter((b) => b.type === 'image');
		assert.equal(images.length, 6);
		const labels = blocks.filter((b): b is Anthropic.Beta.BetaTextBlockParam => b.type === 'text' && b.text.startsWith('Flyer from')).map((b) => Number(b.text.match(/M(\d+)/)![1]));
		assert.deepEqual(labels, [...labels].sort((a, b) => b - a), 'newest first');
	}));

// ─── The cases ──────────────────────────────────────────────────────────

test('1 Vipi: Thu/Fri/Sat confirmed EXACT and pre-ticked; Sun confirm + time 20:00; Wed The Villa added; nothing for Tue', () =>
	rolledBack(async (tx, seeded) => {
		const { api } = fakeApi();
		const r = await readSender(WEEK, PHONE.vipi, deps(tx, seeded, api));
		assert.ok(r.ok);
		const got = await open(tx, PHONE.vipi);
		assert.deepEqual(got.map((x) => [x.action, day(x.date)]), [
			['CONFIRM', '2026-12-24'],
			['CONFIRM', '2026-12-25'],
			['CONFIRM', '2026-12-26'],
			['CONFIRM', '2026-12-27'], // with its new time: one suggestion for the night
			['ADD', '2026-12-23']
		]);
		assert.ok(!got.some((x) => day(x.date) === '2026-12-22'), 'nothing for Tuesday’s Isabella');
		const ticked = got.filter((x) => preTicked({ action: x.action, confidence: x.confidence, status: x.status, payload: x.payload as SuggestPayload }));
		assert.equal(ticked.length, 3, 'only the three exact plain confirms arrive ticked — not Sunday’s, which brings a new time');
		const add = got.find((x) => x.action === 'ADD')!;
		const villa = await tx.venue.findFirst({ where: { name: 'The Villa' } });
		assert.equal((add.payload as { night: { venueId: string } }).night.venueId, villa!.id);
		assert.equal((add.payload as { night: { lead: boolean } }).night.lead, false, 'an act’s word at a known venue: confirmed when saved');
		assert.equal((got[3].payload as { startTime: string }).startTime, '20:00');
	}));

test('2 Zawee: Tue/Wed/Thu/Sun confirmed; Sat Great Habib added + Swings Bar off UNSURE; Xmas pending and the voice note for YSM; nothing for Fri', () =>
	rolledBack(async (tx, seeded) => {
		const { api } = fakeApi();
		await readSender(WEEK, PHONE.zawee, deps(tx, seeded, api));
		const got = await open(tx, PHONE.zawee);
		assert.deepEqual(got.filter((x) => x.action === 'CONFIRM').map((x) => day(x.date)), ['2026-12-22', '2026-12-23', '2026-12-24', '2026-12-27']);
		assert.ok(!got.some((x) => day(x.date) === '2026-12-25'), 'nothing for Friday’s Hamikaz');
		const off = got.find((x) => x.action === 'OFF')!;
		assert.equal(off.confidence, 'UNSURE');
		const add = got.find((x) => x.action === 'ADD')!;
		assert.equal((add.payload as { night: { venueId: string | null; lead: boolean } }).night.venueId, null, 'not in the register');
		assert.equal((add.payload as { night: { lead: boolean } }).night.lead, true, 'a venue not on file: a lead');
		const notes = (await lastRun(tx, PHONE.zawee))!.notes;
		assert.ok(notes.some((n) => /Pending/.test(n)));
		assert.ok(notes.some((n) => /Wednesday call/.test(n)));
		assert.ok(notes.some((n) => /^voice note — listen/.test(n)), 'the voice note, flagged by the server itself');
		assert.equal(got.filter((x) => preTicked(x)).length, 0, 'LIKELY confirms arrive unticked');
	}));

test('3 Quintet: the Xmas brunch and the Friday night are two separate nights, the brunch this date only', () =>
	rolledBack(async (tx, seeded) => {
		const { api } = fakeApi();
		await readSender(WEEK, PHONE.quintet, deps(tx, seeded, api));
		const got = await open(tx, PHONE.quintet);
		assert.equal(got.length, 2);
		assert.ok(got.every((x) => x.action === 'ADD' && day(x.date) === '2026-12-25'));
		const brunch = got.find((x) => (x.payload as { night: { name: string | null } }).night.name === 'Xmas Brunch')!;
		assert.equal((brunch.payload as { night: { repeat: string } }).night.repeat, 'once');
		assert.deepEqual([(brunch.payload as { startTime: string }).startTime, (brunch.payload as { endTime: string }).endTime], ['15:00', '18:00']);
	}));

test('4 D Maestroz: Kenneth Mugabi goes on The Villa’s 25 Dec lineup — a lineup, never an offer', () =>
	rolledBack(async (tx, seeded) => {
		const { api } = fakeApi();
		await readSender(WEEK, PHONE.maestroz, deps(tx, seeded, api));
		const [only, ...rest] = await open(tx, PHONE.maestroz);
		assert.equal(rest.length, 0);
		assert.equal(only.action, 'CONFIRM', 'a confirm carrying the lineup');
		assert.equal(day(only.date), '2026-12-25');
		assert.deepEqual((only.payload as { lineup: string[] }).lineup, ['D Maestroz Band', 'Kenneth Mugabi']);
	}));

test('5 Pearl Music: a guest on the 29th (next week) is a note for YSM, not a suggestion on this week', () =>
	rolledBack(async (tx, seeded) => {
		const { api } = fakeApi();
		await readSender(WEEK, PHONE.pearl, deps(tx, seeded, api));
		assert.equal((await open(tx, PHONE.pearl)).length, 0);
		assert.ok((await lastRun(tx, PHONE.pearl))!.notes.some((n) => /29 Dec/.test(n)));
	}));

test('6 Lysha N: Tue confirm + time 20:00 (ends 23:00); 31 Dec added as a lead, UNSURE, outside the week', () =>
	rolledBack(async (tx, seeded) => {
		const { api } = fakeApi();
		await readSender(WEEK, PHONE.lysha, deps(tx, seeded, api));
		const got = await open(tx, PHONE.lysha);
		const tue = got.find((x) => x.action === 'CONFIRM')!;
		assert.deepEqual(tue.payload, { startTime: '20:00', endTime: '23:00', price: 'Entry Free' }, 'the time and the flyer’s price, in one row');
		const nye = got.find((x) => x.action === 'ADD')!;
		assert.equal(nye.confidence, 'UNSURE');
		assert.deepEqual([(nye.payload as { night: { lead: boolean; outsideWeek: boolean } }).night.lead, (nye.payload as { night: { outsideWeek: boolean } }).night.outsideWeek], [true, true]);
		assert.equal((await lastRun(tx, PHONE.lysha))!.mediaSent, 6);
	}));

test('7 The Gang Band: “By morning.” — no suggestions', () =>
	rolledBack(async (tx, seeded) => {
		const { api } = fakeApi();
		const r = await readSender(WEEK, PHONE.gang, deps(tx, seeded, api));
		assert.ok(r.ok && r.suggestions === 0);
		assert.equal((await open(tx, PHONE.gang)).length, 0);
	}));

test('8 Bada Bing (nobody named on the number): its confirm and price are refused — only the lead is kept', () =>
	rolledBack(async (tx, seeded) => {
		const { api } = fakeApi();
		await readSender(WEEK, PHONE.badabing, deps(tx, seeded, api));
		const got = await open(tx, PHONE.badabing);
		assert.deepEqual(got.map((x) => x.action), ['ADD']);
		assert.equal((got[0].payload as { night: { lead: boolean } }).night.lead, true);
		const notes = (await lastRun(tx, PHONE.badabing))!.notes;
		assert.equal(notes.filter((n) => n.startsWith('couldn’t use') || n.startsWith("couldn't use")).length, 1, 'the confirm (carrying the price), dropped with the reason');
		assert.ok(notes.every((n) => !/^couldn/.test(n) || /only adds leads/.test(n)));
	}));

test('9 a collector’s flyer: Lead from this flyer, pre-filled; saving it records the suggestion and the night is a lead', () =>
	rolledBack(async (tx, seeded) => {
		const { api } = fakeApi();
		const r = await readSender(WEEK, PHONE.collector, deps(tx, seeded, api));
		const [lead] = await open(tx, PHONE.collector);
		assert.ok(lead, `no lead kept: ${JSON.stringify(r)} ${JSON.stringify((await lastRun(tx, PHONE.collector))?.notes)}`);
		assert.equal(lead.action, 'FLYER_LEAD');
		const p = lead.payload as { mediaId: string; startTime: string; price: string; night: { venueId: string | null; venueName: string; date: string; acts: string[]; name: string; lead: boolean } };
		assert.equal(p.night.lead, true);
		assert.equal(p.night.venueId, null, 'a venue not in the register');
		// "Open, filled in" → Save: the flyer form's own path, with the suggestion.
		const input: FlyerInput = {
			mediaId: p.mediaId, venueId: null, newVenue: { name: p.night.venueName, zoneName: null }, repeat: 'once', date: p.night.date, monthlyOrdinal: null,
			category: 'DJ', register: 'HIGH_ENERGY', startTime: p.startTime, price: p.price, lineup: p.night.acts, eventName: p.night.name, source: 'SOCIAL_MEDIA',
			whereSeen: null, attachTo: null, addToNight: false, offer: null, separate: false, suggestionId: lead.id
		};
		const done = await leadFromFlyer(input);
		assert.ok('message' in done);
		const settled = await tx.inboxSettlement.findFirst({ where: { senderPhone: PHONE.collector, action: 'ADD' } });
		assert.equal(settled!.suggestionId, lead.id);
		assert.equal((await tx.inboxSuggestion.findUnique({ where: { id: lead.id } }))!.status, 'ACCEPTED');
		const made = await tx.occurrence.findFirst({ where: { eventName: 'NYE Beach Bash' } });
		assert.deepEqual([made!.status, made!.confirmedOn], ['LEAD', null], 'a lead — never confirmed from a flyer');
		assert.ok((await lastRun(tx, PHONE.collector))!.notes.every((n) => !/price/.test(n)), '“Entry 30K · Advance 20K” reads as a price');
	}));

// ─── Stage 2 fixes: from the first production run (21 Dec) ────────────

type NightP = { night: { venueId: string | null; venueName: string; lead: boolean } };

test('10 tiers: “Adults 125K; Kids (4-10yrs) 75K” — one row per tier, the adults’ 125,000 the headline', () =>
	rolledBack(async (tx, seeded) => {
		const { api } = fakeApi();
		await readSender(WEEK, PHONE.tiers, deps(tx, seeded, api));
		const got = await open(tx, PHONE.tiers);
		assert.equal(got.length, 1, `Confirm and Set price sent apart for one night: merged into one — ${JSON.stringify((await lastRun(tx, PHONE.tiers))?.notes)}`);
		const [price] = got;
		assert.equal(price.action, 'CONFIRM');
		assert.equal((price.payload as { price: string }).price, 'Adults 125K; Kids 4–10 75K');
		assert.match(price.reason, /Says Saturday Boxing Day from 2pm; Gives Adults 125K/);
		const { suggestions } = await weekSuggestions(WEEK, tx);
		const mine = suggestions[PHONE.tiers].find((x) => x.id === price.id)!;
		const c = choiceFrom(mine.key!, mine);
		assert.equal(c.ticked, false, 'a confirm carrying a price arrives unticked');
		assert.deepEqual(await applyBlock(WEEK, PHONE.tiers, [{ ...c, ticked: true }]), { written: 1, errors: {} });
		const occ = await tx.occurrence.findFirst({ where: { venue: { name: 'Kirabo Family Gardens' }, date: new Date('2026-12-26T00:00:00Z') }, include: { prices: { orderBy: { sortOrder: 'asc' } } } });
		assert.deepEqual(occ!.prices.map((p) => [p.label, p.amount, p.perTable]), [
			['Adults', 125000, false],
			['Kids 4–10', 75000, false]
		]);
		const { floor } = await import('../src/lib/price.ts');
		assert.equal(floor(occ!.prices.map((p) => ({ ...p, availableUntil: p.availableUntil ? day(p.availableUntil) : null })), '2026-12-26'), 125000, 'the headline is the adults’');
	}));

test('11 tables: “Entry 20k, table of 8 300k” — 20,000 entry; the table is a table’s price', () =>
	rolledBack(async (tx, seeded) => {
		const { api } = fakeApi();
		await readSender(WEEK, PHONE.tables, deps(tx, seeded, api));
		const [add] = await open(tx, PHONE.tables);
		assert.equal((add.payload as { price: string }).price, 'Entry 20K; Table of 8 300K');
		const { parsePrices } = await import('../src/lib/build/import.ts');
		assert.deepEqual(parsePrices('Entry 20K; Table of 8 300K').prices.map((p) => [p.label, p.amount, p.perTable, p.seats]), [
			['Entry', 20000, false, null],
			['Table', 300000, true, 8]
		]);
	}));

test('12 two senders, Jayden Leisure Gardens and Jaiden Leisure Garden, the same week: one new venue, one spelling', () =>
	rolledBack(async (tx, seeded) => {
		const { api } = fakeApi();
		await readSender(WEEK, PHONE.jayden, deps(tx, seeded, api));
		await readSender(WEEK, PHONE.jaiden, deps(tx, seeded, api));
		const [first] = await open(tx, PHONE.jayden);
		const [second] = await open(tx, PHONE.jaiden);
		assert.equal((first.payload as NightP).night.venueName, 'Jayden Leisure Gardens');
		assert.equal((second.payload as NightP).night.venueName, 'Jayden Leisure Gardens', 'the earlier suggestion’s spelling');
		assert.equal((second.payload as NightP).night.venueId, null);
		assert.match(second.reason, /written “Jaiden Leisure Garden”; the same new venue as “Jayden Leisure Gardens” in another suggestion this week/);
		assert.deepEqual([day(first.date), day(second.date)], ['2026-12-27', '2026-12-26'], 'different days: both nights kept');
	}));

test('13 “Arrows bar Hoima” with Arrow’s Bar (Kampala) on the list: a new venue, a lead, UNSURE; “Arrow’s bar” alone still matches', () =>
	rolledBack(async (tx, seeded) => {
		const { api } = fakeApi();
		await readSender(WEEK, PHONE.arrows, deps(tx, seeded, api));
		const got = await open(tx, PHONE.arrows);
		const kla = await tx.venue.findFirst({ where: { name: "Arrow's Bar" } });
		const [fri, sat] = got;
		assert.deepEqual([day(fri.date), day(sat.date)], ['2026-12-25', '2026-12-26']);
		assert.equal((fri.payload as NightP).night.venueId, kla!.id, 'no town: the match stands');
		assert.equal((fri.payload as NightP).night.lead, false);
		assert.equal(fri.confidence, 'EXACT');
		assert.equal((sat.payload as NightP).night.venueId, null);
		assert.equal((sat.payload as NightP).night.venueName, 'Arrows Bar, Hoima');
		assert.equal((sat.payload as NightP).night.lead, true);
		assert.equal(sat.confidence, 'UNSURE');
		assert.match(sat.reason, /Looked like Arrow's Bar \(KOLOLO\), but the message says Hoima — added as a new venue/);
	}));

test('the rule is in what Claude is sent: a place named must agree with the match, tiers one part each', () =>
	rolledBack(async (tx, seeded) => {
		const { api, calls } = fakeApi();
		await readSender(WEEK, PHONE.arrows, deps(tx, seeded, api));
		const rules = (calls[0].system as Anthropic.Beta.BetaTextBlockParam[])[0].text;
		assert.match(rules, /A place named in the message must agree with the venue you match/);
		assert.match(rules, /"Adults 125K; Kids 4–10 75K"/);
		const tool = JSON.stringify(calls[0].tools![0]);
		assert.match(tool, /venuePlace/);
	}));

// ─── A confirm carries its details (22 Dec) ──────────────────────────────

const settled = (tx: Tx, phone: string) => tx.inboxSettlement.findMany({ where: { senderPhone: phone } });
const nightOn = (tx: Tx, venue: string, date: string) =>
	tx.occurrence.findFirst({ where: { venue: { name: venue }, date: new Date(`${date}T00:00:00Z`) }, include: { prices: { orderBy: { sortOrder: 'asc' } } } });
const applyAll = async (tx: Tx, phone: string, edit: (c: ReturnType<typeof choiceFrom>) => void = () => {}) => {
	const { suggestions } = await weekSuggestions(WEEK, tx);
	const rows = new Map<string, NonNullable<typeof suggestions[string]>>();
	for (const x of suggestions[phone] ?? []) if (x.key) rows.set(x.key, [...(rows.get(x.key) ?? []), x]);
	const choices = [...rows].map(([key, list]) => {
		const c = { ...choiceFrom(key, list), ticked: true };
		edit(c);
		return c;
	});
	return applyBlock(WEEK, phone, choices);
};

test('14 an act confirms its night with tiered prices: one suggestion; Apply writes both tiers and confirms', () =>
	rolledBack(async (tx, seeded) => {
		const { api } = fakeApi();
		await readSender(WEEK, PHONE.festive, deps(tx, seeded, api));
		const got = await open(tx, PHONE.festive);
		assert.deepEqual(got.map((x) => [x.action, x.payload]), [['CONFIRM', { price: 'Adults 125K; Kids 4–10 75K' }]]);
		assert.deepEqual(await applyAll(tx, PHONE.festive), { written: 1, errors: {} });
		const n = await nightOn(tx, 'Protea Skyz', '2026-12-27');
		assert.equal(n!.status, 'CONFIRMED');
		assert.deepEqual(n!.prices.map((p) => [p.label, p.amount]), [
			['Adults', 125000],
			['Kids 4–10', 75000]
		]);
		assert.deepEqual((await settled(tx, PHONE.festive)).map((r) => [r.action, r.suggestionId === got[0].id]).sort(), [
			['CONFIRM', true],
			['PRICE', true]
		]);
		assert.equal((await tx.inboxSuggestion.findUnique({ where: { id: got[0].id } }))!.status, 'ACCEPTED');
	}));

test('15 “Tuesday Sheraton kla Equator bar 8–11pm” + the flyer’s “Free entry”: Confirm, 20:00–23:00, Free, in one row — the end time reaches the night', () =>
	rolledBack(async (tx, seeded) => {
		const { api } = fakeApi();
		await readSender(WEEK, PHONE.lysha, deps(tx, seeded, api));
		const r = await applyAll(tx, PHONE.lysha);
		assert.deepEqual(r, { written: 1, errors: {} });
		const n = await nightOn(tx, 'Sheraton Equator Bar', '2026-12-22');
		assert.deepEqual([n!.status, n!.startTime, n!.endTime], ['CONFIRMED', '20:00', '23:00']);
		assert.deepEqual(n!.prices.map((p) => [p.label, p.amount]), [['Entry', 0]]);
		assert.deepEqual((await settled(tx, PHONE.lysha)).map((x) => x.action).sort(), ['CONFIRM', 'PRICE', 'TIME']);
	}));

test('16 Off this week with a price in the same message: Off only, the price ignored, a note for YSM', () =>
	rolledBack(async (tx, seeded) => {
		const { api } = fakeApi();
		await readSender(WEEK, PHONE.offprice, deps(tx, seeded, api));
		const got = await open(tx, PHONE.offprice);
		assert.deepEqual(got.map((x) => [x.action, x.payload]), [['OFF', {}]]);
		assert.ok((await lastRun(tx, PHONE.offprice))!.notes.some((n) => /off this week — price “Entry 20K”.* not used/.test(n)));
		// Even a price typed into the greyed-out field never goes with an Off.
		assert.deepEqual(await applyAll(tx, PHONE.offprice, (c) => (c.price.value = 'Entry 20K')), { written: 1, errors: {} });
		const n = await nightOn(tx, 'Kiwa Lounge', '2026-12-26');
		assert.deepEqual([n!.status, n!.prices.length], ['CANCELLED', 0]);
		assert.deepEqual((await settled(tx, PHONE.offprice)).map((x) => x.action), ['OFF']);
	}));

test('17 an act’s price where the venue’s is on file for that date: the venue’s stands, a call note, and the night still confirmed', () =>
	rolledBack(async (tx, seeded) => {
		const { api } = fakeApi();
		await readSender(WEEK, PHONE.venueprice, deps(tx, seeded, api));
		assert.deepEqual(await applyAll(tx, PHONE.venueprice), { written: 1, errors: {} });
		const n = await nightOn(tx, 'Mama Mia Lounge', '2026-12-25');
		assert.equal(n!.status, 'CONFIRMED');
		assert.deepEqual(n!.prices.map((p) => [p.label, p.amount]), [['Entry', 30000]], 'the price on file stands');
		assert.match(n!.callNote ?? '', /Week review: act says Entry 20K, price on file Entry 30K — kept/);
		const price = (await settled(tx, PHONE.venueprice)).find((x) => x.action === 'PRICE')!;
		assert.deepEqual([(price.value as { price: string }).price, (price.value as { written: boolean }).written], ['Entry 20K', false]);
		// The same price said again: nothing written, no second note.
		const again = await applyBlock(WEEK, PHONE.venueprice, [{ ...choiceFrom(n!.id, null), status: 'CONFIRM', ticked: true, price: { value: 'Entry 30,000' } }]);
		assert.deepEqual(again, { written: 1, errors: {} });
		assert.equal(((await nightOn(tx, 'Mama Mia Lounge', '2026-12-25'))!.callNote ?? '').match(/act says/g)!.length, 1);
	}));

test('18 a failing detail: nothing written for that night, its error returned; the other nights in the block still apply', () =>
	rolledBack(async (tx, seeded) => {
		const { api } = fakeApi();
		await readSender(WEEK, PHONE.vipi, deps(tx, seeded, api));
		const { suggestions } = await weekSuggestions(WEEK, tx);
		const [thu, fri] = suggestions[PHONE.vipi].filter((x) => x.action === 'CONFIRM' && !x.payload.startTime);
		const bad = { ...choiceFrom(fri.key!, fri), ticked: true, price: { value: 'whatever they like' } };
		const r = await applyBlock(WEEK, PHONE.vipi, [choiceFrom(thu.key!, thu), bad]);
		assert.equal(r.written, 1);
		assert.deepEqual(Object.keys(r.errors), [fri.key]);
		assert.match(r.errors[fri.key!], /isn’t a price/);
		const rows = await settled(tx, PHONE.vipi);
		assert.deepEqual(rows.map((x) => x.action), ['CONFIRM'], 'only Thursday’s');
		assert.equal((await tx.inboxSuggestion.findUnique({ where: { id: fri.id } }))!.status, 'OPEN', 'the failed night’s suggestion stays open');
	}));

// ─── Apply, Dismiss, stale, failures ────────────────────────────────────

test('Apply records the suggestion: as suggested → ACCEPTED, changed first → EDITED; untouched ones stay open', () =>
	rolledBack(async (tx, seeded) => {
		const { api } = fakeApi();
		await readSender(WEEK, PHONE.vipi, deps(tx, seeded, api));
		const { suggestions } = await weekSuggestions(WEEK, tx);
		const mine = suggestions[PHONE.vipi];
		const thu = mine.find((x) => x.action === 'CONFIRM' && !x.payload.startTime)!;
		const sun = mine.find((x) => x.action === 'CONFIRM' && x.payload.startTime)!;
		const confirm = choiceFrom(thu.key!, thu);
		const time = { ...choiceFrom(sun.key!, sun), ticked: true };
		time.time.start = '20:15'; // changed before Apply
		await applyBlock(WEEK, PHONE.vipi, [confirm, time]);
		const rows = await tx.inboxSettlement.findMany({ where: { senderPhone: PHONE.vipi } });
		assert.deepEqual(rows.map((r) => [r.action, r.suggestionId, (r.value as { as?: string } | null)?.as]).sort(), [
			['CONFIRM', sun.id, 'ACCEPTED'], // each part records how it was applied
			['CONFIRM', thu.id, 'ACCEPTED'],
			['TIME', sun.id, 'EDITED']
		].sort());
		const status = async (id: string) => (await tx.inboxSuggestion.findUnique({ where: { id } }))!.status;
		assert.equal(await status(thu.id), 'ACCEPTED');
		assert.equal(await status(sun.id), 'EDITED');
		assert.equal((await open(tx, PHONE.vipi)).length, 3, 'the rest stay open');
	}));

test('a suggested night outside the week is saved as a lead, even from the act; Add a night records it', () =>
	rolledBack(async (tx, seeded) => {
		const { api } = fakeApi();
		await readSender(WEEK, PHONE.lysha, deps(tx, seeded, api));
		const nye = (await open(tx, PHONE.lysha)).find((x) => x.action === 'ADD')!;
		const n = (nye.payload as { night: { venueName: string; date: string } }).night;
		const add: AddInput = {
			venueId: null, newVenue: n.venueName, repeat: 'once', day: null, date: n.date, anchorDate: null, monthlyOrdinal: null, startTime: '19:00', eventName: null,
			category: 'LIVE_BAND', register: 'SOCIAL', join: null, separate: false, asLead: true, suggestionId: nye.id
		};
		const { message } = await addNight(WEEK, PHONE.lysha, add);
		assert.match(message, /A lead until a call confirms it/);
		const settled = await tx.inboxSettlement.findFirst({ where: { senderPhone: PHONE.lysha, action: 'ADD' } });
		assert.equal(settled!.suggestionId, nye.id);
		assert.equal((await tx.inboxSuggestion.findUnique({ where: { id: nye.id } }))!.status, 'ACCEPTED');
	}));

test('Dismiss keeps its reason; a re-read replaces what’s open and keeps what was decided', () =>
	rolledBack(async (tx, seeded) => {
		const { api } = fakeApi();
		await readSender(WEEK, PHONE.vipi, deps(tx, seeded, api));
		const [first] = await open(tx, PHONE.vipi);
		assert.equal(await dismissSuggestion(first.id, 'They always say that', tx), 1);
		await readSender(WEEK, PHONE.vipi, deps(tx, seeded, api));
		const all = await tx.inboxSuggestion.findMany({ where: { contactPhone: PHONE.vipi } });
		assert.equal(all.filter((x) => x.status === 'DISMISSED').length, 1, 'history stays');
		assert.equal(all.find((x) => x.status === 'DISMISSED')!.dismissReason, 'They always say that');
		assert.equal(all.filter((x) => x.status === 'OPEN').length, 5, 'the new read’s, replacing the old open ones');
		assert.equal(await dismissSuggestion(first.id, null, tx), 0, 'already dismissed');
	}));

test('a new message after the read: open suggestions go STALE and the sender is due a re-read', () =>
	rolledBack(async (tx, seeded) => {
		const { api } = fakeApi();
		await readSender(WEEK, PHONE.vipi, deps(tx, seeded, api));
		assert.ok(!(await toRead(WEEK, tx)).some((x) => x.phone === PHONE.vipi), 'just read');
		const at = new Date('2026-12-22T08:00:00+03:00');
		await tx.inboxMessage.create({ data: { telnyxEventId: 'seed-s2-late', direction: 'IN', contactPhone: PHONE.vipi, eventType: 'message.received', kind: 'TEXT', text: 'Sorry, Sunday is off', sentAt: at, receivedAt: at, raw: {} } });
		const { suggestions, runs } = await weekSuggestions(WEEK, tx);
		assert.ok(runs[PHONE.vipi].stale);
		assert.ok(suggestions[PHONE.vipi].every((x) => x.status === 'STALE'));
		assert.ok(suggestions[PHONE.vipi].every((x) => choiceFrom(x.key ?? '', x).status === null), 'a stale suggestion fills nothing');
		assert.ok((await toRead(WEEK, tx)).some((x) => x.phone === PHONE.vipi));
	}));

test('one sender failing never stops the others; the failed read keeps the last suggestions and says why', () =>
	rolledBack(async (tx, seeded) => {
		// First a good read for Vipi, then a read where Vipi's call fails and Zawee's returns no tool call twice.
		await readSender(WEEK, PHONE.vipi, deps(tx, seeded, fakeApi().api));
		const before = (await open(tx, PHONE.vipi)).length;
		await tx.inboxMessage.create({ data: { telnyxEventId: 'seed-s2-late2', direction: 'IN', contactPhone: PHONE.vipi, eventType: 'message.received', kind: 'TEXT', text: 'and Monday too', sentAt: new Date('2026-12-22T09:00:00+03:00'), receivedAt: new Date(), raw: {} } });
		const { api, calls } = fakeApi((t) => {
			if (senderName(t) === 'Vipi Band') throw new Error('overloaded');
			if (senderName(t) === 'Zawee Band') return reply(null);
			return reply(expected(t));
		});
		const results = await readAll(WEEK, deps(tx, seeded, api));
		const by = (p: string) => results.find((r) => r.phone === p)!;
		assert.equal(by(PHONE.vipi).ok, false);
		assert.equal(by(PHONE.zawee).ok, false);
		assert.match((by(PHONE.zawee) as { error: string }).error, /no suggestions came back/);
		assert.equal(calls.filter((c) => senderName(textOf(c)) === 'Zawee Band').length, 2, 'one retry when no tool call came back');
		assert.ok(by(PHONE.lysha).ok && by(PHONE.quintet).ok, 'the others were read');
		assert.equal((await open(tx, PHONE.vipi)).length, before, 'Vipi’s last suggestions stay');
		assert.match((await lastRun(tx, PHONE.vipi))!.error!, /overloaded/);
		const tally = await weekTally(WEEK, tx);
		assert.ok(tally.failed >= 2 && tally.runs >= 9);
		assert.ok(tally.costUsd > 0 && tally.inputTokens > 0);
	}));

test('a sender with only a voice note isn’t sent at all: the note for YSM, no API call', () =>
	rolledBack(async (tx, seeded) => {
		const at = new Date('2026-12-21T12:00:00+03:00');
		await tx.inboxContact.create({ data: { phone: '+999200000019', actId: (await tx.act.findFirst({ where: { name: 'Vipi Band' } }))!.id, person: 'Bassist', personRole: 'MEMBER' } });
		await tx.inboxMessage.create({ data: { telnyxEventId: 'seed-s2-voice', direction: 'IN', contactPhone: '+999200000019', eventType: 'message.received', kind: 'VOICE', sentAt: at, receivedAt: at, raw: {} } });
		const { api, calls } = fakeApi();
		const r = await readSender(WEEK, '+999200000019', deps(tx, seeded, api));
		assert.ok(r.ok);
		assert.equal(calls.length, 0);
		assert.ok((await lastRun(tx, '+999200000019'))!.notes[0].startsWith('voice note — listen'));
	}));

test('a refusal is a failed read, not an empty one', () =>
	rolledBack(async (tx, seeded) => {
		const { api } = fakeApi(() => reply(null, { stop: 'refusal' }));
		const r = await readSender(WEEK, PHONE.gang, deps(tx, seeded, api));
		assert.equal(r.ok, false);
	}));
