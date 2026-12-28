// The words of a WhatsApp location offered as a venue's pin (lib/inbox/locations.ts).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { LOCATION_BROADCAST, locationLines, pinAck, pinOutcome, pinQuestion, zoneWords, type PinPreview } from './inbox/locations.ts';

const clear = { zone: 'KOLOLO', candidates: ['KOLOLO'], lines: [] };
const near = { zone: 'KOLOLO', candidates: ['KOLOLO', 'MULAGO–MAKERERE'], lines: [{ zone: 'MULAGO–MAKERERE', metres: 24 }] };
const none = { zoneName: null, zoneSource: null, nearLine: [] };
const p = (o: Partial<PinPreview>): PinPreview => ({ venueName: 'Arrow’s Bar', lat: 0.329, lng: 32.59, at: clear, before: none, after: { zoneName: 'KOLOLO', zoneSource: 'COMPUTED', nearLine: [] }, replaces: null, place: null, ...o });

test('the question: venue, the zone it gives, what Yes would do, the map link; [Yes] [No]', () => {
	const q = pinQuestion(p({ place: 'Arrow’s Bar, Kira Rd' }));
	assert.equal(q.text, 'Set as pin for Arrow’s Bar? KOLOLO\nShared: Arrow’s Bar, Kira Rd\nPuts it in KOLOLO.\nhttps://www.google.com/maps/search/?api=1&query=0.329,32.59');
	assert.deepEqual(q.buttons.map((b) => b.title), ['Yes', 'No']);
	assert.equal(zoneWords(near), 'KOLOLO or MULAGO–MAKERERE — near the line');
	assert.equal(zoneWords({ zone: null, candidates: [], lines: [] }), 'no zone (outside every district)');
});

test('what Yes would do: the pin rules, said before the tap', () => {
	const computed = { zoneName: 'KOLOLO', zoneSource: 'COMPUTED' as const, nearLine: [] };
	assert.deepEqual(pinOutcome(p({ before: computed })), ['Its zone stays KOLOLO.']);
	assert.deepEqual(pinOutcome(p({ before: { ...computed, zoneName: 'NAKAWA' } })), ['Moves it from NAKAWA to KOLOLO.']);
	assert.deepEqual(pinOutcome(p({ before: { zoneName: 'NAKAWA', zoneSource: null, nearLine: [] }, after: { zoneName: 'NAKAWA', zoneSource: null, nearLine: [] } })), [
		'Its zone stays NAKAWA; the pin says KOLOLO, so it goes on Pin disagrees.'
	]);
	assert.deepEqual(pinOutcome(p({ before: { zoneName: 'NAKAWA', zoneSource: 'OVERRIDE', nearLine: [] }, after: { zoneName: 'NAKAWA', zoneSource: 'OVERRIDE', nearLine: [] } })), [
		'Its zone stays NAKAWA (set by hand); the pin says KOLOLO.'
	]);
	assert.deepEqual(pinOutcome(p({ at: near, after: { zoneName: null, zoneSource: null, nearLine: near.candidates } })), [
		'Near the line (24 m from MULAGO–MAKERERE): the zone is left for you to pick on the page.'
	]);
	assert.deepEqual(pinOutcome(p({ at: near, before: { zoneName: 'KOLOLO', zoneSource: null, nearLine: [] }, after: { zoneName: 'KOLOLO', zoneSource: null, nearLine: near.candidates } })), [
		'Near the line (24 m from MULAGO–MAKERERE): its zone stays KOLOLO, flagged for you to pick on the page.'
	]);
	assert.deepEqual(pinOutcome(p({ at: { zone: null, candidates: [], lines: [] }, after: none })), ['It’s outside every district on the map — check it before saying yes.']);
	assert.deepEqual(pinOutcome(p({ replaces: { source: 'MANUAL', metres: 340 } })), ['Puts it in KOLOLO.', 'Replaces its pin from a pasted pin, 340 m away.']);
});

test('the ✓ after the tap, the summary lines, and the broadcast', () => {
	assert.equal(pinAck('Arrow’s Bar', 'SET', { zoneName: 'KOLOLO', zoneSource: 'COMPUTED', nearLine: [] }), 'Pin set: Arrow’s Bar → KOLOLO');
	assert.equal(pinAck('Arrow’s Bar', 'SET', { zoneName: null, zoneSource: null, nearLine: ['KOLOLO', 'MULAGO–MAKERERE'] }), 'Pin set: Arrow’s Bar — near the line, zone for you on the page');
	assert.equal(pinAck('Arrow’s Bar', 'NO'), 'Pin not set: Arrow’s Bar');
	assert.deepEqual(locationLines(['Arrow’s Bar', 'Kebab House'], 1), ['2 locations to set as pins (Arrow’s Bar, Kebab House).', '1 location from a number with no single venue — pick the venue on the page.']);
	assert.deepEqual(locationLines([], 0), []);
	assert.ok(!LOCATION_BROADCAST.includes('\n'), 'one line');
});
