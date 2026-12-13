// One WhatsApp thread: read, review, say who it is. Attaching a number writes
// only InboxContact — never the venue, act or organiser — except the one
// explicit "also save this number on the act", offered only when the act has
// no number, which sets the act's phone and whatsapp.

import { error, fail } from '@sveltejs/kit';
import { prisma } from '#lib/server/prisma.js';
import { loadRegister } from '#lib/server/inbox.js';
import { matchSender } from '#lib/inbox/match.js';
import { threadOf } from '#lib/inbox/thread.js';
import { toE164 } from '#lib/phones.js';
import type { Actions, PageServerLoad } from './$types';

const phoneOf = (p: string) => {
	const phone = toE164(p) ?? p;
	if (!phone) error(404, 'No such thread');
	return phone;
};

export const load: PageServerLoad = async ({ params, url }) => {
	const phone = phoneOf(params.phone);
	const [rows, index, contact] = await Promise.all([
		prisma.inboxMessage.findMany({
			where: { contactPhone: phone },
			select: { id: true, kind: true, direction: true, text: true, caption: true, mediaMeta: true, sentAt: true, editsMessageId: true, revokesMessageId: true, reviewedAt: true, reviewNote: true, raw: true }
		}),
		loadRegister(),
		prisma.inboxContact.findUnique({ where: { phone } })
	]);
	if (!rows.length && !contact) error(404, 'No messages from that number');
	const match = matchSender(phone, index);
	// "Also save this number on the act": only for an attached act with no number of its own.
	const act = match.status === 'matched' && match.candidate.type === 'act' ? await prisma.act.findUnique({ where: { id: match.candidate.id }, select: { id: true, name: true, phone: true } }) : null;

	// "Who is this?": a name search across the register.
	const q = url.searchParams.get('q')?.trim() ?? '';
	const like = { contains: q, mode: 'insensitive' as const };
	const found = q.length >= 2
		? await Promise.all([
				prisma.venue.findMany({ where: { name: like }, select: { id: true, name: true, zoneName: true }, take: 8, orderBy: { name: 'asc' } }),
				prisma.act.findMany({ where: { OR: [{ name: like }, { aliases: { has: q } }] }, select: { id: true, name: true }, take: 8, orderBy: { name: 'asc' } }),
				prisma.organiser.findMany({ where: { name: like }, select: { id: true, name: true }, take: 8, orderBy: { name: 'asc' } })
			])
		: null;

	return {
		phone,
		match,
		label: contact?.label ?? null,
		ignored: contact?.ignored ?? false,
		saveOnAct: act && !act.phone ? { id: act.id, name: act.name } : null,
		q,
		found: found && { venues: found[0], acts: found[1], organisers: found[2] },
		messages: threadOf(rows).map((s) => ({
			...s,
			row: {
				...s.row,
				sentAt: new Date(s.row.sentAt).toISOString(),
				reviewedAt: s.row.reviewedAt ? new Date(s.row.reviewedAt).toISOString() : null,
				// The raw JSON only where it's the point: a message we couldn't read.
				raw: s.row.kind === 'UNPARSED' ? JSON.stringify(s.row.raw, null, 2) : null,
				mediaMeta: undefined
			}
		}))
	};
};

const contactOf = (phone: string) => prisma.inboxContact.findUnique({ where: { phone } });

export const actions: Actions = {
	reviewAll: async ({ params }) => {
		const phone = phoneOf(params.phone);
		await prisma.inboxMessage.updateMany({ where: { contactPhone: phone, reviewedAt: null }, data: { reviewedAt: new Date() } });
	},
	note: async ({ params, request }) => {
		const f = await request.formData();
		const id = String(f.get('id') ?? '');
		const note = String(f.get('note') ?? '').trim();
		const { count } = await prisma.inboxMessage.updateMany({ where: { id, contactPhone: phoneOf(params.phone) }, data: { reviewNote: note || null } });
		if (!count) return fail(400, { error: 'That message isn’t in this thread.' });
	},
	// Who is this: attach to one venue, act or organiser. Writes InboxContact only.
	attach: async ({ params, request }) => {
		const phone = phoneOf(params.phone);
		const f = await request.formData();
		const type = String(f.get('type'));
		const id = String(f.get('id') ?? '');
		if (!['venue', 'act', 'organiser'].includes(type) || !id) return fail(400, { error: 'Pick a venue, an act or an organiser.' });
		const link = { venueId: type === 'venue' ? id : null, actId: type === 'act' ? id : null, organiserId: type === 'organiser' ? id : null, ignored: false };
		await prisma.inboxContact.upsert({ where: { phone }, create: { phone, ...link }, update: link });
	},
	detach: async ({ params }) => {
		const phone = phoneOf(params.phone);
		if (await contactOf(phone)) await prisma.inboxContact.update({ where: { phone }, data: { venueId: null, actId: null, organiserId: null } });
	},
	ignore: async ({ params, request }) => {
		const phone = phoneOf(params.phone);
		const ignored = (await request.formData()).get('ignored') !== 'false';
		await prisma.inboxContact.upsert({ where: { phone }, create: { phone, ignored }, update: { ignored } });
	},
	label: async ({ params, request }) => {
		const phone = phoneOf(params.phone);
		const label = String((await request.formData()).get('label') ?? '').trim() || null;
		await prisma.inboxContact.upsert({ where: { phone }, create: { phone, label }, update: { label } });
	},
	// The one write to the register: explicit, and only onto an act with no number yet.
	saveOnAct: async ({ params, request }) => {
		const phone = phoneOf(params.phone);
		const id = String((await request.formData()).get('actId') ?? '');
		const { count } = await prisma.act.updateMany({ where: { id, OR: [{ phone: null }, { phone: '' }] }, data: { phone, whatsapp: true, phoneVerifiedAt: null } });
		if (!count) return fail(400, { error: 'That act already has a number — change it on the act’s page.' });
	}
};
