// The WhatsApp inbox, database side: the store the webhook writes through,
// and the reads /inbox shows. Matching a number to the register happens at
// read time (lib/inbox/match.ts), so a phone added to an act later re-labels
// its old messages.

import { prisma } from './prisma.js';
import type { Tx } from './db.js';
import type { InboxStore } from '#lib/inbox/ingest.js';
import { indexRegister, matchSender, type Match } from '#lib/inbox/match.js';

/** The store, over the database. A unique-key clash is a concurrent duplicate, reported as one. */
export const dbStore = (db: Tx = prisma): InboxStore => ({
	async hasEvent(eventId) {
		const [m, a] = await Promise.all([
			db.inboxMessage.findUnique({ where: { telnyxEventId: eventId }, select: { id: true } }),
			db.inboxAccountEvent.findUnique({ where: { telnyxEventId: eventId }, select: { id: true } })
		]);
		return !!(m || a);
	},
	findByRef: (ref) => db.inboxMessage.findFirst({ where: { OR: [{ messageId: ref }, { wamid: ref }] }, select: { id: true } }),
	async insertMessage(m) {
		return db.inboxMessage.create({
			data: {
				telnyxEventId: m.eventId,
				messageId: m.messageId,
				wamid: m.wamid,
				direction: m.direction,
				contactPhone: m.contactPhone,
				eventType: m.eventType,
				kind: m.kind,
				text: m.text,
				caption: m.caption,
				mediaMeta: (m.mediaMeta ?? undefined) as never,
				// A shared location's coordinates, read once here: what the pin offer reads.
				...(m.location && { lat: m.location.lat, lng: m.location.lng, placeName: m.location.name, placeAddress: m.location.address }),
				refersTo: m.refersTo,
				// A command is stored like any message, marked, and needs no reviewing: it isn't anyone's word on a night.
				command: m.command ?? null,
				reviewedAt: m.command ? m.receivedAt : undefined,
				editsMessageId: m.editsMessageId,
				revokesMessageId: m.revokesMessageId,
				sentAt: m.sentAt,
				receivedAt: m.receivedAt,
				raw: m.raw as never
			},
			select: { id: true }
		});
	},
	async linkWaiting(originalId, refs) {
		await db.inboxMessage.updateMany({ where: { kind: 'EDIT', editsMessageId: null, refersTo: { in: refs } }, data: { editsMessageId: originalId } });
		await db.inboxMessage.updateMany({ where: { kind: 'REVOKE', revokesMessageId: null, refersTo: { in: refs } }, data: { revokesMessageId: originalId } });
	},
	async insertAccountEvent(a) {
		await db.inboxAccountEvent.create({ data: { telnyxEventId: a.eventId, wabaId: a.wabaId, event: a.event, occurredAt: a.occurredAt, raw: a.raw as never } });
	}
});

/** Everything the matcher compares numbers against, loaded once per page. */
export async function loadRegister(db: Tx = prisma) {
	const [contacts, acts, venues, organisers, residencies, occurrences] = await Promise.all([
		db.inboxContact.findMany({
			include: { act: { select: { id: true, name: true } }, venue: { select: { id: true, name: true } }, organiser: { select: { id: true, name: true } } }
		}),
		db.act.findMany({ where: { phone: { not: null } }, select: { id: true, name: true, phone: true } }),
		db.venue.findMany({ select: { id: true, name: true, phones: true, verifiedPhone: true } }),
		db.organiser.findMany({ where: { phone: { not: null } }, select: { id: true, name: true, phone: true } }),
		db.residency.findMany({ where: { bookingPhone: { not: null } }, select: { bookingPhone: true, venue: { select: { id: true, name: true } } } }),
		db.occurrence.findMany({ where: { bookingPhone: { not: null } }, select: { bookingPhone: true, venue: { select: { id: true, name: true } } } })
	]);
	return indexRegister({
		contacts,
		acts,
		venues,
		organisers,
		bookingLines: [...residencies, ...occurrences].map((n) => ({ phone: n.bookingPhone!, venueId: n.venue.id, venueName: n.venue.name }))
	});
}

export type Filter = 'unreviewed' | 'unknown' | 'ignored' | 'all';

export interface Thread {
	phone: string;
	match: Match;
	lastAt: Date;
	preview: string;
	unreviewed: number;
	total: number;
}

const previewOf = (m: { kind: string; text: string | null; caption: string | null; direction: string }) => {
	const body =
		m.kind === 'TEXT' ? m.text : m.kind === 'VOICE' || m.kind === 'AUDIO' ? '🎙 voice note' : m.kind === 'UNPARSED' ? 'unparsed message' : `${m.kind.toLowerCase()}${m.caption ? `: ${m.caption}` : ''}`;
	return `${m.direction === 'OUT_ECHO' ? 'You: ' : m.direction === 'OUT_SYSTEM' ? 'PartyWeya: ' : ''}${body ?? ''}`.slice(0, 140);
};

/** One thread per contact, newest activity first, filtered. Ignored contacts only under "ignored" (and "all"). */
export async function loadThreads(filter: Filter, db: Tx = prisma): Promise<Thread[]> {
	const [messages, index] = await Promise.all([
		db.inboxMessage.findMany({
			orderBy: { sentAt: 'asc' },
			select: { contactPhone: true, direction: true, kind: true, text: true, caption: true, sentAt: true, reviewedAt: true }
		}),
		loadRegister(db)
	]);
	const threads = new Map<string, Thread>();
	for (const m of messages) {
		const t = threads.get(m.contactPhone) ?? { phone: m.contactPhone, match: matchSender(m.contactPhone, index), lastAt: m.sentAt, preview: '', unreviewed: 0, total: 0 };
		t.total++;
		if (m.direction === 'IN' && !m.reviewedAt) t.unreviewed++;
		if (+m.sentAt >= +t.lastAt) t.lastAt = m.sentAt;
		// The preview is the last message itself, not an edit or a delete notice of one.
		if (m.kind !== 'EDIT' && m.kind !== 'REVOKE') t.preview = previewOf(m);
		threads.set(m.contactPhone, t);
	}
	const keep = (t: Thread) =>
		filter === 'all'
			? true
			: filter === 'ignored'
				? t.match.status === 'ignored'
				: t.match.status !== 'ignored' && (filter === 'unreviewed' ? t.unreviewed > 0 : t.match.status === 'unknown' || t.match.status === 'ambiguous');
	return [...threads.values()].filter(keep).sort((a, b) => +b.lastAt - +a.lastAt);
}

/** For the nav badge: unreviewed incoming messages, ignored numbers left out. */
export async function unreviewedCount(db: Tx = prisma) {
	const ignored = (await db.inboxContact.findMany({ where: { ignored: true }, select: { phone: true } })).map((c) => c.phone);
	return db.inboxMessage.count({ where: { direction: 'IN', reviewedAt: null, contactPhone: { notIn: ignored } } });
}

/** The connection's last lifecycle event: OFFBOARDED or PARTNER_REMOVED means messages have stopped arriving. */
export const latestAccountEvent = (db: Tx = prisma) => db.inboxAccountEvent.findFirst({ orderBy: { occurredAt: 'desc' }, select: { event: true, occurredAt: true } });
export const DISCONNECTED = ['ACCOUNT_OFFBOARDED', 'PARTNER_REMOVED'];
