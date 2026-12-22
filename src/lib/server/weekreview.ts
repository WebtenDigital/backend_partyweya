// The week review, database side: who replied this week and the nights they
// speak for (loadReview), and settling them — every write through settle.ts,
// every action recorded in InboxSettlement with the messages it came from.
// The rules (who may settle what, the markers, why a night is still a lead)
// are lib/inbox/weekreview.ts.

import { MEDIA_ROW } from '#lib/inbox/media.js';
import { CALLER_NAME } from '$app/env/private';
import { prisma } from './prisma.js';
import type { Tx } from './db.js';
import { loadWeek } from './register.js';
import { loadRegister } from './inbox.js';
import { createVenue } from './venues.js';
import { venueNote } from './import.js';
import { createNights, type Night } from './nights.js';
import { Invalid } from './forms.js';
import * as settle from './settle.js';
import { matchSender } from '../inbox/match.js';
import { threadOf } from '../inbox/thread.js';
import { parsePrices as readPrices } from '../build/import.js';
import { addDays, shortDate } from '../build/week.js';
import { lineupOn, ruleActs, turnOn } from '../build/actsOn.js';
import { RULE_ACTS } from './settle.js';
import { clashesOn, noteClashes } from './clashes.js';
import { clashNote } from '../build/actsOn.js';
import { firstRun, isoDay, mondayOf, standingRule, type StandingRule } from '../build/add.js';
import { toE164 } from '../phones.js';
import { offerFrom } from '../build/fact.js';
import { useSuggestion, suggestionOf } from './suggest/store.js';
import { appliedAs } from '../inbox/suggest.js';
import {
	addedLine,
	bills,
	clashLine,
	clashes,
	joinDate,
	confirmsAdded,
	joinTarget,
	inRotation,
	type JoinScope,
	type VenueNight,
	type Wanted,
	blockSettled,
	differs,
	addedNight,
	defaultNightName,
	marker,
	nightKey,
	refOf,
	writeAction,
	offTurn,
	offTurnNote,
	type ParsedPrice,
	type Writes,
	planApply,
	refusal,
	rowsFor,
	sourceOf,
	strongestWhy,
	weekWindow,
	whyUnconfirmed,
	type Choice,
	type MarkerContext,
	type NightRow,
	type Sender,
	type Settlement,
	type Why
} from '../inbox/weekreview.js';
import type { Category, Register, SettleAction } from '../../generated/prisma/enums';

const day = (d: Date) => d.toISOString().slice(0, 10);
const asDate = (d: string) => new Date(`${d}T00:00:00Z`);

/** The week's nights as the review shows them: the Build screen's rows, plus the ones taken off that week. */
export async function weekNights(week: string, db: Tx = prisma): Promise<NightRow[]> {
	const days = [0, 1, 2, 3, 4, 5, 6].map((i) => addDays(week, i));
	const [{ rows }, rotating, { clashes }] = await Promise.all([
		loadWeek(week, db),
		db.residency.findMany({ where: { NOT: { rotation: { isEmpty: true } } }, select: { id: true, ...RULE_ACTS } }),
		clashesOn(days, db)
	]);
	// One act at two venues the same date: each night says where else it's on.
	const clashLines = (key: string) => clashes.filter((c) => c.key === key).map((c) => clashNote(c).replace(/^Week review: /, ''));
	// Nights whose acts take turns: the order, and whose turn each date is by it.
	const rules = new Map(rotating.map((r) => [r.id, ruleActs(r)]));
	const turns = (residencyId: string | null, date: string) => {
		const rule = residencyId ? rules.get(residencyId) : undefined;
		return rule ? { rotation: rule.rotation ?? [], turn: turnOn(rule, date) } : { rotation: [], turn: null };
	};
	const nights: NightRow[] = rows.map((r) => {
		const occurrenceId = r.kind === 'STANDING' ? null : r.key;
		const residencyId = r.residencyId ?? null;
		return {
			key: nightKey({ residencyId, occurrenceId, date: r.date }),
			residencyId,
			occurrenceId,
			date: r.date,
			venueId: r.venue.id,
			venueName: r.venue.name,
			eventName: r.eventName,
			startTime: r.startTime,
			lineup: r.lineup,
			billing: r.billing,
			// Confirmed — even if it still needs a time or a register to publish — or not.
			state: r.state === 'publishable' || r.state === 'needs-time' ? 'confirmed' : 'lead',
			missing: r.missing,
			...turns(residencyId, r.date),
			clashes: clashLines(nightKey({ residencyId, occurrenceId, date: r.date })),
			area: r.venue.zone,
			category: r.category,
			price: r.price.asked ? [r.price.entry, ...r.price.tables].filter(Boolean).join(' · ') || null : null,
			offers: r.perks.map((k) => `${k.kind}: ${k.label}${k.condition ? `, ${k.condition}` : ''}${k.activeUntil ? ` (until ${k.activeUntil})` : ''}`)
		};
	});
	// buildWeek drops a cancelled date; here it stays, as "off", so the off is visible.
	const off = await db.occurrence.findMany({
		where: { status: 'CANCELLED', date: { gte: asDate(week), lte: asDate(addDays(week, 6)) } },
		select: { id: true, date: true, residencyId: true, eventName: true, startTime: true, lineup: true, venue: { select: { id: true, name: true } }, residency: { select: { startTime: true, ...RULE_ACTS } } }
	});
	for (const o of off) {
		const date = day(o.date);
		const lineup = lineupOn(o.residency && ruleActs(o.residency), o.lineup, date);
		nights.push({
			key: nightKey({ residencyId: o.residencyId, occurrenceId: o.id, date }),
			residencyId: o.residencyId,
			occurrenceId: o.id,
			date,
			venueId: o.venue.id,
			venueName: o.venue.name,
			eventName: o.eventName,
			startTime: o.startTime ?? o.residency?.startTime ?? null,
			lineup,
			billing: lineup.join(', ') || null,
			state: 'off',
			missing: [],
			...turns(o.residencyId, date)
		});
	}
	return nights;
}

/** This week's settlements, keyed as the nights are. A flyer handled ("Lead from this flyer") isn't a sender's word: left out. */
async function weekSettlements(week: string, db: Tx): Promise<Settlement[]> {
	// A flyer's evidence and an added offer aren't a sender's account of a night: neither settles nor applies a block.
	const rows = await db.inboxSettlement.findMany({ where: { week: asDate(week), senderKind: { not: 'flyer' }, action: { notIn: ['EVIDENCE', 'OFFER'] } }, orderBy: { appliedAt: 'asc' } });
	return rows.map((s) => ({
		senderPhone: s.senderPhone,
		senderKind: s.senderKind as Sender['kind'],
		key: nightKey({ residencyId: s.residencyId, occurrenceId: s.occurrenceId, date: day(s.date) }),
		action: s.action as Settlement['action'], // EVIDENCE is a flyer's, excluded above
		value: s.value as Settlement['value']
	}));
}

/** Every number we have for each act, every name it's billed under, and each venue's numbers. */
async function numbers(db: Tx) {
	const [acts, contacts, venues] = await Promise.all([
		db.act.findMany({ select: { id: true, name: true, aliases: true, phone: true } }),
		db.inboxContact.findMany({ where: { OR: [{ actId: { not: null } }, { venueId: { not: null } }] }, select: { phone: true, actId: true, venueId: true } }),
		db.venue.findMany({ select: { id: true, phones: true, verifiedPhone: true } })
	]);
	const actPhones = new Map<string, string[]>();
	const actNames = new Map<string, string[]>();
	const actByName = new Map<string, string>();
	const push = (m: Map<string, string[]>, k: string, v: string | null) => v && m.set(k, [...new Set([...(m.get(k) ?? []), v])]);
	for (const a of acts) {
		actNames.set(a.id, [a.name, ...a.aliases]);
		for (const n of [a.name, ...a.aliases]) actByName.set(n.trim().toLowerCase(), a.id);
		push(actPhones, a.id, toE164(a.phone));
	}
	const venuePhones = new Map<string, string[]>();
	for (const v of venues) for (const p of [v.verifiedPhone, ...v.phones]) push(venuePhones, v.id, toE164(p));
	for (const c of contacts) {
		if (c.actId) push(actPhones, c.actId, c.phone);
		if (c.venueId) push(venuePhones, c.venueId, c.phone);
	}
	return { actPhones, actNames, actByName, venuePhones };
}

export interface Block {
	sender: Sender;
	rows: (NightRow & { marker: ReturnType<typeof marker>; why: Why | null })[];
	messages: (Omit<ReturnType<typeof threadOf>[number], 'row'> & { row: ReturnType<typeof threadOf>[number]['row'] & { sentAt: string } })[];
	messageIds: string[]; //  the IN messages this week: a settlement's evidence
	lastAt: string;
	settled: boolean;
}

/**
 * The week's review: one block per sender who wrote to us this week and is an
 * act or a venue (organisers later), unsettled first, then by their latest
 * message. Unknown senders are counted, not shown. `phone` narrows it to one
 * sender (the thread page).
 */
export async function loadReview(week: string, opts: { phone?: string } = {}, db: Tx = prisma) {
	const { from, to } = weekWindow(week);
	const [messages, index, nights, settlements, book] = await Promise.all([
		db.inboxMessage.findMany({
			where: { sentAt: { gte: from, lt: to }, ...(opts.phone && { contactPhone: opts.phone }) },
			select: { id: true, contactPhone: true, kind: true, direction: true, text: true, caption: true, sentAt: true, editsMessageId: true, revokesMessageId: true, reviewedAt: true, reviewNote: true, media: { select: MEDIA_ROW } }
		}),
		loadRegister(db),
		weekNights(week, db),
		weekSettlements(week, db),
		numbers(db)
	]);
	const byPhone = new Map<string, typeof messages>();
	for (const m of messages) byPhone.set(m.contactPhone, [...(byPhone.get(m.contactPhone) ?? []), m]);
	const replied = new Set(messages.filter((m) => m.direction === 'IN').map((m) => m.contactPhone));
	const messaged = new Set(messages.filter((m) => m.direction === 'OUT_ECHO').map((m) => m.contactPhone));

	const senders: Sender[] = [];
	let unknown = 0;
	for (const phone of replied) {
		const m = matchSender(phone, index);
		if (m.status === 'ignored' || m.status === 'collector') continue; // a collector's flyers aren't a week to settle
		if (m.status !== 'matched' || m.candidate.type === 'organiser') {
			if (m.status !== 'matched') unknown++;
			continue;
		}
		// A booking line speaks for its venue — but, unnamed, it can only add leads (refusal()).
		const kind = m.candidate.type === 'act' ? 'act' : 'venue';
		senders.push({
			phone,
			kind,
			id: m.candidate.id,
			name: m.candidate.name,
			names: kind === 'act' ? (book.actNames.get(m.candidate.id) ?? [m.candidate.name]) : [],
			person: m.person,
			personRole: m.personRole,
			via: m.candidate.type === 'booking' ? 'register' : m.via
		});
	}

	const venueReplied = new Map<string, string[]>();
	for (const s of senders) if (s.kind === 'venue') venueReplied.set(s.id, [...(venueReplied.get(s.id) ?? []), s.phone]);
	const ctx: MarkerContext = { settlements, actPhones: book.actPhones, actByName: book.actByName, actNames: book.actNames, venueReplied };

	const blocks: Block[] = senders.map((sender) => {
		const own = byPhone.get(sender.phone) ?? [];
		const rows = rowsFor(sender, nights).map((r) => ({
			...r,
			marker: marker(sender, r, ctx),
			why: whyUnconfirmed(r, [sender.phone], replied, messaged, settlements)
		}));
		const lastAt = own.reduce((t, m) => (+m.sentAt > +t ? m.sentAt : t), new Date(0)).toISOString();
		return {
			sender,
			rows,
			messages: threadOf(own).map((m) => ({ ...m, row: { ...m.row, sentAt: new Date(m.row.sentAt).toISOString() } })),
			messageIds: own.filter((m) => m.direction === 'IN').map((m) => m.id),
			lastAt,
			settled: blockSettled(rows, sender.phone, settlements)
		};
	});
	blocks.sort((a, b) => Number(a.settled) - Number(b.settled) || b.lastAt.localeCompare(a.lastAt));
	return { week, blocks, unknown };
}

const TIME = /^([01]?\d|2[0-3]):([0-5]\d)$/;

/**
 * Settle one sender's ticked rows, in one transaction. Each action is checked
 * against the claim rules first (refusal) — on the server, whatever the page
 * sent — and written through settle.ts; each is recorded with the week's
 * messages as its evidence. A disagreement with the other side's word this
 * week goes onto the night's callNote, which puts it on Wednesday's call list.
 * Once every row is settled or left, the sender's messages are marked reviewed.
 */
export async function applyBlock(week: string, phone: string, choices: Choice[], now = new Date()) {
	const review = await loadReview(week, { phone });
	const block = review.blocks.find((b) => b.sender.phone === phone);
	if (!block) throw new Invalid('That sender has nothing to settle this week.');
	const plan = planApply(choices);
	if (!plan.length) return 0;
	const { sender } = block;
	for (const p of plan) {
		const row = block.rows.find((r) => r.key === p.key);
		if (!row) throw new Invalid('A night changed since the page loaded — reload and try again.');
		const no = refusal(sender, row, p.action);
		if (no) throw new Invalid(no);
		if (p.action === 'TIME' && !TIME.test(p.value)) throw new Invalid(`${row.eventName}: a time like 21:00.`);
		if (p.action === 'LINEUP' && !p.value) throw new Invalid(`${row.eventName}: who’s on — or choose Off.`);
		if ((p.action === 'SWAP' || p.action === 'REANCHOR') && !row.rotation.some((a) => a.trim().toLowerCase() === p.value.trim().toLowerCase()))
			throw new Invalid(`${row.eventName}: which of its acts — ${row.rotation.join(' or ')}?`);
	}
	const others = (await weekSettlements(week, prisma)).filter((s) => s.senderKind !== sender.kind);
	const who = { reported: sourceOf(sender) as 'ACT' | 'OWNER' | 'MANAGER', now, by: CALLER_NAME };
	// settle.ts, with who's word it is bound in.
	const writes: Writes<Tx> = {
		confirmNight: (tx, ref) => settle.confirmNight(tx, ref, who),
		setTime: (tx, ref, t, scope) => settle.setTime(tx, ref, t, scope, who),
		setDatePrices: (tx, ref, prices) =>
			settle.setDatePrices(tx, ref, prices.map((x, sortOrder) => ({ id: null, label: x.label, amount: x.amount, timing: x.timing, availableUntil: null, perTable: x.perTable, seats: x.seats, sortOrder })), who),
		setDateLineup: (tx, ref, lineup) => settle.setDateLineup(tx, ref, lineup, who),
		cancelDate: (tx, ref) => settle.cancelDate(tx, ref, who),
		removeFromStandingLineup: (tx, id, names) => settle.removeFromStandingLineup(tx, id, names),
		swapTurn: (tx, ref, act) => settle.swapTurn(tx, ref, act, who),
		reanchor: (tx, ref, act) => settle.reanchor(tx, ref, act)
	};

	await prisma.$transaction(
		async (tx) => {
			for (const p of plan) {
				const row = block.rows.find((r) => r.key === p.key)!;
				const ref = refOf(row);
				let prices: ParsedPrice[] | undefined;
				if (p.action === 'PRICE') {
					const read = readPrices(p.value);
					if (read.bad.length || !read.prices.length) throw new Invalid(`${row.eventName}: a price like “Entry 20K” or “Free”.`);
					prices = read.prices;
				}
				// The write itself: which settle.ts function each action calls (lib/inbox/weekreview.ts).
				const value = await writeAction(tx, writes, row, { ...p, prices }, sender);
				// Filled from a suggestion (stage 2): applied as suggested, or changed first. Same write either way.
				const suggested = await suggestionOf(tx, p.suggestionId);
				const suggestionId =
					suggested && nightKey({ residencyId: suggested.residencyId, occurrenceId: suggested.occurrenceId, date: suggested.date ? day(suggested.date) : '' }) === row.key
						? await useSuggestion(tx, suggested.id, { week, phone: sender.phone, status: appliedAs(suggested, p) })
						: null;
				await tx.inboxSettlement.create({
					data: {
						week: asDate(week),
						senderPhone: sender.phone,
						senderKind: sender.kind,
						occurrenceId: row.residencyId ? null : row.occurrenceId,
						residencyId: row.residencyId,
						date: asDate(row.date),
						action: p.action as SettleAction,
						value: (value ?? (p.action === 'PRICE' ? { price: p.value } : undefined)) as never,
						messageIds: block.messageIds,
						appliedBy: CALLER_NAME,
						suggestionId
					}
				});
				// Named for an act whose turn it isn't (by the order): a disagreement, for Wednesday's call.
				const named = offTurn(row, value?.lineup);
				if (named && row.turn) await settle.appendCallNote(tx, ref, offTurnNote(sender.kind, named, row.turn), who);
				// The other side said otherwise this week: the venue's word stands, and Wednesday calls.
				const theirs = others.find((s) => s.key === row.key && s.value && ['CONFIRM', 'TIME', 'LINEUP'].includes(s.action));
				if (value && theirs) {
					const [actSide, venueSide] = sender.kind === 'act' ? [value, theirs.value] : [theirs.value, value];
					const d = differs(actSide, venueSide, sender.kind === 'act' ? sender.names : (actSide?.lineup ?? []));
					if (d) await settle.appendCallNote(tx, ref, `Week review: ${d}`, who);
				}
			}
			// One act at two venues the same date, after these writes: noted on each night, for Wednesday.
			await noteClashes(tx, [0, 1, 2, 3, 4, 5, 6].map((i) => addDays(week, i)));
		},
		{ timeout: 30_000, maxWait: 10_000 }
	);

	// Every night settled or deliberately left: this sender's week is reviewed.
	const after = await loadReview(week, { phone });
	if (after.blocks[0]?.settled) {
		const { from, to } = weekWindow(week);
		await prisma.inboxMessage.updateMany({ where: { contactPhone: phone, direction: 'IN', sentAt: { gte: from, lt: to }, reviewedAt: null }, data: { reviewedAt: now } });
	}
	return plan.length;
}

/**
 * An act of a night whose acts take turns says it plays a date the order gives
 * another act: "swap this week only" (that date's row) or "the order has moved"
 * (re-anchored). Either way it's a disagreement with the order, so it goes on
 * the date's callNote for Wednesday's call. Without the choice nothing is saved.
 */
async function claimTurn(week: string, sender: Sender, target: VenueNight, date: string, act: string, move: 'swap' | 'reanchor' | null, evidence: string[], venueName: string, thisWeek: boolean) {
	const turn = turnOn({ ...target, lineup: target.lineup }, date);
	if (!turn) throw new Invalid(`${target.eventName} doesn’t run ${shortDate(date)}.`);
	if (turn.trim().toLowerCase() === act.trim().toLowerCase()) throw new Invalid(`By the order it’s already ${act}’s turn on ${target.eventName}, ${shortDate(date)}.`);
	if (!move) throw new Invalid(`By the order it’s ${turn}’s turn on ${shortDate(date)}, not ${act} — swap this week only, or has the order moved?`);
	const who = { reported: 'ACT' as const, now: new Date(), by: CALLER_NAME };
	const ref = { residencyId: target.id, date };
	await prisma.$transaction(async (tx) => {
		if (move === 'swap') await settle.swapTurn(tx, ref, act, who);
		else await settle.reanchor(tx, ref, act);
		await settle.appendCallNote(tx, ref, offTurnNote('act', act, turn), who);
		await noteClashes(tx, [date]);
		await tx.inboxSettlement.create({
			data: {
				week: asDate(week),
				senderPhone: sender.phone,
				senderKind: sender.kind,
				occurrenceId: null,
				residencyId: target.id,
				date: asDate(date),
				action: move === 'swap' ? 'SWAP' : 'REANCHOR',
				value: { startTime: target.startTime, lineup: [act, ...target.lineup.filter((n) => n.trim().toLowerCase() !== act.trim().toLowerCase())] } as never,
				messageIds: evidence,
				appliedBy: CALLER_NAME
			}
		});
	});
	const when = `${target.eventName} at ${venueName}, ${shortDate(date)}`;
	return {
		message:
			move === 'swap'
				? `${act} plays ${when}${thisWeek ? ' (this week)' : ''} — this week only; the order stays. Noted for Wednesday’s call.`
				: `The order has moved: ${act} plays ${when}, and the turns follow from there. Noted for Wednesday’s call.`
	};
}

/** Every venue's nights the Add form's duplicate guard checks: active standing nights, and one-offs from the review week on. */
export async function venueNights(week: string, db: Tx = prisma, venueId?: string): Promise<VenueNight[]> {
	const [residencies, oneOffs] = await Promise.all([
		db.residency.findMany({
			where: { active: true, ...(venueId && { venueId }) },
			select: { id: true, venueId: true, eventName: true, dayOfWeek: true, startTime: true, lineup: true, rotatingAct: true, recurrence: true, anchorDate: true, monthlyOrdinal: true, rotation: true, rotationAnchor: true }
		}),
		db.occurrence.findMany({
			where: { residencyId: null, status: { not: 'CANCELLED' }, date: { gte: asDate(week) }, ...(venueId && { venueId }) },
			select: { id: true, venueId: true, eventName: true, date: true, startTime: true, lineup: true }
		})
	]);
	return [
		...residencies.map((r) => ({ kind: 'residency' as const, ...r, date: null, anchorDate: r.anchorDate ? day(r.anchorDate) : null, rotationAnchor: r.rotationAnchor ? day(r.rotationAnchor) : null })),
		...oneOffs.map((o) => ({
			kind: 'occurrence' as const,
			id: o.id,
			venueId: o.venueId,
			eventName: o.eventName,
			dayOfWeek: isoDay(day(o.date)),
			date: day(o.date),
			startTime: o.startTime,
			lineup: o.lineup,
			rotatingAct: false,
			recurrence: 'ONE_OFF',
			anchorDate: null,
			monthlyOrdinal: null
		}))
	];
}

export type Repeat = 'once' | 'weekly' | 'fortnightly' | 'monthly';
export interface AddInput {
	venueId: string | null;
	newVenue: string | null;
	repeat: Repeat;
	day: number | null; //            weekly, monthly
	date: string | null; //           this date only
	anchorDate: string | null; //     fortnightly: its start date
	monthlyOrdinal: string | null; // monthly
	startTime: string | null;
	eventName: string | null;
	category: Category;
	register: Register;
	join: string | null; //           "residency:<id>" / "occurrence:<id>": add the act to that night instead
	joinScope?: JoinScope; //         a standing night: this week only (default) or every week
	separate: boolean; //             a new night though the venue already has one then
	turnMove?: 'swap' | 'reanchor' | null; // an act of a turn-taking night, on another act's turn: this week only, or the order has moved
	asLead?: boolean; //              saved as a lead even from an act's word (a suggested night outside the week)
	suggestionId?: string | null; //  the suggestion it was filled from (stage 2)
}

/**
 * A night a sender named. If the venue already has a night then (the same
 * weekday, or that date), the page shows it and asks: add the act to it
 * (`join`), or create a new one anyway (`separate`); without an answer
 * nothing is saved. A new night is a lead, never confirmed from a reply, at a
 * venue on file or a new one (an event host with no zone, as the sheet import
 * makes them). An act's comes billed with the act. Returns the confirmation line.
 */
export async function addNight(week: string, phone: string, input: AddInput): Promise<{ message: string }> {
	const review = await loadReview(week, { phone });
	const sender = review.blocks.find((b) => b.sender.phone === phone)?.sender;
	if (!sender) throw new Invalid('That sender has nothing this week.');
	if (input.startTime && !TIME.test(input.startTime)) throw new Invalid('A time like 21:00.');
	let rule: StandingRule | null = null;
	if (input.repeat === 'once') {
		if (!(input.date && /^\d{4}-\d{2}-\d{2}$/.test(input.date))) throw new Invalid('Which date?');
	} else {
		const r = standingRule(input.repeat, { day: input.day, anchorDate: input.anchorDate, monthlyOrdinal: input.monthlyOrdinal });
		if ('error' in r) throw new Invalid(r.error);
		rule = r;
	}
	if (!input.venueId && !input.newVenue?.trim()) throw new Invalid('Which venue — pick one, or name a new one.');
	if (sender.kind === 'venue' && input.venueId !== sender.id) throw new Invalid(`${sender.name} can add nights at ${sender.name} only.`);
	const inWeek = (d: string) => d >= week && d <= addDays(week, 6);
	const now = new Date();
	const evidence = review.blocks[0].messageIds;

	const venue = input.venueId ? await prisma.venue.findUnique({ where: { id: input.venueId }, select: { id: true, name: true } }) : null;
	if (input.venueId && !venue) throw new Invalid('That venue isn’t in the register.');
	// A blank name is the default one — and the duplicate guard looks for that name too.
	const named = (venueName: string) => input.eventName?.trim() || defaultNightName({ lineup: sender.kind === 'act' ? [sender.name] : [], venueName, category: input.category });
	const want: Wanted = { ...(rule ? { rule } : { date: input.date! }), name: named(venue?.name ?? input.newVenue!.trim()) };
	const clash = venue ? clashes(await venueNights(week, prisma, venue.id), venue.id, want) : [];

	// "Add [act] to this night": into its lineup, or onto that date if it rotates.
	if (input.join) {
		if (sender.kind !== 'act') throw new Invalid('Only an act joins a night — a venue’s word adds a new one.');
		const target = clash.find((n) => `${n.kind}:${n.id}` === input.join);
		if (!target) throw new Invalid('That night isn’t one the venue has then — reload and try again.');
		if (bills(target, sender.names)) throw new Invalid(`${sender.name} is already billed on ${target.eventName}.`);
		const date = target.kind === 'occurrence' ? target.date! : joinDate(target, want, week, firstRun);
		// One of the acts that take turns there, on a date the order gives another: a disagreement.
		const mine = target.kind === 'residency' ? inRotation(target, sender.names) : null;
		if (mine) return claimTurn(week, sender, target, date, mine, input.turnMove ?? null, evidence, venue!.name, inWeek(date));
		const where = joinTarget(target, input.joinScope ?? 'date');
		// One date's row is made in the state the date reads now (settle.addActToNight).
		const dateConfirmed =
			where === 'date' ? (await weekNights(mondayOf(date))).some((n) => n.residencyId === target.id && n.date === date && n.state === 'confirmed') : false;
		await prisma.$transaction(async (tx) => {
			const ref = target.kind === 'occurrence' ? { occurrenceId: target.id } : { residencyId: target.id, date, dateConfirmed, everyWeek: where === 'standing' };
			const done = await settle.addActToNight(tx, ref, sender.name, { reported: 'ACT', now, by: CALLER_NAME });
			await noteClashes(tx, [date]);
			await tx.inboxSettlement.create({
				data: {
					week: asDate(week),
					senderPhone: sender.phone,
					senderKind: sender.kind,
					// Keyed as the week keys the night: a standing night's date by its rule, a one-off by its row.
					occurrenceId: target.kind === 'occurrence' ? target.id : null,
					residencyId: target.kind === 'residency' ? target.id : null,
					date: asDate(date),
					action: 'ADD',
					value: { startTime: target.startTime, lineup: done.lineup, joined: true } as never,
					messageIds: evidence,
					appliedBy: CALLER_NAME,
					// A suggested new night that turned out to be one on file: changed before it was saved.
					suggestionId: await useSuggestion(tx, input.suggestionId, { week, phone: sender.phone, status: 'EDITED', now })
				}
			});
		});
		return {
			message: addedLine({ kind: 'joined', actName: sender.name, eventName: target.eventName, venueName: venue!.name, date: where === 'standing' ? null : date, inWeek: inWeek(date) })
		};
	}
	if (clash.length && !input.separate) throw new Invalid(`${clashLine(clash[0], venue!.name)} — add to it, or create a new night anyway.`);

	let venueName = venue?.name ?? input.newVenue!.trim();
	let eventName = named(venueName);
	const start = rule ? firstRun(rule, week) : input.date!;
	await prisma.$transaction(async (tx) => {
		let venueId = venue?.id ?? null;
		if (!venueId) {
			const v = await createVenue(tx, { name: input.newVenue!.trim() });
			await tx.venue.update({ where: { id: v.id }, data: { notes: venueNote(sourceOf(sender)) } });
			venueId = v.id;
			venueName = v.name;
		}
		// An act's word confirms it (source ACT, FACTUAL), billed with the act — unless the venue is new in
		// this step; a venue's reply adds a lead (addedNight).
		const { how, ...lead } = addedNight(
			sender,
			{ rule, date: input.date, startTime: input.startTime, eventName: input.eventName, venueName, category: input.category },
			{ newVenue: !venue || !!input.asLead, now, by: CALLER_NAME }
		);
		eventName = lead.eventName;
		const night: Night = {
			...lead,
			category: input.category,
			endTime: null,
			runningSince: null,
			register: input.register,
			perks: [],
			prices: [],
			offersAnswered: false
		};
		const [made] = await createNights(tx, venueId, [night], how as Parameters<typeof createNights>[3]);
		await noteClashes(tx, [start]);
		await tx.inboxSettlement.create({
			data: {
				week: asDate(week),
				senderPhone: sender.phone,
				senderKind: sender.kind,
				occurrenceId: made.kind === 'occurrence' ? made.ref : null,
				residencyId: made.kind === 'residency' ? made.ref : null,
				date: asDate(start),
				action: 'ADD',
				value: { startTime: night.startTime, lineup: night.lineup } as never,
				messageIds: evidence,
				appliedBy: CALLER_NAME,
				suggestionId: await addedSuggestion(tx, input, { week, phone: sender.phone, now, start })
			}
		});
	});
	return {
		message: addedLine({ kind: 'created', eventName, venueName, rule, start, inWeek: inWeek(start), confirmed: confirmsAdded(sender, !venue) && !input.asLead })
	};
}

/** A suggested night, saved: as suggested (same venue, date, repeat and start) — or changed first. */
async function addedSuggestion(tx: Tx, input: AddInput, o: { week: string; phone: string; now: Date; start: string }) {
	const s = await suggestionOf(tx, input.suggestionId);
	if (!s) return null;
	const n = (s.payload as { night?: { venueId: string | null; venueName: string; date: string; repeat: string } }).night;
	const start = (s.payload as { startTime?: string }).startTime ?? null;
	const same =
		!!n &&
		(n.venueId ? input.venueId === n.venueId : !input.venueId && input.newVenue?.trim().toLowerCase() === n.venueName.trim().toLowerCase()) &&
		(n.repeat === 'weekly' ? input.repeat === 'weekly' && input.day === isoDay(n.date) : input.repeat === 'once' && input.date === n.date) &&
		(input.startTime ?? null) === start;
	return useSuggestion(tx, s.id, { week: o.week, phone: o.phone, status: same ? 'ACCEPTED' : 'EDITED', now: o.now });
}

/**
 * For the call lists: why each venue's unconfirmed nights this week are still
 * leads — left, left out (their block applied, this night skipped) or no
 * reply (messaged this week, silent) — the strongest per venue. A night nobody
 * was messaged about, or with a reply not yet applied, gives no label.
 */
export async function whyByVenue(week: string, db: Tx = prisma): Promise<Map<string, Why>> {
	const { from, to } = weekWindow(week);
	const [nights, settlements, book, replied] = await Promise.all([
		weekNights(week, db),
		weekSettlements(week, db).catch(() => [] as Settlement[]), // before the migration: no settlements yet
		numbers(db),
		db.inboxMessage.findMany({ where: { sentAt: { gte: from, lt: to } }, select: { contactPhone: true, direction: true }, distinct: ['contactPhone', 'direction'] })
	]);
	const repliedSet = new Set(replied.filter((m) => m.direction === 'IN').map((m) => m.contactPhone));
	// What we sent from the phone (echoes): "no reply" only where someone on the night was messaged.
	const messaged = new Set(replied.filter((m) => m.direction === 'OUT_ECHO').map((m) => m.contactPhone));
	const byVenue = new Map<string, (Why | null)[]>();
	for (const n of nights) {
		const actIds = n.lineup.map((x) => book.actByName.get(x.trim().toLowerCase())).filter((x): x is string => !!x);
		const phones = [...(book.venuePhones.get(n.venueId) ?? []), ...actIds.flatMap((a) => book.actPhones.get(a) ?? [])];
		byVenue.set(n.venueId, [...(byVenue.get(n.venueId) ?? []), whyUnconfirmed(n, phones, repliedSet, messaged, settlements)]);
	}
	const out = new Map<string, Why>();
	for (const [v, whys] of byVenue) {
		const w = strongestWhy(whys);
		if (w) out.set(v, w);
	}
	return out;
}

// ─── The forms: shared by /inbox/week and a thread's own panel ───────────

const ACTIONS = new Set(['CONFIRM', 'TIME', 'PRICE', 'LINEUP', 'OFF', 'REMOVE', 'SWAP', 'REANCHOR', 'LEAVE']);

/**
 * The page posts every row as parallel lists (c_phone, c_key, c_action,
 * c_value, c_scope, c_tick). "Apply chosen" on a block sends `only`; "Apply
 * all chosen" doesn't. Returns how many rows were written.
 */
export async function applyForm(f: FormData) {
	const week = String(f.get('week') ?? '');
	if (!/^\d{4}-\d{2}-\d{2}$/.test(week)) throw new Invalid('Which week?');
	const list = (k: string) => f.getAll(k).map(String);
	const [phones, keys, actions, values, scopes, ticks, suggested] = ['c_phone', 'c_key', 'c_action', 'c_value', 'c_scope', 'c_tick', 'c_sugg'].map(list);
	const only = String(f.get('only') ?? '') || null;
	const byPhone = new Map<string, Choice[]>();
	keys.forEach((key, i) => {
		const phone = phones[i];
		if (only && phone !== only) return;
		const action = ACTIONS.has(actions[i]) ? (actions[i] as Choice['action']) : null;
		const choice: Choice = { key, action, value: values[i] ?? '', scope: scopes[i] === 'standing' ? 'standing' : 'date', ticked: ticks[i] === '1', suggestionId: suggested[i] || null };
		byPhone.set(phone, [...(byPhone.get(phone) ?? []), choice]);
	});
	let written = 0;
	for (const [phone, choices] of byPhone) written += await applyBlock(week, phone, choices);
	return written;
}

/**
 * "Add offer" on a venue's night: an offer the venue named in its reply —
 * on that date, or every week on a standing night. The venue's word, so it
 * counts as heard (the offer's own confirmation); the night's own state
 * doesn't move. Recorded as an OFFER settlement with the messages as evidence.
 */
export async function addOffer(week: string, phone: string, key: string, input: ReturnType<typeof offerFrom>, suggestionId: string | null = null): Promise<{ message: string }> {
	if ('error' in input) throw new Invalid(input.error);
	const review = await loadReview(week, { phone });
	const block = review.blocks.find((b) => b.sender.phone === phone);
	if (!block) throw new Invalid('That sender has nothing this week.');
	const { sender } = block;
	if (sender.kind !== 'venue') throw new Invalid('Offers are the venue’s to say — add one from a venue’s reply.');
	const row = block.rows.find((r) => r.key === key);
	if (!row) throw new Invalid('A night changed since the page loaded — reload and try again.');
	if (row.venueId !== sender.id) throw new Invalid(`${row.eventName} isn’t at ${sender.name}.`);
	if (sender.via !== 'contact' || !sender.person)
		throw new Invalid(`${sender.name}’s word settles a night only from a number attached by hand with a person on it — this one can only add leads.`);
	const everyWeek = !!row.residencyId && input.scope === 'weekly';
	const now = new Date();
	const done = await prisma.$transaction(async (tx) => {
		const night = row.residencyId
			? { residencyId: row.residencyId, date: row.date, dateConfirmed: row.state === 'confirmed', everyWeek }
			: { occurrenceId: row.occurrenceId! };
		const r = await settle.addOfferToNight(tx, night, input, { reported: 'OWNER', now, by: CALLER_NAME, heard: true });
		await tx.inboxSettlement.create({
			data: {
				week: asDate(week),
				senderPhone: sender.phone,
				senderKind: sender.kind,
				residencyId: row.residencyId,
				occurrenceId: row.residencyId ? null : row.occurrenceId,
				date: asDate(row.date),
				action: 'OFFER',
				value: { offer: { kind: input.kind, label: input.label, condition: input.condition, until: input.until }, everyWeek, added: r.added } as never,
				messageIds: block.messageIds,
				appliedBy: CALLER_NAME,
				suggestionId: await offeredSuggestion(tx, suggestionId, input, { week, phone: sender.phone, key, now })
			}
		});
		return r;
	});
	const what = `${input.kind === 'THEME' ? 'Theme: ' : ''}${input.label}${input.condition ? `, ${input.condition}` : ''}`;
	if (!done.added) return { message: `${row.eventName} already has “${what}” — nothing added.` };
	return { message: `Offer added to ${row.eventName}: ${what} — ${everyWeek ? 'every week' : `${shortDate(row.date)} only`}${input.until ? `, until ${shortDate(input.until)}` : ''}.` };
}

/** A suggested offer, saved: as suggested (kind, wording, condition, last day, scope) — or changed first. */
async function offeredSuggestion(tx: Tx, id: string | null, input: { kind: string; label: string; condition: string | null; until: string | null; scope: string }, o: { week: string; phone: string; key: string; now: Date }) {
	const s = await suggestionOf(tx, id);
	if (!s || nightKey({ residencyId: s.residencyId, occurrenceId: s.occurrenceId, date: s.date ? day(s.date) : '' }) !== o.key) return null;
	const want = (s.payload as { offer?: typeof input }).offer;
	const same = !!want && (['kind', 'label', 'condition', 'until', 'scope'] as const).every((k) => (want[k] ?? null) === (input[k] ?? null));
	return useSuggestion(tx, s.id, { week: o.week, phone: o.phone, status: same ? 'ACCEPTED' : 'EDITED', now: o.now });
}

export async function offerForm(f: FormData) {
	const s = (k: string) => String(f.get(k) ?? '').trim() || null;
	const week = s('week');
	const phone = s('phone');
	const key = s('key');
	if (!week || !phone || !key) throw new Invalid('Which week, whose reply, and which night?');
	return addOffer(week, phone, key, offerFrom({ kind: s('o_kind'), label: s('o_label'), condition: s('o_condition'), until: s('o_until'), scope: s('o_scope') }), s('suggestionId'));
}

const REPEATS = new Set<Repeat>(['once', 'weekly', 'fortnightly', 'monthly']);

export async function addForm(f: FormData) {
	const s = (k: string) => String(f.get(k) ?? '').trim() || null;
	const week = s('week');
	const phone = s('phone');
	if (!week || !phone) throw new Invalid('Which week, and whose reply?');
	const repeat = s('repeat') as Repeat | null;
	if (!repeat || !REPEATS.has(repeat)) throw new Invalid('Does it repeat — this date only, weekly, every other week, or monthly?');
	// A turn-taking night's act on another's turn: "residency:<id>|swap" or "…|reanchor".
	const [join, move] = (s('join') ?? '').split('|') as [string, string | undefined];
	const category = s('category') ?? 'OTHER';
	const register = s('register');
	// Joining an existing night writes only the act's name: no category or register to give.
	if (!register && !join) throw new Invalid('A register — your best guess until the venue’s been asked.');
	return addNight(week, phone, {
		venueId: s('venueId'),
		newVenue: s('newVenue'),
		repeat,
		day: s('day') ? Number(s('day')) : null,
		date: s('date'),
		anchorDate: s('anchorDate'),
		monthlyOrdinal: s('monthlyOrdinal'),
		startTime: s('start'),
		eventName: s('name'),
		category: category as Category,
		register: (register ?? 'SOCIAL') as Register,
		join: join || null,
		joinScope: s('joinScope') === 'standing' ? 'standing' : 'date',
		separate: s('duplicate') === 'separate',
		turnMove: move === 'swap' ? 'swap' : move === 'reanchor' ? 'reanchor' : null,
		asLead: s('asLead') === '1',
		suggestionId: s('suggestionId')
	});
}
