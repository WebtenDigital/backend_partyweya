import { fail } from '@sveltejs/kit';
import { prisma } from '#lib/server/prisma.js';
import { failureMessage } from '#lib/server/forms.js';
import { areaVocabulary, createVenueFrom, saveVenue } from '#lib/server/venues.js';
import { acceptPinZones, pinDisagreements } from '#lib/server/pins.js';
import type { Actions, PageServerLoad } from './$types';

const rowFields = {
	id: true,
	name: true,
	location: true,
	zoneName: true,
	nearLine: true,
	lat: true,
	phones: true,
	verifiedPhone: true,
	whatsapp: true,
	phoneVerifiedAt: true,
	updatedAt: true
} as const;

type RowFields = { phoneVerifiedAt: Date | null; updatedAt: Date };
const asRow = <V extends RowFields>(v: V) => ({
	...v,
	phoneVerifiedAt: v.phoneVerifiedAt?.toISOString() ?? null,
	updatedAt: v.updatedAt.toISOString()
});

export const load: PageServerLoad = async () => {
	const [venues, zones, areas, disagree] = await Promise.all([
		prisma.venue.findMany({ orderBy: { name: 'asc' }, select: rowFields }),
		prisma.zone.findMany({ where: { active: true }, orderBy: { sortOrder: 'asc' } }),
		areaVocabulary(),
		pinDisagreements(prisma)
	]);
	// "Pin disagrees": a legacy zone, and the zone its pin says (null: the pin is off the map).
	const pinSays = new Map(disagree.map((d) => [d.id, d.to]));
	return {
		venues: venues.map((v) => ({ ...asRow(v), pinSays: pinSays.has(v.id) ? { to: pinSays.get(v.id) ?? null } : null })),
		zones: zones.map((z) => ({ name: z.name, division: z.division })),
		areas
	};
};

const failed = (e: unknown) => {
	const message = failureMessage(e);
	if (message) return fail(400, { error: message });
	console.error(e);
	return fail(500, { error: 'The save failed. Nothing was written.' });
};

export const actions: Actions = {
	// One venue's number, WhatsApp flag or zone. Also posted to from the call queue.
	contact: async ({ request }) => {
		try {
			return { saved: await saveVenue(await request.formData()) };
		} catch (e) {
			return failed(e);
		}
	},
	// "Accept the pin's zone for all": only the venues the page showed, each only if
	// its pin still says the zone shown (pins.ts acceptPinZones).
	acceptPins: async ({ request }) => {
		try {
			const seen = (await request.formData()).getAll('seen').map((s) => {
				const [id, to] = String(s).split('|');
				return { id, to };
			});
			const moved = await acceptPinZones(prisma, seen);
			const rows = await prisma.venue.findMany({ where: { id: { in: moved } }, select: { id: true, zoneName: true, updatedAt: true } });
			return { accepted: rows.map((r) => ({ id: r.id, zoneName: r.zoneName, updatedAt: r.updatedAt.toISOString() })), skipped: seen.length - moved.length };
		} catch (e) {
			return failed(e);
		}
	},
	// The blank row: a venue with no night yet, which is a Tier C lead.
	create: async ({ request }) => {
		try {
			const { id, name, location, zoneName, nearLine, lat, phones, verifiedPhone, whatsapp, phoneVerifiedAt, updatedAt } = await createVenueFrom(await request.formData());
			return { created: asRow({ id, name, location, zoneName, nearLine, lat, phones, verifiedPhone, whatsapp, phoneVerifiedAt, updatedAt }) };
		} catch (e) {
			return failed(e);
		}
	}
};
