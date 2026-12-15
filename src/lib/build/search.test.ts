// node --test src/lib/build/search.test.ts — no database needed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { bestRank, buildHref, dateKey, datedNight, highlights, dayLabel, fold, heldReason, inWindow, matchRank, panelShift, patternShort, relDay, standingDates } from './search.ts';
import type { OccurrenceIn, ResidencyIn } from './week.ts';

const TODAY = '2026-12-15'; // a Tuesday
const venue = { id: 'afroclub', name: 'Afro Club Kasangati', zone: 'KASANGATI', division: null, phone: null };
const night = (o: Partial<ResidencyIn> = {}): ResidencyIn => ({
	id: 'live-band', venue, eventName: 'Live Band Sundays', category: 'LIVE_MUSIC', dayOfWeek: 7, startTime: '20:00', prices: [], register: 'SOCIAL',
	recurrence: 'WEEKLY', claimType: null, source: null, lastConfirmed: null, attendedAt: null, attendedBy: null, clearsF2: null, lineup: [], perks: [], ...o
});
const dated = (o: Partial<OccurrenceIn> & { id: string; date: string }): OccurrenceIn => ({
	venue, residencyId: null, eventName: 'Live Band Sundays', category: 'LIVE_MUSIC', startTime: null, prices: [], register: null, claimType: null, source: null,
	status: 'LEAD', confirmedOn: null, attendedAt: null, attendedBy: null, clearsF2: null, lineup: [], perks: [], ...o
});

test('matching ignores case and accents', () => {
	assert.equal(fold('  Café   JAVAS '), 'cafe javas');
	assert.equal(matchRank('cafe', 'Café Javas'), 0);
	assert.equal(matchRank('JÁVAS', 'Café Javas'), 1);
	assert.equal(matchRank('ray brunch', 'Ray & Friends RnB Brunch'), 2); // every word, not one substring
	assert.equal(matchRank('jazz', 'Ray & Friends RnB Brunch'), null);
});

test('a night matches on its venue’s name too, ranked below its own name', () => {
	assert.equal(matchRank('A&S brunch', 'Ray & Friends RnB Brunch', ['A&S Lounge']), 3);
	assert.equal(matchRank('a&s', 'Ray & Friends RnB Brunch', ['A&S Lounge']), 3);
	assert.equal(matchRank('a&s jazz', 'Ray & Friends RnB Brunch', ['A&S Lounge']), null);
});

test('an act matches on any alias, the best rank wins', () => {
	assert.equal(bestRank('fauti', ['Fauti Band', 'Fauti']), 0);
	assert.equal(bestRank('fauti b', ['The Fauti Band', 'Fauti B.']), 0); // via the alias
	assert.equal(bestRank('fauti band', ['The Fauti Band']), 1);
	assert.equal(bestRank('vipi', ['Quintet Band', 'Quintet']), null);
});

test('date window: four weeks back, and everything ahead', () => {
	assert.equal(inWindow('2026-11-17', TODAY), true); //  28 days back
	assert.equal(inWindow('2026-11-16', TODAY), false); // 29
	assert.equal(inWindow('2027-06-01', TODAY), true);
});

test('labels: pattern, date and how far away', () => {
	assert.equal(patternShort({ recurrence: 'WEEKLY', dayOfWeek: 7 }), 'Every Sunday');
	assert.equal(patternShort({ recurrence: 'FORTNIGHTLY', dayOfWeek: 5 }), 'Every other Friday');
	assert.equal(patternShort({ recurrence: 'MONTHLY', dayOfWeek: 6, monthlyOrdinal: 'LAST' }), 'Last Saturday');
	assert.equal(`${dayLabel('2026-12-20')} · ${relDay('2026-12-20', TODAY)}`, 'Sun 20 Dec · in 5 days');
	assert.equal(`${dayLabel('2026-12-13')} · ${relDay('2026-12-13', TODAY)}`, 'Sun 13 Dec · 2 days ago');
	assert.deepEqual(['2026-12-15', '2026-12-16', '2026-12-14'].map((d) => relDay(d, TODAY)), ['today', 'tomorrow', 'yesterday']);
});

test('standing night, acts taking turns: the next three dates, each with its turn, a swap and a cancelled week', () => {
	const r = night({ lineup: ['DJ Shiru'], rotation: ['Quintet Band', 'Vipi Band'], rotationAnchor: '2026-12-20' });
	const own = [
		dated({ id: 'swap-27', date: '2026-12-27', residencyId: r.id, status: 'CONFIRMED', confirmedOn: '2026-12-14', lineup: ['Fauti Band'] }),
		dated({ id: 'off-3', date: '2027-01-03', residencyId: r.id, status: 'CANCELLED' })
	];
	const dates = standingDates(r, own, TODAY);
	assert.deepEqual(
		dates.map((d) => [d.date, d.state, d.acts, d.key]),
		[
			['2026-12-20', 'lead', ['Quintet Band', 'DJ Shiru'], 'live-band|2026-12-20'], // Quintet's turn, the resident DJ after
			['2026-12-27', 'confirmed', ['Fauti Band'], 'live-band|2026-12-27'], //          a one-week swap wins — still linked as night|date
			['2027-01-03', 'off', [], null] //                                               cancelled: still one of its dates, shown off
		]
	);
	assert.equal(buildHref(dates[0]), '/build?week=2026-12-14&highlight=live-band%7C2026-12-20');
	assert.equal(buildHref(dates[2]), '/build?week=2026-12-28');
	// Without the dated rows: the turns alternate on.
	assert.deepEqual(standingDates(r, [], TODAY).map((d) => d.acts[0]), ['Quintet Band', 'Vipi Band', 'Quintet Band']);
});

test('fortnightly turns skip the off weeks; a rule that can’t be placed has no dates, and says why', () => {
	const r = night({ recurrence: 'FORTNIGHTLY', anchorDate: '2026-12-20', rotation: ['A', 'B'], rotationAnchor: '2026-12-20', lastConfirmed: '2026-12-14' });
	assert.deepEqual(standingDates(r, [], TODAY).map((d) => [d.date, d.acts[0], d.state]), [
		['2026-12-20', 'A', 'confirmed'],
		['2027-01-03', 'B', 'confirmed'],
		['2027-01-17', 'A', 'lead'] // past the 14 Dec confirmation's window: the Build reads that week as a lead too
	]);
	const unplaced = night({ recurrence: 'FORTNIGHTLY', anchorDate: null });
	assert.equal(heldReason(unplaced), 'missing recurrence anchor');
	assert.deepEqual(standingDates(unplaced, [], TODAY), []);
	assert.equal(heldReason(night()), null);
});

test('a dated row: its date and state; cancelled reads off', () => {
	const o = dated({ id: 'nye', date: '2026-12-31', eventName: 'NYE Countdown', status: 'CONFIRMED', confirmedOn: '2026-12-10', startTime: '21:00', register: 'HIGH_ENERGY', lineup: ['DJ Shiru'] });
	const d = datedNight(o, null);
	assert.deepEqual([d.date, d.week, d.state, d.acts, d.key], ['2026-12-31', '2026-12-28', 'confirmed', ['DJ Shiru'], 'nye']);
	assert.equal(datedNight({ ...o, status: 'LEAD' }, null).state, 'lead');
	assert.deepEqual([datedNight({ ...o, status: 'CANCELLED' }, null).state, datedNight({ ...o, status: 'CANCELLED' }, null).key], ['off', null]);
	// An override without its own lineup bills its standing night's turn.
	const r = night({ rotation: ['Quintet Band', 'Vipi Band'], rotationAnchor: '2026-12-20' });
	assert.deepEqual(datedNight(dated({ id: 'o27', date: '2026-12-27', residencyId: r.id, status: 'CONFIRMED' }), r).acts, ['Vipi Band']);
	// …and links as its standing night's date, night|date — the form /build highlights by either way.
	assert.equal(datedNight(dated({ id: 'o27', date: '2026-12-27', residencyId: r.id, status: 'CONFIRMED' }), r).key, `${r.id}|2026-12-27`);
});

test('results panel: hangs from the box’s left edge, clamped 1rem inside the viewport', () => {
	// room to the right: stays put
	assert.equal(panelShift(100, 576, 1280), 0);
	// would overflow the right: shifts left just enough (ends at 1280 − 16)
	assert.equal(panelShift(900, 576, 1280), -(900 + 576 - 1264));
	// box near the right on a mid screen: never past 1rem from the left
	assert.equal(panelShift(500, 576, 600), 16 - 500);
	// narrow screen, panel = viewport − 2rem: exactly full-width at 1rem
	assert.equal(panelShift(180, 375 - 32, 375), 16 - 180);
	// box already left of 1rem (scrolled nav): pulled in to 1rem
	assert.equal(panelShift(4, 300, 1280), 12);
});

test('the /build highlight: a row matches its own key, or its standing night|date', () => {
	const override = { key: 'swap-27', residencyId: 'live-band', date: '2026-12-27' };
	const oneOff = { key: 'nye', residencyId: undefined, date: '2026-12-31' };
	assert.equal(dateKey(override), 'live-band|2026-12-27');
	assert.equal(dateKey(oneOff), 'nye');
	assert.equal(highlights(override, 'live-band|2026-12-27'), true);
	assert.equal(highlights(override, 'swap-27'), true);
	assert.equal(highlights(override, 'live-band|2027-01-03'), false);
	assert.equal(highlights(oneOff, 'nye'), true);
	assert.equal(highlights(oneOff, null), false);
});
