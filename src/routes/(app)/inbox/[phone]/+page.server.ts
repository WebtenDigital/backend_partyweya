// One WhatsApp thread: read, review, say who it is — the record, and the person
// on the number (naming them on a record's own number attaches it too).
// Attaching and naming write only InboxContact, never the
// venue, act or organiser — except the explicit "also save this number on the
// act / venue / organiser", which copies the number and the person into the
// record's contact fields only where those are still empty.

import { MEDIA_ROW } from '#lib/inbox/media.js';
import { error, fail } from '@sveltejs/kit';
import { prisma } from '#lib/server/prisma.js';
import { loadRegister } from '#lib/server/inbox.js';
import { matchSender, ownNumberLink } from '#lib/inbox/match.js';
import { threadOf } from '#lib/inbox/thread.js';
import { PERSON_ROLES, actFill, organiserFill, venueFill, venueWithNumber, type PersonRole } from '#lib/inbox/who.js';
import { toE164 } from '#lib/phones.js';
import { addForm, applyForm, loadReview, venueNights } from '#lib/server/weekreview.js';
import { defaultWeek } from '#lib/inbox/weekreview.js';
import { kampalaToday } from '#lib/build/week.js';
import { isWeek } from '#lib/server/register.js';
import { failureMessage } from '#lib/server/forms.js';
import { flyerContext, flyerFrom, leadFromFlyer, skipFlyer, unskipFlyer } from '#lib/server/flyer.js';
import { flyerPosterForm } from '#lib/server/poster-form.js';
import { createAct } from '#lib/server/acts.js';
import { createVenue } from '#lib/server/venues.js';
import { createOrganiser } from '#lib/server/organisers.js';
import { closeNames, type NamedRecord, type RecordType } from '#lib/inbox/closenames.js';
import { ROLES, type ActRole } from '#lib/build/acts.js';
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
			select: { id: true, kind: true, direction: true, text: true, caption: true, mediaMeta: true, sentAt: true, editsMessageId: true, revokesMessageId: true, reviewedAt: true, reviewNote: true, raw: true, media: { select: MEDIA_ROW } }
		}),
		loadRegister(),
		prisma.inboxContact.findUnique({ where: { phone } })
	]);
	if (!rows.length && !contact) error(404, 'No messages from that number');
	const match = matchSender(phone, index);
	// "Also save this number on …": an act or organiser with no number of its own; a venue that doesn't list it.
	const on = match.status === 'matched' ? match.candidate : null;
	const [act, venue, organiser] = await Promise.all([
		on?.type === 'act' ? prisma.act.findUnique({ where: { id: on.id }, select: { id: true, name: true, phone: true } }) : null,
		on?.type === 'venue' ? prisma.venue.findUnique({ where: { id: on.id }, select: { id: true, name: true, phones: true } }) : null,
		on?.type === 'organiser' ? prisma.organiser.findUnique({ where: { id: on.id }, select: { id: true, name: true, phone: true } }) : null
	]);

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

	// This sender's week, to settle from the thread itself — an attached act or venue only.
	const asked = url.searchParams.get('week');
	const week = isWeek(asked) ? asked : defaultWeek(kampalaToday());
	const settleable = match.status === 'matched' && match.candidate.type !== 'organiser';
	const [review, venues, nights] = settleable
		? await Promise.all([
				loadReview(week, { phone }),
				prisma.venue.findMany({ select: { id: true, name: true, zoneName: true }, orderBy: { name: 'asc' } }),
				venueNights(week) // the Add form's duplicate guard
			])
		: [null, [], []];
	// "Lead from this flyer": what's handled, and what the form offers.
	const flyer = await flyerContext(rows.map((r) => r.id));

	return {
		week,
		flyer,
		weekBlocks: review?.blocks ?? [],
		venues,
		nights,
		phone,
		match,
		label: contact?.label ?? null,
		person: contact?.person ?? null,
		personRole: contact?.personRole ?? null,
		roles: PERSON_ROLES,
		ignored: contact?.ignored ?? false,
		saveOnAct: act && !act.phone?.trim() ? { id: act.id, name: act.name } : null,
		saveOnVenue: venue && venueWithNumber(venue, phone) ? { id: venue.id, name: venue.name } : null,
		saveOnOrganiser: organiser && !organiser.phone?.trim() ? { id: organiser.id, name: organiser.name } : null,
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

const TYPES: readonly RecordType[] = ['venue', 'act', 'organiser'];

/** What "This is them" writes on the inbox's own contact: one record, the person on the number. */
const linkFor = (type: RecordType, id: string, who: { person: string | null; personRole: PersonRole | null }) => ({
	venueId: type === 'venue' ? id : null,
	actId: type === 'act' ? id : null,
	organiserId: type === 'organiser' ? id : null,
	ignored: false,
	collector: false,
	...who
});

/** Every act (and its aliases), venue and organiser by name, for "Did you mean …?". */
async function registerNames(): Promise<NamedRecord[]> {
	const [acts, venues, organisers] = await Promise.all([
		prisma.act.findMany({ select: { id: true, name: true, aliases: true } }),
		prisma.venue.findMany({ select: { id: true, name: true } }),
		prisma.organiser.findMany({ select: { id: true, name: true } })
	]);
	return [
		...acts.map((a) => ({ type: 'act' as const, ...a })),
		...venues.map((v) => ({ type: 'venue' as const, ...v })),
		...organisers.map((o) => ({ type: 'organiser' as const, ...o }))
	];
}

/** The person fields from a form: a name, and a role from the list or none — never guessed. */
function personFrom(f: FormData) {
	const person = String(f.get('person') ?? '').trim() || null;
	const raw = String(f.get('personRole') ?? '');
	if (raw && !(PERSON_ROLES as readonly string[]).includes(raw)) return { error: `Unknown role: ${raw}` } as const;
	return { person, personRole: (raw || null) as PersonRole | null };
}

/** The person on this number, for copying into a record's empty contact fields. */
const whoOn = async (phone: string) => {
	const c = await contactOf(phone);
	return { person: c?.person ?? null, personRole: c?.personRole ?? null };
};

/** The week panel's two actions, the same as /inbox/week's. */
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
	flyer: async ({ request }) => run(async () => leadFromFlyer(flyerFrom(await request.formData()))),
	skip: async ({ request }) =>
		run(async () => {
			const f = await request.formData();
			return skipFlyer(String(f.get('mediaId') ?? ''), String(f.get('reason') ?? '') || null);
		}),
	unskip: async ({ request }) => run(async () => unskipFlyer(String((await request.formData()).get('mediaId') ?? ''))),
	// “Use as poster” on an EVIDENCE flyer: copied to the posters bucket and Drive, recorded as its POSTER settlement.
	poster: async ({ request }) => run(async () => flyerPosterForm(await request.formData())),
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
		if (!(TYPES as readonly string[]).includes(type) || !id) return fail(400, { error: 'Pick a venue, an act or an organiser.' });
		const who = personFrom(f);
		if ('error' in who) return fail(400, { error: who.error });
		const link = linkFor(type as RecordType, id, who);
		await prisma.inboxContact.upsert({ where: { phone }, create: { phone, ...link }, update: link });
	},
	// Who is this, when the search finds nothing or none of its matches is right: make the act, venue or organiser — the same
	// record /add or the roster would make — and attach this number to it, as "This is them" does.
	// Close names in the register are offered first ("Did you mean …?"); confirmNew adds anyway.
	// Writes the new record and InboxContact only: no night, no zone (a new venue's comes from a pin).
	addNew: async ({ params, request }) => {
		const phone = phoneOf(params.phone);
		const f = await request.formData();
		const type = String(f.get('type') ?? '');
		const name = String(f.get('name') ?? '').trim();
		const role = String(f.get('role') ?? '');
		const location = String(f.get('location') ?? '').trim();
		const pending = { type, name, role, location };
		if (!(TYPES as readonly string[]).includes(type)) return fail(400, { error: 'Add it as an act, a venue or an organiser.', pending });
		if (name.length < 2) return fail(400, { error: 'Search for the name first — it’s the name the new record gets.', pending });
		if (type === 'act' && !(ROLES as readonly string[]).includes(role)) return fail(400, { error: 'Pick the act type: band, DJ, artist, MC …', pending });
		const who = personFrom(f);
		if ('error' in who) return fail(400, { error: who.error, pending });
		if (f.get('confirmNew') !== 'yes') {
			// "None of these — add as new": the matches the search just listed aren't offered again.
			const shown = new Set(String(f.get('shown') ?? '').split(',').filter(Boolean));
			const close = closeNames(name, (await registerNames()).filter((r) => !shown.has(`${r.type}:${r.id}`)));
			if (close.length) return fail(409, { pending, close: close.map((c) => ({ type: c.type, id: c.id, name: c.name, via: c.via })) });
		}
		try {
			const made = await prisma.$transaction(async (tx) => {
				const id =
					type === 'act'
						? (await createAct(tx, { name, role: role as ActRole })).id
						: type === 'venue'
							? (await createVenue(tx, { name, location: location || null })).id
							: (await createOrganiser(tx, { name })).id;
				const link = linkFor(type as RecordType, id, who);
				await tx.inboxContact.upsert({ where: { phone }, create: { phone, ...link }, update: link });
				return id;
			});
			return { added: { type, id: made, name } };
		} catch (e) {
			const message = failureMessage(e);
			if (message) return fail(400, { error: message, pending });
			console.error(e);
			return fail(500, { error: 'The save failed. Nothing was written.', pending });
		}
	},
	// Who on this number: the person and their role. InboxContact only. A number
	// matched on a record's own number is attached to it as well, as by hand
	// (ownNumberLink); a booking line still needs "This is them".
	who: async ({ params, request }) => {
		const phone = phoneOf(params.phone);
		const who = personFrom(await request.formData());
		if ('error' in who) return fail(400, { error: who.error });
		const link = who.person ? ownNumberLink(matchSender(phone, await loadRegister())) : null;
		const data = { ...who, ...link };
		await prisma.inboxContact.upsert({ where: { phone }, create: { phone, ...data }, update: data });
	},
	detach: async ({ params }) => {
		const phone = phoneOf(params.phone);
		if (await contactOf(phone)) await prisma.inboxContact.update({ where: { phone }, data: { venueId: null, actId: null, organiserId: null, collector: false } });
	},
	// A collector: a number that gathers flyers for PartyWeya — ours, or someone forwarding them.
	// Not a venue, act or organiser: any attachment comes off. InboxContact only.
	collector: async ({ params, request }) => {
		const phone = phoneOf(params.phone);
		const who = personFrom(await request.formData());
		if ('error' in who) return fail(400, { error: who.error });
		const data = { collector: true, ignored: false, venueId: null, actId: null, organiserId: null, ...who };
		await prisma.inboxContact.upsert({ where: { phone }, create: { phone, ...data }, update: data });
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
	// The writes to the register: explicit, one button each, and never over a filled field.
	// The number goes on; the person fills the record's contact fields only where empty.
	saveOnAct: async ({ params, request }) => {
		const phone = phoneOf(params.phone);
		const id = String((await request.formData()).get('actId') ?? '');
		const act = await prisma.act.findUnique({ where: { id }, select: { phone: true, contactName: true } });
		if (!act || act.phone?.trim()) return fail(400, { error: 'That act already has a number — change it on the act’s page.' });
		await prisma.act.update({ where: { id }, data: { phone, whatsapp: true, phoneVerifiedAt: null, ...actFill(act, await whoOn(phone)) } });
	},
	saveOnVenue: async ({ params, request }) => {
		const phone = phoneOf(params.phone);
		const id = String((await request.formData()).get('venueId') ?? '');
		const venue = await prisma.venue.findUnique({ where: { id }, select: { phones: true, contactName: true, contactRole: true } });
		const numbers = venue && venueWithNumber(venue, phone);
		if (!venue || !numbers) return fail(400, { error: 'That venue already has this number.' });
		await prisma.venue.update({ where: { id }, data: { ...numbers, ...venueFill(venue, await whoOn(phone)) } });
	},
	saveOnOrganiser: async ({ params, request }) => {
		const phone = phoneOf(params.phone);
		const id = String((await request.formData()).get('organiserId') ?? '');
		const o = await prisma.organiser.findUnique({ where: { id }, select: { phone: true, contactName: true, role: true } });
		if (!o || o.phone?.trim()) return fail(400, { error: 'That organiser already has a number — change it on their page.' });
		await prisma.organiser.update({ where: { id }, data: { phone, whatsapp: true, phoneVerifiedAt: null, ...organiserFill(o, await whoOn(phone)) } });
	}
};
