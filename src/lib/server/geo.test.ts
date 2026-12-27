// The point-in-polygon locator (lib/geo/locate.ts), on made-up shapes and on the
// built outlines in data/geo/.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { shapes, within, contains, distanceToEdge, near, type GeoCollection } from '../geo/locate.ts';

// A 0.01° square (about 1.1 km) with a hole in the middle, and a neighbour sharing its east side.
const square = (x0: number, y0: number, s: number) => [[x0, y0], [x0 + s, y0], [x0 + s, y0 + s], [x0, y0 + s], [x0, y0]];
const fc: GeoCollection<{ name: string }> = {
	type: 'FeatureCollection',
	features: [
		{ type: 'Feature', properties: { name: 'west' }, geometry: { type: 'Polygon', coordinates: [square(32.5, 0.3, 0.01), square(32.504, 0.304, 0.002)] as any } },
		{ type: 'Feature', properties: { name: 'east' }, geometry: { type: 'MultiPolygon', coordinates: [[square(32.51, 0.3, 0.01)]] as any } }
	]
};
const [west, east] = shapes(fc);

test('inside, outside, and in a hole', () => {
	assert.equal(contains(west, 0.301, 32.501), true);
	assert.equal(contains(west, 0.305, 32.505), false, 'the hole is not the shape');
	assert.equal(contains(west, 0.301, 32.52), false);
	assert.deepEqual(within([west, east], 0.301, 32.515).map((s) => s.properties.name), ['east']);
});

test('distance to the edge, in metres, and the shapes near a point', () => {
	// 0.0009° of longitude at 0.3° N is ~100 m.
	const d = distanceToEdge(west, 0.305, 32.5091);
	assert.ok(Math.abs(d - 100) < 2, `${d}`);
	assert.deepEqual(near([west, east], 0.305, 32.5091, 150).map((n) => n.shape.properties.name), ['west', 'east']);
	assert.deepEqual(near([west, east], 0.305, 32.5091, 50).map((n) => n.shape.properties.name), []);
});

const built = <P>(f: string) => shapes<P>(JSON.parse(readFileSync(new URL(`../../../data/geo/${f}`, import.meta.url), 'utf8')));

test('the built outlines: DSTRKT24 is in KOLOLO III → KOLOLO, 39 m from the MULAGO–MAKERERE line on Kira Road', () => {
	const [lat, lng] = [0.335979, 32.5788914];
	const parish = within(built<{ parish: string; zone: string }>('parishes.geo.json'), lat, lng);
	assert.deepEqual(parish.map((p) => [p.properties.parish, p.properties.zone]), [['KOLOLO III', 'KOLOLO']]);
	const zones = built<{ zone: string }>('zones.geo.json');
	assert.deepEqual(within(zones, lat, lng).map((z) => z.properties.zone), ['KOLOLO']);
	const other = near(zones, lat, lng, 100).filter((n) => n.shape.properties.zone !== 'KOLOLO');
	assert.deepEqual(other.map((n) => n.shape.properties.zone), ['MULAGO–MAKERERE']);
});

test('the built outlines: a pin far upcountry is in no zone but still in a district (Gulu town)', () => {
	const [lat, lng] = [2.7724, 32.2881];
	assert.equal(within(built('zones.geo.json'), lat, lng).length, 0);
	assert.equal(within(built('parishes.geo.json'), lat, lng).length, 0);
	assert.deepEqual(within(built<{ district: string }>('districts.geo.json'), lat, lng).map((d) => d.properties.district), ['GULU']);
});

test('the built outlines: every parish has a zone, and every zone is in the zone list', () => {
	const zoneList = new Set(readFileSync('data/0_zone.csv', 'utf8').trim().split(/\r?\n/).slice(1).map((l) => l.split(',')[0]));
	const parishes = built<{ parish: string; zone: string }>('parishes.geo.json');
	assert.deepEqual(parishes.filter((p) => p.properties.zone === '?').map((p) => p.properties.parish), []);
	assert.deepEqual([...new Set(parishes.map((p) => p.properties.zone))].filter((z) => !zoneList.has(z)), []);
});

test('the area → zone map agrees with the zone list: each area’s zone exists, with the same division', () => {
	const division = new Map(readFileSync('data/0_zone.csv', 'utf8').trim().split(/\r?\n/).slice(1).map((l) => l.split(',')).map(([n, d]) => [n, d]));
	const wrong = readFileSync('data/partyweya_area_zone_map.csv', 'utf8')
		.trim()
		.split(/\r?\n/)
		.slice(1)
		.map((l) => l.split(','))
		.filter(([, zone, div]) => division.get(zone) !== div)
		.map(([area, zone, div]) => `${area}: ${zone} (${div}) — zone list says ${division.get(zone) ?? 'no such zone'}`);
	assert.deepEqual(wrong, []);
});

test('no area points at a retired zone', () => {
	const retired = new Set(readFileSync('data/0_zone.csv', 'utf8').trim().split(/\r?\n/).slice(1).map((l) => l.split(',')).filter(([, , active]) => active !== 'TRUE').map(([n]) => n));
	assert.deepEqual([...retired], ['KIRA–BULINDO']);
	const pointing = readFileSync('data/partyweya_area_zone_map.csv', 'utf8').trim().split(/\r?\n/).slice(1).map((l) => l.split(',')).filter(([, zone]) => retired.has(zone));
	assert.deepEqual(pointing, []);
});
