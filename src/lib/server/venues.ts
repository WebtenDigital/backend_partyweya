// The venue itself: creating one, and saving its name, place and contact
// details outside a call. Each lives in exactly one function here — the venue
// list, the venue record, the call queue, /add and the act call all come
// through these, so two screens never write one field by two code paths.
// One place to CALL (the call screen) and one write PATH — not one screen.
//
// Typing a number is not a phone call, and editing an address is not contact:
// nothing here touches lastContacted or nextContactDue after creation — only a
// saved call writes them.

import { prisma, ContactRole } from './prisma.js';
import type { Tx } from './db.js';
import { Invalid, oneOf, phoneList, slug, text } from './forms.js';
import { kampalaToday } from '#lib/build/week.js';
import { withPhones } from '#lib/phones.js';
import { locate, pinWrite, readPin, zoneByHand, type ZoneState } from './pins.js';

/** The area vocabulary, for the resolver in #lib/place and the areas picker. */
export const areaVocabulary = () =>
	prisma.areaZone.findMany({ orderBy: { area: 'asc' }, select: { area: true, zoneName: true } });

/**
 * A zone a venue can be put in: one that exists and is active. A retired zone
 * (KIRA–BULINDO) can't be set; a venue that already has it keeps it, so saving
 * its other fields doesn't fail.
 */
export async function checkZone(db: Tx, zone: string | null, current: string | null = null) {
	if (!zone) return zone;
	const z = await db.zone.findUnique({ where: { name: zone }, select: { active: true } });
	if (!z) throw new Invalid(`${zone} isn’t a zone.`);
	if (!z.active && zone !== current) throw new Invalid(`${zone} is retired — pick another zone.`);
	return zone;
}

export interface NewVenue {
	name: string;
	id?: string | null; //  an override of the slug, typed at creation; never changed after
	location?: string | null;
	zoneName?: string | null;
	phones?: string[];
	whatsapp?: boolean;
	pin?: Pin | null; //  where it is: the zone comes from this, unless zoneName is set by hand
}

export type Pin = { lat: number; lng: number; source: 'MANUAL' | 'WHATSAPP' | 'GOOGLE' };

/** The Pin field as typed: a Maps link, Plus Code or "lat, lng"; empty is no pin. */
export async function pinFrom(f: FormData, name: string): Promise<Pin | null> {
	const raw = text(f, name);
	if (!raw) return null;
	const p = await readPin(raw);
	if (!p.ok) throw new Invalid(`Pin: ${p.error}`);
	return { lat: p.lat, lng: p.lng, source: 'MANUAL' };
}

/**
 * The one way a venue comes into existence. A venue nobody has called is a
 * Tier C lead, due today: that's what puts it on Thursday's call round, and a
 * null nextContactDue would mean it silently never surfaces. No source, no
 * claim — a venue existing is not a claim that any night is happening — and no
 * areas, which are surroundings an address doesn't tell you.
 */
/**
 * What a new venue row holds — the one shape, for createVenue and for a batch
 * insert (the sheet import) that has already checked the zone and picked the id.
 */
export const venueRow = (id: string, v: NewVenue) => ({
	id,
	name: v.name.trim(),
	location: v.location?.trim() || null,
	zoneName: v.zoneName ?? null,
	phones: v.phones ?? [], // typed is not answered: none starts verified
	whatsapp: v.whatsapp ?? false,
	tier: 'C' as const,
	nextContactDue: new Date(`${kampalaToday()}T00:00:00+03:00`)
});

/** The id createVenue would give a name, against ids already taken — for building a batch in memory. */
export function venueIdFor(name: string, taken: Set<string>) {
	const base = slug(name.trim());
	if (!base) throw new Invalid('The venue needs a name with letters in it.');
	let id = base;
	for (let n = 2; taken.has(id); n++) id = `${base}-${n}`;
	return id;
}

export async function createVenue(db: Tx, v: NewVenue) {
	const name = v.name.trim();
	if (!name) throw new Invalid('The venue needs a name.');
	let id: string;
	if (v.id?.trim()) {
		id = slug(v.id);
		if (!id) throw new Invalid('The id needs letters or numbers in it.');
		if (await db.venue.findUnique({ where: { id } })) throw new Invalid(`The id ${id} is taken — pick another, or clear it to use the name.`);
	} else {
		const base = slug(name);
		if (!base) throw new Invalid('The venue needs a name with letters in it.');
		id = base;
		for (let n = 2; await db.venue.findUnique({ where: { id } }); n++) id = `${base}-${n}`;
	}
	// A pin decides the zone; a zone picked as well is YSM's, kept against the pin if they differ.
	const hand = v.zoneName || null;
	const placed = v.pin
		? { ...(await pinWrite({ zoneName: null, zoneSource: null, nearLine: [] }, v.pin)), ...(hand ? zoneByHand(hand, await locate(v.pin.lat, v.pin.lng)) : {}) }
		: {};
	const data = { ...venueRow(id, { ...v, name }), ...placed };
	return db.venue.create({ data: { ...data, zoneName: await checkZone(db, data.zoneName ?? null) } });
}

/** createVenue from the venue list's blank row. */
export const createVenueFrom = async (f: FormData) =>
	createVenue(prisma, {
		name: text(f, 'name') ?? '',
		id: text(f, 'id'),
		location: text(f, 'location'),
		zoneName: text(f, 'zoneName'),
		pin: await pinFrom(f, 'pin'),
		phones: phoneList(f, 'phone'),
		whatsapp: f.get('whatsapp') === 'on' || f.get('whatsapp') === 'true'
	});

/**
 * A venue's numbers, replaced by a typed or pasted list. The one write of
 * Venue.phones outside a call: the venue list, the record, the call queue and
 * the "who to call" panel all come through here. Verification is kept only
 * while the verified number is still listed.
 */
export async function numbersUpdate(id: string, phones: string[]) {
	const current = await prisma.venue.findUnique({ where: { id }, select: { phones: true, verifiedPhone: true } });
	if (!current) throw new Invalid('That venue is no longer in the register.');
	return withPhones(current, phones);
}

/**
 * Save whichever of a venue's own fields the form sent: number, WhatsApp and
 * zone (the list, the call queue and the record), who to ask for and their
 * role, name, location and areas (the record). The id never changes — renaming
 * doesn't re-derive the slug. Never lastContacted or nextContactDue: a venue
 * whose number was just found stays in the call queue until someone rings it.
 */
export async function saveVenue(f: FormData) {
	const id = text(f, 'id');
	const seen = text(f, 'updatedAt');
	if (!id || !seen) throw new Invalid('Missing venue — reload the page.');

	const data: {
		phones?: string[];
		verifiedPhone?: string | null;
		phoneVerifiedAt?: null;
		whatsapp?: boolean;
		contactName?: string | null;
		contactRole?: ContactRole | null;
		zoneName?: string | null;
		name?: string;
		location?: string | null;
		areas?: string[];
	} & Partial<Awaited<ReturnType<typeof pinWrite>>> = {};
	// One field, any number of numbers: "0773814441 / 0703944142" pasted from a bio.
	if (f.has('phone')) Object.assign(data, await numbersUpdate(id, phoneList(f, 'phone')));
	if (f.has('whatsapp')) data.whatsapp = f.get('whatsapp') === 'on' || f.get('whatsapp') === 'true';
	if (f.has('contactName')) data.contactName = text(f, 'contactName');
	if (f.has('contactRole')) data.contactRole = oneOf(ContactRole, text(f, 'contactRole'), 'role');
	if (f.has('zoneName') || f.has('pin')) {
		const current = await prisma.venue.findUnique({ where: { id }, select: { zoneName: true, zoneSource: true, nearLine: true, lat: true, lng: true } });
		if (!current) throw new Invalid('That venue is no longer in the register.');
		const state: ZoneState = { zoneName: current.zoneName, zoneSource: current.zoneSource, nearLine: current.nearLine };
		// The pin first: a changed pin recomputes parish, district and (unless set by hand) the zone.
		let pin = current.lat != null && current.lng != null ? { lat: current.lat, lng: current.lng } : null;
		if (f.has('pin')) {
			const typed = await pinFrom(f, 'pin');
			const same = typed && pin && Math.abs(typed.lat - pin.lat) < 1e-7 && Math.abs(typed.lng - pin.lng) < 1e-7;
			if (!same && (typed || pin)) {
				Object.assign(data, await pinWrite(state, typed));
				pin = typed;
			}
		}
		// Then the zone, only if it was chosen by hand: the form always sends the select,
		// and an untouched select is not a choice. zonePicked says it was, even when the
		// pick is the zone already set (near the line: "yes, KOLOLO").
		const hand = f.has('zoneName') ? text(f, 'zoneName') : current.zoneName;
		if (hand !== current.zoneName || (f.has('zoneName') && f.get('zonePicked') === '1')) Object.assign(data, zoneByHand(hand, pin ? await locate(pin.lat, pin.lng) : null));
		if ('zoneName' in data) data.zoneName = await checkZone(prisma, data.zoneName ?? null, current.zoneName);
	}
	if (f.has('name')) {
		const name = text(f, 'name');
		if (!name) throw new Invalid('The venue needs a name.');
		data.name = name;
	}
	if (f.has('location')) data.location = text(f, 'location');
	// Present even when empty, so clearing every chip is a save, not a no-op.
	if (f.has('areasSent')) {
		const areas = [...new Set(f.getAll('areas').map((a) => String(a).trim()).filter(Boolean))];
		const known = new Set((await prisma.areaZone.findMany({ where: { area: { in: areas } }, select: { area: true } })).map((a) => a.area));
		const unknown = areas.filter((a) => !known.has(a));
		if (unknown.length) throw new Invalid(`${unknown.join(', ')} ${unknown.length > 1 ? 'aren’t areas' : 'isn’t an area'} in the vocabulary — pick from the list.`);
		data.areas = areas;
	}

	// Only if nobody else changed the row since it was loaded.
	const { count } = await prisma.venue.updateMany({ where: { id, updatedAt: new Date(seen) }, data });
	if (count === 0) throw new Invalid('This venue changed since you loaded the page — reload to see the latest before editing.');

	const saved = await prisma.venue.findUniqueOrThrow({
		where: { id },
		select: { name: true, location: true, areas: true, phones: true, verifiedPhone: true, whatsapp: true, contactName: true, contactRole: true, zoneName: true, zoneSource: true, nearLine: true, lat: true, lng: true, phoneVerifiedAt: true, updatedAt: true }
	});
	return { id, ...saved, phoneVerifiedAt: saved.phoneVerifiedAt?.toISOString() ?? null, updatedAt: saved.updatedAt.toISOString() };
}

/**
 * A WhatsApp location answered: SET makes it the venue's pin (pinSource
 * WHATSAPP) through pinWrite — the venue page's own path, so the near-the-line
 * and Pin disagrees rules apply as they do there; NO writes nothing to the
 * venue. Either way the message is answered once: a second answer, from
 * either screen, is refused and writes nothing. `via`: "WHATSAPP" for the
 * review's [Yes]/[No], null for the web page.
 */
export async function pinFromLocation(input: { messageId: string; venueId: string | null; answer: 'SET' | 'NO'; via: 'WHATSAPP' | null; now?: Date }) {
	const now = input.now ?? new Date();
	return prisma.$transaction(async (tx) => {
		const m = await tx.inboxMessage.findUnique({ where: { id: input.messageId }, select: { kind: true, direction: true, lat: true, lng: true, pinAnswer: true } });
		if (!m || m.kind !== 'LOCATION' || m.direction !== 'IN' || m.lat == null || m.lng == null) throw new Invalid('That message has no location to set as a pin.');
		if (m.pinAnswer) throw new Invalid('That location was already answered — nothing more was written.');
		const venue = input.venueId
			? await tx.venue.findUnique({ where: { id: input.venueId }, select: { id: true, name: true, zoneName: true, zoneSource: true, nearLine: true, updatedAt: true } })
			: null;
		if (input.venueId && !venue) throw new Invalid('That venue is no longer in the register.');
		if (input.answer === 'SET' && !venue) throw new Invalid('Which venue — pick one first.');
		const before: ZoneState | null = venue && { zoneName: venue.zoneName, zoneSource: venue.zoneSource, nearLine: venue.nearLine };
		let after: ZoneState | null = null;
		if (input.answer === 'SET' && venue && before) {
			const data = await pinWrite(before, { lat: m.lat, lng: m.lng, source: 'WHATSAPP' });
			data.zoneName = await checkZone(tx, data.zoneName, venue.zoneName);
			const { count } = await tx.venue.updateMany({ where: { id: venue.id, updatedAt: venue.updatedAt }, data });
			if (!count) throw new Invalid(`${venue.name} changed just now — try again.`);
			after = { zoneName: data.zoneName, zoneSource: data.zoneSource, nearLine: data.nearLine };
		}
		const { count } = await tx.inboxMessage.updateMany({
			where: { id: input.messageId, pinAnswer: null },
			data: { pinAnswer: input.answer, pinVenueId: venue?.id ?? null, pinAnsweredAt: now, pinVia: input.via }
		});
		if (!count) throw new Invalid('That location was already answered — nothing more was written.');
		return { venueId: venue?.id ?? null, venueName: venue?.name ?? null, answer: input.answer, before, after };
	});
}
