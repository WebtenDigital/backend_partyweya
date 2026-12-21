// The WhatsApp week review: every act's and venue's week, settled from their
// replies on one screen. Every write is a click; nothing is sent.

import { fail, redirect } from '@sveltejs/kit';
import { prisma } from '#lib/server/prisma.js';
import { addForm, applyForm, offerForm, loadReview, venueNights } from '#lib/server/weekreview.js';
import { failureMessage } from '#lib/server/forms.js';
import { flyerContext, flyerFrom, leadFromFlyer, skipFlyer, unskipFlyer } from '#lib/server/flyer.js';
import { defaultWeek } from '#lib/inbox/weekreview.js';
import { kampalaToday } from '#lib/build/week.js';
import { isWeek } from '#lib/server/register.js';
import type { Actions, PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ url }) => {
	const week = url.searchParams.get('week');
	if (!isWeek(week)) redirect(307, `/inbox/week?week=${defaultWeek(kampalaToday())}`);
	const [review, venues, nights] = await Promise.all([
		loadReview(week),
		prisma.venue.findMany({ select: { id: true, name: true, zoneName: true }, orderBy: { name: 'asc' } }),
		venueNights(week) // the Add form's duplicate guard
	]);
	// "Lead from this flyer", under each stored image or document in the messages column.
	const flyer = await flyerContext(review.blocks.flatMap((b) => b.messages.map((m) => m.row.id)));
	return { ...review, venues, nights, flyer };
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
	apply: async ({ request }) => run(async () => applyForm(await request.formData())),
	add: async ({ request }) => run(async () => addForm(await request.formData())),
	offer: async ({ request }) => run(async () => offerForm(await request.formData())),
	flyer: async ({ request }) => run(async () => leadFromFlyer(flyerFrom(await request.formData()))),
	skip: async ({ request }) =>
		run(async () => {
			const f = await request.formData();
			return skipFlyer(String(f.get('mediaId') ?? ''), String(f.get('reason') ?? '') || null);
		}),
	unskip: async ({ request }) => run(async () => unskipFlyer(String((await request.formData()).get('mediaId') ?? '')))
};
