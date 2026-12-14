// node --test src/lib/build/slide.test.ts — no database, no fonts needed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { entrySlide, priceLabel, slideFiles, slug, type Node } from './slide.ts';
import type { Entry } from './roundup.ts';

const entry = (o: Partial<Entry> & { key: string }): Entry => ({
	date: '2026-10-31', kind: 'ONE-OFF', residencyId: null, eventName: o.key, venue: 'Venue', zone: null, paidClient: false,
	category: 'DJ', startTime: '21:00', price: 'Free', register: 'SOCIAL', perk: null, claimType: 'FACTUAL', attendedAt: null, ...o
});

const texts = (n: Node | string): string[] =>
	typeof n === 'string' ? [n] : [n.props.children ?? []].flat().flatMap((c) => texts(c as Node | string));

test('filenames follow the order given, cover first, numbered to sort', () => {
	const files = slideFiles([
		entry({ key: 'a', eventName: 'Melanin Soul-RnB' }),
		entry({ key: 'b', date: '2026-11-01', eventName: 'Sunday Jazz Brunch' })
	]);
	assert.deepEqual(files.map((f) => f.name), ['01-cover.png', '02-sat-31-melanin-soul-rnb.png', '03-sun-1-sunday-jazz-brunch.png']);
	assert.deepEqual(files.map((f) => f.key), [null, 'a', 'b']);
});

test('a set past 99 slides pads to three digits, so it still sorts', () => {
	const files = slideFiles(Array.from({ length: 99 }, (_, i) => entry({ key: `k${i}` })));
	assert.equal(files[0].name, '001-cover.png');
	assert.equal(files.at(-1)!.name.slice(0, 4), '100-');
});

test('slugs keep to [a-z0-9-]', () => {
	assert.equal(slug('Tehila’s Café & Grill!'), 'tehila-s-cafe-grill');
	assert.equal(slug('***'), '');
});

test('the venue and the start time go on the slide exactly as held', () => {
	const t = texts(entrySlide(entry({ key: 'x', venue: 'Bubbles O’Leary', startTime: '20:30', price: '10K' }), '', 'data:'));
	assert.ok(t.some((s) => s.startsWith('Bubbles O’Leary')));
	assert.ok(t.includes('20:30 · UGX 10K'));
});

test('no line typed → no line on the slide; nothing is filled in', () => {
	const t = texts(entrySlide(entry({ key: 'x', eventName: 'Pub Quiz', venue: 'Bubbles' }), '   ', 'data:'));
	assert.deepEqual(t, ['SAT 31 OCT', 'Social', 'Pub Quiz', 'Bubbles', '21:00 · Free']);
});

test('the template does not change with the entry: same structure, only the text', () => {
	const shape = (n: Node | string): unknown => (typeof n === 'string' ? '·' : { t: n.type, c: [n.props.children ?? []].flat().map((c) => shape(c as Node)) });
	const a = entrySlide(entry({ key: 'a', eventName: 'A', register: 'CHILL' }), 'x', 'data:');
	const b = entrySlide(entry({ key: 'b', eventName: 'A much longer name than the other', register: 'HIGH_ENERGY', venue: 'Somewhere with a long name' }), 'y', 'data:');
	assert.deepEqual(shape(a), shape(b));
});

test('price: shillings as the brief shows them, with the currency', () => {
	assert.equal(priceLabel('Free'), 'Free');
	assert.equal(priceLabel('1.5M'), 'UGX 1.5M');
	assert.equal(priceLabel(null), null);
});
