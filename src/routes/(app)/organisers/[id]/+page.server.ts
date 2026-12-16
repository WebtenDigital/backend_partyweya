import { error } from '@sveltejs/kit';
import { prisma } from '#lib/server/prisma.js';
import { engagementActions, engagementsFor } from '#lib/server/paid.js';
import { kampalaToday } from '#lib/build/week.js';
import type { Actions, PageServerLoad } from './$types';

// An organiser: who they are, the nights they run, the acts they represent, and
// their paid engagements (paid.ts). Internal.
export const load: PageServerLoad = async ({ params }) => {
	const o = await prisma.organiser.findUnique({
		where: { id: params.id },
		select: {
			id: true,
			name: true,
			contactName: true,
			phone: true,
			residencies: { where: { active: true }, select: { id: true, eventName: true, venue: { select: { name: true } } }, orderBy: { eventName: 'asc' } },
			occurrences: { where: { date: { gte: new Date(`${kampalaToday()}T00:00:00Z`) } }, select: { id: true, eventName: true, date: true, venue: { select: { name: true } } }, orderBy: { date: 'asc' } },
			acts: { select: { id: true, name: true }, orderBy: { name: 'asc' } }
		}
	});
	if (!o) error(404, 'No such organiser');
	return {
		organiser: {
			...o,
			occurrences: o.occurrences.map((x) => ({ ...x, date: x.date.toISOString().slice(0, 10) }))
		},
		today: kampalaToday(),
		engagements: await engagementsFor({ organiserId: o.id })
	};
};

export const actions: Actions = {
	...engagementActions((p) => ({ organiserId: p.id }))
};
