// node --test src/lib/server/suggest.test.ts — the stage-2 server checks, no database, no API.
// The fixes from the first production run (21 Dec): tiered prices, one new
// venue suggested twice, and a town overruled by a near match.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkOutput, type CheckContext, type Checked } from './suggest/check.ts';
import { unifyNewVenues, sameNewVenue } from './suggest/newvenues.ts';
import { newVenueName, placeAgrees, townsIn } from './suggest/place.ts';
import type { RawNight, RawOutput, RawSuggestion } from './suggest/schema.ts';

const WEEK = '2026-12-21'; // a Monday; Friday is the 25th, Saturday the 26th

// ─── Places ─────────────────────────────────────────────────────────────

test('a town named must agree with the venue: Hoima is not Kololo, and an upcountry town never matches Kampala on name alone', () => {
	const kla = { name: "Arrow's Bar", zone: 'KOLOLO', division: 'Nakawa', areas: ['Kololo'], location: 'Kololo, Kampala' };
	const hoima = { name: "Arrow's Bar & Restaurant", zone: 'UPCOUNTRY', areas: ['Hoima'], location: 'Kijungu Rd., Hoima City' };
	assert.equal(placeAgrees('Hoima', kla), false);
	assert.equal(placeAgrees('Hoima', hoima), true);
	assert.equal(placeAgrees('Kololo', kla), true);
	assert.equal(placeAgrees('Kampala', kla), true);
	assert.equal(placeAgrees('Kampala', hoima), false, 'Kampala isn’t an upcountry venue');
	for (const town of ['Jinja', 'Mbarara', 'Masaka', 'Gulu', 'Entebbe']) assert.equal(placeAgrees(town, kla), false, town);
	assert.equal(placeAgrees('Kololo', { name: 'Somewhere' }), null, 'a venue with no place on file can’t disagree with a Kampala area');
	assert.equal(placeAgrees('Hoima', { name: 'Somewhere' }), false, '…but an upcountry town needs the venue to be there');
});

test('a road named after a town is not the town', () => {
	assert.deepEqual(townsIn('Arrows bar Hoima'), ['Hoima']);
	assert.deepEqual(townsIn('The Villa, off Hoima Rd.'), []);
	assert.deepEqual(townsIn('Entebbe Road, Kajjansi'), []);
	assert.deepEqual(townsIn('Jinja-Kampala highway, Mukono'), ['Mukono']);
});

test('a new venue is written as the sender wrote it, with its town', () => {
	assert.equal(newVenueName('Arrows bar Hoima', 'Hoima'), 'Arrows Bar, Hoima');
	assert.equal(newVenueName("Arrow's bar", 'Hoima'), "Arrow's Bar, Hoima");
	assert.equal(newVenueName('Arrows Bar, Hoima', 'Hoima'), 'Arrows Bar, Hoima');
});

// ─── checkOutput ────────────────────────────────────────────────────────

const none = { startTime: '21:00', endTime: null, price: null, lineup: [], offer: null, night: null, flyer: null };
const night = (o: Partial<RawNight>): RawNight => ({ venueName: '', venueMatch: null, venuePlace: null, date: '2026-12-25', repeat: 'once', name: null, acts: [], category: 'LIVE_BAND', ...o });
const add = (n: Partial<RawNight>, o: Partial<RawSuggestion['payload']> = {}): RawSuggestion => ({
	action: 'ADD',
	target: null,
	payload: { ...none, ...o, night: night(n) },
	confidence: 'EXACT',
	reason: 'they said so',
	evidence: ['M1']
});
const ctx = (text: string): CheckContext => ({
	week: WEEK,
	kind: 'act',
	sender: { phone: '+999200000014', kind: 'act', id: 'act-ndere', name: 'Ndere Groove', names: ['Ndere Groove'], person: 'Paul', personRole: 'MANAGER', via: 'contact' },
	nights: [],
	messages: new Map([['M1', { id: 'msg-1', from: 'sender' as const, mediaId: null, text }]]),
	venues: [
		{ id: 'v-arrow', name: "Arrow's Bar", zone: 'KOLOLO', division: 'Nakawa', areas: ['Kololo'], location: 'Kololo' },
		{ id: 'v-silk', name: 'Club Silk', zone: 'INDUSTRIAL AREA', areas: ['Industrial Area'], location: 'Industrial Area' }
	]
});
const run = (text: string, ...s: RawSuggestion[]) => checkOutput({ suggestions: s, forYsm: [] } as RawOutput, ctx(text));

test('"Arrows bar Hoima" with a Kampala Arrow’s Bar on the list: a new venue, a lead, UNSURE — and the reason says why', () => {
	const text = 'Friday – Arrow’s bar 9pm\nSaturday – Arrows bar Hoima 9pm';
	const { kept } = run(text, add({ venueName: 'Arrows bar Hoima', venueMatch: "Arrow's Bar", date: '2026-12-26' }));
	assert.equal(kept.length, 1);
	const n = kept[0].payload.night!;
	assert.equal(n.venueId, null);
	assert.equal(n.venueName, 'Arrows Bar, Hoima');
	assert.equal(n.lead, true);
	assert.equal(kept[0].confidence, 'UNSURE');
	assert.match(kept[0].reason, /Looked like Arrow's Bar \(KOLOLO\), but the message says Hoima/);
});

test('the town is caught from the message even when the model leaves it out of the venue name', () => {
	const text = 'Friday – Arrow’s bar 9pm\nSaturday – Arrows bar Hoima 9pm';
	const { kept } = run(text, add({ venueName: 'Arrows bar', venueMatch: "Arrow's Bar", date: '2026-12-26' }));
	assert.equal(kept[0].payload.night!.venueId, null);
	assert.equal(kept[0].payload.night!.venueName, 'Arrows Bar, Hoima');
	assert.equal(kept[0].confidence, 'UNSURE');
});

test('"Arrow’s bar" with no town still matches Arrow’s Bar — even when another line of the same message says Hoima', () => {
	const text = 'Friday – Arrow’s bar 9pm\nSaturday – Arrows bar Hoima 9pm';
	const { kept } = run(text, add({ venueName: 'Arrow’s bar', venueMatch: "Arrow's Bar", date: '2026-12-25' }));
	assert.equal(kept[0].payload.night!.venueId, 'v-arrow');
	assert.equal(kept[0].payload.night!.venueName, "Arrow's Bar");
	assert.equal(kept[0].payload.night!.lead, false);
	assert.equal(kept[0].confidence, 'EXACT');
	const alone = run('Friday – Arrow’s bar 9pm', add({ venueName: 'Arrow’s bar', venueMatch: "Arrow's Bar" }));
	assert.equal(alone.kept[0].payload.night!.venueId, 'v-arrow');
});

test('a place the model names that agrees with the venue keeps the match', () => {
	const { kept } = run('Friday Arrows bar Kololo', add({ venueName: 'Arrows bar Kololo', venueMatch: "Arrow's Bar", venuePlace: 'Kololo' }));
	assert.equal(kept[0].payload.night!.venueId, 'v-arrow');
});

test('prices: tiers kept with their labels, and a table is never the entry', () => {
	const tiers = run('Adults 125K; Kids (4-10yrs) 75K', add({ venueName: 'Club Silk', venueMatch: 'Club Silk' }, { price: 'Adults 125K; Kids (4-10yrs) 75K' }));
	assert.equal(tiers.kept[0].payload.price, 'Adults 125K; Kids 4–10 75K');
	const tables = run('Entry 20k, table of 8 300k', add({ venueName: 'Club Silk', venueMatch: 'Club Silk' }, { price: 'Entry 20k, table of 8 300k' }));
	assert.equal(tables.kept[0].payload.price, 'Entry 20K; Table of 8 300K');
	const sizeOnly = run('seats 8', add({ venueName: 'Club Silk', venueMatch: 'Club Silk' }, { price: 'seats 8' }));
	assert.equal(sizeOnly.kept[0].payload.price, undefined, 'a table size is no price: left out, the night stands');
	assert.match(sizeOnly.notes.join(' '), /price “seats 8” left out/);
});

// ─── One new venue, one spelling ────────────────────────────────────────

test('Jayden Leisure Gardens and a close misspelling are one new venue; a different town is not', () => {
	assert.ok(sameNewVenue('Jayden Leisure Gardens', 'Jaiden Leisure Garden'));
	assert.ok(sameNewVenue('Jayden Leisure Gardens', 'jayden leisure gardens, '));
	assert.ok(!sameNewVenue('Jayden Leisure Gardens', 'Jayden Hotel'), 'one word in common is a question, not the same venue');
	assert.ok(!sameNewVenue('Arrows Bar, Hoima', 'Arrows Bar, Jinja'));
});

const newVenue = (venueName: string, date: string, startTime = '20:00'): Checked => ({
	action: 'ADD',
	key: null,
	residencyId: null,
	occurrenceId: null,
	date,
	payload: { startTime, night: { venueId: null, venueName, venueAsWritten: venueName, date, repeat: 'once', day: 0, name: null, acts: [], category: null, lead: true, outsideWeek: false } },
	confidence: 'UNSURE',
	reason: 'said so',
	evidenceMessageIds: ['m']
});

test('a misspelling in another open suggestion this week takes that suggestion’s spelling, noted in the reason', () => {
	const { kept, notes } = unifyNewVenues([newVenue('Jaiden Leisure Garden', '2026-12-26')], ['Jayden Leisure Gardens']);
	assert.equal(kept[0].payload.night!.venueName, 'Jayden Leisure Gardens');
	assert.match(kept[0].reason, /written “Jaiden Leisure Garden”; the same new venue as “Jayden Leisure Gardens” in another suggestion this week/);
	assert.deepEqual(notes, []);
});

test('within one read: the clearest spelling wins; different days keep both nights, the same night once', () => {
	const { kept, notes } = unifyNewVenues(
		[newVenue('jaiden leisure garden', '2026-12-26'), newVenue('Jayden Leisure Gardens', '2026-12-27'), newVenue('Jayden Leisure Garden', '2026-12-27')],
		[]
	);
	assert.deepEqual(
		kept.map((c) => [c.payload.night!.venueName, c.date]),
		[
			['Jayden Leisure Gardens', '2026-12-26'],
			['Jayden Leisure Gardens', '2026-12-27']
		]
	);
	assert.equal(notes.length, 1);
	assert.match(notes[0], /the same night as another suggestion in this read/);
});

test('a matched venue and unrelated new venues are left alone', () => {
	const matched = { ...newVenue('Club Silk', '2026-12-25'), payload: { night: { ...newVenue('Club Silk', '2026-12-25').payload.night!, venueId: 'v-silk' } } };
	const { kept } = unifyNewVenues([matched, newVenue('Great Habib Buwate', '2026-12-26')], ['Jayden Leisure Gardens']);
	assert.deepEqual(
		kept.map((c) => c.payload.night!.venueName),
		['Club Silk', 'Great Habib Buwate']
	);
});
