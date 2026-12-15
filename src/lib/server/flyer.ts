// "Lead from this flyer" (stage 1c-b): a stored image or document becomes a
// lead on the register — or, when the night is already on file, evidence for
// it. Nights are written through createNights (nights.ts), the write the week
// review's "Add a night" and the call form use: no third way of making a night.
// Always a LEAD, whoever sent the flyer. Each flyer handled is recorded in
// InboxSettlement (ADD or EVIDENCE) with its message and media as evidence.

import { CALLER_NAME } from '$app/env/private';
import type { Category, Register, Source } from '../../generated/prisma/enums';
import { prisma } from './prisma.js';
import type { Tx } from './db.js';
import { Invalid } from './forms.js';
import { asDate } from './register.js';
import { createVenue } from './venues.js';
import { createNights, type Night } from './nights.js';
import { venueNights } from './weekreview.js';
import { noteClashes } from './clashes.js';
import { defaultNightName, clashLine, type VenueNight, type Wanted } from '../inbox/weekreview.js';
import { FLYER_SOURCES, flyerDuplicates, flyerNote, handledLine, isFlyerValue, type FlyerAction, type FlyerValue } from '../inbox/flyer.js';
import { firstRun, isoDay, mondayOf, standingRule, type StandingRule } from '../build/add.js';
import { kampalaToday, shortDate } from '../build/week.js';
import { parsePrices as readPrices } from '../build/import.js';
import { buildHref } from '../build/search.js';
import { lineupSuggestions } from './acts.js';

const TIME = /^([01]?\d|2[0-3]):([0-5]\d)$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

export type FlyerRepeat = 'once' | 'weekly' | 'fortnightly' | 'monthly';
export interface FlyerInput {
	mediaId: string;
	venueId: string | null;
	newVenue: { name: string; zoneName: string | null } | null;
	repeat: FlyerRepeat;
	date: string; //                    one date, or a standing night's first (its weekday sets the night)
	monthlyOrdinal: string | null;
	category: Category;
	register: Register;
	startTime: string | null;
	price: string | null; //            as the flyer words it
	lineup: string[];
	eventName: string | null; //        blank: "[act] at [venue]"
	source: string;
	whereSeen: string | null;
	attachTo: string | null; //         "residency:<id>" / "occurrence:<id>": already in — the flyer is its evidence
	separate: boolean; //               it's different: save anyway
}

export interface Duplicate {
	key: string; //   "residency:<id>" / "occurrence:<id>"
	line: string; //  "Kyadondo already has Live Band Sunday at Kyadi, Sun, billed …"
}
export type FlyerResult = { duplicates: Duplicate[] } | { message: string; href: string };

/** The flyer and the message it came in, if it's a stored file. */
async function flyerOf(db: Tx, mediaId: string) {
	const m = await db.inboxMedia.findUnique({
		where: { id: mediaId },
		select: { id: true, status: true, message: { select: { id: true, contactPhone: true, sentAt: true } } }
	});
	if (!m || m.status !== 'STORED') throw new Invalid('That flyer isn’t stored — nothing to make a lead from.');
	return m;
}

/** Where a night opens: a standing night's page, or a dated row highlighted on /build. */
const nightHref = (n: { residencyId: string | null; occurrenceId: string | null; date: string }) =>
	n.residencyId ? `/residencies/${n.residencyId}` : buildHref({ week: mondayOf(n.date), key: n.occurrenceId });

/** One flyer's settlement, recorded with its message and media as the evidence. */
async function record(
	tx: Tx,
	o: { action: FlyerAction; phone: string; sentAt: Date; residencyId: string | null; occurrenceId: string | null; date: string; value: FlyerValue }
) {
	await tx.inboxSettlement.create({
		data: {
			week: asDate(mondayOf(kampalaToday(o.sentAt))), // the week the flyer came in
			senderPhone: o.phone,
			senderKind: 'flyer',
			residencyId: o.residencyId,
			occurrenceId: o.occurrenceId,
			date: asDate(o.date),
			action: o.action,
			value: o.value as never,
			messageIds: [o.value.messageId],
			appliedBy: CALLER_NAME
		}
	});
}

/**
 * Make the lead, or attach the flyer to the night already on file. A match on
 * file and neither answer given → the matches come back to choose from, and
 * nothing is written.
 */
export async function leadFromFlyer(input: FlyerInput): Promise<FlyerResult> {
	const db = prisma;
	const media = await flyerOf(db, input.mediaId);
	await notHandled(db, media);

	if (!DATE.test(input.date)) throw new Invalid(input.repeat === 'once' ? 'Which date?' : 'Its first night — a date.');
	if (input.startTime && !TIME.test(input.startTime)) throw new Invalid('A time like 21:00.');
	if (!FLYER_SOURCES.includes(input.source as never)) throw new Invalid('Where it came from — pick a source.');
	let rule: StandingRule | null = null;
	if (input.repeat !== 'once') {
		const r = standingRule(input.repeat, {
			day: isoDay(input.date),
			anchorDate: input.repeat === 'fortnightly' ? input.date : null,
			monthlyOrdinal: input.monthlyOrdinal
		});
		if ('error' in r) throw new Invalid(r.error);
		rule = r;
	}
	if (!input.venueId && !input.newVenue?.name.trim()) throw new Invalid('Which venue — pick one, or add a new one.');
	const venue = input.venueId ? await db.venue.findUnique({ where: { id: input.venueId }, select: { id: true, name: true } }) : null;
	if (input.venueId && !venue) throw new Invalid('That venue isn’t in the register.');

	const lineup = input.lineup.map((n) => n.trim()).filter(Boolean);
	const named = (venueName: string) => input.eventName?.trim() || defaultNightName({ lineup, venueName, category: input.category });
	const start = rule ? firstRun(rule, input.date) : input.date;
	const want: Wanted = { ...(rule ? { rule } : { date: input.date }), name: named(venue?.name ?? input.newVenue!.name.trim()) };
	const dupes: VenueNight[] = venue ? flyerDuplicates(await venueNights(mondayOf(start), db, venue.id), venue.id, want) : [];
	const base = { flyer: true as const, mediaId: media.id, messageId: media.message.id, source: input.source, whereSeen: input.whereSeen?.trim() || null };

	// "Already in": the flyer is that night's evidence. Nothing written to the register.
	if (input.attachTo) {
		const target = dupes.find((n) => `${n.kind}:${n.id}` === input.attachTo);
		if (!target) throw new Invalid('That night isn’t one the venue has then — reload and try again.');
		const date = target.kind === 'occurrence' ? target.date! : start;
		const ref = { residencyId: target.kind === 'residency' ? target.id : null, occurrenceId: target.kind === 'occurrence' ? target.id : null, date };
		await prisma.$transaction((tx: Tx) => record(tx, { action: 'EVIDENCE', phone: media.message.contactPhone, sentAt: media.message.sentAt, ...ref, value: { ...base, eventName: target.eventName } }));
		return { message: `Flyer attached as evidence for ${target.eventName}.`, href: nightHref(ref) };
	}
	if (dupes.length && !input.separate) return { duplicates: dupes.map((n) => ({ key: `${n.kind}:${n.id}`, line: clashLine(n, venue!.name) })) };

	// A new lead. The price as worded, and parsed where it reads as prices.
	// Parsed only when every part reads as a price; otherwise the words alone are kept.
	const read = input.price?.trim() ? readPrices(input.price) : { prices: [], bad: [] };
	const prices = (read.bad.length ? [] : read.prices).map((p, sortOrder) => ({ id: null, label: p.label, amount: p.amount, timing: p.timing, availableUntil: null, perTable: p.perTable, seats: null, sortOrder }));
	let out!: { message: string; href: string };
	await prisma.$transaction(async (tx: Tx) => {
		let venueId = venue?.id ?? null;
		let venueName = venue?.name ?? input.newVenue!.name.trim();
		if (!venueId) {
			const v = await createVenue(tx, { name: venueName, zoneName: input.newVenue!.zoneName || null });
			[venueId, venueName] = [v.id, v.name];
		}
		const eventName = named(venueName);
		const night: Night = {
			eventName,
			category: input.category,
			recurrence: rule ? rule.recurrence : 'ONE_OFF',
			anchorDate: rule?.anchorDate ?? null,
			monthlyOrdinal: rule?.monthlyOrdinal ?? null,
			dayOfWeek: rule ? rule.dayOfWeek : isoDay(input.date),
			date: rule ? null : input.date,
			startTime: input.startTime,
			endTime: null,
			prices,
			runningSince: null,
			lineup,
			register: input.register,
			perks: [],
			offersAnswered: false
		};
		// A lead, whoever sent it: no confirmation, the flyer's source.
		const [made] = await createNights(tx, venueId, [night], { source: input.source as Source, confirmed: null });
		const note = flyerNote(input.whereSeen, input.source);
		const priceWords = input.price?.trim() ? `Price as advertised: ${input.price.trim()}` : null;
		if (made.kind === 'occurrence') await tx.occurrence.update({ where: { id: made.ref }, data: { callNote: note, priceNote: input.price?.trim() || null } });
		else await tx.residency.update({ where: { id: made.ref }, data: { notes: [note, priceWords].filter(Boolean).join('\n') } });
		await noteClashes(tx, [start]);
		const ref = { residencyId: made.kind === 'residency' ? made.ref : null, occurrenceId: made.kind === 'occurrence' ? made.ref : null, date: start };
		await record(tx, { action: 'ADD', phone: media.message.contactPhone, sentAt: media.message.sentAt, ...ref, value: { ...base, eventName, startTime: input.startTime, lineup } });
		out = { message: `Lead added: ${eventName}, ${rule ? `from ${shortDate(start)}` : shortDate(start)} — on the call list.`, href: nightHref(ref) };
	});
	return out;
}

/** Refuses a flyer already made a lead, attached or skipped (a skip is undone first). */
async function notHandled(db: Tx, media: { id: string; message: { id: string } }) {
	const handled = await db.inboxSettlement.findMany({ where: { messageIds: { has: media.message.id }, action: { in: FLYER_ACTIONS }, senderKind: 'flyer' }, select: { action: true, value: true } });
	const mine = handled.find((h) => isFlyerValue(h.value) && h.value.mediaId === media.id);
	if (mine) throw new Invalid(mine.action === 'SKIP' ? 'This flyer was skipped — undo the skip first.' : 'This flyer has already been handled.');
}
const FLYER_ACTIONS: FlyerAction[] = ['ADD', 'EVIDENCE', 'SKIP'];

/**
 * "Skip — not listing": the flyer looked at and not listed, with an optional
 * reason ("past date"). A settlement with no night, dated the day it came in.
 */
export async function skipFlyer(mediaId: string, reason: string | null): Promise<{ message: string }> {
	const media = await flyerOf(prisma, mediaId);
	await notHandled(prisma, media);
	const why = reason?.trim().slice(0, 200) || null;
	await record(prisma, {
		action: 'SKIP',
		phone: media.message.contactPhone,
		sentAt: media.message.sentAt,
		residencyId: null,
		occurrenceId: null,
		date: kampalaToday(media.message.sentAt),
		value: { flyer: true, mediaId: media.id, messageId: media.message.id, eventName: '', reason: why }
	});
	return { message: `Flyer skipped${why ? `: ${why}` : ''}.` };
}

/** Undo a skip: its settlement goes, and the flyer is to log again. Only a skip — a lead or evidence stays. */
export async function unskipFlyer(mediaId: string): Promise<{ message: string }> {
	const { count } = await prisma.inboxSettlement.deleteMany({ where: { senderKind: 'flyer', action: 'SKIP', value: { path: ['mediaId'], equals: mediaId } } });
	if (!count) throw new Invalid('That flyer isn’t skipped.');
	return { message: 'Skip undone — the flyer is to log again.' };
}

export interface FlyerMark {
	line: string; // "→ lead: …" / "→ evidence for: …" / "→ skipped: …"
	href: string; //  the night; none for a skip
	skipped?: boolean; // shows an undo
}

/** What each handled flyer shows under it, by media id. Unhandled flyers aren't in the map. */
export async function flyerMarks(messageIds: string[], db: Tx = prisma): Promise<Record<string, FlyerMark>> {
	if (!messageIds.length) return {};
	const rows = await db.inboxSettlement.findMany({
		where: { senderKind: 'flyer', action: { in: FLYER_ACTIONS }, messageIds: { hasSome: messageIds } },
		select: { action: true, value: true, residencyId: true, occurrenceId: true, date: true }
	});
	const out: Record<string, FlyerMark> = {};
	for (const r of rows) {
		if (!isFlyerValue(r.value)) continue;
		const date = r.date.toISOString().slice(0, 10);
		if (r.action === 'SKIP') {
			out[r.value.mediaId] = { line: handledLine({ action: 'SKIP', eventName: '', dateLabel: null, reason: r.value.reason }), href: '', skipped: true };
			continue;
		}
		out[r.value.mediaId] = {
			line: handledLine({ action: r.action as FlyerAction, eventName: r.value.eventName, dateLabel: r.occurrenceId || r.action === 'ADD' ? shortDate(date) : null }),
			href: nightHref({ residencyId: r.residencyId, occurrenceId: r.occurrenceId, date })
		};
	}
	return out;
}

/** The collectors' numbers: ours, and anyone gathering flyers for us (InboxContact.collector). */
export async function ownPhones(db: Tx = prisma): Promise<string[]> {
	return (await db.inboxContact.findMany({ where: { collector: true }, select: { phone: true } })).map((c) => c.phone);
}

/** Stored flyers not yet made a lead or attached, per number — the to-do count on /inbox. */
export async function unhandledFlyers(phones: string[], db: Tx = prisma): Promise<Record<string, number>> {
	if (!phones.length) return {};
	const media = await db.inboxMedia.findMany({ where: { status: 'STORED', message: { contactPhone: { in: phones } } }, select: { id: true, messageId: true, message: { select: { contactPhone: true } } } });
	const marks = await flyerMarks(media.map((m) => m.messageId), db);
	const out: Record<string, number> = {};
	for (const m of media) if (!marks[m.id]) out[m.message.contactPhone] = (out[m.message.contactPhone] ?? 0) + 1;
	return out;
}

/** The form, posted from a thread or the week review. */
export function flyerFrom(f: FormData): FlyerInput {
	const s = (k: string) => String(f.get(k) ?? '').trim() || null;
	const repeat = (s('repeat') ?? 'once') as FlyerRepeat;
	if (!['once', 'weekly', 'fortnightly', 'monthly'].includes(repeat)) throw new Invalid('One date, or a standing night?');
	const newName = s('newVenue');
	return {
		mediaId: s('mediaId') ?? '',
		venueId: s('venueId'),
		newVenue: newName ? { name: newName, zoneName: s('newVenueZone') } : null,
		repeat,
		date: s('date') ?? '',
		monthlyOrdinal: s('monthlyOrdinal'),
		category: (s('category') ?? '') as Category,
		register: (s('register') ?? 'SOCIAL') as Register,
		startTime: s('start'),
		price: s('price'),
		lineup: f.getAll('lineup').map((x) => String(x).trim()).filter(Boolean), // LineupInput: one field per name
		eventName: s('name'),
		source: s('source') ?? '',
		whereSeen: s('whereSeen'),
		attachTo: s('attachTo'),
		separate: s('separate') === '1'
	};
}

/**
 * What a page showing flyers needs: each handled flyer's line, our own numbers
 * (a flyer from them defaults to SOCIAL_MEDIA), and what the form offers —
 * venues with their zones, zones for a new venue, names to bill.
 */
export async function flyerContext(messageIds: string[], db: Tx = prisma) {
	const [marks, own, venues, zones, suggestions] = await Promise.all([
		flyerMarks(messageIds, db),
		ownPhones(db),
		db.venue.findMany({ select: { id: true, name: true, zoneName: true }, orderBy: { name: 'asc' } }),
		db.zone.findMany({ where: { active: true }, select: { name: true }, orderBy: { name: 'asc' } }),
		lineupSuggestions()
	]);
	return { marks, own, venues, zones: zones.map((z) => z.name), suggestions };
}
