// WhatsApp locations waiting to be answered as venue pins: which ones, whose,
// and what setting each would do. Read-only — the write is venues.ts
// pinFromLocation, behind a tap (WhatsApp [Yes], or the web review page).

import { prisma } from './prisma.js';
import type { Tx } from './db.js';
import { toE164 } from '../phones.js';
import { locate, zoneForPin, type Located, type ZoneState } from './pins.js';
import type { PinPreview } from '../inbox/locations.js';

export interface LocationOffer {
	id: string; //           the InboxMessage
	phone: string;
	who: string; //          the contact as we know them, or the number
	sentAt: string;
	lat: number;
	lng: number;
	place: string | null; // a shared place's name and address
	/** The venues the number is on — attached on /inbox, or one of the venue's own numbers. One: asked on WhatsApp too. */
	venues: { id: string; name: string }[];
	at: Located;
}

/** Every venue each number is on: attached by hand (InboxContact.venueId), or among the venue's own numbers. */
export async function venuesByPhone(db: Tx) {
	const [venues, contacts] = await Promise.all([
		db.venue.findMany({ select: { id: true, name: true, phones: true, verifiedPhone: true } }),
		db.inboxContact.findMany({ where: { venueId: { not: null } }, select: { phone: true, venue: { select: { id: true, name: true } } } })
	]);
	const by = new Map<string, Map<string, string>>();
	const add = (phone: string | null, id: string, name: string) => {
		if (!phone) return;
		if (!by.has(phone)) by.set(phone, new Map());
		by.get(phone)!.set(id, name);
	};
	for (const v of venues) for (const p of [v.verifiedPhone, ...v.phones]) add(toE164(p), v.id, v.name);
	for (const c of contacts) if (c.venue) add(c.phone, c.venue.id, c.venue.name);
	return (phone: string) => [...(by.get(phone) ?? new Map<string, string>())].map(([id, name]) => ({ id, name })).sort((a, b) => a.name.localeCompare(b.name));
}

const placeOf = (m: { placeName: string | null; placeAddress: string | null }) => [m.placeName, m.placeAddress].filter(Boolean).join(', ') || null;

/**
 * Locations shared with us, not yet answered: theirs (IN), with coordinates
 * that read, from a number we haven't marked personal. Oldest first.
 */
export async function pendingLocations(db: Tx = prisma, opts: { ids?: string[] } = {}): Promise<LocationOffer[]> {
	const [rows, ignored, venuesOf] = await Promise.all([
		db.inboxMessage.findMany({
			where: { kind: 'LOCATION', direction: 'IN', lat: { not: null }, lng: { not: null }, pinAnswer: null, ...(opts.ids && { id: { in: opts.ids } }) },
			orderBy: { sentAt: 'asc' },
			select: { id: true, contactPhone: true, sentAt: true, lat: true, lng: true, placeName: true, placeAddress: true }
		}),
		db.inboxContact.findMany({ where: { ignored: true }, select: { phone: true } }),
		venuesByPhone(db)
	]);
	const skip = new Set(ignored.map((c) => c.phone));
	const shown = rows.filter((m) => !skip.has(m.contactPhone));
	const contacts = new Map(
		(await db.inboxContact.findMany({ where: { phone: { in: [...new Set(shown.map((m) => m.contactPhone))] } }, select: { phone: true, label: true, person: true } })).map((c) => [c.phone, c])
	);
	const out: LocationOffer[] = [];
	for (const m of shown) {
		const c = contacts.get(m.contactPhone);
		out.push({
			id: m.id,
			phone: m.contactPhone,
			who: c?.label ?? c?.person ?? m.contactPhone,
			sentAt: m.sentAt.toISOString(),
			lat: m.lat!,
			lng: m.lng!,
			place: placeOf(m),
			venues: venuesOf(m.contactPhone),
			at: await locate(m.lat!, m.lng!)
		});
	}
	return out;
}

const M_LAT = 110_574;
/** Metres between two points, flat around the first: close enough at a venue's scale. */
export function metresBetween(a: { lat: number; lng: number }, b: { lat: number; lng: number }) {
	const dy = (b.lat - a.lat) * M_LAT;
	const dx = (b.lng - a.lng) * 111_320 * Math.cos((a.lat * Math.PI) / 180);
	return Math.hypot(dx, dy);
}

/** What setting this location as this venue's pin would do: its zone now and after, and the pin it replaces. */
export async function pinPreview(db: Tx, offer: Pick<LocationOffer, 'lat' | 'lng' | 'place'> & { at?: Located }, venueId: string): Promise<PinPreview | null> {
	const v = await db.venue.findUnique({ where: { id: venueId }, select: { name: true, zoneName: true, zoneSource: true, nearLine: true, lat: true, lng: true, pinSource: true } });
	if (!v) return null;
	const at = offer.at ?? (await locate(offer.lat, offer.lng));
	const before: ZoneState = { zoneName: v.zoneName, zoneSource: v.zoneSource, nearLine: v.nearLine };
	const same = v.lat != null && v.lng != null && Math.abs(v.lat - offer.lat) < 1e-7 && Math.abs(v.lng - offer.lng) < 1e-7;
	return {
		venueName: v.name,
		lat: offer.lat,
		lng: offer.lng,
		at: { zone: at.zone, candidates: at.candidates, lines: at.lines },
		before,
		after: zoneForPin(before, at),
		replaces: v.lat != null && v.lng != null && !same ? { source: v.pinSource, metres: Math.round(metresBetween({ lat: v.lat, lng: v.lng }, offer)) } : null,
		place: offer.place
	};
}
