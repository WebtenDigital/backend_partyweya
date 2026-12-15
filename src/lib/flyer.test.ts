// "Lead from this flyer" (stage 1c-b), the pure part: duplicates (one date and
// standing), the default source by sender, the default name, what a handled
// flyer shows.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { defaultSource, flyerDuplicates, flyerNote, handledLine, isFlyerValue, isOwnContact, nameLikeness } from './inbox/flyer.ts';
import { defaultNightName, type VenueNight } from './inbox/weekreview.ts';
import { standingRule, type StandingRule } from './build/add.ts';

const vn = (o: Partial<VenueNight> & { id: string }): VenueNight => ({
	kind: 'residency', venueId: 'kyadi', eventName: o.id, dayOfWeek: 7, date: null, startTime: null, lineup: [], rotatingAct: false,
	recurrence: 'WEEKLY', anchorDate: null, monthlyOrdinal: null, ...o
});
const onFile = [
	vn({ id: 'sundays', eventName: 'Live Band Sunday at Kyadi', lineup: ['Fauti Band'] }),
	vn({ id: 'friday-gig', kind: 'occurrence', eventName: 'Comedy Night', dayOfWeek: 5, date: '2026-12-18', recurrence: 'ONE_OFF' }),
	vn({ id: 'friday-other', kind: 'occurrence', eventName: 'Xmas Friday Bash', dayOfWeek: 5, date: '2026-12-18', recurrence: 'ONE_OFF' }),
	vn({ id: 'elsewhere', venueId: 'villa', eventName: 'Villa Sundays' })
];
const weekly = (date: string) => standingRule('weekly', { day: new Date(`${date}T00:00:00Z`).getUTCDay() || 7 }) as StandingRule;

test('one date: the venue’s nights on that date, the closest name first', () => {
	const ids = (date: string, name: string) => flyerDuplicates(onFile, 'kyadi', { date, name }).map((n) => n.id);
	assert.deepEqual(ids('2026-12-18', 'Xmas Bash at Kyadi'), ['friday-other', 'friday-gig']); // both that date; the likelier first
	assert.deepEqual(ids('2026-12-18', 'Comedy Night Live'), ['friday-gig', 'friday-other']);
	assert.deepEqual(ids('2026-12-20', 'Fauti Band at Kyadi'), ['sundays']); //                 the standing night runs that Sunday
	assert.deepEqual(ids('2026-12-19', 'Anything'), []); //                                    nothing on a Saturday
	assert.deepEqual(flyerDuplicates(onFile, 'nowhere', { date: '2026-12-20' }), []); //      a new venue has nothing on file
});

test('standing night: the venue’s standing night on that weekday, or by the same name', () => {
	const ids = (date: string, name: string) => flyerDuplicates(onFile, 'kyadi', { rule: weekly(date), name }).map((n) => n.id);
	assert.deepEqual(ids('2026-12-20', 'Sunday Jam'), ['sundays']); //                 same weekday
	assert.deepEqual(ids('2026-12-19', 'Live Band Sunday at Kyadi'), ['sundays']); //  same name, another day
	assert.deepEqual(ids('2026-12-19', 'Saturday Sessions'), []); //                   neither
	assert.deepEqual(ids('2026-12-18', 'Comedy Night'), []); //                        one-offs aren't a standing night's duplicate
});

test('name likeness: shared words, ignoring the/at/and/night/live', () => {
	assert.equal(nameLikeness('Live Band Sunday at Kyadi', 'Band Sunday Kyadi'), 1);
	assert.equal(nameLikeness('Comedy Night', 'Xmas Bash'), 0);
	assert.equal(nameLikeness('', 'x'), 0);
});

test('default source by sender: our own number → social media; anyone else → flyer', () => {
	assert.equal(defaultSource(isOwnContact({ label: 'ROMANNI' }, 'ROMANNI')), 'SOCIAL_MEDIA');
	assert.equal(defaultSource(isOwnContact({ label: null, person: ' romanni ' }, 'ROMANNI')), 'SOCIAL_MEDIA');
	assert.equal(defaultSource(isOwnContact({ label: 'Fauti', person: 'Fauti' }, 'ROMANNI')), 'FLYER');
	assert.equal(defaultSource(isOwnContact(null, 'ROMANNI')), 'FLYER');
	assert.equal(isOwnContact({ label: '' }, ''), false); // no caller name: nobody is us
});

test('default name: "[act] at [venue]", or the category with nobody billed', () => {
	assert.equal(defaultNightName({ lineup: ['Ivuga Band', 'DJ Shiru'], venueName: 'Kyaddie', category: 'LIVE_BAND' }), 'Ivuga Band at Kyaddie');
	assert.equal(defaultNightName({ lineup: [], venueName: 'Kyaddie', category: 'LIVE_BAND' }), 'Live band at Kyaddie');
	assert.equal(defaultNightName({ lineup: [], venueName: 'Kyaddie', category: 'OTHER' }), 'Night at Kyaddie');
});

test('what a handled flyer shows, and what a flyer settlement is', () => {
	assert.equal(handledLine({ action: 'ADD', eventName: 'Ivuga Band at Kyaddie', dateLabel: '20 Dec' }), '→ lead: Ivuga Band at Kyaddie, 20 Dec');
	assert.equal(handledLine({ action: 'EVIDENCE', eventName: 'Live Band Sunday at Kyadi', dateLabel: '20 Dec' }), '→ evidence for: Live Band Sunday at Kyadi');
	assert.equal(isFlyerValue({ flyer: true, mediaId: 'm', messageId: 'x', eventName: 'n' }), true);
	assert.equal(isFlyerValue({ startTime: '20:00', lineup: [] }), false);
	assert.equal(isFlyerValue(null), false);
	assert.equal(flyerNote('Instagram, @kyadi', 'SOCIAL_MEDIA'), 'From a flyer (social media) — Instagram, @kyadi. Needs a call.');
	assert.equal(flyerNote(null, 'FLYER'), 'From a flyer (flyer). Needs a call.');
});
