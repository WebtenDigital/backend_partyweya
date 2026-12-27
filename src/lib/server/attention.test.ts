// node --test: which senders need me (/inbox/week's filter and the WhatsApp summary share it).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { attentionLine, attentionOf, byAttention, counts, matchesSearch, reviewLink, showOf, unattached } from '../inbox/attention.ts';
import type { RunView, SuggestionView } from '../inbox/suggest.ts';

let n = 0;
const sug = (o: Partial<SuggestionView> = {}): SuggestionView => ({
	id: `s${++n}`,
	contactPhone: '+1',
	key: 'k1',
	action: 'CONFIRM',
	payload: {},
	confidence: 'EXACT',
	reason: '',
	evidence: [],
	status: 'OPEN',
	...o
});
const run = (o: Partial<RunView> = {}): RunView => ({ id: 'r', at: '2026-12-23T07:00:00.000Z', notes: [], error: null, stale: false, mediaOmitted: 0, ...o });
const rows = [{ key: 'k1' }, { key: 'k2' }];
const read = run(); // read, nothing since

test('plain confirms only: Ready, each the row it ticks', () => {
	const a = attentionOf({ rows, run: read, suggestions: [sug(), sug({ key: 'k2' })] });
	assert.deepEqual([a.state, a.need, a.plain.map((p) => p.key)], ['ready', 0, ['k1', 'k2']]);
	assert.equal(attentionLine(a), '2 ready');
});

test('anything else open needs me: a time, an Off, unsure, a new night, a flyer — and a plain confirm beside it stays plain', () => {
	for (const other of [sug({ key: 'k2', payload: { startTime: '21:00' } }), sug({ key: 'k2', action: 'OFF' }), sug({ key: 'k2', confidence: 'UNSURE' }), sug({ key: null, action: 'ADD' }), sug({ key: null, action: 'FLYER_LEAD' })]) {
		const a = attentionOf({ rows, run: read, suggestions: [sug(), other] });
		assert.deepEqual([a.state, a.need, a.plain.length], ['needs', 1, 1], other.action);
	}
	assert.equal(attentionLine(attentionOf({ rows, run: read, suggestions: [sug({ action: 'OFF' }), sug({ key: 'k2', action: 'OFF' })] })), '2 need you');
	// Two open on one row: neither arrives ticked, so both need me.
	assert.deepEqual([attentionOf({ rows, run: read, suggestions: [sug(), sug({ action: 'PRICE', payload: { price: '20K' } })] }).need], [2]);
});

test('a "For YSM" note needs me until something is applied after the read', () => {
	const r = run({ notes: ['Asked about New Year'] });
	assert.deepEqual([attentionOf({ rows, suggestions: [], run: r }).state, attentionOf({ rows, suggestions: [], run: r }).need], ['needs', 1]);
	assert.equal(attentionOf({ rows, suggestions: [], run: r, appliedAt: '2026-12-23T08:00:00.000Z' }).state, 'done');
	assert.equal(attentionOf({ rows, suggestions: [], run: r, appliedAt: '2026-12-23T06:00:00.000Z' }).state, 'needs', 'applied before the read: the note is newer');
	const failed = attentionOf({ rows, suggestions: [], run: { ...r, error: 'timeout' } });
	assert.deepEqual([failed.state, failed.note, failed.read, attentionLine(failed)], ['needs', false, 'failed', 'couldn’t read — retry'], 'a failed read has no notes, and needs a retry');
});

test('an unattached venue: every open suggestion needs me, none arrives as plain', () => {
	const a = attentionOf({ rows, run: read, suggestions: [sug()], unattached: true });
	assert.deepEqual([a.state, a.need, a.plain.length], ['needs', 1, 0]);
	assert.equal(unattached({ kind: 'venue', via: 'register', person: 'Sam' }), true);
	assert.equal(unattached({ kind: 'venue', via: 'contact', person: null }), true);
	assert.equal(unattached({ kind: 'venue', via: 'contact', person: 'Sam' }), false);
	assert.equal(unattached({ kind: 'act', via: 'register', person: null }), false);
});

test('done: nothing open, decided or stale — "applied 00:36 · via WhatsApp" or "nothing to do"', () => {
	const a = attentionOf({ rows, run: read, suggestions: [sug({ status: 'ACCEPTED' }), sug({ status: 'STALE' })] });
	assert.equal(a.state, 'done');
	assert.equal(attentionLine(a), 'nothing to do');
	assert.equal(attentionLine(a, { at: '2026-12-26T21:36:47.000Z', via: 'WhatsApp' }), 'applied 00:36 · via WhatsApp');
});

test('order: Needs you, Ready, Done; by name within each, collectors among them', () => {
	const list = [
		{ state: 'done' as const, name: 'Bada Bing' },
		{ state: 'needs' as const, name: 'Zawee Band' },
		{ state: 'ready' as const, name: 'Kigozi Band' },
		{ state: 'needs' as const, name: 'ROMANNI' },
		{ state: 'needs' as const, name: 'fauti Band' }
	].sort(byAttention);
	assert.deepEqual(list.map((x) => x.name), ['fauti Band', 'ROMANNI', 'Zawee Band', 'Kigozi Band', 'Bada Bing']);
	assert.deepEqual(counts(list.map((x) => x.state)), { needs: 3, ready: 1, all: 5 });
});

test('the view from the URL, the search, the WhatsApp link', () => {
	assert.deepEqual([showOf(null), showOf('ready'), showOf('all'), showOf('bogus')], ['needs', 'ready', 'all', 'needs']);
	assert.equal(matchesSearch('villa', ['D Maestroz Band', 'Fri night at The Villa', 'The Villa']), true);
	assert.equal(matchesSearch('  VILLA ', ['Vipi Band', 'Georgia Hotel']), false);
	assert.equal(matchesSearch('', ['anyone']), true);
	assert.equal(reviewLink('https://backend.partyweya.com', '2026-12-21'), 'https://backend.partyweya.com/inbox/week?week=2026-12-21&show=needs');
});

test('not read yet, or new messages since the read: needs me, and says why', () => {
	const unread = attentionOf({ rows, suggestions: [] });
	assert.deepEqual([unread.state, unread.read, attentionLine(unread)], ['needs', 'unread', 'not read yet']);
	const stale = attentionOf({ rows, suggestions: [sug({ status: 'STALE' })], run: run({ stale: true }) });
	assert.deepEqual([stale.state, stale.read, attentionLine(stale)], ['needs', 'stale', 'new messages — re-read']);
	const both = attentionOf({ rows, suggestions: [sug({ action: 'OFF' })], run: run({ stale: true }) });
	assert.equal(attentionLine(both), '1 needs you · new messages — re-read');
	// Read since, nothing new: back to what the suggestions say.
	assert.equal(attentionOf({ rows, suggestions: [sug()], run: read }).state, 'ready');
});
