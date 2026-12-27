// node --test src/lib/server/waflow.test.ts — the WhatsApp review, step 2,
// without a database: the "same" rule, the commands and button ids, who comes
// first, each sender's lines and [Accept all (n)], the questions' buttons,
// and the closing message. The flow against a database: tests/waflow.db.test.ts.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseEvent, type ParsedMessage } from '../inbox/parse.ts';
import { commandOf } from '../inbox/wa-review.ts';
import { isOnlySame, sameReply, type ThreadMessage } from '../inbox/same.ts';
import {
	GO_TITLE,
	answerId,
	answerOf,
	batchOfGo,
	clashOffQuestion,
	doneText,
	flowOrder,
	goButtonId,
	itemMessage,
	joinQuestion,
	noTally,
	registerQuestion,
	senderButtons,
	senderPlan,
	senderText,
	venueMatches,
	venueQuestion,
	type FlowSender
} from '../inbox/wa-flow.ts';
import type { NightRow } from '../inbox/weekreview.ts';
import type { SuggestionView } from '../inbox/suggest.ts';
import { locationSaid } from './suggest/check.ts';

const ME = '+256700000001';
const NOW = new Date('2026-12-29T07:00:00Z');
const received = (id: string, from: string, body: object) => ({
	data: { id, event_type: 'message.received', occurred_at: NOW.toISOString(), payload: { id: `msg-${id}`, from: { phone_number: from }, to: '+256704398395', body: { foreign_id: `wamid.${id}`, ...body } } }
});
const parsed = (json: unknown) => parseEvent(json, NOW) as ParsedMessage;

// ─── "same" ──────────────────────────────────────────────────────────────

test('"same" is only "same": any case, greetings and emoji around it; anything more is not', () => {
	for (const t of ['Same', 'same', 'SAME!', 'Same 👍', 'Hi, same', 'Good morning boss — same 🙏', 'same same', 'Hello PartyWeya, same. Thanks!', ' sAmE. '])
		assert.ok(isOnlySame(t), t);
	for (const t of ['Same apart from 30th Dec', 'same as last week', 'Same but Friday is off', 'Not the same', 'same time', 'Hi', '👍', '', null, 'same, except Wednesday'])
		assert.ok(!isOnlySame(t), String(t));
});

const m = (id: string, at: string, from: ThreadMessage['from'], text: string | null, kind = 'TEXT', deleted = false): ThreadMessage => ({ id, at, from, kind, text, deleted });
const BROADCAST = m('b', '2026-12-27T14:00:00Z', 'partyweya', 'What’s your programme this week?');

test('the rule: every message of theirs in the week is “same”, the first after the week’s message from us', () => {
	assert.deepEqual(sameReply([BROADCAST, m('a', '2026-12-27T16:10:00Z', 'sender', 'Same 👍')]), ['a']);
	assert.deepEqual(sameReply([BROADCAST, m('a', '2026-12-27T16:10:00Z', 'sender', 'Hi'), m('c', '2026-12-27T16:11:00Z', 'sender', 'same')]), null, 'a "hi" alone is not "same"');
	assert.deepEqual(sameReply([BROADCAST, m('a', '2026-12-27T16:10:00Z', 'sender', 'Same'), m('c', '2026-12-27T16:11:00Z', 'sender', 'same 🙏')]), ['a', 'c']);
	// Not the rule — the model reads it.
	assert.equal(sameReply([m('a', '2026-12-27T16:10:00Z', 'sender', 'Same')]), null, 'no message from us: same as what?');
	assert.equal(sameReply([m('a', '2026-12-27T08:00:00Z', 'sender', 'Same'), BROADCAST]), null, 'sent before the week’s message');
	assert.equal(sameReply([BROADCAST, m('a', '2026-12-27T16:10:00Z', 'sender', 'Same apart from 30th Dec')]), null);
	assert.equal(sameReply([BROADCAST, m('a', '2026-12-27T16:10:00Z', 'sender', 'Same'), m('v', '2026-12-27T16:12:00Z', 'sender', null, 'VOICE')]), null, 'a voice note with it');
	assert.equal(sameReply([BROADCAST, m('a', '2026-12-27T16:10:00Z', 'sender', 'Same'), m('f', '2026-12-27T16:12:00Z', 'sender', null, 'IMAGE')]), null, 'a flyer with it');
	assert.deepEqual(sameReply([BROADCAST, m('x', '2026-12-27T16:05:00Z', 'sender', 'Friday is off', 'TEXT', true), m('a', '2026-12-27T16:10:00Z', 'sender', 'same')]), ['a'], 'a deleted message says nothing');
	assert.equal(sameReply([BROADCAST]), null);
});

// ─── Commands and ids ────────────────────────────────────────────────────

test('[Go through them] and an answer are commands from my number only; a list row is read like a button', () => {
	const go = parsed(received('g', ME, { type: 'interactive', interactive: { type: 'button_reply', button_reply: { id: goButtonId('b1'), title: GO_TITLE } } }));
	assert.equal(commandOf(go, ME), 'go');
	assert.equal(batchOfGo(go.buttonId), 'b1');
	const id = answerId('b1', 'step9', 'v2');
	const row = parsed(received('r', ME, { type: 'interactive', interactive: { type: 'list_reply', list_reply: { id, title: '3. Palms Lounge', description: '' } } }));
	assert.deepEqual([row.kind, row.text, row.buttonId], ['TEXT', '3. Palms Lounge', id]);
	assert.equal(commandOf(row, ME), 'answer');
	assert.deepEqual(answerOf(id), { batchId: 'b1', stepId: 'step9', choice: 'v2' });
	assert.equal(commandOf(parsed(received('o', '+256772123456', { type: 'interactive', interactive: { type: 'button_reply', button_reply: { id, title: 'Yes' } } })), ME), null);
	assert.equal(answerOf('rv:b1:step9'), null);
	assert.ok(id.length <= 256, 'WhatsApp’s id limit');
});

// ─── Plans ───────────────────────────────────────────────────────────────

const row = (key: string, date: string, venueName: string, o: Partial<NightRow> = {}): NightRow => ({
	key,
	residencyId: null,
	occurrenceId: key,
	date,
	venueId: `v-${venueName}`,
	venueName,
	eventName: `Night at ${venueName}`,
	startTime: '21:00',
	lineup: ['Vanessa and the Band'],
	billing: null,
	state: 'lead',
	missing: [],
	rotation: [],
	turn: null,
	...o
});
const sug = (id: string, action: SuggestionView['action'], key: string | null, o: Partial<SuggestionView> = {}): SuggestionView => ({
	id,
	contactPhone: '+1',
	key,
	action,
	payload: {},
	confidence: 'LIKELY',
	reason: 'r',
	evidence: [],
	status: 'OPEN',
	...o
});
const newNight = (date: string, venueName: string, venueId: string | null, o: object = {}) => ({
	night: { venueId, venueName, venueAsWritten: venueName, date, repeat: 'once' as const, day: 4, name: null, acts: [], category: 'LIVE_BAND', lead: true, outsideWeek: false, ...o }
});
const VANESSA = { phone: '+1', name: 'Vanessa and the Band', kind: 'act' as const, names: ['Vanessa and the Band'] };

test('a sender’s plan: Accept all takes sure-enough confirms and adds; an off, a clash and anything unsure are asked on their own', () => {
	const rows = [row('pearl', '2026-12-30', 'Pearl Liquors'), row('belle', '2026-12-31', 'Belle Ville'), row('kings', '2027-01-01', 'Kings Park Arena'), row('caf', '2027-01-02', 'Cafesserie')];
	const plan = senderPlan({
		sender: VANESSA,
		rows,
		week: rows,
		suggestions: [
			sug('off', 'OFF', 'pearl', { confidence: 'EXACT' }),
			sug('c1', 'CONFIRM', 'belle'),
			sug('c2', 'CONFIRM', 'kings', { confidence: 'EXACT', payload: { startTime: '22:00', price: 'Entry 20K' } }),
			sug('c3', 'CONFIRM', 'caf', { confidence: 'UNSURE' }),
			sug('a1', 'ADD', null, { payload: newNight('2027-01-03', 'Happy Boys - Nakulabye', 'hb') }),
			sug('done', 'CONFIRM', 'belle', { status: 'ACCEPTED' })
		],
		notes: ['No prices given.']
	})!;
	assert.deepEqual(plan.items.map((x) => [x.id, x.inAll]), [
		['c1', true],
		['c2', true],
		['a1', true],
		['off', false],
		['c3', false]
	]);
	assert.deepEqual(plan.items.map((x) => x.line), [
		'Confirm Thu 31 Dec Belle Ville 21:00',
		'Confirm Fri 1 Jan Kings Park Arena 22:00 · Entry 20K',
		'Add Sun 3 Jan Happy Boys - Nakulabye (lead)',
		'Off Wed 30 Dec Pearl Liquors',
		'Confirm Sat 2 Jan Cafesserie 21:00 (unsure)'
	]);
	assert.deepEqual(senderButtons(plan).map((b) => b.title), ['Accept all (3)', 'One by one', 'Skip sender']);
	assert.equal(
		senderText(plan),
		'Vanessa and the Band · 5\n• Confirm Thu 31 Dec Belle Ville 21:00\n• Confirm Fri 1 Jan Kings Park Arena 22:00 · Entry 20K\n• Add Sun 3 Jan Happy Boys - Nakulabye (lead)\n• Off Wed 30 Dec Pearl Liquors\n• Confirm Sat 2 Jan Cafesserie 21:00 (unsure)\n\nNo prices given.'
	);
	assert.deepEqual(itemMessage(plan, plan.items[3]), { text: 'Mark Wed 30 Dec Pearl Liquors off for Vanessa and the Band?', buttons: [{ choice: 'y', title: 'Yes' }, { choice: 'n', title: 'No' }] });
	assert.deepEqual(itemMessage(plan, plan.items[0]).buttons.map((b) => b.title), ['Confirm', 'Leave']);
	assert.deepEqual(itemMessage(plan, plan.items[2]).buttons.map((b) => b.title), ['Add as lead', 'Leave']);
});

test('a clash: the act’s own night elsewhere that date (its off folded in), or a turn-taking night billing another act; never outside the week', () => {
	const gang = { phone: '+2', name: 'The Gang Band', kind: 'act' as const, names: ['The Gang Band'] };
	const naguru = row('naguru', '2026-12-31', 'Naguru Gardens', { lineup: ['The Gang Band'] });
	const p = senderPlan({
		sender: gang,
		rows: [naguru],
		week: [naguru],
		suggestions: [sug('add', 'ADD', null, { payload: { startTime: '21:00', ...newNight('2026-12-31', 'Palms Arena', null) } }), sug('off', 'OFF', 'naguru', { confidence: 'UNSURE' })],
		notes: []
	})!;
	assert.equal(p.items.length, 1, 'the off is part of the clash, not asked apart');
	assert.deepEqual([p.items[0].kind, p.items[0].clash?.offId, p.items[0].clash?.billsThisAct, p.items[0].inAll], ['clash', 'off', true, false]);
	assert.equal(p.items[0].line, 'The Gang Band says Thu 31 Dec Palms Arena 21:00; register has Naguru Gardens');
	assert.deepEqual(itemMessage(p, p.items[0]).buttons.map((b) => b.title), ['Band’s word', 'Keep register', 'Wednesday call']);
	assert.deepEqual(senderButtons(p).map((b) => b.title), ['One by one', 'Skip sender'], 'no Accept all: nothing in it');

	const yeffe = { phone: '+3', name: 'Yeffe Band', kind: 'act' as const, names: ['Yeffe Band', 'Yeffe'] };
	const arrows = row('arrows', '2026-12-31', 'Arrow’s Bar', { residencyId: 'r', lineup: ['Abeeka Band'], rotation: ['Abeeka Band', 'Yeffe Band'], turn: 'Abeeka Band' });
	const y = senderPlan({ sender: yeffe, rows: [], week: [arrows], suggestions: [sug('k', 'ADD', null, { payload: { startTime: '18:00', ...newNight('2026-12-31', 'Kebab House', 'kebab') } })], notes: [] })!;
	assert.equal(y.items[0].line, 'Yeffe Band says Thu 31 Dec Kebab House 18:00; register has Arrow’s Bar (billing Abeeka Band)');
	assert.equal(y.items[0].clash?.billsThisAct, false);
	// Outside the week: a lead to add, no clash.
	const later = senderPlan({ sender: gang, rows: [naguru], week: [naguru], suggestions: [sug('x', 'ADD', null, { confidence: 'UNSURE', payload: newNight('2026-12-31', 'Palms Arena', null, { outsideWeek: true }) })], notes: [] })!;
	assert.deepEqual([later.items[0].kind, later.items[0].inAll], ['add', false]);
});

test('who comes first: clashes, then most open, then by name; nothing to tap goes in the closing “Also”', () => {
	const s = (name: string, kinds: string[], notes: string[] = []): FlowSender => ({
		phone: name,
		name,
		kind: 'act',
		names: [name],
		notes,
		items: kinds.map((k, i) => ({ id: `${name}${i}`, kind: k as never, key: null, line: k, date: '2026-12-31', inAll: k === 'confirm' }))
	});
	const { tap, also } = flowOrder([s('Lysha', ['confirm', 'confirm']), s('Zawee', [], ['Let me share']), s('Yeffe', ['clash']), s('Revamp', ['confirm', 'confirm', 'confirm']), s('Gang', ['clash'])]);
	assert.deepEqual(tap.map((x) => x.name), ['Gang', 'Yeffe', 'Revamp', 'Lysha']);
	assert.deepEqual(also.map((x) => x.name), ['Zawee']);
	assert.equal(
		doneText({ ...noTally(), applied: 9, call: 1 }, also, 'https://x/review'),
		'Done · applied 9 · left 0 · Wednesday call 1\n\nAlso:\n• Zawee: Let me share\n\nReview: https://x/review'
	);
	assert.match(doneText({ ...noTally(), kept: 2 }, [], 'L'), /^Done · applied 0 · left 0 · Wednesday call 0 · register kept 2\n\nReview: L$/);
	// Flyers to log, and a collector's word: notes, never buttons.
	const romanni = senderPlan({
		sender: { phone: '+9', name: 'ROMANNI', kind: 'collector', names: [] },
		rows: [],
		week: [],
		suggestions: [sug('f1', 'FLYER_LEAD', null, { payload: newNight('2026-12-31', 'Big Mike', null) }), sug('f2', 'FLYER_LEAD', null, { payload: newNight('2027-01-01', 'Cayenne', null) })],
		notes: ['Says Thee Unnamed Band no longer plays at Infinity Hotel.']
	})!;
	assert.deepEqual(romanni.items, []);
	assert.deepEqual(romanni.notes, ['Says Thee Unnamed Band no longer plays at Infinity Hotel.', '2 flyers for Lead from this flyer / Skip, on the page: Thu 31 Dec Big Mike; Fri 1 Jan Cayenne.']);
});

test('the questions: every title 20 characters or fewer; a list only for more than three choices, ten rows at most', () => {
	const one = venueQuestion('Palms Arena', [{ id: 'p', name: 'Palms Lounge', where: 'KOLOLO' }]);
	assert.equal(one.text, 'Is Palms Arena = Palms Lounge (KOLOLO)?');
	assert.deepEqual(one.buttons?.map((b) => b.title), ['That one', 'New venue', 'Leave']);
	assert.equal(one.list, undefined);
	const many = venueQuestion('Palms Arena', Array.from({ length: 8 }, (_, i) => ({ id: `p${i}`, name: `Palms ${i}`, where: null })));
	assert.equal(many.buttons, undefined);
	assert.equal(many.list!.rows.length, 10);
	assert.deepEqual(many.list!.rows.slice(-2).map((r) => r.title), ['New venue', 'Leave']);
	const all = [
		...registerQuestion('Kebab House').buttons,
		...joinQuestion('Happy Boys - Nakulabye', { eventName: 'Sunday Night', date: '2027-01-03', lineup: ['Zawee Band'] }, true).buttons,
		...clashOffQuestion('Thu 31 Dec Naguru Gardens', 'The Gang Band').buttons,
		...senderButtons({ phone: '', name: '', kind: 'act', names: [], notes: [], items: Array.from({ length: 99 }, (_, i) => ({ id: `${i}`, kind: 'confirm' as const, key: null, line: '', date: '', inAll: true })) }),
		{ title: GO_TITLE }
	];
	for (const b of all) assert.ok(b.title.length <= 20, b.title);
	assert.deepEqual(registerQuestion('Kebab House').buttons.map((b) => b.title), ['Chill', 'Social', 'High-Energy']);
	assert.deepEqual(joinQuestion('X', { eventName: 'N', date: '2027-01-03', lineup: [] }, false).buttons.map((b) => b.title), ['Separate night', 'Leave'], 'no joining a night whose acts take turns');
});

test('close matches for a new venue: a shared distinctive word, never “bar” or “lounge”; a place that disagrees rules one out', () => {
	const v = (id: string, name: string, zoneName: string | null, areas: string[] = []) => ({ id, name, zoneName, areas, location: null });
	const venues = [v('a', 'Palms Lounge', 'KOLOLO', ['Kololo']), v('b', 'The Palms Hoima', 'UPCOUNTRY', ['Hoima']), v('c', 'Arena Bar', 'CBD'), v('d', 'Sky Lounge', 'KOLOLO'), v('e', 'Palm Springs', null)];
	assert.deepEqual(venueMatches('Palms Arena', 'Kololo', venues).map((x) => x.id), ['a']);
	assert.deepEqual(venueMatches('Palms Arena', null, venues).map((x) => x.id).sort(), ['a', 'b']);
	assert.deepEqual(venueMatches('Mediterraneo', null, venues), []);
});

test('a new venue’s location is the band’s own words: found in their message and taken from it exactly, or nothing', () => {
	const said = ['Thursday 31st Palms Arena, Namugongo - off Serwanga Musoke Rd 9pm'];
	assert.equal(locationSaid('Namugongo - off Serwanga Musoke Rd', said), 'Namugongo - off Serwanga Musoke Rd');
	assert.equal(locationSaid('namugongo – off serwanga  musoke rd', said), 'Namugongo - off Serwanga Musoke Rd', 'case, spacing and dash style aside: their text');
	assert.equal(locationSaid('Namugongo - off Serwanga Musoke Rd.', said), 'Namugongo - off Serwanga Musoke Rd', 'a stray full stop at the end');
	assert.equal(locationSaid('Namugongo', said), 'Namugongo');
	for (const reworded of ['Namugongo, off Serwanga Musoke Road', 'off Serwanga Musoke Road, Namugongo', 'Namugongo Kira', 'Namugon', 'Serwanga Musoke Rd 9pm Friday'])
		assert.equal(locationSaid(reworded, said), null, reworded);
	assert.equal(locationSaid(null, said), null);
	assert.equal(locationSaid('  ', said), null);
	assert.equal(locationSaid('Kololo (opposite Acacia Mall)', ['Saturday Sky Lounge, Kololo (opposite Acacia Mall)']), 'Kololo (opposite Acacia Mall)', 'brackets are text, not a pattern');
});
