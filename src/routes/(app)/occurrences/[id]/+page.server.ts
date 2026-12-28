import { error, fail, redirect } from '@sveltejs/kit';
import { prisma, Category, Register } from '#lib/server/prisma.js';
import { Invalid, failureMessage, oneOf, phone, text, time } from '#lib/server/forms.js';
import { organiserFrom, organiserOptions } from '#lib/server/organisers.js';
import { callPanel, whoToCall } from '#lib/build/who.js';
import { savePerks } from '#lib/server/perks.js';
import { PRICE_ORDER, parsePrices, priceRow, savePrices } from '#lib/server/price.js';
import { lineupFrom, lineupSuggestions, unclassified } from '#lib/server/acts.js';
import { isoDate, kampalaDate } from '#lib/server/register.js';
import { kampalaToday, nextMonday } from '#lib/build/week.js';
import { reminders } from '#lib/server/reminders.js';
import { dialNumber } from '#lib/phones.js';
import { offDateForm, offsOfDate, undoForm } from '#lib/server/offs.js';
import { posterPanel } from '#lib/server/posters.js';
import { nightPosterForm } from '#lib/server/poster-form.js';
import { moveOneOff, movedFrom } from '#lib/server/move.js';
import type { Actions, PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ params, url }) => {
	const o = await prisma.occurrence.findUnique({
		where: { id: params.id },
		include: {
			venue: { select: { id: true, name: true, phones: true, verifiedPhone: true, whatsapp: true } },
			organiser: { select: { id: true, name: true, contactName: true, role: true, phone: true, whatsapp: true } },
			residency: {
				select: {
					id: true,
					eventName: true,
					lineup: true,
					organiserId: true,
					bookingPhone: true,
					bookingPhoneNote: true,
					organiser: { select: { id: true, name: true, contactName: true, role: true, phone: true, whatsapp: true } },
					perks: { select: { id: true } }
				}
			},
			perks: { orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }] },
			prices: { orderBy: PRICE_ORDER }
		}
	});
	if (!o) {
		// A one-off moved to another date has a new id: the old URL goes there.
		const now = await movedFrom(params.id);
		if (now) redirect(308, `/occurrences/${now}${url.search}`);
		error(404, 'No such dated night');
	}
	// This date's own organiser overrides the standing night's, for this date only.
	const who = whoToCall(o, o.residency);
	const organiser = who.kind === 'ORGANISER' ? (who.from === 'occurrence' ? o.organiser : (o.residency?.organiser ?? null)) : null;
	return {
		organisers: await organiserOptions(),
		call: callPanel(who, { id: o.venue.id, name: o.venue.name, phone: dialNumber(o.venue), whatsapp: o.venue.whatsapp }, organiser, o.id),
		suggestions: await lineupSuggestions(),
		today: kampalaToday(),
		poster: { ...(await posterPanel({ occurrenceId: o.id }, isoDate(o.date))), dates: [] as string[] },
		week: nextMonday(kampalaToday()),
		justLogged: url.searchParams.get('attended'),
		justMoved: url.searchParams.has('moved'),
		reminders: await reminders({ occurrence: o.id }),
		offs: await offsOfDate(o.id, o.status), // internal: why and who, never public
		occurrence: {
			id: o.id,
			date: isoDate(o.date),
			venue: o.venue,
			organiser: o.organiser,
			residency: o.residency
				? { id: o.residency.id, eventName: o.residency.eventName, lineup: o.residency.lineup, perkCount: o.residency.perks.length, organiser: o.residency.organiser?.name ?? null }
				: null,
			organiserId: o.organiserId,
			bookingPhone: o.bookingPhone,
			bookingPhoneNote: o.bookingPhoneNote,
			eventName: o.eventName,
			category: o.category,
			startTime: o.startTime,
			endTime: o.endTime,
			prices: o.prices.map(priceRow),
			priceNote: o.priceNote, // the old free-text tiers: shown, never written again
			lineup: o.lineup,
			register: o.register,
			status: o.status,
			claimType: o.claimType,
			source: o.source,
			confirmedOn: kampalaDate(o.confirmedOn),
			confirmedBy: o.confirmedBy,
			attendedAt: o.attendedAt ? isoDate(o.attendedAt) : null,
			attendedBy: o.attendedBy,
			updatedAt: o.updatedAt.toISOString()
		},
		perks: o.perks.map((p) => ({ id: p.id, kind: p.kind, label: p.label, condition: p.condition, activeUntil: kampalaDate(p.activeUntil) }))
	};
};

const run = async (fn: () => Promise<unknown>) => {
	try {
		await fn();
		return { done: true };
	} catch (e) {
		const message = failureMessage(e);
		if (message) return fail(400, { error: message });
		console.error(e);
		return fail(500, { error: 'The save failed. Nothing was written.' });
	}
};

export const actions: Actions = {
	// The night's poster: an upload or a direct image link → savePoster (the posters bucket, then Drive). Evidence, never a confirm.
	poster: async ({ params, request }) => {
		try {
			const r = await nightPosterForm({ occurrenceId: params.id }, await request.formData());
			return { poster: r.message };
		} catch (e) {
			const message = failureMessage(e);
			if (message) return fail(400, { posterError: message });
			console.error(e);
			return fail(500, { posterError: 'The poster didn’t save. Nothing was written.' });
		}
	},
	// Off this date (settle.ts' cancelDate), and its Undo.
	off: async ({ params, request }) => run(async () => offDateForm(params.id, await request.formData())),
	undo: async ({ params, request }) => run(async () => undoForm(await request.formData(), { occurrenceId: params.id })),
	// The record, not a call: status, claim and confirmation stay as they are.
	save: async ({ params, request }) => {
		const f = await request.formData();
		let movedTo: string | null = null;
		try {
			const eventName = text(f, 'eventName');
			if (!eventName) throw new Invalid('The night needs its name.');
			const seen = text(f, 'updatedAt');
			if (!seen) throw new Invalid('Reload the page and try again.');
			const lineup = lineupFrom(f);
			const bookingPhone = phone(f, 'bookingPhone');
			// A new date is a move: asked first on the page ("Move … to …?"), then saved with everything else.
			const date = text(f, 'date');
			const moveTo = date && date !== text(f, 'wasDate') ? date : null;
			if (moveTo && text(f, 'move') !== moveTo) throw new Invalid('Confirm the move first: Save, then Move.');
			movedTo = await prisma.$transaction(async (tx) => {
				const organiserId = await organiserFrom(tx, f, 'org');
				const { count } = await tx.occurrence.updateMany({
					where: { id: params.id, updatedAt: new Date(seen) },
					data: {
						eventName,
						category: oneOf(Category, text(f, 'category'), 'category') ?? 'OTHER',
						startTime: time(f, 'startTime', 'Start'),
						endTime: time(f, 'endTime', 'Wrap'),
						...(lineup !== undefined && { lineup }),
						register: oneOf(Register, text(f, 'register'), 'register'),
						...(organiserId !== undefined && { organiserId }),
						bookingPhone,
						bookingPhoneNote: bookingPhone ? text(f, 'bookingPhoneNote') : null
					}
				});
				if (count === 0) throw new Invalid('This night changed since you loaded the page — reload to see the latest.');
				await savePrices(tx, { occurrenceId: params.id }, parsePrices(f));
				await savePerks(tx, { occurrenceId: params.id }, f);
				return moveTo ? moveOneOff(tx, params.id, moveTo) : null;
			});
		} catch (e) {
			const message = failureMessage(e);
			if (message) return fail(400, { error: message });
			console.error(e);
			return fail(500, { error: 'The save failed. Nothing was written.' });
		}
		if (movedTo && movedTo !== params.id) redirect(303, `/occurrences/${movedTo}?moved=1`);
		return { saved: true, moved: !!movedTo, newNames: await unclassified(lineupFrom(f) ?? []) };
	}
};
