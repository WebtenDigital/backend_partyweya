// The WhatsApp week review: every act's and venue's week, settled from their
// replies on one screen. Every write is a click; nothing is sent.

import { fail, redirect } from '@sveltejs/kit';
import { prisma } from '#lib/server/prisma.js';
import { addForm, applyFormBySender, loadReview, venueNights } from '#lib/server/weekreview.js';
import { failureMessage } from '#lib/server/forms.js';
import { weekCollectors } from '#lib/server/collectors.js';
import { flyerContext, flyerFrom, leadFromFlyer, skipFlyer, unskipFlyer } from '#lib/server/flyer.js';
import { defaultWeek } from '#lib/inbox/weekreview.js';
import { dismissSuggestion, weekSuggestions, weekTally } from '#lib/server/suggest/run.js';
import { footerReads } from '#lib/server/suggest/readweek.js';
import { readingOn } from '#lib/server/suggest/live.js';
import { Invalid } from '#lib/server/forms.js';
import { kampalaToday } from '#lib/build/week.js';
import { isWeek } from '#lib/server/register.js';
import { pendingLocations, pinPreview } from '#lib/server/locations.js';
import { pinFromLocation } from '#lib/server/venues.js';
import { pinAck } from '#lib/inbox/locations.js';
import { flyerPosterForm } from '#lib/server/poster-form.js';
import type { Actions, PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ url }) => {
	const week = url.searchParams.get('week');
	if (!isWeek(week)) redirect(307, `/inbox/week?week=${defaultWeek(kampalaToday())}`);
	const [review, venues, nights, read, tally, collectorBlocks, reads] = await Promise.all([
		loadReview(week),
		prisma.venue.findMany({ select: { id: true, name: true, zoneName: true }, orderBy: { name: 'asc' } }),
		venueNights(week), // the Add form's duplicate guard
		weekSuggestions(week, prisma), // stage 2: Claude's reading — a pre-fill, never a write
		weekTally(week, prisma),
		// Collectors who sent flyers this week: their flyers' suggestions ("Lead from this flyer", pre-filled).
		weekCollectors(week, prisma),
		// The footer's last reads: the morning cron, its catch-up, the latest WhatsApp review — a line each.
		footerReads(week, prisma).catch((e) => (console.error('footer reads', e), []))
	]);
	// "Lead from this flyer", under each stored image or document in the messages column.
	const flyer = await flyerContext([...review.blocks.flatMap((b) => b.messages.map((m) => m.row.id)), ...collectorBlocks.flatMap((c) => c.flyers.map((m) => m.id))]);
	// Locations shared with us, any week, until answered: one venue's number gets the question; any other, a picker.
	const locations = await Promise.all(
		(await pendingLocations(prisma)).map(async (o) => ({ ...o, preview: o.venues.length === 1 ? await pinPreview(prisma, o, o.venues[0].id) : null }))
	);
	return { ...review, venues, nights, flyer, ...read, tally, reads, collectorBlocks, locations, reading: readingOn() };
};

const run = async (fn: () => Promise<unknown>) => {
	try {
		return { done: await fn() };
	} catch (e) {
		const message = failureMessage(e);
		if (message) return fail(400, { error: message });
		console.error(e);
		return fail(500, { error: 'The save failed. Nothing was written.' });
	}
};

export const actions: Actions = {
	// Apply sends back only the applied senders' blocks — their nights as they now stand, their
	// suggestions and reads — for the page to swap in where they are, rather than reloading the week.
	apply: async ({ request }) =>
		run(async () => {
			const f = await request.formData();
			// A night that couldn't be written comes back in `errors` (by sender, then row), shown on its row; the rest are written.
			const { week, written, errors } = await applyFormBySender(f);
			const phones = [...new Set([...Object.keys(written), String(f.get('only') ?? '')].filter(Boolean))];
			const [review, read] = await Promise.all([loadReview(week, { phones }), weekSuggestions(week, prisma, phones)]);
			return { written, errors, at: new Date().toISOString(), blocks: review.blocks, phones, ...read };
		}),
	add: async ({ request }) => run(async () => addForm(await request.formData())),
	flyer: async ({ request }) => run(async () => leadFromFlyer(flyerFrom(await request.formData()))),
	skip: async ({ request }) =>
		run(async () => {
			const f = await request.formData();
			return skipFlyer(String(f.get('mediaId') ?? ''), String(f.get('reason') ?? '') || null);
		}),
	// A shared location answered: set as the venue's pin (pinWrite, pinSource WHATSAPP) or not. Once.
	pin: async ({ request }) =>
		run(async () => {
			const f = await request.formData();
			const answer = f.get('answer') === 'SET' ? 'SET' : 'NO';
			const r = await pinFromLocation({ messageId: String(f.get('messageId') ?? ''), venueId: String(f.get('venueId') ?? '') || null, answer, via: null });
			return { pin: r.venueName ? pinAck(r.venueName, r.answer, r.after ?? undefined) : 'Location turned down.' };
		}),
	unskip: async ({ request }) => run(async () => unskipFlyer(String((await request.formData()).get('mediaId') ?? ''))),
	// “Use as poster” on an EVIDENCE flyer: copied to the posters bucket and Drive, recorded as its POSTER settlement.
	poster: async ({ request }) => run(async () => flyerPosterForm(await request.formData())),
	// A suggestion set aside, with an optional reason. Writes nothing to the register.
	dismiss: async ({ request }) =>
		run(async () => {
			const f = await request.formData();
			const n = await dismissSuggestion(String(f.get('id') ?? ''), String(f.get('reason') ?? '') || null, prisma);
			if (!n) throw new Invalid('That suggestion was already applied, dismissed or replaced — reload.');
			return { message: 'Dismissed.' };
		})
};
