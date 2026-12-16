import { prisma } from '#lib/server/prisma.js';
import { kampalaToday } from '#lib/build/week.js';
import type { PageServerLoad } from './$types';

// Organisers — promoters, agents and hosts who aren't the venue — with whether
// they're paying now (a dated engagement, paid.ts). Internal.
export const load: PageServerLoad = async () => {
	const today = new Date(`${kampalaToday()}T00:00:00Z`);
	const organisers = await prisma.organiser.findMany({
		orderBy: { name: 'asc' },
		select: {
			id: true,
			name: true,
			_count: { select: { residencies: true, occurrences: true, acts: true } },
			paidEngagements: { where: { startDate: { lte: today }, endDate: { gte: today } }, select: { product: true } }
		}
	});
	return {
		organisers: organisers.map((o) => ({ id: o.id, name: o.name, nights: o._count.residencies + o._count.occurrences, acts: o._count.acts, paidNow: o.paidEngagements.map((e) => e.product) }))
	};
};
