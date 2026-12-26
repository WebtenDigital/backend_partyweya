// The WhatsApp week review: every act's and venue's week, settled from their
// replies on one screen. Every write is a click; nothing is sent.

import { fail, redirect } from '@sveltejs/kit';
import { prisma } from '#lib/server/prisma.js';
import { addForm, applyFormBySender, loadReview, venueNights } from '#lib/server/weekreview.js';
import { failureMessage } from '#lib/server/forms.js';
import { flyerContext, flyerFrom, leadFromFlyer, skipFlyer, unskipFlyer } from '#lib/server/flyer.js';
import { defaultWeek, weekWindow } from '#lib/inbox/weekreview.js';
import { MEDIA_ROW } from '#lib/inbox/media.js';
import { dismissSuggestion, weekSuggestions, weekTally } from '#lib/server/suggest/run.js';
import { footerReads } from '#lib/server/suggest/readweek.js';
import { readingOn } from '#lib/server/suggest/live.js';
import { Invalid } from '#lib/server/forms.js';
import { kampalaToday } from '#lib/build/week.js';
import { isWeek } from '#lib/server/register.js';
import type { Actions, PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ url }) => {
	const week = url.searchParams.get('week');
	if (!isWeek(week)) redirect(307, `/inbox/week?week=${defaultWeek(kampalaToday())}`);
	const { from, to } = weekWindow(week);
	const [review, venues, nights, read, tally, collectors, reads] = await Promise.all([
		loadReview(week),
		prisma.venue.findMany({ select: { id: true, name: true, zoneName: true }, orderBy: { name: 'asc' } }),
		venueNights(week), // the Add form's duplicate guard
		weekSuggestions(week, prisma), // stage 2: Claude's reading — a pre-fill, never a write
		weekTally(week, prisma),
		// Collectors who sent flyers this week: their flyers' suggestions ("Lead from this flyer", pre-filled).
		prisma.inboxContact.findMany({
			where: { collector: true, ignored: false },
			select: { phone: true, label: true, person: true }
		}),
		// The footer's last reads: the morning cron, its catch-up, the latest WhatsApp review — a line each.
		footerReads(week, prisma).catch((e) => (console.error('footer reads', e), []))
	]);
	const collectorFlyers = await prisma.inboxMessage.findMany({
		where: { contactPhone: { in: collectors.map((c) => c.phone) }, direction: 'IN', sentAt: { gte: from, lt: to }, media: { isNot: null } },
		select: { id: true, contactPhone: true, kind: true, caption: true, sentAt: true, media: { select: MEDIA_ROW } },
		orderBy: { sentAt: 'asc' }
	});
	const collectorBlocks = collectors
		.filter((c) => collectorFlyers.some((m) => m.contactPhone === c.phone))
		.map((c) => ({
			phone: c.phone,
			name: c.label ?? c.person ?? 'Collector',
			flyers: collectorFlyers.filter((m) => m.contactPhone === c.phone).map((m) => ({ ...m, sentAt: m.sentAt.toISOString() }))
		}));
	// "Lead from this flyer", under each stored image or document in the messages column.
	const flyer = await flyerContext([...review.blocks.flatMap((b) => b.messages.map((m) => m.row.id)), ...collectorFlyers.map((m) => m.id)]);
	return { ...review, venues, nights, flyer, ...read, tally, reads, collectorBlocks, reading: readingOn() };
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
	unskip: async ({ request }) => run(async () => unskipFlyer(String((await request.formData()).get('mediaId') ?? ''))),
	// A suggestion set aside, with an optional reason. Writes nothing to the register.
	dismiss: async ({ request }) =>
		run(async () => {
			const f = await request.formData();
			const n = await dismissSuggestion(String(f.get('id') ?? ''), String(f.get('reason') ?? '') || null, prisma);
			if (!n) throw new Invalid('That suggestion was already applied, dismissed or replaced — reload.');
			return { message: 'Dismissed.' };
		})
};
