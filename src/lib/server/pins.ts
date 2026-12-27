// A venue's zone from its pin. The one place that reads the outlines in
// data/geo/ (built by scripts/geo/build.sh) for the app, and the one place
// that decides what a pin does to a venue's zone:
//
//   · the pin is inside one zone, clear of every line → that zone, COMPUTED;
//   · within NEAR_LINE_M of a zone line (a line to UPCOUNTRY counts) → no zone
//     is assigned; the venue is "near the line" and YSM picks (OVERRIDE);
//   · a zone YSM sets against the pin (after it has one) is OVERRIDE, and never
//     overwritten — the venue page shows both;
//   · a LEGACY zone — typed before the venue had a pin, under the old scheme
//     (zoneSource null) — becomes COMPUTED when the pin agrees; when it doesn't,
//     it stays as it is and the venue goes on the "Pin disagrees" list, where
//     YSM accepts the pin's zone (one venue, or all of them);
//   · a pin outside every district places nothing: the venue keeps what it had,
//     and goes on YSM's list.
//
// The outlines are loaded on first use, so no other page pays for them, and
// they are bundled into the server only (nothing under #lib/server reaches the
// browser).

import { shapes, within, near, type Shape } from '#lib/geo/locate.js';
import type { Tx } from './db.js';
import { parsePin, fromMapsUrl, PRESS_AND_HOLD, type ReadPin } from '#lib/pin.js';

/** How close to a zone line a pin has to be before YSM decides the zone, not the pin. */
export const NEAR_LINE_M = 100;

type Parish = { district: string; subcounty: string; parish: string; zone: string };
type Geo = { zones: Shape<{ zone: string }>[]; parishes: Shape<Parish>[]; districts: Shape<{ district: string }>[] };

let loaded: Promise<Geo> | null = null;
export function outlines(): Promise<Geo> {
	loaded ??= Promise.all([
		import('../../../data/geo/zones.geo.json', { with: { type: 'json' } }),
		import('../../../data/geo/parishes.geo.json', { with: { type: 'json' } }),
		import('../../../data/geo/districts.geo.json', { with: { type: 'json' } })
	]).then(([z, p, d]) => ({ zones: shapes(z.default as never), parishes: shapes(p.default as never), districts: shapes(d.default as never) }));
	return loaded;
}

export interface Located {
	/** The zone the pin is in: UPCOUNTRY outside every outline but inside a district; null off the map. */
	zone: string | null;
	parish: string | null; //   UBOS spelling, only inside the zone districts
	subcounty: string | null;
	district: string | null;
	/** Every zone a point within NEAR_LINE_M could be in, the pin's own first. More than one = near the line. */
	candidates: string[];
	/** How far the pin is from each other candidate's line, in metres. */
	lines: { zone: string; metres: number }[];
}

function zoneAt(g: Geo, lat: number, lng: number) {
	const z = within(g.zones, lat, lng)[0];
	if (z) return z.properties.zone;
	return within(g.districts, lat, lng).length ? 'UPCOUNTRY' : null;
}

const M_LAT = 110_574;
const mLng = (lat: number) => 111_320 * Math.cos((lat * Math.PI) / 180);

export async function locate(lat: number, lng: number): Promise<Located> {
	const g = await outlines();
	const parish = within(g.parishes, lat, lng)[0]?.properties ?? null;
	const district = within(g.districts, lat, lng)[0]?.properties.district ?? parish?.district ?? null;
	const zone = zoneAt(g, lat, lng);
	const none = { zone, parish: parish?.parish ?? null, subcounty: parish?.subcounty ?? null, district, candidates: zone ? [zone] : [], lines: [] };
	if (!zone) return none;

	// Which other zones a point within NEAR_LINE_M could be in: every outline whose
	// edge is that close, and a ring of points around the pin — which also finds a
	// line to UPCOUNTRY (land outside every outline), and ignores the lake.
	const lines = new Map<string, number>();
	const edges = near(g.zones, lat, lng, NEAR_LINE_M);
	for (const n of edges) if (n.shape.properties.zone !== zone) lines.set(n.shape.properties.zone, Math.round(n.metres));
	const own = edges.find((n) => n.shape.properties.zone === zone)?.metres;
	for (const r of [NEAR_LINE_M / 4, NEAR_LINE_M / 2, (3 * NEAR_LINE_M) / 4, NEAR_LINE_M])
		for (let a = 0; a < 360; a += 10) {
			const t = (a * Math.PI) / 180;
			const z = zoneAt(g, lat + (r * Math.sin(t)) / M_LAT, lng + (r * Math.cos(t)) / mLng(lat));
			if (z && z !== zone && !lines.has(z)) lines.set(z, Math.round(own ?? r));
		}
	const sorted = [...lines].sort((a, b) => a[1] - b[1]).map(([z, metres]) => ({ zone: z, metres }));
	return { ...none, candidates: [zone, ...sorted.map((l) => l.zone)], lines: sorted };
}

// ── What a pin, or a hand, does to the zone ──────────────────────────────────

export type ZoneSource = 'COMPUTED' | 'OVERRIDE';
export interface ZoneState {
	zoneName: string | null;
	// null = LEGACY: a zone with no pin behind it, typed under the old scheme (or no zone).
	// OVERRIDE only ever means a zone YSM chose against the pin, after it had one.
	zoneSource: ZoneSource | null;
	nearLine: string[];
}

const isNear = (at: Located) => at.candidates.length > 1;

/**
 * The zone after a new pin. An OVERRIDE is never changed here — at most it is
 * flagged. A LEGACY zone is never changed either: it becomes COMPUTED when the
 * pin agrees, and otherwise waits on the "Pin disagrees" list. A COMPUTED zone
 * follows the pin, except near a line, where it is cleared for YSM.
 */
export function zoneForPin(cur: ZoneState, at: Located): ZoneState {
	const override = cur.zoneSource === 'OVERRIDE';
	const legacy = cur.zoneSource === null && cur.zoneName !== null;
	if (!at.zone) {
		// Off the map: nothing to compute from. Keep what YSM or the old scheme set; drop a computed one.
		return override || legacy ? { ...cur, nearLine: [] } : { zoneName: null, zoneSource: null, nearLine: [] };
	}
	if (isNear(at)) {
		// YSM's own pick stands while the pin's zone agrees with it; anything else is his to decide.
		if (override && cur.zoneName === at.zone) return { ...cur, nearLine: [] };
		return override || legacy ? { ...cur, nearLine: at.candidates } : { zoneName: null, zoneSource: null, nearLine: at.candidates };
	}
	if (cur.zoneName === at.zone) return { zoneName: at.zone, zoneSource: 'COMPUTED', nearLine: [] };
	if (override || legacy) return { ...cur, nearLine: [] }; // an override shown beside the pin; a legacy zone on "Pin disagrees"
	return { zoneName: at.zone, zoneSource: 'COMPUTED', nearLine: [] };
}

/** The zone YSM picked by hand, against the venue's pin (if it has one). Always his. */
export function zoneByHand(zone: string | null, at: Located | null): ZoneState {
	if (!at) return { zoneName: zone, zoneSource: null, nearLine: [] };
	const agrees = at.zone !== null && zone === at.zone && !isNear(at);
	return { zoneName: zone, zoneSource: agrees ? 'COMPUTED' : 'OVERRIDE', nearLine: [] };
}

/** A pin taken off: the zone stays as it is, now just a zone with no pin behind it. */
export const zoneWithoutPin = (cur: ZoneState): ZoneState => ({ zoneName: cur.zoneName, zoneSource: null, nearLine: [] });

// ── Reading what was pasted ──────────────────────────────────────────────────

const SHORT = /^https:\/\/(maps\.app\.goo\.gl|goo\.gl|g\.co)\//i;

/**
 * parsePin, plus following a short Google Maps link (maps.app.goo.gl/…) to the
 * full one, which holds the coordinates. Redirects are read, never rendered,
 * and only Google's own hosts are followed. `fetcher` is for tests.
 */
export async function readPin(raw: string, fetcher: typeof fetch = fetch): Promise<ReadPin> {
	const p = parsePin(raw);
	if (p.ok !== 'follow') return p;
	let url = p.url;
	for (let hop = 0; hop < 5; hop++) {
		let res: Response;
		try {
			res = await fetcher(url, { redirect: 'manual', signal: AbortSignal.timeout(5000), headers: { 'user-agent': 'Mozilla/5.0' } });
		} catch {
			return { ok: false, error: 'Couldn’t open that short link just now. Open it, and paste the long link or the coordinates.' };
		}
		const next = res.headers.get('location');
		if (!next) break;
		const u = new URL(next, url);
		// Google sometimes sends a consent page first, with the real link inside it.
		const inner = u.hostname.startsWith('consent.') ? u.searchParams.get('continue') : null;
		const target = inner ? new URL(inner) : u;
		if (!SHORT.test(target.toString())) {
			const read = /(^|\.)google\.[a-z.]+$/i.test(target.hostname) ? fromMapsUrl(target) : null;
			return read ?? { ok: false, error: `That link opens a place with no coordinates in it. In Google Maps, drop a pin on the place and share that, or copy the coordinates. ${PRESS_AND_HOLD}` };
		}
		url = target.toString();
	}
	return { ok: false, error: 'That short link didn’t lead to a Google Maps page.' };
}

// ── What the venue page and /add show before saving ─────────────────────────

/**
 * The names a parish might go by in the area vocabulary, most specific first:
 * "NABWERU NORTH WARD" → NABWERU NORTH WARD, NABWERU NORTH, NABWERU;
 * "KIRA (KIRA DIVISION)" → KIRA; "KOLOLO III" → KOLOLO III, KOLOLO.
 */
export function parishWords(parish: string) {
	const words = parish.replace(/\(.*?\)/g, ' ').trim().split(/\s+/).filter(Boolean);
	return words.map((_, i) => words.slice(0, words.length - i).join(' '));
}

/** The first Surrounding the pin's parish suggests — only an area already in the vocabulary. */
export async function suggestedArea(db: Tx, parish: string | null) {
	if (!parish) return null;
	const names = parishWords(parish);
	const rows = await db.areaZone.findMany({ where: { OR: names.map((w) => ({ area: { equals: w, mode: 'insensitive' as const } })) }, select: { area: true, zoneName: true } });
	const rank = (a: string) => names.findIndex((w) => w.toLowerCase() === a.toLowerCase());
	return rows.sort((a, b) => rank(a.area) - rank(b.area))[0] ?? null;
}

/** A small sketch of the zone lines around a pin, in metres from it (y down), for an SVG. */
export async function sketch(lat: number, lng: number, radius = 1200) {
	const g = await outlines();
	const kx = mLng(lat);
	const pad = radius * 1.6; // clipped outside the view, so the cut edges never show
	const dLat = pad / M_LAT, dLng = pad / kx;
	const project = ([x, y]: number[]) => [(x - lng) * kx, -(y - lat) * M_LAT] as [number, number];
	const box = (s: Shape<unknown>) => s.bbox[0] <= lng + dLng && s.bbox[2] >= lng - dLng && s.bbox[1] <= lat + dLat && s.bbox[3] >= lat - dLat;
	const path = (s: Shape<unknown>) =>
		s.polygons
			.flatMap((poly) => poly.map((ring) => clip(ring.map(project), pad)))
			.filter((r) => r.length > 2)
			.map((r) => 'M' + r.map(([x, y]) => `${Math.round(x)} ${Math.round(y)}`).join('L') + 'Z')
			.join('');
	// A label at the middle of the zone's visible part (the largest, if it shows in pieces).
	const label = (s: Shape<unknown>) => {
		let best: { area: number; at: [number, number] } | null = null;
		for (const poly of s.polygons) {
			const r = clip(poly[0].map(project), radius * 0.8);
			let a = 0, cx = 0, cy = 0;
			for (let i = 0; i < r.length; i++) {
				const [x0, y0] = r[i], [x1, y1] = r[(i + 1) % r.length];
				const k = x0 * y1 - x1 * y0;
				a += k;
				cx += (x0 + x1) * k;
				cy += (y0 + y1) * k;
			}
			if (Math.abs(a) > (best?.area ?? radius * radius * 0.02)) best = { area: Math.abs(a), at: [Math.round(cx / (3 * a)), Math.round(cy / (3 * a))] };
		}
		return best?.at ?? null;
	};
	return {
		radius,
		near: NEAR_LINE_M,
		zones: g.zones.filter(box).map((s) => ({ zone: s.properties.zone, d: path(s), at: label(s) })).filter((z) => z.d),
		parishes: g.parishes.filter(box).map((s) => ({ name: s.properties.parish, d: path(s) })).filter((p) => p.d)
	};
}

// Sutherland–Hodgman against the square [-r, r]².
function clip(ring: [number, number][], r: number) {
	let out = ring;
	const edges: [(p: [number, number]) => boolean, (a: [number, number], b: [number, number]) => [number, number]][] = [
		[(p) => p[0] >= -r, (a, b) => [-r, a[1] + ((b[1] - a[1]) * (-r - a[0])) / (b[0] - a[0])]],
		[(p) => p[0] <= r, (a, b) => [r, a[1] + ((b[1] - a[1]) * (r - a[0])) / (b[0] - a[0])]],
		[(p) => p[1] >= -r, (a, b) => [a[0] + ((b[0] - a[0]) * (-r - a[1])) / (b[1] - a[1]), -r]],
		[(p) => p[1] <= r, (a, b) => [a[0] + ((b[0] - a[0]) * (r - a[1])) / (b[1] - a[1]), r]]
	];
	for (const [inside, cut] of edges) {
		const input = out;
		out = [];
		for (let i = 0; i < input.length; i++) {
			const cur = input[i], prev = input[(i + input.length - 1) % input.length];
			if (inside(cur)) {
				if (!inside(prev)) out.push(cut(prev, cur));
				out.push(cur);
			} else if (inside(prev)) out.push(cut(prev, cur));
		}
		if (!out.length) break;
	}
	return out;
}

// ── Writing a pin ────────────────────────────────────────────────────────────

export type PinWrite = {
	lat: number | null;
	lng: number | null;
	pinSource: 'MANUAL' | 'WHATSAPP' | 'GOOGLE' | null;
	parish: string | null;
	district: string | null;
} & ZoneState;

/** The columns a new or changed pin writes, from the venue's zone as it stands. */
export async function pinWrite(cur: ZoneState, pin: { lat: number; lng: number; source: 'MANUAL' | 'WHATSAPP' | 'GOOGLE' } | null): Promise<PinWrite> {
	if (!pin) return { lat: null, lng: null, pinSource: null, parish: null, district: null, ...zoneWithoutPin(cur) };
	const at = await locate(pin.lat, pin.lng);
	return { lat: pin.lat, lng: pin.lng, pinSource: pin.source, parish: at.parish, district: at.district, ...zoneForPin(cur, at) };
}

// ── "Pin disagrees": legacy zones the pin says are wrong ─────────────────────

/**
 * Venues whose legacy zone (typed before the pin) disagrees with a pin that is
 * clear of every line: the old zone, and the pin's. A pin off the map (outside
 * every district) is listed too, with no zone to offer.
 */
export async function pinDisagreements(db: Tx) {
	const rows = await db.venue.findMany({
		where: { lat: { not: null }, zoneSource: null, nearLine: { isEmpty: true } },
		orderBy: { name: 'asc' },
		select: { id: true, name: true, zoneName: true, lat: true, lng: true }
	});
	const out: { id: string; name: string; from: string | null; to: string | null }[] = [];
	for (const v of rows) {
		const at = await locate(v.lat!, v.lng!);
		if (at.zone !== v.zoneName && !isNear(at)) out.push({ id: v.id, name: v.name, from: v.zoneName, to: at.zone });
	}
	return out;
}

/**
 * Accept the pin's zone for the venues YSM saw on the list: each [id, zone] pair
 * is applied only if that venue still disagrees and its pin still says that zone
 * — so nothing he didn't see is changed. Sets COMPUTED. Returns the ids moved.
 */
export async function acceptPinZones(db: Tx, seen: { id: string; to: string }[]) {
	const now = new Map((await pinDisagreements(db)).map((d) => [d.id, d]));
	const moved: string[] = [];
	for (const { id, to } of seen) {
		const d = now.get(id);
		if (!d || d.to !== to) continue;
		const { count } = await db.venue.updateMany({
			where: { id, zoneSource: null, zoneName: d.from, nearLine: { isEmpty: true } },
			data: { zoneName: to, zoneSource: 'COMPUTED' }
		});
		if (count) moved.push(id);
	}
	return moved;
}
