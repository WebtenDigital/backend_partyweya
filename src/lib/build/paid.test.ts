// Paid clients, dated: who pays on a row's date (venue, an act billed that
// date — turn-taking and one-week guests through buildWeek — or organiser),
// the label, and the engagement form's dates.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { covers, endOfMonth, engagementFrom, engagementState, paidLabel, paidOn, type Engagement } from './paid.ts';
import { buildWeek, type OccurrenceIn, type ResidencyIn } from './week.ts';

const week = '2026-11-30'; // Mon 30 Nov – Sun 6 Dec: a week across two months
const venue = (id: string) => ({ id, name: id, zone: 'KOLOLO', division: null, phone: null });
const res = (o: Partial<ResidencyIn> & { id: string; dayOfWeek: number }): ResidencyIn => ({
	venue: venue(o.id), eventName: o.id, category: 'LIVE_BAND', startTime: '21:00', prices: [], register: 'SOCIAL', recurrence: 'WEEKLY',
	claimType: 'FACTUAL', source: 'OWNER', lastConfirmed: '2026-11-25', attendedAt: null, attendedBy: null, clearsF2: null, lineup: [], perks: [], ...o
});
const occ = (o: Partial<OccurrenceIn> & { id: string; date: string }): OccurrenceIn => ({
	venue: venue(o.id), residencyId: null, eventName: o.id, category: 'LIVE_BAND', startTime: '20:00', prices: [], register: 'SOCIAL',
	claimType: 'FACTUAL', source: 'OWNER', status: 'CONFIRMED', confirmedOn: '2026-11-25', attendedAt: null, attendedBy: null, clearsF2: null, lineup: [], perks: [], ...o
});
const eng = (o: Partial<Engagement>): Engagement => ({ id: 'e', venueId: null, actId: null, organiserId: null, product: 'Line 1', startDate: '2026-12-01', endDate: '2026-12-31', ...o });
// Billed names → act ids, as the loader resolves them (name or alias).
const ACTS: Record<string, string> = { 'fauti band': 'fauti', 'ivuga band': 'ivuga', 'heaven sam': 'heaven', 'h. sam': 'heaven' };
const actOf = (n: string) => ACTS[n.trim().toLowerCase()] ?? null;
const byKey = (rows: ReturnType<typeof buildWeek>, engagements: Engagement[]) => Object.fromEntries(rows.map((r) => [`${r.eventName}|${r.date}`, paidLabel(paidOn(r, engagements, actOf))]));

test('a venue engagement: its nights inside the dates are paid, outside are not', () => {
	// Tue 1 Dec is in a December engagement; Mon 30 Nov is not.
	const rows = buildWeek(week, [res({ id: 'tehilas', dayOfWeek: 1 }), res({ id: 'tehilas-tue', dayOfWeek: 2, venue: venue('tehilas') }), res({ id: 'salut', dayOfWeek: 2 })], []);
	assert.deepEqual(byKey(rows, [eng({ venueId: 'tehilas' })]), {
		'tehilas|2026-11-30': null,
		'tehilas-tue|2026-12-01': 'PAID · venue',
		'salut|2026-12-01': null
	});
	// Both ends inclusive.
	assert.equal(covers(eng({}), '2026-12-01'), true);
	assert.equal(covers(eng({}), '2026-12-31'), true);
	assert.equal(covers(eng({}), '2027-01-01'), false);
});

test('an act engagement follows the act to the dates it’s billed: whose turn it is, and a one-week guest', () => {
	const rows = buildWeek(
		week,
		[
			// Fauti and Ivuga take turns on Thursdays; Fauti's turn on 3 Dec, Ivuga's the week after.
			res({ id: 'kyadi', dayOfWeek: 4, rotation: ['Fauti Band', 'Ivuga Band'], rotationAnchor: '2026-12-03' }),
			res({ id: 'jazz', dayOfWeek: 5, lineup: ['Ivuga Band'] }),
			res({ id: 'villa', dayOfWeek: 6, lineup: ['Ivuga Band'] })
		],
		// One week only: Heaven Sam (billed under an alias) guests at Villa on Sat 5 Dec.
		[occ({ id: 'villa-guest', residencyId: 'villa', date: '2026-12-05', venue: venue('villa'), eventName: 'villa', lineup: ['Ivuga Band', 'H. Sam'] })]
	);
	assert.deepEqual(byKey(rows, [eng({ actId: 'fauti' })]), { 'kyadi|2026-12-03': 'PAID · act', 'jazz|2026-12-04': null, 'villa|2026-12-05': null });
	assert.deepEqual(byKey(rows, [eng({ actId: 'ivuga' })]), { 'kyadi|2026-12-03': null, 'jazz|2026-12-04': 'PAID · act', 'villa|2026-12-05': 'PAID · act' });
	assert.deepEqual(byKey(rows, [eng({ actId: 'heaven' })]), { 'kyadi|2026-12-03': null, 'jazz|2026-12-04': null, 'villa|2026-12-05': 'PAID · act' });
	// The next week the turn passes to Ivuga.
	const next = buildWeek('2026-12-07', [res({ id: 'kyadi', dayOfWeek: 4, rotation: ['Fauti Band', 'Ivuga Band'], rotationAnchor: '2026-12-03' })], []);
	assert.deepEqual(byKey(next, [eng({ actId: 'fauti' })]), { 'kyadi|2026-12-10': null });
	assert.deepEqual(byKey(next, [eng({ actId: 'ivuga' })]), { 'kyadi|2026-12-10': 'PAID · act' });
});

test('an organiser engagement: the nights they run — an override’s own organiser, else the standing night’s', () => {
	const rows = buildWeek(
		week,
		[res({ id: 'blankets', dayOfWeek: 6, organiserId: 'kellen' }), res({ id: 'other', dayOfWeek: 7 })],
		[occ({ id: 'other-sun', residencyId: 'other', date: '2026-12-06', venue: venue('other'), eventName: 'other', organiserId: 'kellen' })]
	);
	assert.deepEqual(byKey(rows, [eng({ organiserId: 'kellen' })]), { 'blankets|2026-12-05': 'PAID · organiser', 'other|2026-12-06': 'PAID · organiser' });
});

test('the label: who pays, always in the order venue, act, organiser — none when nobody does', () => {
	const [row] = buildWeek(week, [res({ id: 'tehilas', dayOfWeek: 3, lineup: ['Fauti Band'], organiserId: 'kellen' })], []);
	const all = [eng({ organiserId: 'kellen' }), eng({ actId: 'fauti' }), eng({ venueId: 'tehilas' })];
	assert.equal(paidLabel(paidOn(row, all, actOf)), 'PAID · venue + act + organiser');
	assert.equal(paidLabel(paidOn(row, [all[0], all[2]], actOf)), 'PAID · venue + organiser');
	assert.equal(paidLabel(paidOn(row, [all[1], all[0]], actOf)), 'PAID · act + organiser');
	assert.equal(paidLabel(paidOn(row, [eng({ venueId: 'tehilas' }), eng({ venueId: 'tehilas', product: 'bundle' })], actOf)), 'PAID · venue'); // two at once: still one word
	assert.equal(paidLabel(paidOn(row, [], actOf)), null);
	assert.equal(paidLabel(undefined), null);
});

test('an engagement’s dates: the end defaults to the start month’s last day; never open-ended or backwards', () => {
	assert.equal(endOfMonth('2026-12-05'), '2026-12-31');
	assert.equal(endOfMonth('2028-02-10'), '2028-02-29');
	assert.equal(endOfMonth('2027-02-01'), '2027-02-28');
	assert.deepEqual(engagementFrom({ product: ' Line 1 campaign ', startDate: '2026-12-05', endDate: '' }), { product: 'Line 1 campaign', startDate: '2026-12-05', endDate: '2026-12-31' });
	assert.deepEqual(engagementFrom({ product: 'Pro', startDate: '2026-12-05', endDate: '2027-01-15' }), { product: 'Pro', startDate: '2026-12-05', endDate: '2027-01-15' });
	assert.deepEqual(engagementFrom({ product: 'Pro', startDate: '2026-12-05', endDate: '2026-12-04' }), { error: 'It ends before it starts.' });
	assert.deepEqual(engagementFrom({ product: '', startDate: '2026-12-05', endDate: null }), { error: 'What they’re paying for — a product or tier.' });
	assert.deepEqual(engagementFrom({ product: 'Pro', startDate: '2026-02-30', endDate: null }), { error: 'A start date.' });
	assert.equal(engagementState(eng({}), '2026-11-30'), 'upcoming');
	assert.equal(engagementState(eng({}), '2026-12-31'), 'active');
	assert.equal(engagementState(eng({}), '2027-01-01'), 'ended');
});
