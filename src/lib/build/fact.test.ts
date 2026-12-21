// The one fact: guest → offer → free entry → theme → none, on the row's date,
// an expired offer never counting. Guests through buildWeek: a one-week guest
// and a rotating night's act are guests; whose turn it is, and a one-off's own
// lineup, are not.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { oneFact } from './fact.ts';
import { buildWeek, type OccurrenceIn, type PerkIn, type ResidencyIn } from './week.ts';

const week = '2026-12-21';
const venue = (id: string) => ({ id, name: id, zone: 'KOLOLO', division: null, phone: null });
const res = (o: Partial<ResidencyIn> & { id: string; dayOfWeek: number }): ResidencyIn => ({
	venue: venue(o.id), eventName: o.id, category: 'LIVE_BAND', startTime: '21:00', prices: [], register: 'SOCIAL', recurrence: 'WEEKLY',
	claimType: 'FACTUAL', source: 'OWNER', lastConfirmed: '2026-12-15', attendedAt: null, attendedBy: null, clearsF2: null, lineup: [], perks: [], ...o
});
const occ = (o: Partial<OccurrenceIn> & { id: string; date: string }): OccurrenceIn => ({
	venue: venue(o.id), residencyId: null, eventName: o.id, category: 'LIVE_BAND', startTime: '20:00', prices: [], register: 'SOCIAL',
	claimType: 'FACTUAL', source: 'OWNER', status: 'CONFIRMED', confirmedOn: '2026-12-15', attendedAt: null, attendedBy: null, clearsF2: null, lineup: [], perks: [], ...o
});
const perk = (kind: string, label: string, o: Partial<PerkIn> = {}): PerkIn => ({ kind, label, condition: null, activeUntil: null, sortOrder: 0, ...o });
const FREE = [{ id: null, label: 'Entry', amount: 0, timing: null, availableUntil: null, perTable: false, seats: null, sortOrder: 0 }];
const fact = (r: ReturnType<typeof buildWeek>[number] | undefined) => (r ? oneFact(r) : undefined);

test('the order: a guest, else an offer, else free entry, else the theme, else none', () => {
	const theme = perk('THEME', '80s night', { sortOrder: 0 });
	const drinks = perk('DRINK', 'Half-price cocktails', { condition: 'before 9pm', sortOrder: 1 });
	const night = (o: Partial<ResidencyIn>) => buildWeek(week, [res({ id: 'tehilas', dayOfWeek: 5, lineup: ['Fauti Band'], ...o })], []);
	// Every fact at once on Fri 25 Dec: the guest wins.
	const guested = buildWeek(week, [res({ id: 'tehilas', dayOfWeek: 5, lineup: ['Fauti Band'], perks: [theme, drinks], prices: FREE })], [occ({ id: 'tehilas-g', residencyId: 'tehilas', date: '2026-12-25', venue: venue('tehilas'), eventName: 'tehilas', lineup: ['Fauti Band', 'Heaven Sam'] })]);
	assert.deepEqual(fact(guested[0]), { kind: 'guest', text: 'Guest: Heaven Sam' });
	// No guest: the offer (not the theme, though it's listed first) — with its condition.
	assert.deepEqual(fact(night({ perks: [theme, drinks], prices: FREE })[0]), { kind: 'offer', text: 'Half-price cocktails, before 9pm' });
	// No offer: free entry beats the theme.
	assert.deepEqual(fact(night({ perks: [theme], prices: FREE })[0]), { kind: 'free', text: 'Free entry' });
	// Only the theme.
	assert.deepEqual(fact(night({ perks: [theme] })[0]), { kind: 'theme', text: 'Theme: 80s night' });
	// Nothing to say.
	assert.equal(fact(night({})[0]), null);
	// A paid entry isn't free.
	assert.equal(fact(night({ prices: [{ ...FREE[0], amount: 20000 }] })[0]), null);
});

test('expiry: an offer that ended before the date never counts — the next fact does', () => {
	const ended = perk('DRINK', 'Two-for-one', { activeUntil: '2026-12-24' }); // Thursday
	const lasts = perk('FOOD', 'Free chips', { activeUntil: '2026-12-25', sortOrder: 1 }); // through Friday
	const rows = buildWeek(week, [res({ id: 'thu', dayOfWeek: 4, perks: [ended] }), res({ id: 'fri', dayOfWeek: 5, perks: [ended, lasts], prices: FREE }), res({ id: 'sat', dayOfWeek: 6, perks: [ended], prices: FREE })], []);
	const by = Object.fromEntries(rows.map((r) => [r.eventName, oneFact(r)?.text ?? null]));
	assert.deepEqual(by, { thu: 'Two-for-one', fri: 'Free chips', sat: 'Free entry' }); // its last day counts; after it, free entry
	// Held against the row's own date, even if handed an unfiltered list.
	assert.equal(oneFact({ date: '2026-12-26', perks: [{ kind: 'DRINK', label: 'Two-for-one', condition: null, activeUntil: '2026-12-24' }], price: { entry: null } }), null);
});

test('guests: a one-week guest and a rotating night’s act are guests; the turn order and a one-off’s lineup are not', () => {
	const rows = buildWeek(
		week,
		[
			res({ id: 'turns', dayOfWeek: 2, rotation: ['Fauti Band', 'Ivuga Band'], rotationAnchor: '2026-12-22' }),
			res({ id: 'rotating', dayOfWeek: 3, rotatingAct: true, lineup: ['House DJ'] })
		],
		[
			// Ivuga swapped in on Fauti's turn: still the night's own act, not a guest.
			occ({ id: 'turns-swap', residencyId: 'turns', date: '2026-12-22', venue: venue('turns'), eventName: 'turns', lineup: ['Ivuga Band'] }),
			occ({ id: 'rotating-wk', residencyId: 'rotating', date: '2026-12-23', venue: venue('rotating'), eventName: 'rotating', lineup: ['Sheebah', 'House DJ'] }),
			occ({ id: 'gig', date: '2026-12-24', lineup: ['Big Band'] })
		]
	);
	const by = Object.fromEntries(rows.map((r) => [r.eventName, oneFact(r)?.text ?? null]));
	assert.deepEqual(by, { turns: null, rotating: 'Guest: Sheebah', gig: null });
	// Two guests read as a list.
	assert.equal(oneFact({ date: week, perks: [], price: { entry: null }, guests: ['A', 'B', 'C'] })?.text, 'Guests: A, B and C');
});
