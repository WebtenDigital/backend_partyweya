// "Lead from this flyer" (stage 1c-b), the pure part: duplicates (one date and
// standing), the default source by sender, the default name, what a handled
// flyer shows.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { attachAddLabel, defaultSource, differsNote, flyerAdds, flyerDuplicates, flyerNote, handledLine, isFlyerValue, nameLikeness, type OnFile } from './inbox/flyer.ts';
import { indexRegister, matchSender } from './inbox/match.ts';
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

test('default source by sender: a collector → social media; anyone else → flyer', () => {
	assert.equal(defaultSource(true), 'SOCIAL_MEDIA');
	assert.equal(defaultSource(false), 'FLYER');
});

test('a collector: its own kind — never unknown, whatever the register says about the number', () => {
	const contact = (o: object) => ({ phone: '+256700000001', label: 'ROMANNI', ignored: false, act: null, venue: null, organiser: null, ...o });
	const reg = (o: object) => indexRegister({ contacts: [contact(o)], acts: [{ id: 'a', name: 'Some Act', phone: '+256700000001' }], venues: [], organisers: [], bookingLines: [] });
	assert.deepEqual(matchSender('+256700000001', reg({ collector: true })), { status: 'collector', label: 'ROMANNI', person: null, personRole: null });
	assert.equal(matchSender('+256700000001', reg({ collector: false })).status, 'matched'); // without the flag: the register's match
	assert.equal(matchSender('+256700000001', reg({ collector: true, ignored: true })).status, 'ignored'); // ignoring still wins
});

test('default name: "[act] at [venue]", or the category with nobody billed', () => {
	assert.equal(defaultNightName({ lineup: ['Ivuga Band', 'DJ Shiru'], venueName: 'Kyaddie', category: 'LIVE_BAND' }), 'Ivuga Band at Kyaddie');
	assert.equal(defaultNightName({ lineup: [], venueName: 'Kyaddie', category: 'LIVE_BAND' }), 'Live band at Kyaddie');
	assert.equal(defaultNightName({ lineup: [], venueName: 'Kyaddie', category: 'OTHER' }), 'Night at Kyaddie');
});

test('what a handled flyer shows, and what a flyer settlement is', () => {
	assert.equal(handledLine({ action: 'ADD', eventName: 'Ivuga Band at Kyaddie', dateLabel: '20 Dec' }), '→ lead: Ivuga Band at Kyaddie, 20 Dec');
	assert.equal(handledLine({ action: 'EVIDENCE', eventName: 'Live Band Sunday at Kyadi', dateLabel: '20 Dec' }), '→ evidence for: Live Band Sunday at Kyadi');
	assert.equal(handledLine({ action: 'SKIP', eventName: '', dateLabel: null, reason: ' past date ' }), '→ skipped: past date');
	assert.equal(handledLine({ action: 'SKIP', eventName: '', dateLabel: null, reason: null }), '→ skipped');
	assert.equal(isFlyerValue({ flyer: true, mediaId: 'm', messageId: 'x', eventName: 'n' }), true);
	assert.equal(isFlyerValue({ startTime: '20:00', lineup: [] }), false);
	assert.equal(isFlyerValue(null), false);
	assert.equal(flyerNote('Instagram, @kyadi', 'SOCIAL_MEDIA'), 'From a flyer (social media) — Instagram, @kyadi. Needs a call.');
	assert.equal(flyerNote(null, 'FLYER'), 'From a flyer (flyer). Needs a call.');
});

const file = (o: Partial<OnFile> = {}): OnFile => ({ billed: ['Fauti Band'], startTime: null, priced: false, amounts: [], priceWords: null, ...o });
const said = (o: { lineup?: string[]; startTime?: string | null; price?: string | null; amounts?: number[] | null } = {}) => ({ lineup: [], startTime: null, price: null, amounts: null, ...o });

test('attach + add: only what the night lacks — acts not billed, a start or a price it has none of', () => {
	const a = flyerAdds(file(), said({ lineup: ['fauti band', 'Heaven Sam', 'Heaven  Sam'], startTime: '21:00', price: 'Entry 20K', amounts: [20000] }));
	assert.deepEqual(a, { acts: ['Heaven Sam'], startTime: '21:00', price: 'Entry 20K', offer: null, differs: [] }); // Fauti billed already; Heaven Sam once
	assert.equal(attachAddLabel(a), 'Attach + add Heaven Sam to the lineup, the start time (21:00) and the price (Entry 20K)');
	assert.equal(attachAddLabel(flyerAdds(file(), said({ lineup: ['Heaven Sam'] }))), 'Attach + add Heaven Sam to the lineup');
	// An act that takes turns there is billed already.
	assert.deepEqual(flyerAdds(file({ billed: ['Fauti Band', 'Ivuga Band'] }), said({ lineup: ['Ivuga Band'] })).acts, []);
	// Nothing new and nothing different: no second button.
	assert.equal(attachAddLabel(flyerAdds(file({ startTime: '21:00' }), said({ lineup: ['Fauti Band'], startTime: '21:00' }))), null);
});

test('attach + add: never over what the night has — a different start or price goes to the call note', () => {
	const a = flyerAdds(file({ startTime: '20:00', priced: true, amounts: [20000], priceWords: 'Entry 20K' }), said({ lineup: ['Heaven Sam'], startTime: '22:00', price: 'Entry 30K', amounts: [30000] }));
	assert.equal(a.startTime, null);
	assert.equal(a.price, null);
	assert.deepEqual(a.differs, ['starts 22:00 on the flyer, 20:00 on file', 'price on the flyer: Entry 30K (on file: Entry 20K)']);
	assert.equal(attachAddLabel(a), 'Attach + add Heaven Sam to the lineup, and note what differs');
	assert.equal(attachAddLabel({ ...a, acts: [] }), 'Attach + note what differs for a call');
	assert.equal(differsNote(a.differs, 'SOCIAL_MEDIA'), 'Flyer (social media) differs: starts 22:00 on the flyer, 20:00 on file; price on the flyer: Entry 30K (on file: Entry 20K). Needs a call.');
	assert.equal(differsNote([], 'SOCIAL_MEDIA'), null);
	// The same price, worded or as rows, isn't a difference.
	assert.deepEqual(flyerAdds(file({ priced: true, priceWords: 'entry  20k' }), said({ price: 'Entry 20K' })).differs, []);
	assert.deepEqual(flyerAdds(file({ priced: true, amounts: [50000, 20000] }), said({ price: 'Entry 20K; VIP 50K', amounts: [20000, 50000] })).differs, []);
	// A price it has as a gate fee only (no rows) still counts as having one: words that don't read as prices are a difference.
	assert.deepEqual(flyerAdds(file({ priced: true }), said({ price: 'Free before 10' })).differs, ['price on the flyer: Free before 10']);
});

test('attach + add: an offer the night lacks is offered; one it has (same type and wording) is not', () => {
	const offer = { kind: 'DRINK', label: 'Half-price cocktails', condition: 'before 9pm', until: null };
	const had = file({ offers: [{ kind: 'DRINK', label: 'half-price  cocktails' }] });
	assert.equal(flyerAdds(had, said({ ...{}, lineup: [] , offer } as never)).offer, null);
	const a = flyerAdds(file({ offers: [{ kind: 'FOOD', label: 'Half-price cocktails' }] }), { ...said(), offer });
	assert.deepEqual(a.offer, offer); // another type with the same words is another offer
	assert.equal(attachAddLabel(a), 'Attach + add the offer (Half-price cocktails)');
	assert.equal(attachAddLabel(flyerAdds(file(), { ...said({ lineup: ['Heaven Sam'] }), offer: { kind: 'THEME', label: '80s night', condition: null, until: null } })), 'Attach + add Heaven Sam to the lineup and the theme (80s night)');
});
