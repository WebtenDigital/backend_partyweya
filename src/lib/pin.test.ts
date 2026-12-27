// The Pin field's reader (#lib/pin): what YSM pastes, read into coordinates or
// refused with a reason — never a guess.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parsePin, decodePlusCode, showPin, mapsLink, embedLink, placeName } from './pin.ts';

const at = (raw: string) => {
	const p = parsePin(raw);
	assert.equal(p.ok, true, JSON.stringify(p));
	return p as { ok: true; lat: number; lng: number; how: string; note?: string };
};
const refused = (raw: string, says: RegExp) => {
	const p = parsePin(raw);
	assert.equal(p.ok, false, JSON.stringify(p));
	assert.match((p as { error: string }).error, says);
};

test('plain coordinates, however they are written', () => {
	for (const s of ['0.335979, 32.5788914', '0.335979,32.5788914', '0.335979 32.5788914', '(0.335979, 32.5788914)', '  0.335979 ;  32.5788914 '])
		assert.deepEqual([at(s).lat, at(s).lng], [0.335979, 32.5788914], s);
	assert.equal(at('0.335979, 32.5788914').note, undefined);
	assert.match(at('0.33, 32.58').note!, /Rough/);
	assert.deepEqual([at('geo:0.3476,32.5825').lat, at('geo:0.3476,32.5825').lng], [0.3476, 32.5825]);
});

test('degrees, minutes and seconds, as Google Maps shows a dropped pin', () => {
	const p = at(`0°20'09.5"N 32°34'43.0"E`);
	assert.ok(Math.abs(p.lat - 0.335972) < 1e-6 && Math.abs(p.lng - 32.578611) < 1e-6, JSON.stringify(p));
	assert.ok(at(`0°03'00.0"S 32°27'00.0"E`).lat < 0);
});

test('swapped or foreign coordinates are refused, saying why', () => {
	refused('32.5788914, 0.335979', /wrong way round.*0\.335979, 32\.5788914/);
	refused('51.5, -0.12', /outside Uganda/);
	refused('95, 32', /aren’t coordinates/);
});

test('Plus Codes: full, short near Kampala, and the rest refused', () => {
	// The Open Location Code reference values.
	assert.deepEqual(decodePlusCode('849VCWC8+R9'), { lat: 37.4220625, lng: -122.0840625 });
	const full = at('6GGJ8HPH+9C');
	assert.equal(full.how, 'Plus Code');
	assert.ok(Math.abs(full.lat - 0.3359375) < 1e-9 && Math.abs(full.lng - 32.5785625) < 1e-9);
	// A short code is read against Kampala, and lands in the same cell as the full one.
	for (const s of ['8HPH+9C Kampala', '8HPH+9C', '8HPH+9C Kampala, Uganda', '8hph+9c kira']) assert.deepEqual([at(s).lat, at(s).lng], [full.lat, full.lng], s);
	refused('8HPH+9C Gulu', /only read near Kampala.*Gulu/);
	refused('PH+9C Kampala', /too short/);
});

test('Google Maps links: the place’s own coordinates first', () => {
	const place = 'https://www.google.com/maps/place/DSTRKT24/@0.3359,32.5788,17z/data=!3m1!4b1!4m6!3m5!1s0x0:0x1!8m2!3d0.335979!4d32.5788914';
	assert.deepEqual([at(place).lat, at(place).lng, at(place).how], [0.335979, 32.5788914, 'Maps link']);
	assert.deepEqual([at('https://maps.google.com/?q=0.3476,32.5825').lat, at('https://maps.google.com/?q=0.3476,32.5825').lng], [0.3476, 32.5825]);
	assert.equal(at('https://www.google.com/maps/search/?api=1&query=0.3476%2C32.5825').lat, 0.3476);
	assert.equal(at('https://www.google.com/maps/search/0.3476,+32.5825?entry=tts').lng, 32.5825);
	assert.equal(at('https://www.google.com/maps/dir/0.30,32.50/0.3476,32.5825/').lat, 0.3476, 'the destination, at the end');
	assert.equal(at('www.google.co.ug/maps?ll=0.3476,32.5825').lat, 0.3476);
	// Only the map's centre: read, with a warning.
	assert.match(at('https://www.google.com/maps/@0.3412,32.59,15z').note!, /map’s centre/);
});

test('a link with no coordinates, a non-Google link, and a short link to follow', () => {
	refused('https://www.google.com/maps/place/Big+Mikes/data=!4m2!3m1!1s0x177dbb', /no coordinates/);
	refused('https://www.google.com/maps/place/Big+Mikes/data=!4m2!3m1!1s0x177dbb', /Or press and hold on the spot in Google Maps and paste the coordinates\.$/);
	refused('https://www.openstreetmap.org/#map=17/0.33/32.57', /Only Google Maps links/);
	assert.deepEqual(parsePin('https://maps.app.goo.gl/AbC123xyz'), { ok: 'follow', url: 'https://maps.app.goo.gl/AbC123xyz' });
	assert.equal(parsePin('maps.app.goo.gl/AbC123xyz').ok, 'follow');
	refused('', /Paste/);
	refused('Kira Road next to DSTRKT24', /doesn’t read/);
});

test('a stored pin shown back, and Google’s documented link for it', () => {
	assert.equal(showPin(0.335979, 32.5788914), '0.335979, 32.5788914');
	assert.equal(showPin(null, null), '');
	assert.equal(mapsLink(0.335979, 32.5788914), 'https://www.google.com/maps/search/?api=1&query=0.335979,32.5788914');
});

test('the Google map under the sketch: our pin, only with a key', () => {
	assert.equal(embedLink(0.335979, 32.5788914, 'k-1'), 'https://www.google.com/maps/embed/v1/place?key=k-1&q=0.335979,32.5788914&zoom=17');
	assert.equal(embedLink(0.335979, 32.5788914, ''), null, 'no key → the sketch alone');
});

test('UBOS names, as people write them', () => {
	assert.equal(placeName('KOLOLO III'), 'Kololo III');
	assert.equal(placeName('SEETA-NAZIGO'), 'Seeta-Nazigo');
	assert.equal(placeName('KIRA (KIRA DIVISION)'), 'Kira (Kira Division)');
	assert.equal(placeName('NAMUMIRA-ANTHONY'), 'Namumira-Anthony');
});
