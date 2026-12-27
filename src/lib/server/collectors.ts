// The collectors who sent flyers this week — their own blocks on /inbox/week,
// and counted with everyone in the WhatsApp summary's "N need you".

import type { Tx } from './db.js';
import { prisma } from './prisma.js';
import { weekWindow } from '../inbox/weekreview.js';
import { MEDIA_ROW } from '../inbox/media.js';

export async function weekCollectors(week: string, db: Tx = prisma) {
	const { from, to } = weekWindow(week);
	const collectors = await db.inboxContact.findMany({ where: { collector: true, ignored: false }, select: { phone: true, label: true, person: true } });
	const flyers = await db.inboxMessage.findMany({
		where: { contactPhone: { in: collectors.map((c) => c.phone) }, direction: 'IN', sentAt: { gte: from, lt: to }, media: { isNot: null } },
		select: { id: true, contactPhone: true, kind: true, caption: true, sentAt: true, media: { select: MEDIA_ROW } },
		orderBy: { sentAt: 'asc' }
	});
	return collectors
		.filter((c) => flyers.some((m) => m.contactPhone === c.phone))
		.map((c) => ({
			phone: c.phone,
			name: c.label ?? c.person ?? 'Collector',
			flyers: flyers.filter((m) => m.contactPhone === c.phone).map((m) => ({ ...m, sentAt: m.sentAt.toISOString() }))
		}));
}
