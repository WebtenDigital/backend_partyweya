// Zone from a pin (#lib/server/pins): locating a pin on the built outlines, and
// what a pin — or a hand — does to a venue's zone.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { locate, zoneForPin, zoneByHand, zoneWithoutPin, readPin, parishWords, sketch, NEAR_LINE_M, type Located, type ZoneState } from './pins.ts';

const DSTRKT24 = [0.335979, 32.5788914] as const;

test('the line distance is one constant: 100 m', () => assert.equal(NEAR_LINE_M, 100));

test('DSTRKT24 is in KOLOLO, 39 m from the MULAGO–MAKERERE line on Kira Road: near the line', async () => {
	const at = await locate(...DSTRKT24);
	assert.equal(at.zone, 'KOLOLO');
	assert.equal(at.parish, 'KOLOLO III');
	assert.equal(at.district, 'KAMPALA');
	assert.deepEqual(at.candidates, ['KOLOLO', 'MULAGO–MAKERERE']);
	assert.deepEqual(at.lines, [{ zone: 'MULAGO–MAKERERE', metres: 39 }]);
});

test('clear of every line; upcountry with its district; the lake; off the map', async () => {
	const kololo = await locate(0.329, 32.59);
	assert.deepEqual([kololo.zone, kololo.candidates], ['KOLOLO', ['KOLOLO']]);
	const gulu = await locate(2.77, 32.3);
	assert.deepEqual([gulu.zone, gulu.district, gulu.parish, gulu.candidates], ['UPCOUNTRY', 'GULU', null, ['UPCOUNTRY']]);
	// A lakeside venue is not "near the line" to the water.
	const munyonyo = await locate(0.2465, 32.6242);
	assert.deepEqual([munyonyo.zone, munyonyo.candidates], ['MUNYONYO', ['MUNYONYO']]);
	const nairobi = await locate(-1.2864, 36.8172);
	assert.deepEqual([nairobi.zone, nairobi.district, nairobi.candidates], [null, null, []]);
});

test('a line to UPCOUNTRY counts as a zone line', async () => {
	// Walk west from Wakiso town until the WAKISO outline ends; just inside, UPCOUNTRY is a candidate.
	let lng = 32.46;
	let inside: Located | null = null;
	for (; lng > 32.0; lng -= 0.0005) {
		const at = await locate(0.4044, lng);
		if (at.zone !== 'WAKISO') break;
		inside = at;
	}
	assert.ok(inside, 'found the edge');
	assert.ok(inside!.candidates.includes('UPCOUNTRY'), JSON.stringify(inside));
});

// ── The rules ──
const where = (zone: string | null, ...others: string[]): Located => ({
	zone,
	parish: null,
	subcounty: null,
	district: zone ? 'KAMPALA' : null,
	candidates: zone ? [zone, ...others] : [],
	lines: others.map((z) => ({ zone: z, metres: 40 }))
});
const state = (zoneName: string | null, zoneSource: ZoneState['zoneSource'] = null, nearLine: string[] = []): ZoneState => ({ zoneName, zoneSource, nearLine });

test('a pin clear of every line sets the zone; a COMPUTED zone follows the pin', () => {
	assert.deepEqual(zoneForPin(state(null), where('KOLOLO')), state('KOLOLO', 'COMPUTED'));
	assert.deepEqual(zoneForPin(state('CBD', 'COMPUTED'), where('KOLOLO')), state('KOLOLO', 'COMPUTED'));
});

test('a LEGACY zone (typed before the pin): COMPUTED when the pin agrees, kept and listed when it doesn’t', () => {
	// Agrees: the zone stays, now the pin's.
	assert.deepEqual(zoneForPin(state('KIRA'), where('KIRA')), state('KIRA', 'COMPUTED'));
	// Disagrees (a Najjera venue still on KYANJA): nothing changes yet, and it is not an override.
	assert.deepEqual(zoneForPin(state('KYANJA'), where('KIRA')), state('KYANJA', null));
	// Accepting the pin's zone is the pin's zone, picked: COMPUTED.
	assert.deepEqual(zoneByHand('KIRA', where('KIRA')), state('KIRA', 'COMPUTED'));
});

test('an OVERRIDE is YSM’s against the pin: never overwritten, until the pin comes round to it', () => {
	assert.deepEqual(zoneForPin(state('MULAGO–MAKERERE', 'OVERRIDE'), where('KOLOLO')), state('MULAGO–MAKERERE', 'OVERRIDE'));
	assert.deepEqual(zoneForPin(state('KOLOLO', 'OVERRIDE'), where('KOLOLO')), state('KOLOLO', 'COMPUTED'));
});

test('near the line: no zone is assigned, the venue is flagged with both', () => {
	const near = where('KOLOLO', 'MULAGO–MAKERERE');
	assert.deepEqual(zoneForPin(state(null), near), state(null, null, ['KOLOLO', 'MULAGO–MAKERERE']));
	assert.deepEqual(zoneForPin(state('KOLOLO', 'COMPUTED'), near), state(null, null, ['KOLOLO', 'MULAGO–MAKERERE']), 'a computed zone is cleared, not kept');
	// A legacy zone is kept, but flagged: nobody chose it with the pin in view. His pick then is OVERRIDE.
	assert.deepEqual(zoneForPin(state('KOLOLO'), near), state('KOLOLO', null, ['KOLOLO', 'MULAGO–MAKERERE']));
	assert.deepEqual(zoneByHand('KOLOLO', near), state('KOLOLO', 'OVERRIDE'));
});

test('YSM’s pick near a line is never recomputed away; a new pin re-flags only if it disagrees', () => {
	const near = where('KOLOLO', 'MULAGO–MAKERERE');
	// He picks MULAGO–MAKERERE for a pin near the line: OVERRIDE, flag cleared.
	const picked = zoneByHand('MULAGO–MAKERERE', near);
	assert.deepEqual(picked, state('MULAGO–MAKERERE', 'OVERRIDE'));
	// The pin moves, still near the line, and now inside his choice: still his, not re-flagged.
	assert.deepEqual(zoneForPin(picked, where('MULAGO–MAKERERE', 'KOLOLO')), state('MULAGO–MAKERERE', 'OVERRIDE'));
	// Still near the line, but inside the other zone: re-flagged, his zone kept.
	assert.deepEqual(zoneForPin(picked, near), state('MULAGO–MAKERERE', 'OVERRIDE', ['KOLOLO', 'MULAGO–MAKERERE']));
	// Clear of the line and inside the other zone: kept as his override, shown beside the pin.
	assert.deepEqual(zoneForPin(picked, where('KOLOLO')), state('MULAGO–MAKERERE', 'OVERRIDE'));
});

test('a zone set by hand: OVERRIDE against the pin, COMPUTED when it agrees, plain with no pin', () => {
	assert.deepEqual(zoneByHand('CBD', where('KOLOLO')), state('CBD', 'OVERRIDE'));
	assert.deepEqual(zoneByHand('KOLOLO', where('KOLOLO')), state('KOLOLO', 'COMPUTED'));
	assert.deepEqual(zoneByHand('KOLOLO', where('KOLOLO', 'CBD')), state('KOLOLO', 'OVERRIDE'), 'near the line, even agreeing, it’s his pick');
	assert.deepEqual(zoneByHand(null, where('KOLOLO')), state(null, 'OVERRIDE'), 'NO ZONE on purpose');
	assert.deepEqual(zoneByHand('CBD', null), state('CBD'));
});

test('a pin off the map places nothing; taking a pin off keeps the zone', () => {
	assert.deepEqual(zoneForPin(state('KOLOLO', 'COMPUTED'), where(null)), state(null));
	assert.deepEqual(zoneForPin(state('CBD', 'OVERRIDE'), where(null)), state('CBD', 'OVERRIDE'));
	assert.deepEqual(zoneForPin(state('CBD'), where(null)), state('CBD'));
	assert.deepEqual(zoneWithoutPin(state('KOLOLO', 'COMPUTED', [])), state('KOLOLO'));
	assert.deepEqual(zoneWithoutPin(state(null, null, ['KOLOLO', 'CBD'])), state(null));
});

// ── Short links: followed with a fake fetch, never the network ──
const redirects = (hops: Record<string, string>) =>
	(async (url: string | URL | Request) => {
		const next = hops[String(url)];
		return new Response(null, { status: next ? 302 : 200, headers: next ? { location: next } : {} });
	}) as typeof fetch;

test('a short Maps link is followed to the coordinates in the long one', async () => {
	const long = 'https://www.google.com/maps/place/DSTRKT24/@0.33,32.57,17z/data=!3d0.335979!4d32.5788914';
	assert.deepEqual(await readPin('https://maps.app.goo.gl/AbC', redirects({ 'https://maps.app.goo.gl/AbC': long })), { ok: true, lat: 0.335979, lng: 32.5788914, how: 'Maps link' });
	// Through Google's consent page.
	const consent = `https://consent.google.com/ml?continue=${encodeURIComponent(long)}`;
	assert.equal((await readPin('https://maps.app.goo.gl/AbC', redirects({ 'https://maps.app.goo.gl/AbC': consent }))).ok, true);
});

test('a phone-app "share this place" link has no coordinates: refused, with press-and-hold', async () => {
	// Found live: maps.app.goo.gl/…?g_st=ic opens a place by name and id only.
	const share = 'https://maps.app.goo.gl/Qx7?g_st=ic';
	const place = 'https://www.google.com/maps/place/MAD+Club/data=!4m2!3m1!1s0x177dbb:0x1?utm_source=mstt_1&g_st=ic';
	const r = (await readPin(share, redirects({ [share]: place }))) as { ok: false; error: string };
	assert.equal(r.ok, false);
	assert.match(r.error, /no coordinates/);
	assert.match(r.error, /Or press and hold on the spot in Google Maps and paste the coordinates\.$/);
});

test('a short link that leads nowhere, or off Google, or fails, is refused', async () => {
	assert.match(((await readPin('https://maps.app.goo.gl/X', redirects({}))) as { error: string }).error, /didn’t lead/);
	assert.match(((await readPin('https://maps.app.goo.gl/X', redirects({ 'https://maps.app.goo.gl/X': 'https://evil.example/maps?q=0.3,32.5' }))) as { error: string }).error, /no coordinates/);
	const down = (async () => { throw new Error('offline'); }) as typeof fetch;
	assert.match(((await readPin('https://maps.app.goo.gl/X', down)) as { error: string }).error, /Couldn’t open/);
	// Anything that isn't a short link never touches the fetcher.
	const never = (async () => assert.fail('fetched')) as typeof fetch;
	assert.equal((await readPin('0.335979, 32.5788914', never)).ok, true);
});

test('parish names, as the area vocabulary might spell them', () => {
	assert.deepEqual(parishWords('KOLOLO III'), ['KOLOLO III', 'KOLOLO']);
	assert.deepEqual(parishWords('NABWERU NORTH WARD'), ['NABWERU NORTH WARD', 'NABWERU NORTH', 'NABWERU']);
	assert.deepEqual(parishWords('KIRA (KIRA DIVISION)'), ['KIRA']);
	assert.deepEqual(parishWords('KISENYI  III'), ['KISENYI III', 'KISENYI']);
});

test('the sketch around DSTRKT24 shows KOLOLO and MULAGO–MAKERERE, and stays small', async () => {
	const s = await sketch(...DSTRKT24);
	const names = s.zones.map((z) => z.zone);
	assert.ok(names.includes('KOLOLO') && names.includes('MULAGO–MAKERERE'), names.join());
	assert.ok(s.parishes.some((p) => p.name === 'KOLOLO III'));
	assert.ok(JSON.stringify(s).length < 30_000, `${JSON.stringify(s).length} bytes`);
});
