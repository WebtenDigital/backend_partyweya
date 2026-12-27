// Checks the built outlines (data/geo/) against the full-detail parishes:
//
//   node scripts/geo/check.ts <full-detail parishes .geo.json> [lat,lng …]
//
// On a grid over the three districts (200 m; 40 m over Kampala):
// - a point in no simplified parish but in a full one is a gap the simplifying opened;
// - a point in two simplified parishes, or two zones, is an overlap (a sliver);
// - a point whose simplified parish differs from its full one sits near a line
//   the simplifying moved: counted, with how far it is from the full line;
// - a point in a settled parish must be in that zone's outline, and in no other.
// Then each lat,lng given: its parish and zone, and every zone line within 500 m.
import { readFileSync } from 'node:fs';
import { shapes, within, distanceToEdge, near, type GeoCollection } from '../../src/lib/geo/locate.ts';

type ParishP = { district: string; subcounty: string; parish: string; zone?: string };
const load = <P>(path: string) => shapes<P>(JSON.parse(readFileSync(path, 'utf8')) as GeoCollection<P>);
const here = (f: string) => new URL(`../../data/geo/${f}`, import.meta.url).pathname;

const full = load<ParishP>(process.argv[2]);
const parishes = load<ParishP>(here('parishes.geo.json'));
const zones = load<{ zone: string }>(here('zones.geo.json'));
const districts = load<{ district: string }>(here('districts.geo.json'));
const name = (p: ParishP) => `${p.parish} (${p.subcounty}, ${p.district})`;

const b = parishes.reduce((a, s) => [Math.min(a[0], s.bbox[0]), Math.min(a[1], s.bbox[1]), Math.max(a[2], s.bbox[2]), Math.max(a[3], s.bbox[3])], [Infinity, Infinity, -Infinity, -Infinity]);
const KAMPALA = [32.5, 0.23, 32.68, 0.43];
const grids: [number[], number][] = [[b, 200], [KAMPALA, 40]];

let points = 0, gaps = 0, edgeGaps = 0, overlaps = 0, zoneOverlaps = 0, zoneMismatch = 0, sourceOverlaps = 0, moved = 0, movedMax = 0;
const gapAt: string[] = [], mismatchAt: string[] = [];
for (const [[x0, y0, x1, y1], step] of grids) {
	const dLat = step / 110_574, dLng = step / (111_320 * Math.cos(((y0 + y1) / 2) * (Math.PI / 180)));
	for (let lat = y0; lat <= y1; lat += dLat)
		for (let lng = x0; lng <= x1; lng += dLng) {
			const f = within(full, lat, lng);
			const s = within(parishes, lat, lng);
			if (!f.length && !s.length) continue;
			points++;
			if (f.length > 1) sourceOverlaps++;
			if (s.length > 1) overlaps++;
			if (f.length && !s.length) {
				// Between neighbours (two or more parishes meet within 50 m), or on the outer edge (the lake shore).
				const by = near(parishes, lat, lng, 50).length;
				if (by >= 2) gaps++;
				else edgeGaps++;
				if (gapAt.length < 5) gapAt.push(`${lat.toFixed(5)},${lng.toFixed(5)} ${f[0].properties.parish}${by >= 2 ? ' between neighbours' : ' outer edge'}`);
			}
			if (f.length === 1 && s.length === 1 && name(f[0].properties) !== name(s[0].properties)) {
				moved++;
				movedMax = Math.max(movedMax, distanceToEdge(f[0], lat, lng));
			}
			const z = within(zones, lat, lng);
			if (z.length > 1) zoneOverlaps++;
			const want = s.length === 1 && s[0].properties.zone !== '?' ? s[0].properties.zone : null;
			if ((want ?? null) !== (z[0]?.properties.zone ?? null)) {
				zoneMismatch++;
				if (mismatchAt.length < 5) mismatchAt.push(`${lat.toFixed(5)},${lng.toFixed(5)} parish says ${want}, outline says ${z[0]?.properties.zone ?? 'none'}`);
			}
		}
}
console.log(`grid points inside the parishes: ${points}`);
console.log(`overlaps in the source: ${sourceOverlaps}`);
console.log(`gaps opened by simplifying, between neighbours: ${gaps}; on the outer edge (lake shore): ${edgeGaps}${gapAt.length ? ` (${gapAt.join('; ')})` : ''}`);
console.log(`overlaps between simplified parishes: ${overlaps}; between zones: ${zoneOverlaps}`);
console.log(`zone outline ≠ its parishes: ${zoneMismatch}${mismatchAt.length ? ` (e.g. ${mismatchAt.join('; ')})` : ''}`);
console.log(`points that changed parish when simplified: ${moved}, all within ${movedMax.toFixed(0)} m of the full line`);

for (const arg of process.argv.slice(3)) {
	const [lat, lng] = arg.split(',').map(Number);
	const p = within(parishes, lat, lng);
	const z = within(zones, lat, lng);
	const d = within(districts, lat, lng);
	const lines = near(zones, lat, lng, 500).map((n) => `${n.shape.properties.zone} ${n.metres.toFixed(0)} m`);
	console.log(`\n${lat}, ${lng}: parish ${p.map((s) => name(s.properties)).join(' + ') || 'none'} · zone ${z.map((s) => s.properties.zone).join(' + ') || (p[0] ? 'none — parish not settled' : 'none')} · district ${d.map((s) => s.properties.district).join(' + ') || 'none'}`);
	console.log(`  zone lines within 500 m: ${lines.join(', ') || 'none'}`);
	const pl = near(parishes, lat, lng, 500).map((n) => `${n.shape.properties.parish} [${n.shape.properties.zone}] ${n.metres.toFixed(0)} m`);
	console.log(`  parish lines within 500 m: ${pl.join(', ')}`);
}
