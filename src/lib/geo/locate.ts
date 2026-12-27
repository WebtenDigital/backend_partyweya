// Which outline a point lies in, and how far it is from an outline's edge.
// Plain point-in-polygon over the GeoJSON in data/geo/ (scripts/geo/build.sh):
// no database extension, no dependency. Coordinates are GeoJSON's [lng, lat].

type Position = [number, number];
type Ring = Position[];
type Polygon = Ring[]; // outer ring, then holes
type Geometry = { type: 'Polygon'; coordinates: Polygon } | { type: 'MultiPolygon'; coordinates: Polygon[] };
export type GeoFeature<P> = { type: 'Feature'; properties: P; geometry: Geometry | null };
export type GeoCollection<P> = { type: 'FeatureCollection'; features: GeoFeature<P>[] };

export type Shape<P> = { properties: P; polygons: Polygon[]; bbox: [number, number, number, number] };

export function shapes<P>(fc: GeoCollection<P>): Shape<P>[] {
	return fc.features
		.filter((f) => f.geometry)
		.map((f) => {
			const polygons = f.geometry!.type === 'Polygon' ? [f.geometry!.coordinates as Polygon] : (f.geometry!.coordinates as Polygon[]);
			const b: [number, number, number, number] = [Infinity, Infinity, -Infinity, -Infinity];
			for (const poly of polygons)
				for (const [x, y] of poly[0]) {
					if (x < b[0]) b[0] = x;
					if (y < b[1]) b[1] = y;
					if (x > b[2]) b[2] = x;
					if (y > b[3]) b[3] = y;
				}
			return { properties: f.properties, polygons, bbox: b };
		});
}

function inRing(ring: Ring, x: number, y: number) {
	let inside = false;
	for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
		const [xi, yi] = ring[i];
		const [xj, yj] = ring[j];
		if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
	}
	return inside;
}

export function contains<P>(s: Shape<P>, lat: number, lng: number) {
	if (lng < s.bbox[0] || lng > s.bbox[2] || lat < s.bbox[1] || lat > s.bbox[3]) return false;
	return s.polygons.some((poly) => inRing(poly[0], lng, lat) && !poly.slice(1).some((hole) => inRing(hole, lng, lat)));
}

export const within = <P>(all: Shape<P>[], lat: number, lng: number) => all.filter((s) => contains(s, lat, lng));

// Metres, on a flat projection around the point: exact enough at these distances
// (well under a metre of error inside a few kilometres, on the equator).
const M_PER_DEG_LAT = 110_574;
const M_PER_DEG_LNG_EQ = 111_320;

/** The shortest distance in metres from the point to any edge of the shape (inside or out). */
export function distanceToEdge<P>(s: Shape<P>, lat: number, lng: number) {
	const kx = M_PER_DEG_LNG_EQ * Math.cos((lat * Math.PI) / 180);
	let best = Infinity;
	for (const poly of s.polygons)
		for (const ring of poly)
			for (let i = 1; i < ring.length; i++) {
				const ax = (ring[i - 1][0] - lng) * kx, ay = (ring[i - 1][1] - lat) * M_PER_DEG_LAT;
				const bx = (ring[i][0] - lng) * kx, by = (ring[i][1] - lat) * M_PER_DEG_LAT;
				const dx = bx - ax, dy = by - ay;
				const len = dx * dx + dy * dy;
				const t = len ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / len)) : 0;
				const d = Math.hypot(ax + t * dx, ay + t * dy);
				if (d < best) best = d;
			}
	return best;
}

/** Shapes whose edge is within `metres` of the point, nearest first, with the distance. */
export function near<P>(all: Shape<P>[], lat: number, lng: number, metres: number) {
	const padLat = metres / M_PER_DEG_LAT;
	const padLng = metres / (M_PER_DEG_LNG_EQ * Math.cos((lat * Math.PI) / 180));
	return all
		.filter((s) => lng >= s.bbox[0] - padLng && lng <= s.bbox[2] + padLng && lat >= s.bbox[1] - padLat && lat <= s.bbox[3] + padLat)
		.map((s) => ({ shape: s, metres: distanceToEdge(s, lat, lng) }))
		.filter((n) => n.metres <= metres)
		.sort((a, b) => a.metres - b.metres);
}
