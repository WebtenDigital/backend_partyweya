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

// ─── One suggestion per night: a confirm carries its details (22 Dec) ───

import type { NightRow, Sender } from '../inbox/weekreview.ts';
import { choiceFrom, partAs, preTicked, suggestionAs, type SuggestionView } from '../inbox/suggest.ts';
import { planApply } from '../inbox/weekreview.ts';

const lyshaAct: Sender = { phone: '+999200000006', kind: 'act', id: 'act-lysha', name: 'Lysha N Band', names: ['Lysha N Band'], person: 'Lysha', personRole: 'BAND_LEADER', via: 'contact' };
const villa: Sender = { phone: '+999200000099', kind: 'venue', id: 'v-villa', name: 'The Villa', names: [], person: 'Sarah', personRole: 'OWNER', via: 'contact' };
const row = (o: Partial<NightRow & { ref: string }> & { key: string }): NightRow & { ref: string } => ({
	ref: 'N1', residencyId: null, occurrenceId: o.key, date: '2026-12-22', venueId: 'v-sheraton', venueName: 'Sheraton Equator Bar', eventName: 'Lysha N Band at Sheraton',
	startTime: '19:30', lineup: ['Lysha N Band'], billing: null, state: 'lead', missing: [], rotation: [], turn: null, ...o
});
const tue = row({ key: 'occ-tue' });
const other = row({ key: 'occ-sat', ref: 'N2', date: '2026-12-26', eventName: 'Quintet at Sheraton', lineup: ['Quintet Band'] });
const blank = { startTime: null, endTime: null, price: null, lineup: [], offer: null, night: null, flyer: null };
const on = (action: RawSuggestion['action'], target: string, p: Partial<RawSuggestion['payload']> = {}, o: Partial<RawSuggestion> = {}): RawSuggestion => ({
	action, target, payload: { ...blank, ...p }, confidence: 'EXACT', reason: `${action.toLowerCase()} said`, evidence: ['M1'], ...o
});
const read = (sender: Sender, nights: (NightRow & { ref: string })[], ...s: RawSuggestion[]) =>
	checkOutput({ suggestions: s, forYsm: [] }, { ...ctx('x'), kind: sender.kind, sender, nights });

test('a confirm that gives a time and a price: one suggestion, the time and the price in it', () => {
	const { kept, notes } = read(lyshaAct, [tue], on('CONFIRM', 'N1', { startTime: '20:00', endTime: '23:00', price: 'Free' }));
	assert.equal(kept.length, 1);
	assert.equal(kept[0].action, 'CONFIRM');
	assert.deepEqual(kept[0].payload, { startTime: '20:00', endTime: '23:00', price: 'Entry Free' });
	assert.deepEqual(notes, []);
});

test('the model sends Confirm and Set price apart for one night: merged into one Confirm, never one dropped', () => {
	const { kept, notes } = read(
		lyshaAct,
		[tue],
		on('CONFIRM', 'N1'),
		on('PRICE', 'N1', { price: 'Adults 125K; Kids (4-10yrs) 75K' }, { confidence: 'LIKELY', evidence: ['M1', 'M2'] }),
		on('TIME', 'N1', { startTime: '20:00', endTime: '23:00' })
	);
	assert.equal(kept.length, 1);
	assert.equal(kept[0].action, 'CONFIRM');
	assert.deepEqual(kept[0].payload, { startTime: '20:00', endTime: '23:00', price: 'Adults 125K; Kids 4–10 75K' });
	assert.equal(kept[0].confidence, 'LIKELY', 'as sure as its least sure part');
	assert.match(kept[0].reason, /confirm said; price said; time said/);
	assert.deepEqual(notes, []);
});

test('a lone price with no confirm becomes a Confirm carrying it — arriving unticked', () => {
	const { kept } = read(lyshaAct, [tue], on('PRICE', 'N1', { price: 'Entry 20K' }));
	assert.deepEqual([kept[0].action, kept[0].payload], ['CONFIRM', { price: 'Entry 20K' }]);
	assert.equal(preTicked({ action: 'CONFIRM', confidence: 'EXACT', status: 'OPEN', payload: kept[0].payload }), false);
	assert.equal(preTicked({ action: 'CONFIRM', confidence: 'EXACT', status: 'OPEN', payload: {} }), true, 'only a plain EXACT confirm arrives ticked');
	assert.equal(preTicked({ action: 'CONFIRM', confidence: 'EXACT', status: 'OPEN', payload: { endTime: '23:00' } }), false);
});

test('Off this week with a price in the same message: Off only, the price a note for YSM', () => {
	const { kept, notes } = read(lyshaAct, [tue], on('OFF', 'N1', { price: 'Entry 20K' }), on('PRICE', 'N1', { price: 'Entry 20K' }));
	assert.equal(kept.length, 1);
	assert.equal(kept[0].action, 'OFF');
	assert.deepEqual(kept[0].payload, {});
	assert.equal(notes.length, 1);
	assert.match(notes[0], /off this week — price “Entry 20K”, price “Entry 20K” said with it, not used/);
});

test('an act’s price on a night that doesn’t bill it is refused by the checks', () => {
	const { kept, notes } = read(lyshaAct, [tue, other], on('CONFIRM', 'N2', { price: 'Entry 20K' }), on('PRICE', 'N2', { price: 'Entry 30K' }));
	assert.equal(kept.length, 0);
	assert.match(notes.join(' '), /isn’t billed on Quintet at Sheraton/);
});

test('a time on file is no new detail; an unreadable price or an act’s offer is left out, and the confirm stands', () => {
	const { kept, notes } = read(lyshaAct, [tue], on('CONFIRM', 'N1', { startTime: '19:30', price: 'seats 8', offer: { kind: 'DRINK', label: 'Two for one', condition: null, until: null, scope: 'date' } }));
	assert.deepEqual([kept[0].action, kept[0].payload], ['CONFIRM', {}]);
	assert.match(notes[0], /price “seats 8” not readable; offer “Two for one”: offers are the venue’s to say — left out/);
	// A venue's own offer rides on its confirm.
	const mine = row({ key: 'occ-villa', venueId: 'v-villa', venueName: 'The Villa', lineup: [] });
	const v = read(villa, [mine], on('CONFIRM', 'N1'), on('OFFER', 'N1', { offer: { kind: 'DRINK', label: 'Two for one', condition: 'before 9pm', until: null, scope: 'date' } }));
	assert.equal(v.kept.length, 1);
	assert.equal(v.kept[0].payload.offer?.label, 'Two for one');
});

const view = (o: Partial<SuggestionView> & Pick<SuggestionView, 'id' | 'action'>): SuggestionView => ({ contactPhone: '', key: 'occ-tue', payload: {}, confidence: 'EXACT', reason: '', evidence: [], status: 'OPEN', ...o });

test('a row fills from its one suggestion — or, from before 22 Dec, from a Confirm and a Set price apart, each part citing its own', () => {
	const one = choiceFrom('occ-tue', [view({ id: 's1', action: 'CONFIRM', payload: { startTime: '20:00', endTime: '23:00', price: 'Free' } })]);
	assert.deepEqual([one.status, one.time.start, one.time.end, one.price.value, one.ticked], ['CONFIRM', '20:00', '23:00', 'Free', false]);
	assert.deepEqual([one.suggestionId, one.time.suggestionId, one.price.suggestionId], ['s1', 's1', 's1']);
	const old = choiceFrom('occ-tue', [view({ id: 'p', action: 'PRICE', payload: { price: 'Entry 20K' } }), view({ id: 'c', action: 'CONFIRM' })]);
	assert.deepEqual([old.status, old.suggestionId, old.price.value, old.price.suggestionId, old.ticked], ['CONFIRM', 'c', 'Entry 20K', 'p', false]);
});

test('ACCEPTED or EDITED, part by part: a price changed first is EDITED, and so is the suggestion it came from', () => {
	const s = { id: 's1', action: 'CONFIRM', payload: { startTime: '20:00', endTime: '23:00', price: 'Free' } };
	const as = (edit: (c: ReturnType<typeof choiceFrom>) => void) => {
		const c = choiceFrom('occ-tue', [view(s as SuggestionView)]);
		c.ticked = true;
		edit(c);
		return planApply([c])[0];
	};
	const same = as(() => {});
	assert.equal(suggestionAs(s, same), 'ACCEPTED');
	assert.deepEqual((['STATUS', 'TIME', 'PRICE'] as const).map((k) => partAs(s, k, same)), ['ACCEPTED', 'ACCEPTED', 'ACCEPTED']);
	const priced = as((c) => (c.price.value = 'Entry 10K'));
	assert.deepEqual([partAs(s, 'TIME', priced), partAs(s, 'PRICE', priced), suggestionAs(s, priced)], ['ACCEPTED', 'EDITED', 'EDITED']);
	const cleared = as((c) => (c.price.value = ''));
	assert.equal(suggestionAs(s, cleared), 'EDITED', 'a suggested detail left out is an edit');
});
