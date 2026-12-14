// The week review, database side: who replied this week and the nights they
// speak for (loadReview), and settling them — every write through settle.ts,
// every action recorded in InboxSettlement with the messages it came from.
// The rules (who may settle what, the markers, why a night is still a lead)
// are lib/inbox/weekreview.ts.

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
import { addDays } from '../build/week.js';
import { toE164 } from '../phones.js';
import {
	blockSettled,
	differs,
	leadNight,
	marker,
	nightKey,
	refOf,
	writeAction,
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
	const { rows } = await loadWeek(week, db);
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
			missing: r.missing
		};
	});
	// buildWeek drops a cancelled date; here it stays, as "off", so the off is visible.
	const off = await db.occurrence.findMany({
		where: { status: 'CANCELLED', date: { gte: asDate(week), lte: asDate(addDays(week, 6)) } },
		select: { id: true, date: true, residencyId: true, eventName: true, startTime: true, lineup: true, venue: { select: { id: true, name: true } }, residency: { select: { lineup: true, startTime: true } } }
	});
	for (const o of off) {
		const date = day(o.date);
		const lineup = o.lineup.length ? o.lineup : (o.residency?.lineup ?? []);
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
			missing: []
		});
	}
	return nights;
}

/** This week's settlements, keyed as the nights are. */
async function weekSettlements(week: string, db: Tx): Promise<Settlement[]> {
	const rows = await db.inboxSettlement.findMany({ where: { week: asDate(week) }, orderBy: { appliedAt: 'asc' } });
	return rows.map((s) => ({
		senderPhone: s.senderPhone,
		senderKind: s.senderKind as Sender['kind'],
		key: nightKey({ residencyId: s.residencyId, occurrenceId: s.occurrenceId, date: day(s.date) }),
		action: s.action,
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
			select: { id: true, contactPhone: true, kind: true, direction: true, text: true, caption: true, sentAt: true, editsMessageId: true, revokesMessageId: true, reviewedAt: true, reviewNote: true }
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
		if (m.status === 'ignored') continue;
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
	}
	const others = (await weekSettlements(week, prisma)).filter((s) => s.senderKind !== sender.kind);
	const who = { reported: sourceOf(sender) as 'ACT' | 'OWNER' | 'MANAGER', now, by: CALLER_NAME };
	// settle.ts, with who's word it is bound in.
	const writes: Writes<Tx> = {
		confirmNight: (tx, ref) => settle.confirmNight(tx, ref, who),
		setTime: (tx, ref, t, scope) => settle.setTime(tx, ref, t, scope, who),
		setDatePrices: (tx, ref, prices) =>
			settle.setDatePrices(tx, ref, prices.map((x, sortOrder) => ({ id: null, label: x.label, amount: x.amount, timing: x.timing, availableUntil: null, perTable: x.perTable, seats: null, sortOrder })), who),
		setDateLineup: (tx, ref, lineup) => settle.setDateLineup(tx, ref, lineup, who),
		cancelDate: (tx, ref) => settle.cancelDate(tx, ref, who),
		removeFromStandingLineup: (tx, id, names) => settle.removeFromStandingLineup(tx, id, names)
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
						appliedBy: CALLER_NAME
					}
				});
				// The other side said otherwise this week: the venue's word stands, and Wednesday calls.
				const theirs = others.find((s) => s.key === row.key && s.value && ['CONFIRM', 'TIME', 'LINEUP'].includes(s.action));
				if (value && theirs) {
					const [actSide, venueSide] = sender.kind === 'act' ? [value, theirs.value] : [theirs.value, value];
					const d = differs(actSide, venueSide, sender.kind === 'act' ? sender.names : (actSide?.lineup ?? []));
					if (d) await settle.appendCallNote(tx, ref, `Week review: ${d}`, who);
				}
			}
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
 * A night a sender named that the register doesn't have: saved as a lead —
 * never confirmed from a reply — at a venue on file or a new one (an event
 * host with no zone, as the sheet import makes them). An act's comes billed
 * with the act.
 */
export async function addNight(
	week: string,
	phone: string,
	input: { venueId: string | null; newVenue: string | null; weekly: boolean; day: number | null; date: string | null; startTime: string | null; eventName: string | null; category: Category; register: Register }
) {
	const review = await loadReview(week, { phone });
	const sender = review.blocks.find((b) => b.sender.phone === phone)?.sender;
	if (!sender) throw new Invalid('That sender has nothing this week.');
	if (input.startTime && !TIME.test(input.startTime)) throw new Invalid('A time like 21:00.');
	if (input.weekly ? !(input.day && input.day >= 1 && input.day <= 7) : !(input.date && /^\d{4}-\d{2}-\d{2}$/.test(input.date)))
		throw new Invalid(input.weekly ? 'Which night of the week?' : 'Which date?');
	if (!input.venueId && !input.newVenue?.trim()) throw new Invalid('Which venue — pick one, or name a new one.');
	const now = new Date();
	await prisma.$transaction(async (tx) => {
		let venueId = input.venueId;
		if (!venueId) {
			const v = await createVenue(tx, { name: input.newVenue!.trim() });
			await tx.venue.update({ where: { id: v.id }, data: { notes: venueNote(sourceOf(sender)) } });
			venueId = v.id;
		}
		if (sender.kind === 'venue' && venueId !== sender.id) throw new Invalid(`${sender.name} can add nights at ${sender.name} only.`);
		// Always a lead (leadNight): billed with the act when an act named it.
		const { how, ...lead } = leadNight(sender, input);
		const night: Night = {
			...lead,
			category: input.category,
			endTime: null,
			priceGate: null,
			priceAdvance: null,
			runningSince: null,
			register: input.register,
			perks: [],
			prices: [],
			offersAnswered: false
		} as Night;
		// confirmed: null → a LEAD (a weekly night with no confirmation), whoever's word it is.
		const [made] = await createNights(tx, venueId, [night], how as Parameters<typeof createNights>[3]);
		const date = input.weekly ? addDays(week, input.day! - 1) : input.date!;
		await tx.inboxSettlement.create({
			data: {
				week: asDate(week),
				senderPhone: sender.phone,
				senderKind: sender.kind,
				occurrenceId: made.kind === 'occurrence' ? made.ref : null,
				residencyId: made.kind === 'residency' ? made.ref : null,
				date: asDate(date),
				action: 'ADD',
				value: { startTime: night.startTime, lineup: night.lineup } as never,
				messageIds: review.blocks[0].messageIds,
				appliedBy: CALLER_NAME
			}
		});
	});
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

const ACTIONS = new Set(['CONFIRM', 'TIME', 'PRICE', 'LINEUP', 'OFF', 'REMOVE', 'LEAVE']);

/**
 * The page posts every row as parallel lists (c_phone, c_key, c_action,
 * c_value, c_scope, c_tick). "Apply chosen" on a block sends `only`; "Apply
 * all chosen" doesn't. Returns how many rows were written.
 */
export async function applyForm(f: FormData) {
	const week = String(f.get('week') ?? '');
	if (!/^\d{4}-\d{2}-\d{2}$/.test(week)) throw new Invalid('Which week?');
	const list = (k: string) => f.getAll(k).map(String);
	const [phones, keys, actions, values, scopes, ticks] = ['c_phone', 'c_key', 'c_action', 'c_value', 'c_scope', 'c_tick'].map(list);
	const only = String(f.get('only') ?? '') || null;
	const byPhone = new Map<string, Choice[]>();
	keys.forEach((key, i) => {
		const phone = phones[i];
		if (only && phone !== only) return;
		const action = ACTIONS.has(actions[i]) ? (actions[i] as Choice['action']) : null;
		const choice: Choice = { key, action, value: values[i] ?? '', scope: scopes[i] === 'standing' ? 'standing' : 'date', ticked: ticks[i] === '1' };
		byPhone.set(phone, [...(byPhone.get(phone) ?? []), choice]);
	});
	let written = 0;
	for (const [phone, choices] of byPhone) written += await applyBlock(week, phone, choices);
	return written;
}

export async function addForm(f: FormData) {
	const s = (k: string) => String(f.get(k) ?? '').trim() || null;
	const week = s('week');
	const phone = s('phone');
	if (!week || !phone) throw new Invalid('Which week, and whose reply?');
	const category = s('category') ?? 'OTHER';
	const register = s('register');
	if (!register) throw new Invalid('A register — your best guess until the venue’s been asked.');
	await addNight(week, phone, {
		venueId: s('venueId'),
		newVenue: s('newVenue'),
		weekly: s('repeat') === 'weekly',
		day: s('day') ? Number(s('day')) : null,
		date: s('date'),
		startTime: s('start'),
		eventName: s('name'),
		category: category as Category,
		register: register as Register
	});
}
