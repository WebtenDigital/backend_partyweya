import { redirect } from '@sveltejs/kit';
import { prisma } from '#lib/server/prisma.js';
import { isWeek } from '#lib/server/register.js';
import { kampalaToday, nextMonday } from '#lib/build/week.js';
import { SORT_COOKIE } from '#lib/build/calls.js';
import { loadOwed } from '#lib/server/queue.js';
import { whyByVenue } from '#lib/server/weekreview.js';
import { unclassified } from '#lib/server/acts.js';
import { reminderHealth, subjects } from '#lib/server/reminders.js';
import type { PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ url, cookies }) => {
	const today = kampalaToday();
	const week = url.searchParams.get('week');
	if (!isWeek(week)) redirect(307, `/calls?week=${nextMonday(today)}`);

	const [{ queue, gate, reminders: open, discovery }, venueCount, numbers, subjectList, why] = await Promise.all([
		loadOwed(week, today),
		prisma.venue.count(),
		prisma.venue.count({ where: { phones: { isEmpty: false } } }),
		subjects(),
		// Why each venue's nights are still leads this week (the WhatsApp week review): left out first.
		whyByVenue(week).catch((e) => (console.error('why labels', e), new Map()))
	]);

	const newActs = await unclassified((url.searchParams.get('newacts') ?? '').split('|').filter(Boolean));
	const health = await reminderHealth(open, today);

	return {
		newActs,
		week,
		today,
		queue,
		why: Object.fromEntries(why) as Record<string, string>,
		discovery,
		gate,
		register: { venues: venueCount, numbers },
		reminders: open,
		health,
		subjects: subjectList,
		// Remembered across visits: the app has one user, so the browser is the user.
		sort: cookies.get(SORT_COOKIE) === 'date' ? ('date' as const) : ('type' as const)
	};
};
