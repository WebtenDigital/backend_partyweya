import { json } from '@sveltejs/kit';
import { prisma } from '#lib/server/prisma.js';
import { locate, readPin, sketch, suggestedArea, zoneForPin, NEAR_LINE_M, type ZoneState } from '#lib/server/pins.js';
import type { RequestHandler } from './$types';

// GET /api/pin?q=…[&venue=id] — what a pasted pin resolves to, before anything
// is saved: the coordinates, the parish, district and zone, the zone lines near
// it, and (for an existing venue) what saving would do to its zone. Behind the
// login like every (app) route (hooks.server.ts). Read-only: it writes nothing.
export const GET: RequestHandler = async ({ url }) => {
	const read = await readPin(url.searchParams.get('q') ?? '');
	if (!read.ok) return json(read, { headers: { 'cache-control': 'no-store' } });
	const at = await locate(read.lat, read.lng);
	const id = url.searchParams.get('venue');
	const v = id ? await prisma.venue.findUnique({ where: { id }, select: { zoneName: true, zoneSource: true, nearLine: true } }) : null;
	const now: ZoneState = v ?? { zoneName: null, zoneSource: null, nearLine: [] };
	return json(
		{
			...read,
			at,
			nearLineMetres: NEAR_LINE_M,
			after: zoneForPin(now, at), // the zone this pin would leave the venue with
			surrounding: await suggestedArea(prisma, at.parish),
			sketch: await sketch(read.lat, read.lng)
		},
		{ headers: { 'cache-control': 'no-store' } }
	);
};
