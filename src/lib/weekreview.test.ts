// node --test src/lib/weekreview.test.ts — the WhatsApp week review's rules, in memory.
// No database: the writes are recorded by a fake (settle.ts is passed in for real).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
	blockSettled,
	defaultWeek,
	initialChoice,
	leadNight,
	marker,
	planApply,
	refusal,
	rowsFor,
	sourceOf,
	strongestWhy,
	suggestionLine,
	weekWindow,
	whyUnconfirmed,
	writeAction,
	type MarkerContext,
	type NightRow,
	type Sender,
	type Settlement,
	type Writes
} from './inbox/weekreview.ts';

const WEEK = '2026-12-14'; // a Monday
const night = (o: Partial<NightRow> & { key: string }): NightRow => ({
	residencyId: null, occurrenceId: o.key, date: '2026-12-18', venueId: 'villa', venueName: 'The Villa', eventName: o.key, startTime: '21:00',
	lineup: [], billing: null, state: 'lead', missing: [], ...o
});
const act: Sender = { phone: '+256700000001', kind: 'act', id: 'revamp', name: 'Revamp Band', names: ['Revamp Band', 'Revamp'], person: 'Moses', personRole: 'BAND_LEADER', via: 'contact' };
const venue: Sender = { phone: '+256700000002', kind: 'venue', id: 'villa', name: 'The Villa', names: [], person: 'Sarah', personRole: 'OWNER', via: 'contact' };

const rows = [
	night({ key: 'villa-fri|2026-12-18', residencyId: 'villa-fri', occurrenceId: null, lineup: ['Revamp Band'] }),
	night({ key: 'villa-sat-oneoff', date: '2026-12-19', lineup: ['DJ Shiru'] }),
	night({ key: 'kololo-gig', venueId: 'kololo', venueName: 'Kololo Hall', lineup: ['revamp'] }) // an alias, another venue
];

test('the week: Monday to Sunday, default this week; replies count from the Sunday before to the end of this Sunday (Kampala)', () => {
	assert.equal(defaultWeek('2026-12-17'), '2026-12-14'); // a Thursday
	assert.equal(defaultWeek('2026-12-14'), '2026-12-14');
	assert.equal(defaultWeek('2026-12-20'), '2026-12-14'); // its Sunday
	const { from, to } = weekWindow(WEEK);
	assert.equal(from.toISOString(), '2026-12-12T21:00:00.000Z'); // Sun 13 Dec, 00:00 EAT
	assert.equal(to.toISOString(), '2026-12-20T21:00:00.000Z'); //   Mon 21 Dec, 00:00 EAT (exclusive)
});

test('an act gets every night billing it, at any venue; a venue every night of its own, whoever is billed', () => {
	// Same night, same time: by venue name.
	assert.deepEqual(rowsFor(act, rows).map((r) => r.key), ['kololo-gig', 'villa-fri|2026-12-18']);
	assert.deepEqual(rowsFor(venue, rows).map((r) => r.key), ['villa-fri|2026-12-18', 'villa-sat-oneoff']);
});

test('claim rules: an act settles only nights billing it; a venue only its own, from a number attached with a person', () => {
	assert.equal(refusal(act, rows[0], 'CONFIRM'), null);
	assert.match(refusal(act, rows[1], 'CONFIRM')!, /isn’t billed/); // can't confirm a night it isn't on
	assert.match(refusal(act, rows[1], 'OFF')!, /isn’t billed/);
	assert.equal(refusal(act, rows[1], 'LEAVE'), null); // leaving writes nothing
	assert.match(refusal(act, rows[2], 'REMOVE')!, /standing night/);
	assert.equal(refusal(venue, rows[1], 'TIME'), null);
	assert.match(refusal(venue, rows[2], 'CONFIRM')!, /isn’t at/);
	assert.match(refusal({ ...venue, via: 'register' }, rows[1], 'CONFIRM')!, /only add leads/); // a booking line
	assert.match(refusal({ ...venue, person: null }, rows[1], 'CONFIRM')!, /only add leads/);
	assert.match(refusal(venue, rows[1], 'REMOVE')!, /can’t/);
	assert.deepEqual([sourceOf(act), sourceOf(venue), sourceOf({ ...venue, personRole: 'MANAGER' }), sourceOf({ ...venue, personRole: null })], ['ACT', 'OWNER', 'MANAGER', 'MANAGER']);
});

test('a night added from a reply is always a lead; an act’s comes billed with the act', () => {
	const a = leadNight(act, { weekly: false, day: null, date: '2026-12-19', startTime: null, eventName: null });
	assert.deepEqual([a.how.confirmed, a.how.source, a.lineup, a.eventName, a.recurrence], [null, 'ACT', ['Revamp Band'], 'Revamp Band', 'ONE_OFF']);
	const v = leadNight(venue, { weekly: true, day: 5, date: null, startTime: '20:00', eventName: 'Jazz Fridays' });
	assert.deepEqual([v.how.confirmed, v.how.source, v.lineup, v.dayOfWeek, v.recurrence], [null, 'OWNER', [], 5, 'WEEKLY']);
});

test('each action goes to its settle.ts write — and Leave to none', async () => {
	const calls: string[] = [];
	const rec = (name: string) => async (...args: unknown[]) => void calls.push(`${name} ${JSON.stringify(args.slice(1))}`);
	const w: Writes<null> = {
		confirmNight: rec('confirm'), setTime: rec('time'), setDatePrices: rec('prices'), setDateLineup: rec('lineup'), cancelDate: rec('cancel'), removeFromStandingLineup: rec('remove')
	};
	const standing = rows[0];
	const write = (action: Parameters<typeof writeAction>[3]['action'], value = '', scope: 'date' | 'standing' = 'date') => writeAction(null, w, standing, { action, value, scope, prices: [{ label: 'Entry', amount: 20000, timing: null, perTable: false }] }, act);
	assert.deepEqual(await write('CONFIRM'), { startTime: '21:00', lineup: ['Revamp Band'] });
	await write('TIME', '22:00', 'standing');
	await write('PRICE', 'Entry 20K');
	assert.deepEqual(await write('LINEUP', 'Revamp Band, DJ X'), { startTime: '21:00', lineup: ['Revamp Band', 'DJ X'] });
	await write('OFF');
	await write('REMOVE');
	const before = calls.length;
	assert.equal(await write('LEAVE'), null);
	assert.equal(calls.length, before); // Leave writes nothing
	const ref = '{"residencyId":"villa-fri","date":"2026-12-18"}';
	assert.deepEqual(calls, [
		`confirm [${ref}]`, // a plain confirm: the standing confirmation, no dated row
		`time [${ref},"22:00","standing"]`,
		`confirm [${ref}]`,
		`prices [${ref},[{"label":"Entry","amount":20000,"timing":null,"perTable":false}]]`,
		`lineup [${ref},["Revamp Band","DJ X"]]`,
		`cancel [${ref}]`,
		'remove ["villa-fri",["Revamp Band","Revamp"]]'
	]);
	// A one-off's write goes to its own row.
	calls.length = 0;
	await writeAction(null, w, rows[1], { action: 'TIME', value: '23:00', scope: 'standing' }, venue);
	assert.deepEqual(calls, ['time [{"occurrenceId":"villa-sat-oneoff"},"23:00","date"]', 'confirm [{"occurrenceId":"villa-sat-oneoff"}]']);
});

test('Apply writes only ticked rows with an action', () => {
	const plan = planApply([
		{ key: 'a', action: 'CONFIRM', value: '', scope: 'date', ticked: true },
		{ key: 'b', action: 'TIME', value: ' 22:00 ', scope: 'standing', ticked: false }, // chosen, not ticked
		{ key: 'c', action: null, value: '', scope: 'date', ticked: true }, // ticked, nothing chosen
		{ key: 'd', action: 'LEAVE', value: '', scope: 'date', ticked: true }
	]);
	assert.deepEqual(plan.map((p) => [p.key, p.action]), [['a', 'CONFIRM'], ['d', 'LEAVE']]);
});

// ─── Markers ─────────────────────────────────────────────────────────────
const ctx = (settlements: Settlement[], o: Partial<MarkerContext> = {}): MarkerContext => ({
	settlements,
	actPhones: new Map([['revamp', [act.phone]]]),
	actByName: new Map([['revamp band', 'revamp'], ['revamp', 'revamp']]),
	actNames: new Map([['revamp', act.names]]),
	venueReplied: new Map([['villa', [venue.phone]]]),
	...o
});
const said = (who: Sender, key: string, value: Settlement['value'], action: Settlement['action'] = 'CONFIRM'): Settlement => ({ senderPhone: who.phone, senderKind: who.kind, key, action, value });
const fri = rows[0];

test('markers on a venue’s row: the act confirmed, is silent, disagrees — or the venue confirmed with no act named', () => {
	assert.deepEqual(marker(venue, fri, ctx([said(act, fri.key, { startTime: '21:00', lineup: ['Revamp Band'] })])), { who: 'act says', status: 'confirmed' });
	assert.deepEqual(marker(venue, fri, ctx([])), { who: 'act says', status: 'silent', detail: 'no reply this week' });
	assert.deepEqual(marker(venue, fri, ctx([], { actPhones: new Map() })), { who: 'act says', status: 'silent', detail: 'no number on file' });
	const d = marker(venue, fri, ctx([said(act, fri.key, { startTime: '22:00', lineup: ['Revamp Band'] }), said(venue, fri.key, { startTime: '21:00', lineup: ['Revamp Band'] })]));
	assert.deepEqual(d, { who: 'act says', status: 'disagrees', detail: 'act says 22:00, venue says 21:00' });
	const unnamed = night({ key: 'villa-sun', lineup: [] });
	assert.deepEqual(marker(venue, unnamed, ctx([said(venue, 'villa-sun', { startTime: '20:00', lineup: [] })])), { who: 'act says', status: 'ask the act' });
});

test('markers on an act’s row, once its venue has replied: venue says confirmed, silent, or disagrees', () => {
	assert.equal(marker(act, fri, ctx([], { venueReplied: new Map() })), null); // venue hasn't replied: nothing to say
	assert.deepEqual(marker(act, fri, ctx([said(venue, fri.key, { startTime: '21:00', lineup: ['Revamp Band'] })])), { who: 'venue says', status: 'confirmed' });
	assert.equal(marker(act, fri, ctx([]))?.status, 'silent');
	const d = marker(act, fri, ctx([said(venue, fri.key, { startTime: '21:00', lineup: ['DJ Shiru'] }), said(act, fri.key, { startTime: '21:00', lineup: ['Revamp Band'] })]));
	assert.deepEqual([d?.status, d?.detail], ['disagrees', 'venue bills DJ Shiru']);
});

// ─── Why a night is still a lead ─────────────────────────────────────────
test('why unconfirmed: left, left out, no reply — and nothing once it is settled', () => {
	const replied = new Set([act.phone]);
	const messaged = new Set([act.phone]);
	const none = new Set<string>();
	assert.equal(whyUnconfirmed(fri, [act.phone], replied, messaged, [said(act, fri.key, null, 'LEAVE')]), 'left');
	// Messaged, nothing back: no reply.
	assert.equal(whyUnconfirmed(fri, [act.phone], none, messaged, []), 'no reply');
	// Never messaged this week: just a lead, no label.
	assert.equal(whyUnconfirmed(fri, [act.phone], none, none, []), null);
	assert.equal(whyUnconfirmed(fri, [], none, none, []), null); // nobody on file for it at all
	// Messaged, replied, block applied, this night untouched: left out.
	assert.equal(whyUnconfirmed(fri, [act.phone], replied, messaged, [said(act, rows[2].key, null)]), 'left out');
	// Replied, block not applied yet: still to review — nothing left out, and it isn't "no reply".
	assert.equal(whyUnconfirmed(fri, [act.phone], replied, messaged, []), null);
	assert.equal(whyUnconfirmed(fri, [act.phone], replied, messaged, [said(act, rows[2].key, null, 'ADD')]), null); // adding a night isn't an Apply
	// Another sender's Apply doesn't make it this sender's leaving-out.
	assert.equal(whyUnconfirmed(fri, [act.phone], replied, messaged, [said(venue, rows[1].key, null)]), null);
	// Two voices (the call lists): one applied and skipped it → left out, though the other hasn't been reviewed…
	assert.equal(whyUnconfirmed(fri, [venue.phone, act.phone], new Set([act.phone, venue.phone]), none, [said(venue, rows[1].key, null)]), 'left out');
	// …and the venue messaged and silent while the act's reply waits: no reply.
	assert.equal(whyUnconfirmed(fri, [venue.phone, act.phone], replied, new Set([venue.phone, act.phone]), []), 'no reply');
	assert.equal(whyUnconfirmed({ ...fri, state: 'confirmed' }, [act.phone], none, messaged, []), null);
	assert.equal(strongestWhy(['no reply', 'left out', null]), 'left out');
	assert.equal(strongestWhy(['no reply', 'left']), 'left');
	assert.equal(blockSettled([fri], act.phone, [said(act, fri.key, null, 'LEAVE')]), true); // deliberately left counts
	assert.equal(blockSettled([fri, rows[2]], act.phone, [said(act, fri.key, null)]), false);
});

// ─── Stage 2's hook ──────────────────────────────────────────────────────
test('a suggestion renders as a line and pre-ticks its row when it says to; none leaves the row unchosen', () => {
	const s = { action: 'TIME' as const, value: '22:00', reason: 'the act says doors at ten', tick: true };
	assert.equal(suggestionLine(s), 'Suggested: confirm + time 22:00 · the act says doors at ten');
	assert.deepEqual(initialChoice(fri, s), { key: fri.key, action: 'TIME', value: '22:00', scope: 'date', ticked: true });
	assert.equal(initialChoice(fri, { ...s, tick: false }).ticked, false);
	assert.deepEqual(initialChoice(fri, null), { key: fri.key, action: null, value: '', scope: 'date', ticked: false });
});
