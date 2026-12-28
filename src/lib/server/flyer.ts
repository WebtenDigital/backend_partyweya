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
import { venueNights, weekNights } from './weekreview.js';
import { addActToNight, addOfferToNight } from './settle.js';
import { savePrices } from './price.js';
import { noteClashes } from './clashes.js';
import { defaultNightName, clashLine, joinDate, type VenueNight, type Wanted } from '../inbox/weekreview.js';
import {
	FLYER_SOURCES,
	attachAddLabel,
	differsNote,
	flyerAdds,
	flyerDuplicates,
	flyerNote,
	handledLine,
	isFlyerValue,
	type FlyerAction,
	type FlyerAdds,
	type FlyerValue,
	type FromFlyer,
	type FlyerOffer
} from '../inbox/flyer.js';
import { offerFrom } from '../build/fact.js';
import { firstRun, isoDay, mondayOf, standingRule, type StandingRule } from '../build/add.js';
import { kampalaToday, shortDate } from '../build/week.js';
import { parsePrices as readPrices } from '../build/import.js';
import { useSuggestion } from './suggest/store.js';
import { lineupSuggestions } from './acts.js';
import { flyerPosterMarks } from './posters.js';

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
	addToNight: boolean; //             with attachTo: also add what the night lacks (acts, start, price, offer), note what differs
	offer: FlyerOffer | null; //        an offer the flyer shows: with the new night, or added to the one on file
	separate: boolean; //               it's different: save anyway
	suggestionId?: string | null; //    the collector-flyer suggestion it was filled from (stage 2)
}

export interface Duplicate {
	key: string; //   "residency:<id>" / "occurrence:<id>"
	line: string; //  "Kyadondo already has Live Band Sunday at Kyadi, Sun, billed …"
	name: string; //  the night's name in that line, shown as a link
	href: string; //  its own page
	addLabel: string | null; // "Attach + add Heaven Sam to the lineup" — null: the flyer adds nothing to it
	differs: string[]; //       what would go to its call note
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

/** Where a night opens: its own page — a one-off's, or the standing night's. */
const nightHref = (n: { residencyId: string | null; occurrenceId: string | null }) =>
	n.occurrenceId ? `/occurrences/${n.occurrenceId}` : `/residencies/${n.residencyId}`;
const pageOf = (n: VenueNight) => nightHref(n.kind === 'occurrence' ? { occurrenceId: n.id, residencyId: null } : { residencyId: n.id, occurrenceId: null });

/** A matched night's price and notes, beside what the duplicate check already has. */
async function onFileOf(db: Tx, n: VenueNight) {
	const sel = { priceGate: true, priceAdvance: true, prices: { select: { amount: true } }, perks: { select: { kind: true, label: true } } } as const;
	const row =
		n.kind === 'occurrence'
			? await db.occurrence.findUniqueOrThrow({ where: { id: n.id }, select: { ...sel, priceNote: true, callNote: true } })
			: await db.residency.findUniqueOrThrow({ where: { id: n.id }, select: { ...sel, notes: true } });
	const priceWords = 'priceNote' in row ? row.priceNote : null;
	return {
		night: {
			billed: [...n.lineup, ...(n.rotation ?? [])],
			startTime: n.startTime,
			priced: row.prices.length > 0 || row.priceGate != null || row.priceAdvance != null || !!priceWords?.trim(),
			amounts: row.prices.map((p) => p.amount),
			priceWords,
			offers: row.perks
		},
		note: 'callNote' in row ? row.callNote : row.notes
	};
}

/** The price as worded, and as price rows where every part reads as a price. */
function readPrice(price: string | null) {
	const read = price?.trim() ? readPrices(price) : { prices: [], bad: [] };
	const ok = !read.bad.length;
	return {
		amounts: ok && read.prices.length ? read.prices.map((p) => p.amount) : null,
		rows: (ok ? read.prices : []).map((p, sortOrder) => ({ id: null, label: p.label, amount: p.amount, timing: p.timing, availableUntil: null, perTable: p.perTable, seats: p.seats, sortOrder }))
	};
}

/** One flyer's settlement, recorded with its message and media as the evidence. */
async function record(
	tx: Tx,
	o: { action: FlyerAction; phone: string; sentAt: Date; residencyId: string | null; occurrenceId: string | null; date: string; value: FlyerValue; suggestionId?: string | null }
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
			appliedBy: CALLER_NAME,
			suggestionId: o.suggestionId ?? null
		}
	});
}

/**
 * The flyer's suggestion (stage 2), if this lead was filled from one: the
 * sender's own, for this flyer, still open. As suggested (venue, date and
 * start) → ACCEPTED; changed, or attached to a night on file → EDITED.
 */
async function flyerSuggestion(tx: Tx, input: FlyerInput, media: { id: string; message: { contactPhone: string } }, attached: boolean) {
	if (!input.suggestionId) return null;
	const s = await tx.inboxSuggestion.findUnique({ where: { id: input.suggestionId }, select: { id: true, week: true, contactPhone: true, status: true, payload: true } });
	const p = (s?.payload ?? {}) as { mediaId?: string; startTime?: string; night?: { venueId: string | null; venueName: string; date: string } };
	if (!s || s.contactPhone !== media.message.contactPhone || p.mediaId !== media.id || !['OPEN', 'STALE'].includes(s.status)) return null;
	const n = p.night;
	const same =
		!attached &&
		!!n &&
		(n.venueId ? input.venueId === n.venueId : !input.venueId && input.newVenue?.name.trim().toLowerCase() === n.venueName.trim().toLowerCase()) &&
		input.date === n.date &&
		(input.startTime ?? null) === (p.startTime ?? null);
	return useSuggestion(tx, s.id, { week: s.week.toISOString().slice(0, 10), phone: s.contactPhone, status: same ? 'ACCEPTED' : 'EDITED' });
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

	const price = readPrice(input.price);
	const fromFlyer: FromFlyer = { lineup, startTime: input.startTime, price: input.price?.trim() || null, amounts: price.amounts, offer: input.offer };

	// "Already in": the flyer is that night's evidence — and, with "Attach + add", what it lacked.
	if (input.attachTo) {
		const target = dupes.find((n) => `${n.kind}:${n.id}` === input.attachTo);
		if (!target) throw new Invalid('That night isn’t one the venue has then — reload and try again.');
		// A standing night: the flyer's date, or (a standing flyer, or matched by name on another day) its first run.
		const date = target.kind === 'occurrence' ? target.date! : joinDate(target, want, mondayOf(start), firstRun);
		const ref = { residencyId: target.kind === 'residency' ? target.id : null, occurrenceId: target.kind === 'occurrence' ? target.id : null, date };
		const file = input.addToNight ? await onFileOf(db, target) : null;
		const adds = file ? flyerAdds(file.night, fromFlyer) : null;
		const noted = adds ? differsNote(adds.differs, input.source) : null;
		// A date's row for the acts is made in the state the date reads now, as the week review's join does.
		const dateConfirmed =
			(adds?.acts.length || adds?.offer) && target.kind === 'residency' && input.repeat === 'once'
				? (await weekNights(mondayOf(date))).some((n) => n.residencyId === target.id && n.date === date && n.state === 'confirmed')
				: false;
		await prisma.$transaction(async (tx: Tx) => {
			if (adds && file) await addToNight(tx, target, adds, { date, everyWeek: input.repeat !== 'once', dateConfirmed, price: price.rows, noted, note: file.note, source: input.source as Source });
			if (adds?.acts.length) await noteClashes(tx, [date]);
			const added = adds && (adds.acts.length || adds.startTime || adds.price || adds.offer) ? { acts: adds.acts, startTime: adds.startTime, price: adds.price, offer: adds.offer ?? null } : undefined;
			await record(tx, {
				action: 'EVIDENCE',
				phone: media.message.contactPhone,
				sentAt: media.message.sentAt,
				...ref,
				value: { ...base, eventName: target.eventName, ...(added && { added }), ...(noted && { noted }) },
				suggestionId: await flyerSuggestion(tx, input, media, true)
			});
		});
		return { message: `Flyer attached as evidence for ${target.eventName}${adds ? addedWords(adds) : ''}.`, href: nightHref(ref) };
	}
	if (dupes.length && !input.separate) {
		const duplicates: Duplicate[] = [];
		for (const n of dupes) {
			const adds = flyerAdds((await onFileOf(db, n)).night, fromFlyer);
			duplicates.push({ key: `${n.kind}:${n.id}`, line: clashLine(n, venue!.name), name: n.eventName, href: pageOf(n), addLabel: attachAddLabel(adds), differs: adds.differs });
		}
		return { duplicates };
	}

	// A new lead. The price as worded, and parsed where it reads as prices.
	// Parsed only when every part reads as a price; otherwise the words alone are kept.
	const prices = price.rows;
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
			// The flyer's offer, with the night. Not heard from the venue: no confirmation of its own.
			perks: input.offer ? [{ id: null, kind: input.offer.kind as never, label: input.offer.label, condition: input.offer.condition, activeUntil: input.offer.until ? asDate(input.offer.until) : null, sortOrder: 0, scope: null, confirmed: false }] : [],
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
		await record(tx, {
			action: 'ADD',
			phone: media.message.contactPhone,
			sentAt: media.message.sentAt,
			...ref,
			value: { ...base, eventName, startTime: input.startTime, lineup },
			suggestionId: await flyerSuggestion(tx, input, media, false)
		});
		out = { message: `Lead added: ${eventName}, ${rule ? `from ${shortDate(start)}` : shortDate(start)} — on the call list.`, href: nightHref(ref) };
	});
	return out;
}

/** "— added Heaven Sam to the lineup, start 21:00; what differs is in its call note" */
function addedWords(a: FlyerAdds) {
	const parts = [a.acts.length ? `${a.acts.join(', ')} to the lineup` : '', a.startTime ? `start ${a.startTime}` : '', a.price ? 'the price' : '', a.offer ? `the ${a.offer.kind === 'THEME' ? 'theme' : 'offer'} “${a.offer.label}”` : ''].filter(Boolean);
	return `${parts.length ? ` — added ${parts.join(', ')}` : ''}${a.differs.length ? `${parts.length ? ';' : ' —'} what differs is in its call note` : ''}`;
}

/**
 * "Attach + add": only what the night lacks goes on it. Acts the way the week
 * review's join adds them (settle.addActToNight): a one-off's lineup; a
 * standing night's every week from a standing flyer, else that date's row.
 * A start time or a price only where it has none. What the flyer says
 * otherwise goes to its call note (a standing night's notes), never over it.
 * The night's source, status and confirmation stay as they are.
 */
async function addToNight(
	tx: Tx,
	n: VenueNight,
	a: FlyerAdds,
	o: { date: string; everyWeek: boolean; dateConfirmed: boolean; price: Parameters<typeof savePrices>[2]; noted: string | null; note: string | null; source: Source }
) {
	const who = { reported: o.source, now: new Date(), by: CALLER_NAME };
	const night = n.kind === 'occurrence' ? { occurrenceId: n.id } : { residencyId: n.id, date: o.date, dateConfirmed: o.dateConfirmed, everyWeek: o.everyWeek };
	for (const act of a.acts) await addActToNight(tx, night, act, who);
	// The offer the night lacked: the flyer's, not the venue's word — no confirmation of its own.
	if (a.offer) await addOfferToNight(tx, night, a.offer, { ...who, heard: false });
	const parent = n.kind === 'occurrence' ? { occurrenceId: n.id } : { residencyId: n.id };
	if (a.price && o.price?.length) await savePrices(tx, parent, o.price); //  it had no price rows: nothing replaced
	const note = [o.note?.trim() || null, a.price && n.kind === 'residency' ? `Price as advertised: ${a.price}` : null, o.noted].filter(Boolean).join('\n') || null;
	if (n.kind === 'occurrence')
		await tx.occurrence.update({ where: { id: n.id }, data: { ...(a.startTime && { startTime: a.startTime }), ...(a.price && { priceNote: a.price }), ...(o.noted && { callNote: note }) } });
	else if (a.startTime || a.price || o.noted)
		await tx.residency.update({ where: { id: n.id }, data: { ...(a.startTime && { startTime: a.startTime }), ...((a.price || o.noted) && { notes: note }) } });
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
	/** An EVIDENCE flyer: "Use as poster" — whether standing can be chosen, and what it's poster of already. */
	poster?: { standing: boolean; done: string | null };
}

/** What each handled flyer shows under it, by media id. Unhandled flyers aren't in the map. */
export async function flyerMarks(messageIds: string[], db: Tx = prisma): Promise<Record<string, FlyerMark>> {
	if (!messageIds.length) return {};
	const rows = await db.inboxSettlement.findMany({
		where: { senderKind: 'flyer', action: { in: FLYER_ACTIONS }, messageIds: { hasSome: messageIds } },
		select: { action: true, value: true, residencyId: true, occurrenceId: true, date: true }
	});
	const out: Record<string, FlyerMark> = {};
	const evidence = new Map<string, { residencyId: string | null; occurrenceId: string | null }>();
	for (const r of rows) {
		if (!isFlyerValue(r.value)) continue;
		const date = r.date.toISOString().slice(0, 10);
		if (r.action === 'SKIP') {
			out[r.value.mediaId] = { line: handledLine({ action: 'SKIP', eventName: '', dateLabel: null, reason: r.value.reason }), href: '', skipped: true };
			continue;
		}
		out[r.value.mediaId] = {
			line: handledLine({ action: r.action as FlyerAction, eventName: r.value.eventName, dateLabel: r.occurrenceId || r.action === 'ADD' ? shortDate(date) : null }),
			href: nightHref({ residencyId: r.residencyId, occurrenceId: r.occurrenceId })
		};
		if (r.action === 'EVIDENCE') evidence.set(r.value.mediaId, { residencyId: r.residencyId, occurrenceId: r.occurrenceId });
	}
	// "Use as poster" on EVIDENCE flyers. Standing can be chosen for a standing night or one of its
	// dates (an override row) — never for a one-date night.
	if (evidence.size) {
		const occ = [...evidence.values()].flatMap((e) => (e.occurrenceId ? [e.occurrenceId] : []));
		const ofStanding = new Set(occ.length ? (await db.occurrence.findMany({ where: { id: { in: occ }, residencyId: { not: null } }, select: { id: true } })).map((o) => o.id) : []);
		const done = await flyerPosterMarks(messageIds, db);
		for (const [id, e] of evidence) {
			if (out[id]) out[id].poster = { standing: !!e.residencyId || (!!e.occurrenceId && ofStanding.has(e.occurrenceId)), done: done[id]?.line ?? null };
		}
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

/** The form's offer, if one is filled in: type, what it is, condition, last day. */
function flyerOffer(s: (k: string) => string | null): FlyerOffer | null {
	if (!s('o_label') && !s('o_condition')) return null;
	const o = offerFrom({ kind: s('o_kind'), label: s('o_label'), condition: s('o_condition'), until: s('o_until'), scope: null });
	if ('error' in o) throw new Invalid(o.error);
	return { kind: o.kind, label: o.label, condition: o.condition, until: o.until };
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
		addToNight: s('addToNight') === '1',
		offer: flyerOffer(s),
		separate: s('separate') === '1',
		suggestionId: s('suggestionId')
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
