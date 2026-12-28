// The carousel's card list and layout: parsing, refusals by row, the words a
// card prints, file names, and where things go. Pure — no fonts, no images.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { columnsOf, creditOf, cropRect, dateRange, defaultRanges, driveFileId, formatPrice, parseCards, priceLabel, slideNames, time12 } from './carousel.js';
import { CARD, COVER, MARGIN, NAME_MIN, SLIDE_W, SPEC, T, coverBottom, crossings, layout, turned, HEIGHT, TT_TOP_CLEAR } from './carousel-design.js';

const fixture = (f: string) => readFileSync(new URL(`../../../tests/fixtures/carousel/${f}`, import.meta.url), 'utf8');
const NOV = fixture('30-nov-2026.tsv');
const DEC = fixture('21-dec-2026.tsv');

test('the 30 Nov list parses: 35 cards in 13 columns, continuations marked', () => {
	const { cards, errors } = parseCards(NOV, '2026-11-30');
	assert.deepEqual(errors, []);
	assert.equal(cards.length, 35);
	const cols = columnsOf(cards);
	assert.equal(cols.length, 13);
	assert.deepEqual(
		cols.map((c) => c.continued),
		[false, false, true, false, true, false, true, false, true, false, true, false, true]
	);
});

test('file names: cover first, a day’s second slide takes -2', () => {
	const { cards } = parseCards(DEC, '2026-12-21');
	assert.deepEqual(slideNames(columnsOf(cards), 'IG'), ['IG-01-cover.png', 'IG-02-tue.png', 'IG-03-wed.png', 'IG-04-thu.png', 'IG-05-thu-2.png', 'IG-06-fri.png', 'IG-07-fri-2.png', 'IG-08-sat.png', 'IG-09-sun.png']);
	assert.equal(slideNames(columnsOf(cards), 'TT')[0], 'TT-01-cover.png');
});

test('test 2: a column with 4 cards is refused, naming the row', () => {
	const lines = DEC.trimEnd().split('\n');
	const extra = lines[1].replace('Pearl Music ft. Cindy Sanyu', 'A fourth card');
	const four = [...lines.slice(0, 3), extra, extra.replace('A fourth', 'A third'), ...lines.slice(3)].join('\n'); // column 1 now has 4
	const { cards, errors } = parseCards(four, '2026-12-21');
	assert.equal(cards.length, 0);
	assert.equal(errors.length, 1);
	assert.equal(errors[0].row, 5);
	assert.match(errors[0].message, /Column 1 already has 3 cards/);
});

test('refusals name the row and why: no start, a wrong mood, a day that isn’t the date, a date outside the week', () => {
	const h = NOV.split('\n')[0];
	const row = (o: Record<number, string>) => {
		const cells = NOV.split('\n')[1].split('\t');
		for (const [i, v] of Object.entries(o)) cells[Number(i)] = v;
		return cells.join('\t');
	};
	const { errors } = parseCards([h, row({ 6: '' }), row({ 7: 'Wild' }), row({ 1: 'Tue' }), row({ 2: '2026-12-08' })].join('\n'), '2026-11-30');
	assert.deepEqual(
		errors.map((e) => e.row),
		[2, 3, 4, 5]
	);
	assert.match(errors[0].message, /no start time/);
	assert.match(errors[1].message, /mood “Wild” isn’t Chill, Social or High-Energy/);
	assert.match(errors[2].message, /Day “Tue” doesn’t match 2026-11-30/);
	assert.match(errors[3].message, /isn’t in the week of 2026-11-30/);
	assert.match(parseCards('Event\tVenue\n', '2026-11-30').errors[0].message, /header row must be/);
});

test('the words a card prints: 12-hour times, prices as printed, the cover’s date line', () => {
	assert.deepEqual(['20:00', '21:30', '12:30', '09:00', '00:00', '16:00'].map(time12), ['8PM', '9.30PM', '12.30PM', '9AM', '12AM', '4PM']);
	assert.deepEqual(['Free', 'free', '', '150K', 'From 145K', 'USD 80', '800K–2M'].map(priceLabel), ['FREE', 'FREE', '', '150K', 'FROM 145K', 'USD 80', 'FROM 800K']);
	const r = dateRange(parseCards(DEC, '2026-12-21').cards);
	assert.deepEqual([r.from.num + r.from.ord, r.from.month, r.to.num + r.to.ord, r.to.month], ['22nd', 'DEC', '27th', 'DEC']);
});

test('background runs default to the columns in three: 8 → 2–4, 5–7, 8–9', () => {
	assert.deepEqual(defaultRanges(8), [
		{ from: 2, to: 4 },
		{ from: 5, to: 7 },
		{ from: 8, to: 9 }
	]);
	assert.deepEqual(defaultRanges(13), [
		{ from: 2, to: 6 },
		{ from: 7, to: 10 },
		{ from: 11, to: 14 }
	]);
	assert.deepEqual(defaultRanges(2), [
		{ from: 2, to: 2 },
		{ from: 3, to: 3 }
	]);
});

test('Drive links and credits', () => {
	assert.equal(driveFileId('https://drive.google.com/file/d/1bVpNHZ8CVc9f6MJvQBS-g4jNeAHZPIdW/view'), '1bVpNHZ8CVc9f6MJvQBS-g4jNeAHZPIdW');
	assert.equal(driveFileId('https://drive.google.com/open?id=1bVpNHZ8CVc9f6MJvQBS'), '1bVpNHZ8CVc9f6MJvQBS');
	assert.equal(driveFileId('https://evento.ug/event/1/x'), null);
	assert.deepEqual(['The Guvnor.jpg', 'The Guvnor 2.jpg', 'Mezo Noir 3.JPEG', '1420.png', '1420 2.jpg'].map(creditOf), ['The Guvnor', 'The Guvnor', 'Mezo Noir', '1420', '1420']);
});

test('a crop covers its frame, never stretches, and keeps the focus point in where the photo allows', () => {
	const r = cropRect(2336, 3114, 1080, 1440, 0.4, 0.62, 1.18);
	assert.ok(Math.abs(r.sw / r.sh - 2336 / 3114) < 0.002, 'proportions kept');
	assert.ok(r.sw >= 1080 && r.sh >= 1440 && r.left + 1080 <= r.sw && r.top + 1440 <= r.sh);
	// The watermark in the top 9% of the 21 Dec cover is outside the frame.
	assert.ok(r.top / r.sh > 0.09);
	// A focus at the very edge clamps; it never leaves a gap.
	const edge = cropRect(3000, 2400, 3240, 1440, 1, 0, 1);
	assert.equal(edge.left, edge.sw - 3240);
	assert.equal(edge.top, 0);
});

for (const [name, text, week] of [
	['30 Nov', NOV, '2026-11-30'],
	['21 Dec', DEC, '2026-12-21']
] as const)
	for (const size of ['ig', 'tt'] as const)
		test(`layout ${name} ${size}: cards inside their slide, solid arrows on no card, nothing after the last slide`, () => {
			const cols = columnsOf(parseCards(text, week).cards);
			const l = layout(cols, size, (c) => (c.event.length > 27 ? 2 : 1));
			assert.deepEqual(l.overflow, []);
			assert.deepEqual(crossings(l), []);
			for (const a of l.solid) {
				const t = turned(a.w, a.h, a.rotate);
				const box = { x: a.x + a.w / 2 - t.w / 2, y: a.y + a.h / 2 - t.h / 2, w: t.w, h: t.h };
				for (const c of l.cards) assert.ok(!(box.x < c.x + c.w && c.x < box.x + box.w && box.y < c.y + c.h && c.y < box.y + box.h), `arrow over ${c.card.event}`);
			}
			assert.ok(l.solid.length >= 1 && l.solid.length <= 3);
			for (const a of [...l.solid, ...l.faded]) assert.ok(a.x + a.w / 2 < l.width, 'no arrow after the last column');
			assert.equal(l.width, cols.length * SLIDE_W);
		});

test('test 6 (layout): TikTok holds the right-edge and bottom margins, with the same card', () => {
	// The time's right edge and the arrow: at least 130 px from the slide's right edge.
	const right = SPEC.tt.cardX + CARD.textRight;
	const arrowRight = SPEC.tt.cardX + CARD.arrow.x + CARD.arrow.d;
	assert.ok(SLIDE_W - right >= 130 && SLIDE_W - arrowRight >= 130, `${SLIDE_W - right}, ${SLIDE_W - arrowRight}`);
	// "Party Program" and "Swipe": at least 150 px above the bottom.
	assert.ok(HEIGHT.tt - coverBottom('tt') >= 150, `${HEIGHT.tt - coverBottom('tt')}`);
	assert.ok(HEIGHT.tt - (COVER.arrow.cy.tt + COVER.arrow.d / 2) >= 150);
	assert.ok(SPEC.tt.gap < SPEC.ig.gap, 'tighter spacing between cards');
	// TikTok's header covers the top: at least 110 px clear above the day headings, and a full column still fits.
	assert.ok(SPEC.tt.headingTop >= TT_TOP_CLEAR && TT_TOP_CLEAR >= 110);
	assert.ok(COVER.titleTop.tt >= TT_TOP_CLEAR, 'the TikTok cover title clears the header too');
	assert.equal(HEIGHT.tt - coverBottom('tt'), 150, 'the cover\'s lower group as low as the 150 px rule allows');
	assert.ok(SPEC.tt.underline.y > SPEC.tt.headingTop && SPEC.tt.cardTop > SPEC.tt.underline.y);
	assert.ok(SPEC.tt.cardTop + 3 * CARD.h + 2 * SPEC.tt.gap <= HEIGHT.tt - SPEC.tt.bottom, 'three cards fit above the bottom margin');
	assert.ok(MARGIN >= 37);
});

test('a paste from the wrong week: every row refused, by its row number, naming the date', () => {
	// The 21 Dec list pasted on the week of 28 Dec: 22 cards, rows 2–23, all outside the week.
	const { cards, errors } = parseCards(DEC, '2026-12-28');
	assert.equal(cards.length, 0, 'nothing to preview when rows are refused');
	const rows = [...new Set(errors.map((e) => e.row))];
	assert.deepEqual(rows, Array.from({ length: 22 }, (_, i) => i + 2));
	const outside = errors.filter((e) => /^2026-12-2[2-7] isn’t in the week of 2026-12-28/.test(e.message));
	assert.deepEqual(outside.map((e) => e.row), rows, 'each row says its date is outside the week');
});

test('every carousel form posts with the page’s week (a bare "?/name" drops ?week= and the preview vanishes)', () => {
	for (const page of ['../../routes/(app)/build/carousel/+page.svelte', '../../routes/(app)/build/carousel/photos/+page.svelte']) {
		const src = readFileSync(new URL(page, import.meta.url), 'utf8');
		assert.doesNotMatch(src, /(form)?action="\?\//, `${page}: an action without the week`);
		assert.match(src, /const act = \(name: string\) => `\?\/\$\{name\}/, page);
	}
});

// ── Fix 6: phone readability ──

test('Fix 6 sizes at 1080 (one table for IG and TT): name 42 (36 at the least), venue 28, pill 26, price 30, time 30, Starts at 20, Line 28; heading and cover unchanged', () => {
	assert.deepEqual(
		[T.name, Math.round(T.name * NAME_MIN), T.venue, T.pill, T.price, T.time, T.startsAt, T.line],
		[42, 36, 28, 26, 30, 30, 20, 28]
	);
	assert.deepEqual([T.heading, T.headingSup, T.coverTitle, T.coverDate, T.coverProgram, T.coverSmall], [50, 27, 150, 34, 84, 26]);
	// Each line box holds its text.
	assert.ok(T.nameLH >= T.name && T.venueLH >= T.venue && CARD.pillH >= T.pill && T.timeLH >= T.time && T.startsAtLH >= T.startsAt && T.lineLH >= T.line);
});

test('Fix 6: the card holds its text top to bottom, and three cards fit a column on both sizes', () => {
	// Name, venue, pill row (with "Starts at" and the time beside it), Line: in order, none overlapping, inside the card.
	assert.ok(CARD.nameTop + T.nameLH <= CARD.venueTop);
	assert.ok(CARD.venueTop + T.venueLH <= CARD.startsTop, 'the time column starts below the venue row');
	assert.equal(CARD.startsTop + T.startsAtLH + T.timeLH, CARD.pillTop + CARD.pillH, 'the time sits level with the pill row');
	assert.ok(CARD.pillTop + CARD.pillH <= CARD.lineTop);
	assert.ok(CARD.lineTop + 2 * T.lineLH <= CARD.h - 20, 'two Line lines, 20 px clear of the bottom');
	assert.ok(CARD.arrow.y + CARD.arrow.d <= CARD.h - 20 && CARD.lineW + CARD.textX + 20 <= CARD.arrow.x, 'the arrow clear of the Line');
	for (const size of ['ig', 'tt'] as const) {
		const s = SPEC[size];
		const bottom = s.cardTop + 3 * CARD.h + 2 * s.gap;
		assert.ok(bottom <= HEIGHT[size] - s.bottom, `${size}: three cards end at ${bottom}, past ${HEIGHT[size] - s.bottom}`);
		assert.ok(s.gap >= 16, `${size}: a gap of ${s.gap}`);
		assert.ok(s.cardX >= MARGIN && s.cardX + CARD.w <= SLIDE_W - MARGIN, `${size}: the card inside the slide's margins`);
		assert.equal(s.headingX, s.cardX, `${size}: the day heading lines up with the cards`);
		assert.equal(s.cardX, SLIDE_W - s.cardX - CARD.w, `${size}: the card centred (equal left and right margins)`);
		// A full column in the layout: no overflow.
		const three = parseCards(NOV, '2026-11-30').cards.filter((c) => c.column === 2);
		assert.equal(three.length, 3);
		assert.deepEqual(layout(columnsOf(three), size, () => T.name).overflow, [], `${size}: a column of 3 overflows`);
	}
});

test('Fix 6 prices, set at Preview: each rule', () => {
	const p = (raw: string) => {
		const f = formatPrice(raw);
		return 'price' in f ? f.price : `refused: ${f.error}`;
	};
	// Free → FREE; blank prints nothing.
	assert.deepEqual(['Free', 'FREE', 'free', '', '  '].map(p), ['FREE', 'FREE', 'FREE', '', '']);
	// Amounts → 50K / 2M.
	assert.deepEqual(['50,000', '50k', '50K', '50000', 'UGX 50,000/=', '2,000,000', '2M', '1,500,000', '12,500', '145K'].map(p), ['50K', '50K', '50K', '50K', '50K', '2M', '2M', '1.5M', '12.5K', '145K']);
	// Ranges and "From X" → FROM <the lowest>.
	assert.deepEqual(['800K–2M', '50K - 100K', '50,000 to 100,000', '50-100K', 'From 145K', 'from 145,000', '145K upwards', 'FROM 145K'].map(p), ['FROM 800K', 'FROM 50K', 'FROM 50K', 'FROM 50K', 'FROM 145K', 'FROM 145K', 'FROM 145K', 'FROM 145K']);
	// USD stays USD.
	assert.deepEqual(['USD 80', 'usd 80', '$80', '80 USD', 'USD 50-100'].map(p), ['USD 80', 'USD 80', 'USD 80', 'USD 80', 'FROM USD 50']);
	// A "per kid" suffix → 30K / KID.
	assert.deepEqual(['30K per kid', '30,000 per kid', '30K / KID', '20K per person', 'From 30K per kid'].map(p), ['30K / KID', '30K / KID', '30K / KID', '20K / PERSON', 'FROM 30K / KID']);
	// Anything else is refused, with the reason.
	for (const bad of ['TBA', 'Free entry', 'Ladies free', '50K + drink', '50', 'USD 80–100K']) assert.match(p(bad), /^refused: price “.+” .+: write Free, an amount/, bad);
	assert.match(p('50'), /under UGX 1,000/);
	assert.match(p('USD 80–100K'), /mixes dollars and shillings/);
});

test('Fix 6 prices in a paste: formatted at Preview, and a bad one refused by its row', () => {
	const cards = parseCards(DEC, '2026-12-21').cards;
	assert.deepEqual([...new Set(cards.map((c) => c.price))].sort(), ['', '100K', '110K', '150K', '200K', '50K', 'FREE', 'FROM 145K', 'FROM 800K', 'USD 80']);
	const nov = parseCards(NOV, '2026-11-30').cards;
	assert.deepEqual([...new Set(nov.map((c) => c.price))].sort(), ['15K', '30K / KID', 'FREE']);
	const lines = DEC.split('\n');
	const cells = lines[1].split('\t');
	cells[8] = 'TBA';
	lines[1] = cells.join('\t');
	const { errors } = parseCards(lines.join('\n'), '2026-12-21');
	assert.deepEqual(errors.map((e) => e.row), [2]);
	assert.match(errors[0].message, /price “TBA” isn’t a price the card can print/);
});
