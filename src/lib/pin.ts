// The Pin field: whatever YSM pastes — a Google Maps link, a Plus Code, or
// "lat, lng" — read into a latitude and longitude. Runs in the browser (to show
// the zone before saving) and again on the server (which trusts nothing sent).
// A short maps.app.goo.gl link can't be read here: it has to be followed, which
// only the server does (#lib/server/pins.ts).
//
// Never a guess: anything that doesn't read cleanly is an error saying why.

/** A pin read, or why not. */
export type ReadPin = { ok: true; lat: number; lng: number; how: string; note?: string } | { ok: false; error: string };
export type ParsedPin = ReadPin | { ok: 'follow'; url: string }; // a short link the server must open first

// Uganda, generously: a pin outside this box is a typo or a swap, not a venue.
const UG = { s: -1.6, n: 4.3, w: 29.4, e: 35.1 };
const inUganda = (lat: number, lng: number) => lat >= UG.s && lat <= UG.n && lng >= UG.w && lng <= UG.e;

const NUM = String.raw`[-+]?\d{1,3}(?:\.\d+)?`;
const PAIR = new RegExp(String.raw`^\(?\s*(${NUM})\s*[,;\s]\s*(${NUM})\s*\)?$`);

function checked(lat: number, lng: number, how: string, note?: string): ReadPin {
	if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180)
		return { ok: false, error: 'Those aren’t coordinates on the map.' };
	if (!inUganda(lat, lng)) {
		if (inUganda(lng, lat))
			return { ok: false, error: `That reads as latitude ${lat}, longitude ${lng} — the wrong way round. Latitude comes first: ${lng}, ${lat}.` };
		return { ok: false, error: `${lat}, ${lng} is outside Uganda.` };
	}
	return { ok: true, lat: round(lat), lng: round(lng), how, ...(note && { note }) };
}

// Seven decimals is about a centimetre: more is noise from a URL.
const round = (x: number) => Math.round(x * 1e7) / 1e7;

/** "0.335979, 32.5788914" — or with a space, a semicolon or brackets. */
function pair(s: string): ReadPin | null {
	const m = s.match(PAIR);
	if (!m) return null;
	const decimals = Math.min((m[1].split('.')[1] ?? '').length, (m[2].split('.')[1] ?? '').length);
	return checked(+m[1], +m[2], 'coordinates', decimals < 4 ? 'Rough: fewer than 4 decimals is a pin only to the nearest few hundred metres.' : undefined);
}

/** 0°20'09.5"N 32°34'43.0"E — what Google Maps shows for a dropped pin. */
function dms(s: string): ReadPin | null {
	const part = String.raw`(\d{1,3})°\s*(?:(\d{1,2})['′]\s*)?(?:(\d{1,2}(?:\.\d+)?)["″]\s*)?([NSEW])`;
	const m = s.match(new RegExp(`^${part}[\\s,]+${part}$`, 'i'));
	if (!m) return null;
	const deg = (d: string, mi?: string, se?: string) => +d + (+(mi ?? 0)) / 60 + (+(se ?? 0)) / 3600;
	let lat = deg(m[1], m[2], m[3]), lng = deg(m[5], m[6], m[7]);
	const h1 = m[4].toUpperCase(), h2 = m[8].toUpperCase();
	if (!'NS'.includes(h1) || !'EW'.includes(h2)) return { ok: false, error: 'Degrees need N or S first, then E or W.' };
	if (h1 === 'S') lat = -lat;
	if (h2 === 'W') lng = -lng;
	return checked(lat, lng, 'coordinates');
}

// ── Plus Codes (Open Location Code) ──────────────────────────────────────────
const OLC = '23456789CFGHJMPQRVWX';
const PAIR_RES = [20, 1, 0.05, 0.0025, 0.000125];

/** The centre of a full Plus Code, e.g. 7FG8V4P8+9G. */
export function decodePlusCode(code: string): { lat: number; lng: number } | null {
	const c = code.toUpperCase();
	if (!/^[23456789CFGHJMPQRVWX]{8}\+[23456789CFGHJMPQRVWX]{2,}$/.test(c)) return null;
	const d = c.replace('+', '');
	let lat = -90, lng = -180, hLat = 0, hLng = 0;
	for (let i = 0; i < Math.min(d.length, 10); i += 2) {
		lat += OLC.indexOf(d[i]) * PAIR_RES[i / 2];
		lng += OLC.indexOf(d[i + 1] ?? '2') * PAIR_RES[i / 2];
		hLat = hLng = PAIR_RES[i / 2];
	}
	// Past ten digits, each one splits the cell into 5 rows by 4 columns.
	for (let i = 10; i < d.length; i++) {
		hLat /= 5;
		hLng /= 4;
		const v = OLC.indexOf(d[i]);
		lat += Math.floor(v / 4) * hLat;
		lng += (v % 4) * hLng;
	}
	return { lat: lat + hLat / 2, lng: lng + hLng / 2 };
}

function encodePrefix(lat: number, lng: number, digits: number) {
	let a = lat + 90, b = lng + 180, out = '';
	for (let i = 0; i < digits / 2; i++) {
		const r = PAIR_RES[i];
		const x = Math.floor(a / r), y = Math.floor(b / r);
		out += OLC[x] + OLC[y];
		a -= x * r;
		b -= y * r;
	}
	return out;
}

// A short code (V4P8+9G Kampala) drops the first four characters, which name a
// 1°×1° cell; it's read back against a reference point within half a degree.
// Only towns in and around the zones are references — elsewhere the short code
// could land in the wrong cell, so a full code is asked for instead.
const KAMPALA = { lat: 0.3476, lng: 32.5825 };
const NEAR_KAMPALA = new Set(
	'kampala wakiso mukono entebbe kira nansana kajjansi kasangati kyengera makindye ssabagabo bweyogerere namugongo gayaza matugga seeta najjera ntinda kololo munyonyo nakawa rubaga kawempe namasuba lubowa bunga muyenga'.split(' ')
);

function shortPlusCode(code: string, locality: string): ReadPin {
	const place = locality.toLowerCase().replace(/[,.]/g, ' ').replace(/\buganda\b/, '').trim().split(/\s+/).filter(Boolean);
	if (place.length && !place.every((w) => NEAR_KAMPALA.has(w)))
		return { ok: false, error: `A short Plus Code is only read near Kampala. For ${locality.trim()}, paste the full code (eight characters before the +), or the coordinates.` };
	const full = decodePlusCode(encodePrefix(KAMPALA.lat, KAMPALA.lng, 4) + code.toUpperCase());
	if (!full) return { ok: false, error: 'That Plus Code doesn’t read.' };
	let { lat, lng } = full;
	if (KAMPALA.lat + 0.5 < lat) lat -= 1;
	else if (KAMPALA.lat - 0.5 > lat) lat += 1;
	if (KAMPALA.lng + 0.5 < lng) lng -= 1;
	else if (KAMPALA.lng - 0.5 > lng) lng += 1;
	return checked(lat, lng, 'Plus Code');
}

function plusCode(s: string): ReadPin | null {
	const m = s.match(/^([23456789CFGHJMPQRVWX]{2,8}\+[23456789CFGHJMPQRVWX]{2,})(?:[\s,]+(.*))?$/i);
	if (!m) return null;
	const [, code, locality = ''] = m;
	const before = code.indexOf('+');
	if (before === 8) {
		const p = decodePlusCode(code);
		return p ? checked(p.lat, p.lng, 'Plus Code') : { ok: false, error: 'That Plus Code doesn’t read.' };
	}
	if (before === 4) return shortPlusCode(code, locality);
	return { ok: false, error: 'That Plus Code is too short to place — paste the full code, or the coordinates.' };
}

// ── Google Maps links ────────────────────────────────────────────────────────
const SHORT_HOSTS = /^(maps\.app\.goo\.gl|goo\.gl|g\.co)$/i;
const MAPS_HOST = /(^|\.)google\.[a-z.]+$|^maps\.google\.[a-z.]+$/i;

/** Coordinates from a full Google Maps URL, or null if it holds none. */
export function fromMapsUrl(u: URL): ReadPin | null {
	const text = decodeURIComponent(u.pathname + u.search + u.hash).replace(/\+/g, ' ');
	// The place's own coordinates, when the link is to a place.
	const place = text.match(/!3d(-?\d+(?:\.\d+)?)!4d(-?\d+(?:\.\d+)?)/);
	if (place) return checked(+place[1], +place[2], 'Maps link');
	for (const key of ['q', 'query', 'll', 'destination', 'daddr', 'center', 'sll']) {
		const v = u.searchParams.get(key);
		const p = v && (pair(v.trim()) ?? plusCode(v.trim()));
		if (p) return p.ok === true ? { ...p, how: 'Maps link' } : p;
	}
	// /maps/search/0.33,+32.57 · /maps/place/0.33,32.57 · /maps/dir/…/0.33,32.57
	// The last pair in the path: a route's destination comes after its start.
	const inPath = [...decodeURIComponent(u.pathname).replace(/\+/g, ' ').matchAll(/\/(-?\d{1,3}\.\d+)\s*,\s*(-?\d{1,3}\.\d+)(?=\/|$)/g)].pop();
	if (inPath) return checked(+inPath[1], +inPath[2], 'Maps link');
	// Last: the map's centre (@lat,lng,17z). Near the place, but not the place itself.
	const at = text.match(/@(-?\d+\.\d+),(-?\d+\.\d+)/);
	if (at)
		return checked(+at[1], +at[2], 'Maps link', 'From the map’s centre, not a dropped pin — check the preview, or drop a pin on the place and copy that link.');
	return null;
}

export function parsePin(raw: string): ParsedPin {
	const s = raw.trim().replace(/\s+/g, ' ');
	if (!s) return { ok: false, error: 'Paste a Google Maps link, a Plus Code, or “lat, lng”.' };
	if (/^geo:/i.test(s)) {
		const p = pair(s.slice(4).split(/[?;]/)[0]);
		if (p) return p;
	}
	if (/^(https?:\/\/|www\.|maps\.)/i.test(s)) {
		let u: URL;
		try {
			u = new URL(/^https?:/i.test(s) ? s : `https://${s}`);
		} catch {
			return { ok: false, error: 'That link doesn’t read as a link.' };
		}
		if (SHORT_HOSTS.test(u.hostname)) return { ok: 'follow', url: u.toString() };
		if (!MAPS_HOST.test(u.hostname)) return { ok: false, error: 'Only Google Maps links are read — or paste the coordinates.' };
		return fromMapsUrl(u) ?? { ok: false, error: `This link has no coordinates in it. In Google Maps, drop a pin on the place and share that, or copy the coordinates. ${PRESS_AND_HOLD}` };
	}
	return pair(s) ?? dms(s) ?? plusCode(s) ?? { ok: false, error: 'That doesn’t read as a Maps link, a Plus Code, or “lat, lng”.' };
}

/** A UBOS name as people write it: "KOLOLO III" → Kololo III, "SEETA-NAZIGO" → Seeta-Nazigo. */
export const placeName = (s: string) =>
	s
		.toLowerCase()
		.replace(/(^|[\s(-])[a-z]/g, (c) => c.toUpperCase())
		.replace(/\b[ivx]+\b/gi, (r) => r.toUpperCase());

/**
 * Added to every "no coordinates in this link" error. A "share this place" link
 * from the Google Maps phone app (maps.app.goo.gl/…?g_st=ic) names the place but
 * carries no coordinates; a pin dropped by press-and-hold does.
 */
export const PRESS_AND_HOLD = 'Or press and hold on the spot in Google Maps and paste the coordinates.';

/** How a stored pin is shown back in the field: plain coordinates. */
export const showPin = (lat: number | null, lng: number | null) => (lat == null || lng == null ? '' : `${lat}, ${lng}`);

/** Google's own documented Maps URL for a point — no key, opens the app on a phone. */
export const mapsLink = (lat: number, lng: number) => `https://www.google.com/maps/search/?api=1&query=${lat},${lng}`;

/**
 * Google's map with our own pin on it (Maps Embed API, place mode: a marker on
 * the coordinates, whatever source they came from). No key → null, and the
 * page shows the zone sketch alone. The key is a browser key locked by referrer.
 */
export const embedLink = (lat: number, lng: number, key: string) =>
	key ? `https://www.google.com/maps/embed/v1/place?key=${encodeURIComponent(key)}&q=${lat},${lng}&zoom=17` : null;
