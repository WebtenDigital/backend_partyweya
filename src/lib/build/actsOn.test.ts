// Who's on a date: the one function, checked against the inline rules it
// replaced — the week's, the claims', the night-out's — for every shape of night.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { actChoice, actClashes, clashNote, anchorFor, offEveryWeek, offEveryWeekLine, claimLineupOn, lineupOn, nextTurns, rotationError, ruleClaimLineup, ruleLineupOn, turnOn, turnsBetween, type RuleActs } from './actsOn.ts';

const D = '2026-12-20';
const rules: (RuleActs | null)[] = [
	null, //                                                  a one-off
	{ lineup: [], rotatingAct: false }, //                    no act on file
	{ lineup: ['Vipi Band'], rotatingAct: false }, //         a resident act
	{ lineup: ['House Band'], rotatingAct: true }, //         a house band plus a weekly guest
	{ lineup: [], rotatingAct: true } //                      a different act every week, nobody resident
];
const owns = [[], ['Quintet Band'], ['Quintet Band', 'DJ Shiru']];

// The rules as they were written inline before actsOn.ts.
const oldWeek = (r: RuleActs | null, own: string[]) => (own.length ? own : (r?.lineup ?? [])); //                week.ts, visit.ts, weekreview
const oldClaim = (r: RuleActs | null, own: string[]) => (own.length ? own : r && !r.rotatingAct ? r.lineup : []); // settle, provenance

test('lineupOn and claimLineupOn answer exactly as the inline rules did, for every shape of night', () => {
	for (const r of rules)
		for (const own of owns) {
			assert.deepEqual(lineupOn(r, own, D), oldWeek(r, own), JSON.stringify({ r, own }));
			assert.deepEqual(claimLineupOn(r, own, D), oldClaim(r, own), JSON.stringify({ r, own }));
		}
	for (const r of rules.filter((x): x is RuleActs => !!x)) {
		assert.deepEqual(ruleLineupOn(r, D), r.lineup); //                 a standing date with no row of its own
		assert.deepEqual(ruleClaimLineup(r), r.rotatingAct ? [] : r.lineup); // the standing night's own claim
	}
});

// ─── Acts that take turns ────────────────────────────────────────────────

const two = ['Quintet Band', 'Vipi Band'];
const three = ['Quintet Band', 'Vipi Band', 'Kadongo Kamu'];
// Sundays; the anchor Sun 20 Dec 2026 is Quintet's turn.
const weekly = (rotation = two, lineup: string[] = []): RuleActs => ({ lineup, rotation, rotationAnchor: '2026-12-20', dayOfWeek: 7, recurrence: 'WEEKLY' });
const fortnightly: RuleActs = { lineup: [], rotation: two, rotationAnchor: '2026-12-20', dayOfWeek: 7, recurrence: 'FORTNIGHTLY', anchorDate: '2026-12-06' };
// The last Sunday of the month; Sun 27 Dec 2026 is Quintet's turn.
const monthly = (rotation = two): RuleActs => ({ lineup: [], rotation, rotationAnchor: '2026-12-27', dayOfWeek: 7, recurrence: 'MONTHLY', monthlyOrdinal: 'LAST' });

test('weekly: turns count weeks from the anchor, round and round', () => {
	assert.equal(turnsBetween(weekly(), '2026-12-20', '2027-01-03'), 2);
	assert.deepEqual(['2026-12-20', '2026-12-27', '2027-01-03', '2027-01-10'].map((d) => turnOn(weekly(), d)), ['Quintet Band', 'Vipi Band', 'Quintet Band', 'Vipi Band']);
});

test('dates before the anchor take their turn too (a proper modulo, never negative)', () => {
	assert.deepEqual(['2026-12-13', '2026-12-06', '2026-11-29'].map((d) => turnOn(weekly(), d)), ['Vipi Band', 'Quintet Band', 'Vipi Band']);
	assert.deepEqual(['2026-12-13', '2026-12-06', '2026-11-29'].map((d) => turnOn(weekly(three), d)), ['Kadongo Kamu', 'Vipi Band', 'Quintet Band']);
	assert.deepEqual(['2026-11-29', '2026-10-25'].map((d) => turnOn(monthly(three), d)), ['Kadongo Kamu', 'Vipi Band']);
});

test('3 acts: each in order, the fourth week back to the first', () => {
	assert.deepEqual(['2026-12-20', '2026-12-27', '2027-01-03', '2027-01-10'].map((d) => turnOn(weekly(three), d)), [...three, 'Quintet Band']);
});

test('fortnightly: turns count fortnights; its off weeks are nobody’s turn', () => {
	assert.equal(turnOn(fortnightly, '2027-01-03'), 'Vipi Band');
	assert.equal(turnOn(fortnightly, '2027-01-17'), 'Quintet Band');
	assert.equal(turnOn(fortnightly, '2026-12-06'), 'Vipi Band'); // a fortnight before the anchor
	assert.equal(turnOn(fortnightly, '2026-12-27'), null); //       an off week
	assert.equal(turnOn(fortnightly, '2026-12-21'), null); //       a Monday
});

test('monthly, an ordinal weekday: turns count months, whatever the day of the month', () => {
	assert.deepEqual(['2026-12-27', '2027-01-31', '2027-02-28', '2027-03-28'].map((d) => turnOn(monthly(), d)), ['Quintet Band', 'Vipi Band', 'Quintet Band', 'Vipi Band']);
	assert.equal(turnOn(monthly(), '2027-01-24'), null); // not the last Sunday
	assert.deepEqual(nextTurns(monthly(three), '2026-12-21', 3), [
		{ date: '2026-12-27', act: 'Quintet Band' },
		{ date: '2027-01-31', act: 'Vipi Band' },
		{ date: '2027-02-28', act: 'Kadongo Kamu' }
	]);
});

test('the turn bills first, the standing lineup alongside; a date’s own lineup (a swap) wins', () => {
	const r = weekly(two, ['DJ Shiru']);
	assert.deepEqual(ruleLineupOn(r, '2026-12-27'), ['Vipi Band', 'DJ Shiru']);
	assert.deepEqual(lineupOn(r, [], '2026-12-27'), ['Vipi Band', 'DJ Shiru']);
	assert.deepEqual(lineupOn(r, ['Quintet Band', 'DJ Shiru'], '2026-12-27'), ['Quintet Band', 'DJ Shiru']); // swapped this week only
	assert.deepEqual(claimLineupOn(r, [], '2026-12-27'), ['Vipi Band', 'DJ Shiru']);
	assert.equal(turnOn(r, '2027-01-03'), 'Quintet Band'); // the week after a swap: the order as it was
});

test('a cancelled week still uses its turn: the order counts dates, not nights played', () => {
	// Sun 27 Dec is off (cancelled — a row, not the rule): Sun 3 Jan is still Quintet's, not Vipi's.
	assert.equal(turnOn(weekly(), '2027-01-03'), 'Quintet Band');
	assert.deepEqual(nextTurns(weekly(), '2026-12-21', 3).map((t) => t.act), ['Vipi Band', 'Quintet Band', 'Vipi Band']);
});

test('the order has moved: anchorFor makes that date that act’s turn, and the weeks after follow', () => {
	const moved = { ...weekly(three), rotationAnchor: anchorFor(weekly(three), '2027-01-03', 'Kadongo Kamu') };
	assert.equal(turnOn(moved, '2027-01-03'), 'Kadongo Kamu');
	assert.equal(turnOn(moved, '2027-01-10'), 'Quintet Band');
	const m = { ...monthly(), rotationAnchor: anchorFor(monthly(), '2027-01-31', 'Quintet Band') };
	assert.equal(m.rotationAnchor, '2027-01-31');
	assert.equal(anchorFor(monthly(three), '2027-01-31', 'Kadongo Kamu'), '2026-11-29'); // two months back: a last Sunday too
	assert.equal(turnOn(m, '2027-01-31'), 'Quintet Band');
	assert.equal(turnOn(m, '2027-02-28'), 'Vipi Band');
});

test('validation: two acts at least, no act twice, not with a different act every week, an anchor the night runs on', () => {
	const base = { lineup: [], dayOfWeek: 7, recurrence: 'WEEKLY' };
	assert.equal(rotationError({ ...base, rotation: [] }), null);
	assert.match(rotationError({ ...base, rotation: ['Vipi Band'], rotationAnchor: '2026-12-20' })!, /at least two/);
	assert.match(rotationError({ ...base, rotation: ['Vipi Band', 'vipi band '], rotationAnchor: '2026-12-20' })!, /twice/);
	assert.match(rotationError({ ...base, rotation: two, rotationAnchor: '2026-12-20', rotatingAct: true })!, /not both/);
	assert.match(rotationError({ ...base, rotation: two })!, /whose turn/);
	assert.match(rotationError({ ...base, rotation: two, rotationAnchor: '2026-12-21' })!, /isn’t one of this night’s dates/);
	assert.match(rotationError({ ...fortnightly, rotationAnchor: '2026-12-27' })!, /isn’t one of this night’s dates/);
	assert.match(rotationError({ ...base, recurrence: 'SEASONAL', rotation: two, rotationAnchor: '2026-12-20' })!, /seasonal/i);
	assert.equal(rotationError(weekly()), null);
});

test('actChoice: the act’s shape as a form gives it — the anchor worked out from "On [date] it’s [act]"', () => {
	const rule = { lineup: [], dayOfWeek: 7, recurrence: 'WEEKLY' };
	assert.deepEqual(actChoice(rule, 'resident', { rotation: two, on: null, act: null }), { rotatingAct: false, rotation: [], rotationAnchor: null });
	assert.deepEqual(actChoice(rule, 'rotating', { rotation: [], on: null, act: null }), { rotatingAct: true, rotation: [], rotationAnchor: null });
	assert.deepEqual(actChoice(rule, 'turns', { rotation: three, on: '2027-01-03', act: 'Vipi Band' }), { rotatingAct: false, rotation: three, rotationAnchor: '2026-12-27' });
	assert.match((actChoice(rule, 'turns', { rotation: ['Vipi Band'], on: '2027-01-03', act: 'Vipi Band' }) as { error: string }).error, /at least two/);
	assert.match((actChoice(rule, 'turns', { rotation: two, on: '2027-01-04', act: 'Vipi Band' }) as { error: string }).error, /isn’t one of this night’s dates/);
	assert.match((actChoice(rule, 'turns', { rotation: two, on: '2027-01-03', act: 'Kadongo Kamu' }) as { error: string }).error, /one of the acts/);
	assert.match((actChoice(rule, 'turns', { rotation: two, on: null, act: 'Vipi Band' }) as { error: string }).error, /whose turn/);
});

// ─── One act, two venues, one date ───────────────────────────────────────

test('the same act billed at two venues on one date flags both nights; one venue’s two nights, or two dates, don’t', () => {
	const at = (key: string, venueId: string, date: string, lineup: string[]) => ({ key, residencyId: null, occurrenceId: key, venueId, venueName: venueId, date, lineup });
	const nights = [
		at('a', 'Afro Club', '2026-12-20', ['Fauti Band', 'DJ Shiru']),
		at('b', 'Jolly Court Hotel', '2026-12-20', ['fauti band ']),
		at('c', 'Jolly Court Hotel', '2026-12-27', ['Fauti Band']), //  another date
		at('d', 'Afro Club', '2026-12-20', ['DJ Shiru']) //              the same venue
	];
	assert.deepEqual(actClashes(nights), [
		{ key: 'a', date: '2026-12-20', act: 'Fauti Band', venueName: 'Jolly Court Hotel' },
		{ key: 'b', date: '2026-12-20', act: 'fauti band ', venueName: 'Afro Club' }
	]);
	// Aliases are one act.
	const alias = (n: string) => (/fauti/i.test(n) ? 'fauti' : n.trim().toLowerCase());
	assert.equal(actClashes([at('a', 'X', '2026-12-20', ['Fauti']), at('b', 'Y', '2026-12-20', ['Fauti Band'])], alias).length, 2);
	assert.equal(clashNote({ act: 'Fauti Band', venueName: 'Jolly Court Hotel' }), 'Week review: Fauti Band is also on at Jolly Court Hotel this date');
});

test('an act alternating between two venues: anchors set right never clash; set wrong, every other week does', () => {
	const sundays = (rotation: string[], rotationAnchor: string): RuleActs => ({ lineup: [], rotation, rotationAnchor, dayOfWeek: 7, recurrence: 'WEEKLY' });
	const afro = sundays(['Fauti Band', 'Vipi Band'], '2026-12-20'); //   Fauti at Afro on the 20th, 3rd, …
	const right = sundays(['Quintet Band', 'Fauti Band'], '2026-12-20'); // …and at Jolly Court on the 27th, 10th, …
	const wrong = sundays(['Quintet Band', 'Fauti Band'], '2026-12-13'); // …or, set wrong, on the 20th too
	const billed = (rule: RuleActs, venueId: string, date: string) => ({ key: `${venueId}|${date}`, residencyId: venueId, occurrenceId: null, venueId, venueName: venueId, date, lineup: ruleLineupOn(rule, date) });
	const dates = ['2026-12-20', '2026-12-27', '2027-01-03', '2027-01-10'];
	const clashes = (other: RuleActs) => actClashes(dates.flatMap((d) => [billed(afro, 'Afro Club', d), billed(other, 'Jolly Court Hotel', d)]));
	assert.deepEqual(clashes(right), []);
	assert.deepEqual(clashes(wrong).map((c) => [c.key, c.act]), [
		['Afro Club|2026-12-20', 'Fauti Band'], ['Jolly Court Hotel|2026-12-20', 'Fauti Band'],
		['Afro Club|2027-01-03', 'Fauti Band'], ['Jolly Court Hotel|2027-01-03', 'Fauti Band']
	]);
});

test('acts taking turns come off the standing lineup, and the save says so', () => {
	assert.deepEqual(offEveryWeek(['Fauti Band', 'DJ Rasta', 'vipi band '], ['Vipi Band', 'Fauti Band']), {
		lineup: ['DJ Rasta'],
		removed: ['Fauti Band', 'vipi band ']
	});
	// nothing shared: untouched
	assert.deepEqual(offEveryWeek(['DJ Rasta'], ['Vipi Band', 'Fauti Band']), { lineup: ['DJ Rasta'], removed: [] });
	// not taking turns: nothing to remove
	assert.deepEqual(offEveryWeek(['Fauti Band'], []), { lineup: ['Fauti Band'], removed: [] });
	assert.equal(offEveryWeekLine('Fauti Band'), 'Fauti Band removed from ‘every week’ — it’s in the turn order');
});
