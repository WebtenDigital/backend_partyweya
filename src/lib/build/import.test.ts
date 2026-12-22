import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SOURCE_NAMES, confirms, formatPrices, nameWords, nearVenues, parseAmount, parseCsv, parseDate, parseImport, parsePrices, parseSource, parseTime, sameVenue } from './import.ts';
import { PROVENANCE } from './add.ts';

const HEADER =
	'Status,Needs,Date,Event,Venue,Venue check,Start,Register,Category,Prices,Zone (new venues only),Venue type (new venues only),Venue address (new venues only),Venue phone (new venues only),End,Source,Source link,Lineup,Booking phone,Notes (not imported)';
const row = (o: Record<string, string>) => {
	const cols = HEADER.split(',');
	return cols.map((c) => {
		const v = o[c.replace(/ \(.*\)/, '')] ?? '';
		return /[",\n]/.test(v) ? `"${v.replaceAll('"', '""')}"` : v;
	}).join(',');
};
const base = {
	Status: 'Ready',
	Date: 'Sat, 28 Nov 2026',
	Event: 'Melanin Soul-RnB',
	Venue: 'The Alchemist Kitchen and Bar',
	Start: '17:00',
	Register: 'Social',
	Category: 'Live band',
	Prices: 'Early bird 30K; Regular 62.5K',
	Source: 'Ticketing'
};
const TODAY = '2026-11-23';

test('CSV: quotes, doubled quotes, commas and newlines inside a field, CRLF', () => {
	assert.deepEqual(parseCsv('a,"b, c","say ""hi"""\r\n"two\nlines",x,\r\n'), [
		['a', 'b, c', 'say "hi"'],
		['two\nlines', 'x', '']
	]);
});

test('dates: ISO, and the sheet’s shown format; no year is refused', () => {
	assert.equal(parseDate('2026-11-28'), '2026-11-28');
	assert.equal(parseDate('Sat, 28 Nov 2026'), '2026-11-28');
	assert.equal(parseDate('28th November 2026'), '2026-11-28');
	assert.equal(parseDate('Sat 28 Nov'), null);
	assert.equal(parseDate('2026-02-30'), null);
});

test('times and amounts', () => {
	assert.equal(parseTime('9:00 PM'), '21:00');
	assert.equal(parseTime('21:00:00'), '21:00');
	assert.equal(parseTime('04:00'), '04:00');
	assert.equal(parseTime('9'), null);
	assert.equal(parseTime('25:00'), null);
	assert.equal(parseAmount('10,000'), 10000);
	assert.equal(parseAmount('UGX 1.5M'), 1500000);
	assert.equal(parseAmount('Free'), 0);
	assert.equal(parseAmount('ten'), null);
});

test('prices: tiers with labels, tables, timings; bad ones are named', () => {
	const { prices, bad } = parsePrices('Early bird 30K; Gate 40,000; VIP table 2M per table; Free; nonsense');
	assert.deepEqual(prices, [
		{ label: 'Early bird', amount: 30000, timing: 'ADVANCE', perTable: false, seats: null },
		{ label: 'Gate', amount: 40000, timing: 'GATE', perTable: false, seats: null },
		{ label: 'VIP table', amount: 2000000, timing: null, perTable: true, seats: null },
		{ label: 'Entry', amount: 0, timing: null, perTable: false, seats: null }
	]);
	assert.deepEqual(bad, ['nonsense']);
});

test('only Ready rows are read; the rest are counted', () => {
	const csv = [HEADER, row(base), row({ ...base, Status: 'To check', Event: 'B' }), row({ ...base, Status: 'Skip', Event: 'C' })].join('\n');
	const f = parseImport(csv, TODAY);
	assert.equal(f.problem, null);
	assert.equal(f.rows.length, 1);
	assert.equal(f.skipped, 2);
	const r = f.rows[0];
	assert.deepEqual(r.errors, []);
	assert.equal(r.line, 2);
	assert.equal(r.date, '2026-11-28');
	assert.equal(r.register, 'SOCIAL');
	assert.equal(r.category, 'LIVE_BAND');
	assert.equal(r.source, 'TICKETING');
	assert.equal(r.prices.length, 2);
});

test('a row is refused only for what makes it no night at all — the rest are warnings', () => {
	const f = parseImport([HEADER, row({ Status: 'Ready', Event: 'X', Start: '9pm-ish', Register: 'Loud', Prices: 'cheap' })].join('\n'), TODAY);
	const e = f.rows[0].errors.join(' | ');
	for (const want of ['No date', 'No venue', 'Unknown register', 'No source']) assert.ok(e.includes(want), `${want} in ${e}`);
	const w = f.rows[0].warnings.join(' | ');
	for (const want of ['Start “9pm-ish”', 'No category', 'Price “cheap”']) assert.ok(w.includes(want), `${want} in ${w}`);
});

test('attended can’t come from a sheet; a reader’s tip is a lead with a warning', () => {
	const f = parseImport([HEADER, row({ ...base, Source: 'Attended' }), row({ ...base, Event: 'Tip', Source: 'Audience' })].join('\n'), TODAY);
	assert.ok(f.rows[0].errors.some((e) => e.includes('Attended')));
	assert.ok(f.rows[1].warnings.some((w) => w.includes('no claim')));
});

test('the claim and register status columns are ignored, and said so', () => {
	const f = parseImport([`${HEADER},Claim,Register status`, `${row(base)},Transferred,Confirmed`].join('\n'), TODAY);
	assert.deepEqual(f.ignoredColumns, ['Claim', 'Register status']);
	assert.deepEqual(f.rows[0].errors, []);
});

test('status comes from the source, as on /add — a ticket platform now confirms', () => {
	assert.equal(confirms('TICKETING'), true);
	assert.equal(confirms('SOCIAL_MEDIA'), false);
	assert.equal(confirms('PRESS'), false);
	assert.equal(confirms('FLYER'), false);
	assert.equal(confirms('OWNER'), true);
	assert.equal(confirms('PROMOTER'), true);
	assert.equal(confirms('AUDIENCE'), false);
});

test('the same night twice in one file: the second is refused', () => {
	const f = parseImport([HEADER, row(base), row({ ...base, Venue: 'the alchemist kitchen & bar' })].join('\n'), TODAY);
	assert.deepEqual(f.rows[0].errors, []);
	assert.ok(f.rows[1].errors.some((e) => e.includes('line 2')));
});

test('a past date and a missing start time are warnings, not errors', () => {
	const f = parseImport([HEADER, row({ ...base, Date: '2026-11-01', Start: '' })].join('\n'), TODAY);
	assert.deepEqual(f.rows[0].errors, []);
	assert.equal(f.rows[0].warnings.length, 2);
});

test('the wrong file says what it is missing', () => {
	assert.match(parseImport('Name,Phone\nA,1', TODAY).problem!, /no date, event, venue/);
});

test('the older price columns still read when there is no Prices column', () => {
	const header = HEADER.replace('Prices', 'Price at gate (UGX),Price advance (UGX)');
	const cols = header.split(',');
	const line = cols.map((c) => ({ Status: 'Ready', Date: '2026-11-28', Event: 'E', Venue: 'V', Register: 'Chill', Category: 'Other', Source: 'Flyer', 'Price at gate (UGX)': '"20,000"', 'Price advance (UGX)': '15000' })[c] ?? '').join(',');
	const r = parseImport([header, line].join('\n'), TODAY).rows[0];
	assert.deepEqual(r.prices.map((p) => [p.label, p.amount, p.timing]), [['Entry', 20000, 'GATE'], ['Advance', 15000, 'ADVANCE']]);
});

test('venue matching: exact ignores case and "the"; near finds a longer flyer name', () => {
	const venues = [{ name: 'Kickoff Sports Bar' }, { name: 'The Alchemist Kitchen and Bar' }, { name: 'Vault' }];
	assert.equal(sameVenue('the alchemist kitchen and bar', venues)?.name, 'The Alchemist Kitchen and Bar');
	assert.deepEqual(nearVenues('Kickoff Sports Bar & Grill', venues).map((v) => v.name), ['Kickoff Sports Bar']);
	assert.deepEqual(nearVenues('Vaults', venues).map((v) => v.name), ['Vault']);
	assert.deepEqual(nearVenues('Le Chateau', venues), []);
});

// ─── The weekly sweep's month tabs ────────────────────────────────────────

const TAB = 'EVENT,DATE,START TIME,VENUE AS ANNOUNCED,ACT(S),ADVERTISED PRICE,DEADLINE (WHAT AND WHEN),LINK,SOURCE,SOURCE HANDLE,IMPORTED,CATEGORY,NEEDS A CALL,REGISTER';
const tab = (o: Record<string, string>) =>
	TAB.split(',').map((c) => {
		const v = o[c] ?? '';
		return /[",\n]/.test(v) ? `"${v.replaceAll('"', '""')}"` : v;
	}).join(',');
const night = {
	EVENT: 'Afro Soul Sunday',
	DATE: 'Sun, 13 Dec 2026',
	'START TIME': '17:00',
	'VENUE AS ANNOUNCED': 'Kololo Airstrip',
	'ACT(S)': 'Joshua Baraka, Azawi',
	'ADVERTISED PRICE': 'Ordinary 50K; VIP 150K',
	'DEADLINE (WHAT AND WHEN)': 'Early bird ends 10 Dec',
	LINK: 'https://quicket.co.ug/events/123',
	SOURCE: 'Quicket',
	'SOURCE HANDLE': '@afrosoul',
	IMPORTED: '',
	CATEGORY: 'Concert',
	REGISTER: 'High energy'
};
const one = (o: Record<string, string> = {}) => parseImport([TAB, tab({ ...night, ...o })].join('\n'), '2026-12-11').rows[0];
const lead = (r: ReturnType<typeof one>) => !(r.source && confirms(r.source) && r.startTime && !r.callNote);

test('month tab: ACT(S), VENUE AS ANNOUNCED, ADVERTISED PRICE and LINK read; no Status column reads every row', () => {
	const f = parseImport([TAB, tab(night), tab({ ...night, EVENT: 'Second' })].join('\n'), '2026-12-11');
	assert.equal(f.problem, null);
	assert.equal(f.rows.length, 2); //   no Status column: every row
	assert.equal(f.skipped, 0);
	const r = f.rows[0];
	assert.deepEqual(r.errors, []);
	assert.equal(r.venue, 'Kololo Airstrip');
	assert.deepEqual(r.lineup, ['Joshua Baraka', 'Azawi']);
	assert.deepEqual(r.prices.map((p) => [p.label, p.amount]), [['Ordinary', 50000], ['VIP', 150000]]);
	assert.equal(r.priceNote, 'Ordinary 50K; VIP 150K'); // kept verbatim even when parsed
	assert.equal(r.sourceLink, 'https://quicket.co.ug/events/123');
	assert.deepEqual(f.ignoredColumns, ['DEADLINE (WHAT AND WHEN)', 'SOURCE HANDLE', 'IMPORTED']);
});

test('month tab: a Quicket row is confirmed; with NEEDS A CALL filled it is a lead, the reason kept', () => {
	const q = one();
	assert.equal(q.source, 'TICKETING');
	assert.equal(lead(q), false);
	const flagged = one({ 'NEEDS A CALL': 'Quicket says 17:00, Instagram says midnight' });
	assert.equal(flagged.source, 'TICKETING');
	assert.equal(flagged.callNote, 'Quicket says 17:00, Instagram says midnight');
	assert.equal(lead(flagged), true);
});

test('month tab: Instagram and Evento rows are leads', () => {
	const ig = one({ SOURCE: 'Instagram' });
	assert.equal(ig.source, 'SOCIAL_MEDIA');
	assert.equal(lead(ig), true);
	const ev = one({ SOURCE: 'Evento UG' });
	assert.equal(ev.source, 'PRESS');
	assert.equal(lead(ev), true);
});

test('source names: any ticket platform in a list wins; otherwise the first; an unknown one is named', () => {
	assert.equal(parseSource('Instagram, Quicket').source, 'TICKETING');
	assert.equal(parseSource('Evento Ug / Instagram').source, 'PRESS');
	assert.equal(parseSource('nrg radio').source, 'SOCIAL_MEDIA');
	assert.equal(parseSource('Social media').source, 'SOCIAL_MEDIA'); // the old enum words still read
	assert.match(parseSource('Instagram, Blog Ug').error!, /Unknown source: “Blog Ug”/);
	// The sheet separates with semicolons: a ticket platform anywhere in the list still wins.
	assert.deepEqual(parseSource('Evento; Quicket; All Events Kampala'), { source: 'TICKETING', error: null });
	assert.deepEqual(parseSource('Evento'), { source: 'PRESS', error: null });
	assert.equal(parseSource('OBO Entertainment').source, 'SOCIAL_MEDIA');
	assert.ok(SOURCE_NAMES.TICKETING.includes('Quicket'));
});

test('month tab: blank register and category import, as warnings — category as Other', () => {
	const r = one({ REGISTER: '', CATEGORY: '' });
	assert.deepEqual(r.errors, []);
	assert.equal(r.register, null);
	assert.equal(r.category, 'OTHER');
	assert.ok(r.warnings.some((w) => w.includes('Register not set')));
	assert.ok(r.warnings.some((w) => w.includes('imports as Other')));
	assert.ok(one({ CATEGORY: 'Rave' }).errors.some((e) => e.includes('Unknown category')));
});

test('month tab: "Midnight" is 00:00, "noon" is 12:00; "Late" imports with no time, as a lead', () => {
	assert.equal(one({ 'START TIME': 'Midnight' }).startTime, '00:00');
	assert.equal(one({ 'START TIME': 'noon' }).startTime, '12:00');
	const late = one({ 'START TIME': 'Late' });
	assert.deepEqual(late.errors, []);
	assert.equal(late.startTime, null);
	assert.ok(late.warnings.some((w) => w.includes('“Late”')));
	assert.equal(lead(late), true); // a confirming source still needs a start time
});

test('month tab: an unreadable price saves no rows and keeps the text as advertised', () => {
	const r = one({ 'ADVERTISED PRICE': 'Ordinary 50K; VVIP ask at the gate' });
	assert.deepEqual(r.errors, []);
	assert.deepEqual(r.prices, []);
	assert.equal(r.priceNote, 'Ordinary 50K; VVIP ask at the gate');
	assert.ok(r.warnings.some((w) => w.includes('no price saved')));
});

test('month tab: venue TBA is refused, saying the venue isn’t announced yet', () => {
	for (const v of ['TBA', 'tbc', 'TBA.']) assert.ok(one({ 'VENUE AS ANNOUNCED': v }).errors.some((e) => e.includes('Venue not announced yet')), v);
});

test('a paste straight from the sheet (tab-separated) reads the same', () => {
	const tsv = [TAB.replaceAll(',', '\t'), TAB.split(',').map((c) => ({ ...night, 'ACT(S)': 'Azawi' } as Record<string, string>)[c] ?? '').join('\t')].join('\n');
	const r = parseImport(tsv, '2026-12-11').rows[0];
	assert.deepEqual(r.errors, []);
	assert.equal(r.venue, 'Kololo Airstrip');
	assert.equal(r.source, 'TICKETING');
});

test('/add: “A ticket platform is selling it” confirms; a listing or flyer stays a lead', () => {
	const ticketing = PROVENANCE.find((p) => p.key === 'ticketing')!;
	assert.equal(ticketing.confirms, true);
	assert.deepEqual(ticketing.sources.map((s) => s.key), ['TICKETING']);
	const listing = PROVENANCE.find((p) => p.key === 'listing')!;
	assert.equal(listing.confirms, false);
	assert.deepEqual(listing.sources.map((s) => s.key), ['SOCIAL_MEDIA', 'FLYER', 'PRESS']);
});

test('a price range is never a tier: one "From" row at the low end', () => {
	const rows = (v: string) => parsePrices(v).prices.map((p) => [p.label, p.amount, p.perTable]);
	assert.deepEqual(rows('UGX 300,000-5,000,000'), [['From', 300000, false]]);
	assert.deepEqual(rows('UGX 20,000-600,000; table UGX 1,000,000'), [['From', 20000, false], ['Table', 1000000, true]]);
	assert.deepEqual(rows('From UGX 60,000'), [['From', 60000, false]]);
	assert.deepEqual(rows('20K – 50K'), [['From', 20000, false]]);
	assert.deepEqual(parsePrices('UGX 300,000-5,000,000').bad, []);
});

test('no number may hide in a label: such a part is unreadable, so the cell is kept as text', () => {
	assert.deepEqual(parsePrices('2 for 50K').bad, ['2 for 50K']);
	assert.deepEqual(parsePrices('Entry 10K, 20K after 9').bad, ['Entry 10K, 20K after 9']);
	const r = one({ 'ADVERTISED PRICE': 'Ordinary 30K; 5 people 100K' });
	assert.deepEqual(r.prices, []); // a partial list would publish the wrong "from" price
	assert.equal(r.priceNote, 'Ordinary 30K; 5 people 100K');
	assert.ok(r.warnings.some((w) => w.includes('no price saved')));
});

test('a blank register warns but never makes a ticketing row a lead', () => {
	const r = one({ REGISTER: '' });
	assert.equal(r.register, null);
	assert.equal(lead(r), false);
	const w = r.warnings.find((x) => x.includes('Register not set'))!;
	assert.ok(!/lead/.test(w), w);
});

test('near venues: the register name’s telling words, all in the sheet’s — offered, never matched', () => {
	const register = [{ name: '1420' }, { name: 'Guvnor' }, { name: 'National Theatre' }, { name: 'Protea Skyz Hotel' }, { name: '1421 Bar' }, { name: 'Theatre Labonita' }];
	const near = (n: string) => nearVenues(n, register).map((v) => v.name);
	assert.deepEqual(near('Fourteen Twenty'), ['1420']); //                     number words are digits
	assert.deepEqual(near('Club Guvnor'), ['Guvnor']); //                       "club" is filler
	assert.deepEqual(near('Uganda National Theatre'), ['National Theatre']);
	assert.deepEqual(near('Protea Hotel Kampala Skyz, Naguru'), ['Protea Skyz Hotel']); // read up to the comma
	// None of these is an exact match, so each is a question on the preview, not a link.
	for (const n of ['Fourteen Twenty', 'Club Guvnor', 'Uganda National Theatre', 'Protea Hotel Kampala Skyz, Naguru']) assert.equal(sameVenue(n, register), undefined, n);
	// And not too wide: a different number, a word missing, the part after the comma.
	assert.deepEqual(near('Fourteen Twenty One'), []);
	assert.deepEqual(near('Theatre Royal'), []);
	assert.deepEqual(near('Kampala, National Theatre grounds'), []);
});

test('name words: filler and punctuation dropped; runs of number words read as a name says them', () => {
	assert.deepEqual(nameWords('The Fourteen Twenty Lounge & Bar'), ['1420', 'bar']);
	assert.deepEqual(nameWords('Twenty One Club'), ['21']);
	assert.deepEqual(nameWords('Protea Hotel Kampala Skyz'), ['protea', 'kampala', 'skyz']);
});


// ─── The forms acts write (stage 2 fixes, 22 Dec) ───────────────────────

const tiers = (v: string) => parsePrices(v).prices.map((p) => [p.label, p.amount, p.perTable, p.seats]);

test('tiered prices: one row per tier, each with its label — an age in a child’s label is kept, tidied', () => {
	assert.deepEqual(tiers('Adults 125K; Kids (4-10yrs) 75K'), [
		['Adults', 125000, false, null],
		['Kids 4–10', 75000, false, null]
	]);
	assert.deepEqual(tiers('Children under 12 10K'), [['Children under 12', 10000, false, null]]);
	assert.deepEqual(tiers('Kids (4 to 10 years) 30K'), [['Kids 4–10', 30000, false, null]]);
	assert.equal(formatPrices(parsePrices('Adults 125K; Kids (4-10yrs) 75K').prices), 'Adults 125K; Kids 4–10 75K');
});

test('every way an act writes 125K reads as 125,000; "Free" and "free entry" stay free', () => {
	for (const v of ['125K', '125k', '125,000', 'UGX 125,000', 'Shs 125k', '125K per person', 'Shs. 125,000/=', 'ugx125k'])
		assert.deepEqual(tiers(v), [['Entry', 125000, false, null]], v);
	for (const v of ['Free', 'free entry', 'Entry free', 'FREE ENTRANCE']) assert.deepEqual(tiers(v), [['Entry', 0, false, null]], v);
	assert.deepEqual(tiers('Adults 125K per person'), [['Adults', 125000, false, null]]);
});

test('a table size or an age range is never a price; a table’s price is per table, with its seats', () => {
	assert.deepEqual(tiers('Entry 20k, table of 8 300k'), [
		['Entry', 20000, false, null],
		['Table', 300000, true, 8]
	]);
	assert.deepEqual(tiers('VIP table (8 pax) 1.5M'), [['VIP table', 1500000, true, 8]]);
	for (const v of ['seats 8', '4-10yrs', 'Kids 4-10', 'table of 8']) assert.deepEqual(parsePrices(v).bad, [v], `${v} is no price`);
	assert.deepEqual(parsePrices('Entry 20,000, VIP 50,000').prices.map((p) => p.amount), [20000, 50000], 'a comma inside a number never splits it');
});

test('what formatPrices writes reads back the same', () => {
	for (const v of ['Adults 125K; Kids (4-10yrs) 75K', 'Entry 20k, table of 8 300k', 'Early bird 30K; Gate 40,000; VIP table 2M per table; Free', 'UGX 300,000-5,000,000', 'Regular 62.5K; VIP 1.25M']) {
		const once = parsePrices(v).prices;
		assert.deepEqual(parsePrices(formatPrices(once)).prices, once, v);
	}
});
