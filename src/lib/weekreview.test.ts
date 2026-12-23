// node --test src/lib/weekreview.test.ts — the WhatsApp week review's rules, in memory.
// No database: the writes are recorded by a fake (settle.ts is passed in for real).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
	absentOffTurn,
	actionLabel,
	blockSettled,
	defaultWeek,
	addedNight,
	confirmsAdded,
	defaultNightName,
	marker,
	planApply,
	refusal,
	rowsFor,
	sourceOf,
	strongestWhy,
	weekWindow,
	whyUnconfirmed,
	writeNight,
	statusesFor,
	noChoice,
	type Choice,
	inRotation,
	offTurn,
	offTurnNote,
	type MarkerContext,
	type NightRow,
	type Sender,
	type Settlement,
	type Writes,
	type VenueNight,
	addedLine,
	clashLine,
	clashes,
	joinDate,
	joinLabel,
	joinTarget,
	asksScope
} from './inbox/weekreview.ts';
import { firstRun, patternLine, standingRule, type StandingRule } from './build/add.ts';

const WEEK = '2026-12-14'; // a Monday
const night = (o: Partial<NightRow> & { key: string }): NightRow => ({
	residencyId: null, occurrenceId: o.key, date: '2026-12-18', venueId: 'villa', venueName: 'The Villa', eventName: o.key, startTime: '21:00',
	lineup: [], billing: null, state: 'lead', missing: [], rotation: [], turn: null, ...o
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
	// A price goes with the confirm: an act's on the nights that bill it (its confirm's reach), a venue's on its own.
	assert.equal(refusal(act, rows[0], 'PRICE'), null);
	assert.match(refusal(act, rows[1], 'PRICE')!, /isn’t billed/);
	assert.equal(refusal(venue, rows[1], 'PRICE'), null);
	assert.match(refusal({ ...venue, person: null }, rows[1], 'PRICE')!, /only add leads/);
	// An offer is the venue's to say — never an act's, whatever its reach.
	assert.match(refusal(act, rows[0], 'OFFER')!, /venue’s to say/);
	assert.equal(refusal(venue, rows[1], 'OFFER'), null);
	assert.match(refusal(venue, rows[2], 'OFFER')!, /isn’t at/);
	assert.deepEqual([sourceOf(act), sourceOf(venue), sourceOf({ ...venue, personRole: 'MANAGER' }), sourceOf({ ...venue, personRole: null })], ['ACT', 'OWNER', 'MANAGER', 'MANAGER']);
});

const NOW = new Date('2026-12-14T12:00:00+03:00');
test('a night an act adds is confirmed by its word (ACT, billed with the act) — a lead at a venue new in that step; a venue’s reply adds a lead', () => {
	const a = addedNight(act, { rule: null, date: '2026-12-19', startTime: null, eventName: null, venueName: 'Naguru Gardens', category: 'LIVE_BAND' }, { newVenue: false, now: NOW, by: 'Rony' });
	assert.deepEqual([a.how.confirmed, a.how.source, a.lineup, a.eventName, a.recurrence, a.startTime], [{ at: NOW, by: 'Rony' }, 'ACT', ['Revamp Band'], 'Revamp Band at Naguru Gardens', 'ONE_OFF', null]); // no time: still confirmed ("needs time")
	assert.equal(addedNight(act, { rule: null, date: '2026-12-19', startTime: null, eventName: null, venueName: 'Naguru Gardens', category: 'LIVE_BAND' }, { newVenue: true, now: NOW, by: 'Rony' }).how.confirmed, null);
	const weekly = standingRule('weekly', { day: 5 }) as StandingRule;
	const v = addedNight(venue, { rule: weekly, date: null, startTime: '20:00', eventName: 'Jazz Fridays', venueName: 'Naguru Gardens', category: 'LIVE_BAND' }, { newVenue: false, now: NOW, by: 'Rony' });
	assert.deepEqual([v.how.confirmed, v.how.source, v.lineup, v.dayOfWeek, v.recurrence, v.date], [null, 'OWNER', [], 5, 'WEEKLY', null]);
	assert.deepEqual([confirmsAdded(act, false), confirmsAdded(act, true), confirmsAdded(venue, false)], [true, false, false]);
	// Fortnightly and monthly carry their start date and their week of the month onto the night.
	const f = addedNight(act, { rule: standingRule('fortnightly', { day: null, anchorDate: '2026-12-25' }) as StandingRule, date: null, startTime: null, eventName: 'Jam', venueName: 'Naguru Gardens', category: 'LIVE_BAND' }, { newVenue: false, now: NOW, by: null });
	assert.deepEqual([f.recurrence, f.dayOfWeek, f.anchorDate, f.monthlyOrdinal], ['FORTNIGHTLY', 5, '2026-12-25', null]);
	const m = addedNight(act, { rule: standingRule('monthly', { day: 6, monthlyOrdinal: 'LAST' }) as StandingRule, date: null, startTime: null, eventName: 'Jam', venueName: 'Naguru Gardens', category: 'LIVE_BAND' }, { newVenue: false, now: NOW, by: null });
	assert.deepEqual([m.recurrence, m.dayOfWeek, m.anchorDate, m.monthlyOrdinal], ['MONTHLY', 6, null, 'LAST']);
});

test('a blank name: "[first act] at [venue]"; with nobody billed, "[Category] at [venue]"', () => {
	assert.equal(defaultNightName({ lineup: ['The Gang Band', 'DJ Shiru'], venueName: 'Naguru Gardens', category: 'LIVE_BAND' }), 'The Gang Band at Naguru Gardens');
	assert.equal(defaultNightName({ lineup: ['  ', ' Fauti Band '], venueName: ' Jolly Court Hotel ', category: null }), 'Fauti Band at Jolly Court Hotel');
	assert.equal(defaultNightName({ lineup: [], venueName: 'A&S Health Club', category: 'LIVE_BAND' }), 'Live band at A&S Health Club');
	assert.equal(defaultNightName({ lineup: [], venueName: 'Motiv', category: 'SPORTS_SCREENING' }), 'Sports screening at Motiv');
	assert.equal(defaultNightName({ lineup: [], venueName: 'Motiv', category: 'OTHER' }), 'Night at Motiv');
	assert.equal(defaultNightName({ lineup: [], venueName: 'Guvnor', category: 'DJ' }), 'DJ at Guvnor');
	// What addedNight saves: an act's name with the venue; a venue's reply, its category; a given name stays.
	const base = { rule: null, date: '2026-12-19', startTime: null, venueName: 'A&S Health Club', category: 'LIVE_BAND' };
	assert.equal(addedNight(act, { ...base, eventName: '  ' }, { newVenue: false, now: NOW, by: null }).eventName, 'Revamp Band at A&S Health Club');
	assert.equal(addedNight(venue, { ...base, eventName: null }, { newVenue: false, now: NOW, by: null }).eventName, 'Live band at A&S Health Club');
	assert.equal(addedNight(venue, { ...base, eventName: ' Jazz Fridays ' }, { newVenue: false, now: NOW, by: null }).eventName, 'Jazz Fridays');
	// The confirmation line doesn't say the venue twice.
	const line = (eventName: string) => addedLine({ kind: 'created', eventName, venueName: 'A&S Health Club', rule: null, start: '2026-12-19', inWeek: true, confirmed: false });
	assert.match(line('Live band at A&S Health Club'), /^Saved Live band at A&S Health Club — Sat/);
	assert.match(line('Jazz Fridays'), /^Saved Jazz Fridays at A&S Health Club — Sat/);
});

test('a Sunday start date is a Sunday night — weekly and fortnightly, in any time zone', () => {
	const f = standingRule('fortnightly', { day: null, anchorDate: '2026-12-20' }) as StandingRule;
	assert.deepEqual([f.dayOfWeek, f.anchorDate, firstRun(f, WEEK)], [7, '2026-12-20', '2026-12-20']);
	const w = standingRule('weekly', { day: 7 }) as StandingRule;
	assert.deepEqual([w.dayOfWeek, firstRun(w, WEEK)], [7, '2026-12-20']);
	const n = addedNight(act, { rule: f, date: null, startTime: '20:30', eventName: 'Live Band Sundays', venueName: 'Naguru Gardens', category: 'LIVE_BAND' }, { newVenue: false, now: NOW, by: null });
	assert.deepEqual([n.dayOfWeek, n.anchorDate], [7, '2026-12-20']);
	assert.equal(patternLine(f), 'every other Sunday');
});

// ─── Add a night: the recurrence and its start date ─────────────────────
test('recurrence: the patterns /add offers, a fortnightly night’s weeks set by its start date', () => {
	// Fortnightly: the weekday is the start date's; a start date this week or later runs from it…
	const from25 = standingRule('fortnightly', { day: null, anchorDate: '2026-12-25' }) as StandingRule;
	assert.deepEqual(from25, { recurrence: 'FORTNIGHTLY', dayOfWeek: 5, anchorDate: '2026-12-25', monthlyOrdinal: null });
	assert.equal(firstRun(from25, WEEK), '2026-12-25'); // Fri 18 Dec is its off week
	assert.equal(firstRun(from25, '2026-12-21'), '2026-12-25');
	assert.equal(firstRun(from25, '2026-12-28'), '2027-01-08'); // then every other Friday
	// …and a past date it ran sets the same parity: the 4th ran, so the 18th does, the 25th doesn't.
	const from4 = standingRule('fortnightly', { day: 5, anchorDate: '2026-12-04' }) as StandingRule;
	assert.equal(firstRun(from4, WEEK), '2026-12-18');
	assert.equal(firstRun(from4, '2026-12-21'), '2027-01-01');
	// The start date says which weeks: none given, or on another weekday than the night, isn't saved.
	assert.match((standingRule('fortnightly', { day: 5 }) as { error: string }).error, /from when/);
	assert.match((standingRule('fortnightly', { day: 6, anchorDate: '2026-12-25' }) as { error: string }).error, /That date is a Friday — give a Saturday/);
	// Weekly from the week's Monday; monthly by its week of the month.
	assert.equal(firstRun(standingRule('weekly', { day: 7 }) as StandingRule, WEEK), '2026-12-20');
	assert.match((standingRule('weekly', { day: null }) as { error: string }).error, /Which night of the week/);
	const lastFri = standingRule('monthly', { day: 5, monthlyOrdinal: 'LAST' }) as StandingRule;
	assert.equal(firstRun(lastFri, WEEK), '2026-12-25');
	assert.equal(firstRun(standingRule('monthly', { day: 5, monthlyOrdinal: 'FIRST' }) as StandingRule, WEEK), '2027-01-01');
	assert.match((standingRule('monthly', { day: 5, monthlyOrdinal: null }) as { error: string }).error, /Which one of the month/);
	// How the confirmation says it.
	assert.deepEqual([patternLine(from25), patternLine(lastFri), patternLine(null, '2026-12-19')], ['every other Friday', 'the last Friday of the month', 'Sat 19 Dec only']);
	assert.equal(
		addedLine({ kind: 'created', eventName: 'Jam Nights', venueName: 'The Villa', rule: from25, start: '2026-12-25', inWeek: false, confirmed: false }),
		'Saved Jam Nights at The Villa — every other Friday, starting Fri 25 Dec. A lead until a call confirms it. Not in this week, so not in the rows below.'
	);
	assert.match(addedLine({ kind: 'created', eventName: 'Jam Nights', venueName: 'The Villa', rule: from25, start: '2026-12-25', inWeek: false, confirmed: true }), /Confirmed — the act told you\./);
});

// ─── Add a night: the duplicate guard ────────────────────────────────────
const vn = (o: Partial<VenueNight> & { id: string }): VenueNight => ({
	kind: 'residency', venueId: 'afro', eventName: o.id, dayOfWeek: 7, date: null, startTime: null, lineup: [], rotatingAct: false,
	recurrence: 'WEEKLY', anchorDate: null, monthlyOrdinal: null, ...o
});
const onFile = [
	vn({ id: 'sundays', eventName: 'Live Band Sundays', startTime: '20:30', lineup: ['Vipi Band'] }),
	vn({ id: 'fridays', eventName: 'Afro Fridays', dayOfWeek: 5, recurrence: 'FORTNIGHTLY', anchorDate: '2026-12-04', rotatingAct: true, lineup: ['House Band'] }),
	vn({ id: 'gig', kind: 'occurrence', eventName: 'Christmas Gig', dayOfWeek: 6, date: '2026-12-19', recurrence: 'ONE_OFF' }),
	vn({ id: 'elsewhere', venueId: 'villa', eventName: 'Villa Sundays' })
];
const rule = (r: ReturnType<typeof standingRule>) => ({ rule: r as StandingRule });

test('duplicate guard: the venue’s night on that weekday, or that date — not another venue’s, not an off week', () => {
	const ids = (w: Parameters<typeof clashes>[2]) => clashes(onFile, 'afro', w).map((n) => n.id);
	assert.deepEqual(ids(rule(standingRule('weekly', { day: 7 }))), ['sundays']); // not Villa's Sunday
	assert.deepEqual(ids(rule(standingRule('monthly', { day: 7, monthlyOrdinal: 'LAST' }))), ['sundays']); // any pattern, same weekday
	assert.deepEqual(ids(rule(standingRule('weekly', { day: 5 }))), ['fridays']); // a fortnightly Friday is still their Friday
	assert.deepEqual(ids(rule(standingRule('weekly', { day: 6 }))), []); // a one-off isn't a standing night
	assert.deepEqual(ids({ date: '2026-12-20' }), ['sundays']);
	assert.deepEqual(ids({ date: '2026-12-19' }), ['gig']);
	assert.deepEqual(ids({ date: '2026-12-18' }), ['fridays']); // its on week
	assert.deepEqual(ids({ date: '2026-12-25' }), []); //       its off week: nothing runs then
	assert.deepEqual(ids({ date: '2026-12-22' }), []);
	assert.deepEqual(clashes(onFile, 'nowhere', { date: '2026-12-20' }), []); // a new venue has nothing on file
});

test('duplicate guard: says what’s there, and offers to add the act to it — onto the date if it rotates', () => {
	assert.equal(clashLine(onFile[0], 'Afro Club Kasangati'), 'Afro Club Kasangati already has Live Band Sundays, Sun 20:30, billed Vipi Band');
	assert.equal(clashLine(onFile[1], 'Afro Club Kasangati'), 'Afro Club Kasangati already has Afro Fridays, every other Friday, billed House Band + a different act each week');
	assert.equal(clashLine(onFile[2], 'Afro Club Kasangati'), 'Afro Club Kasangati already has Christmas Gig, Sat 19 Dec, nobody billed');
	assert.equal(joinLabel(onFile[0], 'Revamp Band'), 'Add Revamp Band to this night');
	assert.equal(joinLabel(onFile[1], 'Revamp Band'), 'Add Revamp Band to this night (as that date’s act)');
	// A standing night that doesn't rotate asks: this week only (the default — one date's row) or every week (its lineup).
	assert.deepEqual([asksScope(onFile[0]), asksScope(onFile[1]), asksScope(onFile[2])], [true, false, false]);
	assert.equal(joinTarget(onFile[0], 'date'), 'date');
	assert.equal(joinTarget(onFile[0], 'standing'), 'standing');
	assert.equal(joinTarget(onFile[1], 'standing'), 'date'); //   a rotating night's act is always that date's
	assert.equal(joinTarget(onFile[2], 'standing'), 'one-off'); // a one-off's own lineup
	assert.equal(joinDate(onFile[0], rule(standingRule('weekly', { day: 7 })), WEEK, firstRun), '2026-12-20'); // this week's Sunday
	assert.equal(
		addedLine({ kind: 'joined', actName: 'Revamp Band', eventName: 'Live Band Sundays', venueName: 'Afro Club Kasangati', date: null, inWeek: true }),
		'Added Revamp Band to Live Band Sundays at Afro Club Kasangati, every week it runs.'
	);
	// A rotating night's act goes on a date: the one chosen, else the night's first run from the review week.
	assert.equal(joinDate(onFile[1], { date: '2026-12-18' }, WEEK, firstRun), '2026-12-18');
	assert.equal(joinDate(onFile[1], rule(standingRule('weekly', { day: 5 })), WEEK, firstRun), '2026-12-18');
	assert.equal(joinDate(onFile[1], rule(standingRule('weekly', { day: 5 })), '2026-12-21', firstRun), '2027-01-01');
	assert.equal(
		addedLine({ kind: 'joined', actName: 'Revamp Band', eventName: 'Afro Fridays', venueName: 'Afro Club Kasangati', date: '2026-12-18', inWeek: true }),
		'Added Revamp Band to Afro Fridays at Afro Club Kasangati for Fri 18 Dec.'
	);
});

const recorder = () => {
	const calls: string[] = [];
	const rec = (name: string) => async (...args: unknown[]) => void calls.push(`${name} ${JSON.stringify(args.slice(1))}`);
	const w: Writes<null> = {
		confirmNight: rec('confirm'), setTime: rec('time'), setDatePrices: rec('prices'), setDateLineup: rec('lineup'), cancelDate: rec('cancel'), removeFromStandingLineup: rec('remove'),
		swapTurn: rec('swap'), reanchor: rec('reanchor'),
		addOffer: async (_tx, row, offer) => (calls.push(`offer ${JSON.stringify([row.key, offer])}`), { added: true })
	};
	return { calls, w };
};
const choice = (o: Partial<Choice> & { key: string }): Choice => ({ ...noChoice(o.key), ticked: true, ...o });
const ENTRY = [{ label: 'Entry', amount: 20000, timing: null, perTable: false, seats: null }];

test('a Confirm and its details: each detail to its settle.ts write, then the confirm, then the offer — one part each', async () => {
	const { calls, w } = recorder();
	const standing = rows[0];
	const [p] = planApply([
		choice({
			key: standing.key,
			status: 'CONFIRM',
			suggestionId: 's1',
			time: { start: '20:00', end: '23:00', scope: 'standing', suggestionId: 's1' },
			price: { value: 'Entry 20K', suggestionId: 's1' },
			lineup: { value: 'Revamp Band, DJ X', suggestionId: null },
			offer: { kind: 'DRINK', label: 'Half-price cocktails', condition: 'before 9pm', until: '', scope: 'date', suggestionId: 's1' }
		})
	]);
	const parts = await writeNight(null, w, standing, { ...p, prices: ENTRY }, venue);
	const ref = '{"residencyId":"villa-fri","date":"2026-12-18"}';
	assert.deepEqual(calls, [
		`time [${ref},"20:00","23:00","standing"]`,
		`lineup [${ref},["Revamp Band","DJ X"]]`,
		`prices [${ref},[{"label":"Entry","amount":20000,"timing":null,"perTable":false,"seats":null}]]`,
		`confirm [${ref}]`, // after the details: a dated row they made is confirmed too
		'offer ["villa-fri|2026-12-18",{"kind":"DRINK","label":"Half-price cocktails","condition":"before 9pm","until":"","scope":"date"}]'
	]);
	assert.deepEqual(
		parts.map((x) => [x.action, x.suggestionId]),
		[
			['CONFIRM', 's1'],
			['TIME', 's1'],
			['PRICE', 's1'],
			['LINEUP', null],
			['OFFER', 's1']
		]
	);
	assert.deepEqual(parts[0].value, { startTime: '20:00', lineup: ['Revamp Band', 'DJ X'] }, 'the night as left: the cross-check’s');
	assert.deepEqual(parts[1].value, { startTime: '20:00', lineup: ['Revamp Band', 'DJ X'], endTime: '23:00', scope: 'standing' });
	assert.deepEqual(parts[2].value, { price: 'Entry 20K', written: true });
});

test('an end time alone ("ends 23:00") is a time detail; an act’s price said but not written is still recorded', async () => {
	const { calls, w } = recorder();
	const [p] = planApply([choice({ key: rows[1].key, status: 'CONFIRM', time: { start: '', end: '23:00', scope: 'date' }, price: { value: 'Entry 20K' } })]);
	const parts = await writeNight(null, w, rows[1], { ...p, prices: null }, act);
	assert.deepEqual(calls, ['time [{"occurrenceId":"villa-sat-oneoff"},null,"23:00","date"]', 'confirm [{"occurrenceId":"villa-sat-oneoff"}]'], 'no price written');
	assert.deepEqual(parts.find((x) => x.action === 'PRICE')!.value, { price: 'Entry 20K', written: false });
});

test('Off, No longer plays here and Leave carry no details: whatever the fields still hold, only the status is written', async () => {
	const { calls, w } = recorder();
	const full = { time: { start: '22:00', end: '', scope: 'date' as const }, price: { value: 'Entry 20K' }, lineup: { value: 'DJ X' } };
	const plan = planApply([
		choice({ key: 'a', status: 'OFF', ...full }),
		choice({ key: 'b', status: 'REMOVE', ...full }),
		choice({ key: 'c', status: 'LEAVE', ...full })
	]);
	assert.deepEqual(plan.map((p) => [p.status, !!p.time, !!p.price, !!p.lineup]), [
		['OFF', false, false, false],
		['REMOVE', false, false, false],
		['LEAVE', false, false, false]
	]);
	await writeNight(null, w, rows[0], { ...plan[0], prices: ENTRY }, act);
	await writeNight(null, w, rows[0], plan[1], act);
	const before = calls.length;
	assert.deepEqual((await writeNight(null, w, rows[0], plan[2], act)).map((x) => [x.action, x.value]), [['LEAVE', null]]);
	assert.equal(calls.length, before, 'Leave writes nothing');
	assert.deepEqual(calls, ['cancel [{"residencyId":"villa-fri","date":"2026-12-18"}]', 'remove ["villa-fri",["Revamp Band","Revamp"]]']);
});

test('Apply writes only ticked rows with a status; an empty detail field is no detail', () => {
	const plan = planApply([
		choice({ key: 'a', status: 'CONFIRM', time: { start: ' ', end: '', scope: 'date' }, price: { value: '  ' } }),
		choice({ key: 'b', status: 'CONFIRM', ticked: false, price: { value: 'Entry 20K' } }), // chosen, not ticked
		choice({ key: 'c', status: null }), //                                                   ticked, nothing chosen
		choice({ key: 'd', status: 'LEAVE' })
	]);
	assert.deepEqual(plan.map((p) => [p.key, p.status]), [['a', 'CONFIRM'], ['d', 'LEAVE']]);
	assert.deepEqual([plan[0].time, plan[0].price, plan[0].lineup, plan[0].offer], [undefined, undefined, undefined, undefined]);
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
// ─── Acts that take turns ────────────────────────────────────────────────

const quintet: Sender = { phone: '+256700000003', kind: 'act', id: 'quintet', name: 'Quintet Band', names: ['Quintet Band'], person: 'Joe', personRole: 'BAND_LEADER', via: 'contact' };
// Afro Club's Sundays: Quintet and Vipi take turns; this Sunday is Vipi's by the order.
const turnNight = night({
	key: 'afro-sun|2026-12-20', residencyId: 'afro-sun', occurrenceId: null, date: '2026-12-20', venueId: 'afro', venueName: 'Afro Club Kasangati',
	lineup: ['Vipi Band', 'DJ Shiru'], rotation: ['Quintet Band', 'Vipi Band'], turn: 'Vipi Band'
});

test('an act’s rows hold a night whose acts take turns only on its own turn', () => {
	assert.deepEqual(rowsFor(quintet, [turnNight]), []); //                     Vipi's turn: not Quintet's row
	const quintetsTurn = { ...turnNight, key: 'afro-sun|2026-12-27', date: '2026-12-27', lineup: ['Quintet Band', 'DJ Shiru'], turn: 'Quintet Band' };
	assert.deepEqual(rowsFor(quintet, [turnNight, quintetsTurn]).map((r) => r.key), ['afro-sun|2026-12-27']);
});

test('swap and re-anchor are offered, and allowed, only where acts take turns', () => {
	assert.ok(statusesFor('venue', turnNight).includes('SWAP'));
	assert.ok(statusesFor('act', turnNight).includes('REANCHOR'));
	assert.ok(!statusesFor('venue', rows[0]).includes('SWAP'));
	assert.ok(!statusesFor('act', rows[0]).includes('REANCHOR'));
	assert.deepEqual(statusesFor('act', rows[0]), ['CONFIRM', 'OFF', 'REMOVE', 'LEAVE'], 'Confirm + time is Confirm with a time: no second way');
	assert.match(refusal(venue, rows[0], 'SWAP')!, /take turns/);
	assert.match(refusal(act, rows[0], 'REANCHOR')!, /take turns/);
});

test('the off-turn act named is a disagreement; whose turn it is, or no rotation, is not', () => {
	assert.equal(offTurn(turnNight, ['Quintet Band', 'DJ Shiru']), 'Quintet Band');
	assert.equal(offTurn(turnNight, ['Vipi Band']), null);
	assert.equal(offTurn(turnNight, ['DJ Shiru']), null); //  a name outside the rotation says nothing about the turn
	assert.equal(offTurn(rows[0], ['Quintet Band']), null);
	assert.equal(offTurnNote('venue', 'Quintet Band', 'Vipi Band'), 'Week review: venue names Quintet Band — by the order it’s Vipi Band’s turn');
});

test('swap and re-anchor go to their settle.ts writes, with the act named', async () => {
	const { calls, w } = recorder();
	const swap = await writeNight(null, w, turnNight, { key: turnNight.key, status: 'SWAP', value: 'Quintet Band' }, venue);
	const moved = await writeNight(null, w, turnNight, { key: turnNight.key, status: 'REANCHOR', value: 'Quintet Band' }, venue);
	assert.deepEqual(swap[0].value, { startTime: '21:00', lineup: ['Quintet Band', 'DJ Shiru'] });
	assert.deepEqual(moved[0].value, { startTime: '21:00', lineup: ['Quintet Band', 'DJ Shiru'] });
	const ref = '{"residencyId":"afro-sun","date":"2026-12-20"}';
	assert.deepEqual(calls, [`swap [${ref},"Quintet Band"]`, `reanchor [${ref},"Quintet Band"]`]);
});

test('acts take turns: an act off on another act’s turn is its own absence — the night stays on', async () => {
	const quintet: Sender = { ...act, id: 'quintet', name: 'Quintet Band', names: ['Quintet Band', 'Quintet'] };
	const vipi: Sender = { ...act, id: 'vipi', name: 'Vipi Band', names: ['Vipi Band'] };
	// Vipi's turn by the order; Quintet billed that date anyway (a stale standing lineup, or a swap since moved)
	const billedBoth = { ...turnNight, lineup: ['Vipi Band', 'Quintet Band'] };
	assert.equal(absentOffTurn(billedBoth, quintet.names), 'Vipi Band');
	assert.equal(absentOffTurn(billedBoth, vipi.names), null); //   its own turn: off is the night's off
	assert.equal(absentOffTurn(rows[0], act.names), null); //        no turns: off is the night's off
	assert.equal(actionLabel('OFF', billedBoth, quintet), 'not their turn — night stays on (Vipi Band’s turn)');
	assert.equal(actionLabel('OFF', billedBoth, vipi), 'off this week');
	assert.equal(actionLabel('OFF', billedBoth, venue), 'off this week');
	assert.equal(actionLabel('CONFIRM', billedBoth, quintet), 'confirm');
	const { calls, w } = recorder();
	const off = { key: billedBoth.key, status: 'OFF' as const, value: '' };
	// Quintet off on Vipi's turn: nothing cancelled, the absence recorded
	assert.deepEqual((await writeNight(null, w, billedBoth, off, quintet))[0].value, { absent: 'Quintet Band', turn: 'Vipi Band' });
	assert.equal(calls.length, 0);
	// Vipi off on its own turn, or a venue saying off: the date is cancelled
	await writeNight(null, w, billedBoth, off, vipi);
	await writeNight(null, w, billedBoth, off, venue);
	assert.deepEqual(calls.map((c) => c.split(' ')[0]), ['cancel', 'cancel']);
});

test('Add a night: an act of the rotation is found by any of its names; such a night asks no "every week"', () => {
	const sundays = vn({ id: 'afro-sun', venueId: 'afro', eventName: 'Live Band Sundays', dayOfWeek: 7, lineup: ['DJ Shiru'], rotation: ['Quintet Band', 'Vipi Band'], rotationAnchor: '2026-12-13' });
	assert.equal(inRotation(sundays, ['quintet band ']), 'Quintet Band');
	assert.equal(inRotation(sundays, act.names), null);
	assert.equal(asksScope(sundays), false);
	assert.equal(clashLine(sundays, 'Afro Club Kasangati'), 'Afro Club Kasangati already has Live Band Sundays, Sun, billed DJ Shiru + acts take turns: Quintet Band, Vipi Band');
});

test('joining a Sunday night "this week only" lands on that Sunday, from a date or a weekday — in any time zone', () => {
	const sunday = vn({ id: 'afroclub-live-band-sundays', dayOfWeek: 7, lineup: ['Vipi Band'] });
	assert.equal(joinDate(sunday, { date: '2026-12-20' }, WEEK, firstRun), '2026-12-20');
	assert.equal(joinDate(sunday, rule(standingRule('weekly', { day: 7 })), WEEK, firstRun), '2026-12-20');
	assert.equal(joinTarget(sunday, 'date'), 'date');
	// The date's weekday is read as a calendar date, never through the machine's clock (npm test runs under Kampala and Los Angeles too).
	assert.deepEqual(clashes([sunday], 'afro', { date: '2026-12-20' }).map((n) => n.id), ['afroclub-live-band-sundays']);
	assert.deepEqual(clashes([sunday], 'afro', { date: '2026-12-19' }), []);
});

test('the same name as a standing night of the venue’s is that night, whatever day was picked — joined on its own day', () => {
	const sunday = vn({ id: 'afroclub-live-band-sundays', eventName: 'Live Band Sundays', dayOfWeek: 7, lineup: [] });
	const sat19 = standingRule('fortnightly', { day: null, anchorDate: '2026-12-19' }) as StandingRule; // the slip: a Saturday picked
	assert.deepEqual(clashes([sunday], 'afro', { rule: sat19, name: ' live band sundays' }).map((n) => n.id), ['afroclub-live-band-sundays']);
	assert.deepEqual(clashes([sunday], 'afro', { rule: sat19, name: 'Quintet Saturdays' }), []);
	assert.equal(joinDate(sunday, { date: '2026-12-19', name: 'Live Band Sundays' }, WEEK, firstRun), '2026-12-20'); // its own Sunday, not the Saturday
	assert.equal(joinDate(sunday, { rule: sat19, name: 'Live Band Sundays' }, WEEK, firstRun), '2026-12-20');
});
