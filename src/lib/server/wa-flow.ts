// The WhatsApp review, step 2: [Go through them]. The week's open suggestions,
// one sender at a time — the next only after the last is answered — each
// answered by a tap. Every write is a tap's, through the page's own writes
// (applyBlock, addNight: settle.ts underneath), marked via WHATSAPP. Leave, No
// and Skip write nothing; the web page stays the full view.
//
// The plan is frozen when [Go through them] is tapped (the flow step's data):
// who, in which order, which items. Each message that asks for a tap is a
// stored InboxReviewStep, and its buttons name the read batch and the step; a
// step is answered once (answeredAt, taken in one update), and a newer read
// makes every step of an older batch out of date. Only REVIEW_PHONE is ever
// written to, only inside WhatsApp's 24-hour window; if a send fails, the flow
// stops and the next message says so.
//
// A location shared from a number on exactly one venue is asked here too, after
// that sender's items (or at the end): "Set as pin for <venue>? <zone>" [Yes]
// [No]. Yes sets it through venues.ts pinFromLocation (pinWrite); No writes
// nothing to the venue. Any other location is the web page's, with a picker.

import type { Tx } from './db.js';
import { prisma } from './prisma.js';
import { addNight, applyBlock, callNight, loadReview, venueNights, weekNights } from './weekreview.js';
import { weekSuggestions, dismissSuggestion } from './suggest/run.js';
import { weekCollectors } from './collectors.js';
import { failureMessage } from './forms.js';
import { freshBatch, reply, type ReviewDeps } from './wa-review.js';
import type { Outbound } from './whatsapp.js';
import { pendingLocations, pinPreview } from './locations.js';
import { pinFromLocation } from './venues.js';
import { Invalid } from './forms.js';
import { pinAck, pinQuestion } from '../inbox/locations.js';
import { attentionOf, unattached } from '../inbox/attention.js';
import { choiceFrom } from '../inbox/suggest.js';
import { bills, clashes, defaultNightName, inRotation, noChoice, refusal, type Status, type VenueNight } from '../inbox/weekreview.js';
import type { NewNight, SuggestPayload, SuggestionView } from '../inbox/suggest.js';
import { standingRule } from '../build/add.js';
import { dayLabel } from '../build/search.js';
import {
	ALL_CHOICE,
	FLOW_RUNNING,
	NOTHING_TO_GO_THROUGH,
	STEP_ANSWERED,
	STEP_OUT_OF_DATE,
	answerId,
	answerOf,
	batchOfGo,
	clashOffQuestion,
	doneText,
	flowOrder,
	itemMessage,
	joinQuestion,
	noTally,
	registerQuestion,
	senderButtons,
	senderPlan,
	senderText,
	venueMatches,
	venueQuestion,
	type Button,
	type FlowItem,
	type FlowSender,
	type Tally
} from '../inbox/wa-flow.js';
import type { Category, Register } from '../../generated/prisma/enums';

const READ_WHY = { unread: 'not read yet — send review', stale: 'wrote again since the read — send review', failed: 'the read failed — open the page to retry' } as const;
export const ALREADY_DONE = 'Already gone through — send review for a new summary.';

// ─── The plan ────────────────────────────────────────────────────────────

/** Every sender with something open, as the flow offers it — the page's own senders, rules and notes. */
export async function flowPlan(week: string, db: Tx = prisma): Promise<FlowSender[]> {
	const [review, read, collectors, nights] = await Promise.all([loadReview(week, {}, db), weekSuggestions(week, db), weekCollectors(week, db), weekNights(week, db)]);
	const out: FlowSender[] = [];
	const statusOf = (s: SuggestionView): Status => (s.action === 'OFF' ? 'OFF' : s.action === 'REMOVE' ? 'REMOVE' : 'CONFIRM');
	for (const b of review.blocks) {
		const suggestions = read.suggestions[b.sender.phone] ?? [];
		const run = read.runs[b.sender.phone];
		const a = attentionOf({ rows: b.rows, suggestions, run, appliedAt: b.appliedAt, unattached: unattached(b.sender) });
		if (a.state !== 'needs' && !suggestions.some((s) => s.status === 'OPEN')) continue;
		const notes = [...(a.note ? run!.notes : []), ...(a.read ? [READ_WHY[a.read]] : [])];
		const plan = senderPlan({ sender: b.sender, rows: b.rows, week: nights, suggestions, notes, refused: (row, s) => refusal(b.sender, row, statusOf(s)) });
		if (plan) out.push(plan);
	}
	const own = new Set(review.blocks.map((b) => b.sender.phone));
	for (const c of collectors) {
		if (own.has(c.phone)) continue;
		const suggestions = read.suggestions[c.phone] ?? [];
		const run = read.runs[c.phone];
		const a = attentionOf({ rows: [], suggestions, run, appliedAt: null });
		if (a.state !== 'needs') continue;
		const plan = senderPlan({ sender: { phone: c.phone, name: c.name, kind: 'collector', names: [] }, rows: [], week: nights, suggestions, notes: [...(a.note ? run!.notes : []), ...(a.read ? [READ_WHY[a.read]] : [])] });
		if (plan) out.push(plan);
	}
	return out;
}

// ─── The flow's state ────────────────────────────────────────────────────

type Entry = { t: 'sender'; phone: string } | { t: 'item'; phone: string; id: string } | { t: 'lead'; phone: string; id: string } | { t: 'pin'; phone: string; id: string; venueId: string };
interface FlowData {
	week: string;
	senders: FlowSender[];
	also: FlowSender[];
	queue: Entry[];
	tally: Tally;
}
/** What adding a lead has settled so far, carried from one question to the next. */
interface Lead {
	venueId?: string | null; //   the register's venue; null with newVenue
	newVenue?: boolean;
	register?: Register;
	join?: string | null; //      "residency:<id>" / "occurrence:<id>"
	separate?: boolean;
	thenOff?: boolean; //         a clash taken on the band's word, whose register night bills this act: ask before marking it off
}
interface StepData {
	phone: string;
	item?: FlowItem;
	lead?: Lead;
	matches?: string[]; //        venue: the venues offered, in order
	pin?: { messageId: string; venueId: string; venueName: string }; // a location offered as this venue's pin
	choices: string[]; //         the buttons sent: an answer must be one of them
}

type Ask = { kind: string; phone: string; suggestionId?: string | null; text: string; buttons?: Button[]; list?: { button: string; rows: Button[] }; data: Omit<StepData, 'choices'> };

interface Ctx {
	d: ReviewDeps;
	db: Tx;
	now: () => Date;
	batchId: string;
	flowId: string;
	data: FlowData;
	week: string;
	ack: string[];
}

const toOutbound = (c: Ctx, stepId: string, a: Ask): Outbound => ({
	text: a.text,
	...(a.buttons && { buttons: a.buttons.map((b) => ({ id: answerId(c.batchId, stepId, b.choice), title: b.title })) }),
	...(a.list && { list: { button: a.list.button, rows: a.list.rows.map((b) => ({ id: answerId(c.batchId, stepId, b.choice), title: b.title })) } })
});

/** Store the step, then send it. A failed send stops the flow: the next message says so. */
async function ask(c: Ctx, a: Ask): Promise<boolean> {
	const choices = (a.list?.rows ?? a.buttons ?? []).map((b) => b.choice);
	const step = await c.db.inboxReviewStep.create({
		data: { batchId: c.batchId, parentId: c.flowId, kind: a.kind, senderPhone: a.phone, suggestionId: a.suggestionId ?? null, data: { ...a.data, choices } as never }
	});
	const text = c.ack.length ? `${c.ack.map((x) => `✓ ${x}`).join('\n')}\n\n${a.text}` : a.text;
	c.ack = [];
	try {
		const id = await reply(c.db, c.d.send, c.d.reviewPhone, toOutbound(c, step.id, { ...a, text }), c.now());
		await c.db.inboxReviewStep.update({ where: { id: step.id }, data: { messageId: id } });
		return true;
	} catch (e) {
		await stop(c, e);
		return false;
	}
}

async function stop(c: Ctx, e: unknown) {
	console.error('whatsapp review flow: a send failed — stopped', e);
	await save(c);
	await c.db.inboxReviewStep.update({
		where: { id: c.flowId },
		data: { answer: 'stopped', answeredAt: c.now(), result: { error: e instanceof Error ? e.message.slice(0, 300) : 'the send failed', told: false } as never }
	});
}

const save = (c: Ctx) => c.db.inboxReviewStep.update({ where: { id: c.flowId }, data: { data: c.data as never } });

// ─── Going on: the next message ─────────────────────────────────────────

const senderOf = (c: Ctx, phone: string) => c.data.senders.find((s) => s.phone === phone)!;
const openIds = async (c: Ctx, ids: string[]) =>
	new Set((await c.db.inboxSuggestion.findMany({ where: { id: { in: ids }, status: 'OPEN' }, select: { id: true } })).map((x) => x.id));

const withNotes = (text: string, notes: string[]) => (notes.length ? `${text}\n\n${notes.join('\n')}` : text).slice(0, 1000);

/** Send whatever comes next — skipping what's been settled meanwhile (on the page, or by a newer tap) — or the closing message. */
async function next(c: Ctx): Promise<void> {
	while (c.data.queue.length) {
		const e = c.data.queue.shift()!;
		if (e.t === 'pin') {
			// Still waiting, and still that one venue's number? Else the page (or a newer tap) has it.
			const [offer] = await pendingLocations(c.db, { ids: [e.id] });
			if (!offer || offer.venues.length !== 1 || offer.venues[0].id !== e.venueId) continue;
			const p = await pinPreview(c.db, offer, e.venueId);
			if (!p) continue;
			await save(c);
			const q = pinQuestion(p);
			await ask(c, { kind: 'pin', phone: e.phone, text: q.text, buttons: q.buttons, data: { phone: e.phone, pin: { messageId: e.id, venueId: e.venueId, venueName: p.venueName } } });
			return;
		}
		const s = senderOf(c, e.phone);
		if (e.t === 'sender') {
			const open = await openIds(c, s.items.map((x) => x.id));
			const items = s.items.filter((x) => open.has(x.id));
			if (!items.length) continue;
			// One open item: its own question straight away, the sender's notes under it — no sender message.
			if (items.length === 1) {
				await save(c);
				const m = itemMessage(s, items[0]);
				await ask(c, { kind: 'item', phone: s.phone, suggestionId: items[0].id, text: withNotes(m.text, s.notes), buttons: m.buttons, data: { phone: s.phone, item: items[0] } });
				return;
			}
			const current = { ...s, items };
			await save(c);
			await ask(c, { kind: 'sender', phone: s.phone, text: senderText(current), buttons: senderButtons(current), data: { phone: s.phone } });
			return;
		}
		const item = s.items.find((x) => x.id === e.id)!;
		if (!(await openIds(c, [item.id])).has(item.id)) continue;
		if (e.t === 'lead') {
			await save(c);
			const done = await addLead(c, s, item, {});
			if (done) continue;
			return;
		}
		await save(c);
		const m = itemMessage(s, item);
		await ask(c, { kind: 'item', phone: s.phone, suggestionId: item.id, text: m.text, buttons: m.buttons, data: { phone: s.phone, item } });
		return;
	}
	// Nothing left: the tally, what's for the page, the link.
	await save(c);
	const text = doneText(c.data.tally, c.data.also, c.d.link(c.week), c.ack);
	c.ack = [];
	try {
		await reply(c.db, c.d.send, c.d.reviewPhone, { text }, c.now());
		await c.db.inboxReviewStep.update({ where: { id: c.flowId }, data: { answer: 'done', answeredAt: c.now(), result: c.data.tally as never } });
	} catch (e) {
		await stop(c, e);
	}
}

// ─── The writes, each a tap's ───────────────────────────────────────────

const label = (x: FlowItem) => x.line.replace(/^Confirm /, '').replace(/^Off /, '');

/** One night's status, as the page would write it: the suggestion's own choice, ticked. */
async function writeRow(c: Ctx, s: FlowSender, items: { key: string; suggestionId: string | null; status: Status; line: string }[]) {
	if (!items.length) return 0;
	const views = (await weekSuggestions(c.week, c.db, [s.phone])).suggestions[s.phone] ?? [];
	const choices = items.map((x) => {
		const mine = views.filter((v) => v.key === x.key && v.status === 'OPEN' && (x.suggestionId ? v.id === x.suggestionId : v.action === x.status));
		const ch = mine.length ? choiceFrom(x.key, mine) : { ...noChoice(x.key), status: x.status };
		return { ...ch, status: x.status, ticked: true };
	});
	const r = await (c.d.apply ?? applyBlock)(c.week, s.phone, choices, c.now(), { via: 'WHATSAPP' });
	for (const [key, error] of Object.entries(r.errors)) {
		c.ack.push(`Not written: ${items.find((x) => x.key === key)?.line ?? key} — ${error}`);
		c.data.tally.left++;
	}
	c.data.tally.applied += r.written;
	return r.written;
}

async function suggestionOf(c: Ctx, id: string) {
	const s = await c.db.inboxSuggestion.findUnique({ where: { id } });
	return s && s.status === 'OPEN' ? s : null;
}

/**
 * [Add as lead] (and the band's word on a clash): the night as a lead, through
 * addNight. Each thing it can't know is asked first, one question at a time:
 * which venue (a close match in the register, or a new one), its register if
 * it has none, and — if the venue already has a night then — join it or make a
 * separate one. Returns true when it's settled (written, or not writable) with
 * nothing asked; false when a question went out.
 */
async function addLead(c: Ctx, s: FlowSender, item: FlowItem, lead: Lead): Promise<boolean> {
	const row = await suggestionOf(c, item.id);
	if (!row) {
		c.ack.push(`${item.line}: already settled on the page`);
		return true;
	}
	const p = row.payload as SuggestPayload;
	const n = p.night as NewNight;
	const data = (l: Lead) => ({ phone: s.phone, item, lead: l });
	// Which venue.
	if (lead.venueId === undefined && !lead.newVenue) {
		if (n.venueId && !n.guessed) lead = { ...lead, venueId: n.venueId };
		else {
			// No venue on the list, or only the near-matcher's guess: the close matches, the guess first, asked.
			const venues = await c.db.venue.findMany({ select: { id: true, name: true, zoneName: true, areas: true, location: true, zone: { select: { division: true } } } });
			const near = venueMatches(n.venueAsWritten, n.place, venues.map((v) => ({ ...v, division: v.zone?.division ?? null })));
			const guess = n.venueId ? near.find((v) => v.id === n.venueId) ?? venues.find((v) => v.id === n.venueId) : undefined;
			const matches = guess ? [guess, ...near.filter((v) => v.id !== guess.id)].slice(0, 8) : near;
			if (matches.length) {
				const q = venueQuestion(n.venueAsWritten, matches.map((m) => ({ id: m.id, name: m.name, where: m.zoneName ?? m.location ?? null })));
				await ask(c, { kind: 'venue', phone: s.phone, suggestionId: item.id, ...q, data: { ...data(lead), matches: matches.map((m) => m.id) } });
				return false;
			}
			lead = { ...lead, venueId: null, newVenue: true };
		}
	}
	const venue = lead.venueId ? await c.db.venue.findUnique({ where: { id: lead.venueId }, select: { id: true, name: true, register: true, provisionalRegister: true } }) : null;
	const venueName = venue?.name ?? n.venueAsWritten;
	// Its register: the venue's (judged, else the guess); none — asked.
	if (!lead.register) {
		const known = venue?.register ?? venue?.provisionalRegister ?? null;
		if (!known) {
			await ask(c, { kind: 'register', phone: s.phone, suggestionId: item.id, ...registerQuestion(venueName), data: data(lead) });
			return false;
		}
		lead = { ...lead, register: known };
	}
	// A night there already then: join it, or a separate night.
	if (venue && lead.join === undefined && !lead.separate) {
		const rule = n.repeat === 'weekly' ? standingRule('weekly', { day: n.day }) : null;
		const name = n.name?.trim() || defaultNightName({ lineup: s.kind === 'act' ? [s.name] : [], venueName: venue.name, category: n.category });
		const want = rule && !('error' in rule) ? { rule, name } : { date: n.date, name };
		const there = clashes(await venueNights(c.week, c.db, venue.id), venue.id, want);
		if (there.length) {
			const t = there[0];
			const canJoin = s.kind === 'act' && !bills(t, s.names) && !(t.kind === 'residency' && inRotation(t, s.names));
			await ask(c, {
				kind: 'join',
				phone: s.phone,
				suggestionId: item.id,
				...joinQuestion(venue.name, { eventName: t.eventName, date: t.date ?? n.date, lineup: t.lineup }, canJoin),
				data: { ...data(lead), matches: [`${t.kind}:${t.id}`] }
			});
			return false;
		}
	}
	try {
		await addNight(c.week, s.phone, {
			venueId: lead.venueId ?? null,
			newVenue: lead.newVenue ? n.venueAsWritten : null,
			newVenueLocation: lead.newVenue ? (n.location ?? null) : null, // the band's own words, never the matcher's town
			repeat: n.repeat === 'weekly' ? 'weekly' : 'once',
			day: n.repeat === 'weekly' ? n.day : null,
			date: n.repeat === 'weekly' ? null : n.date,
			anchorDate: null,
			monthlyOrdinal: null,
			startTime: p.startTime ?? null,
			eventName: n.name,
			category: (n.category ?? 'OTHER') as Category,
			register: lead.register!,
			join: lead.join ?? null,
			separate: !!lead.separate,
			asLead: true,
			suggestionId: item.id,
			via: 'WHATSAPP'
		});
		c.data.tally.applied++;
		c.ack.push(`${lead.join ? 'Joined' : 'Added'} ${dayLabel(n.date)} ${venueName} as a lead${lead.newVenue ? ' (new venue, no zone: on the No pin list)' : ''}`);
	} catch (e) {
		c.data.tally.left++;
		c.ack.push(`Not added: ${dayLabel(n.date)} ${venueName} — ${failureMessage(e) ?? 'the save failed'}`);
		return true;
	}
	// The band's word on a clash whose register night bills them: that night, asked before it's marked off.
	if (lead.thenOff && item.clash) {
		await ask(c, { kind: 'clash-off', phone: s.phone, suggestionId: item.clash.offId, ...clashOffQuestion(item.clash.label, s.name), data: { phone: s.phone, item } });
		return false;
	}
	return true;
}

const STATUS: Partial<Record<FlowItem['kind'], Status>> = { confirm: 'CONFIRM', off: 'OFF', remove: 'REMOVE' };

/** Answer one step; true if something was asked (wait for it), false to go on to what's next. */
async function answer(c: Ctx, step: { kind: string; suggestionId: string | null }, d: StepData, choice: string): Promise<boolean> {
	const s = senderOf(c, d.phone);
	const item = d.item;
	switch (step.kind) {
		case 'pin': {
			const pin = d.pin!;
			try {
				const r = await pinFromLocation({ messageId: pin.messageId, venueId: pin.venueId, answer: choice === 'y' ? 'SET' : 'NO', via: 'WHATSAPP', now: c.now() });
				c.ack.push(pinAck(pin.venueName, r.answer, r.after ?? undefined));
				if (r.answer === 'SET') c.data.tally.pins = (c.data.tally.pins ?? 0) + 1;
			} catch (e) {
				if (!(e instanceof Invalid)) throw e;
				c.ack.push(`Pin not set: ${pin.venueName} — ${e.message}`);
			}
			return false;
		}
		case 'sender': {
			if (choice === 'skip') {
				const open = await openIds(c, s.items.map((x) => x.id));
				c.data.tally.left += open.size;
				c.ack.push(`Skipped ${s.name}`);
				return false;
			}
			const open = await openIds(c, s.items.map((x) => x.id));
			const items = s.items.filter((x) => open.has(x.id));
			if (choice === 'one') {
				c.data.queue.unshift(...items.map((x) => ({ t: 'item' as const, phone: s.phone, id: x.id })));
				return false;
			}
			// Accept all: every sure-enough confirm, written now; every add, one by one if it needs a question.
			const all = items.filter((x) => x.inAll);
			const confirms = all.filter((x) => x.kind === 'confirm');
			const n = await writeRow(c, s, confirms.map((x) => ({ key: x.key!, suggestionId: x.id, status: 'CONFIRM' as const, line: x.line })));
			if (confirms.length) c.ack.push(`Confirmed ${n} for ${s.name}`);
			const later: Entry[] = [];
			for (const x of all.filter((y) => y.kind === 'add')) {
				const done = await addLeadQuietly(c, s, x);
				if (!done) later.push({ t: 'lead', phone: s.phone, id: x.id });
			}
			c.data.queue.unshift(...later, ...items.filter((x) => !x.inAll).map((x) => ({ t: 'item' as const, phone: s.phone, id: x.id })));
			return false;
		}
		case 'item': {
			if (!item) return false;
			if (choice === 'l' || choice === 'n') {
				c.data.tally.left++;
				return false;
			}
			if (!(await openIds(c, [item.id])).has(item.id)) {
				c.ack.push(`${item.line}: already settled on the page`);
				return false;
			}
			if (item.kind === 'add' && choice === 'a') return !(await addLead(c, s, item, {}));
			if (STATUS[item.kind] && (choice === 'c' || choice === 'y')) {
				const n = await writeRow(c, s, [{ key: item.key!, suggestionId: item.id, status: STATUS[item.kind]!, line: item.line }]);
				if (n) c.ack.push(`${item.kind === 'confirm' ? 'Confirmed' : item.kind === 'off' ? 'Off' : 'Taken off the lineup'}: ${label(item)}`);
				return false;
			}
			if (item.kind === 'clash' && item.clash) {
				const ids = [item.id, ...(item.clash.offId ? [item.clash.offId] : [])];
				if (choice === 'k') {
					for (const id of ids) await dismissSuggestion(id, 'Keep register (WhatsApp review)', c.db, c.now());
					c.data.tally.kept++;
					c.ack.push(`Kept the register: ${item.clash.label}`);
					return false;
				}
				if (choice === 'w') {
					try {
						await callNight(c.week, s.phone, item.clash.key, `WhatsApp review: ${item.line} — call`, ids, c.now());
						c.data.tally.call++;
						c.ack.push(`On Wednesday’s call: ${item.clash.label}`);
					} catch (e) {
						c.data.tally.left++;
						c.ack.push(`Not put on the call: ${item.clash.label} — ${failureMessage(e) ?? 'the save failed'}`);
					}
					return false;
				}
				if (choice === 'b') return !(await addLead(c, s, item, { thenOff: item.clash.billsThisAct }));
			}
			return false;
		}
		case 'venue': {
			if (!item || !d.lead) return false;
			if (choice === 'l') {
				c.data.tally.left++;
				return false;
			}
			const lead: Lead = choice === 'new' ? { ...d.lead, venueId: null, newVenue: true } : { ...d.lead, venueId: d.matches?.[Number(choice.slice(1))] ?? null };
			if (!lead.newVenue && !lead.venueId) return false;
			return !(await addLead(c, s, item, lead));
		}
		case 'register':
			if (!item || !d.lead) return false;
			return !(await addLead(c, s, item, { ...d.lead, register: choice as Register }));
		case 'join': {
			if (!item || !d.lead) return false;
			if (choice === 'l') {
				c.data.tally.left++;
				return false;
			}
			return !(await addLead(c, s, item, choice === 'j' ? { ...d.lead, join: d.matches?.[0] ?? null } : { ...d.lead, separate: true, join: null }));
		}
		case 'clash-off': {
			if (!item?.clash) return false;
			if (choice !== 'y') {
				c.data.tally.left++;
				return false;
			}
			const n = await writeRow(c, s, [{ key: item.clash.key, suggestionId: item.clash.offId, status: 'OFF', line: `Off ${item.clash.label}` }]);
			if (n) c.ack.push(`Off: ${item.clash.label}`);
			return false;
		}
	}
	return false;
}

/** Accept all's adds: written now when nothing needs asking (a venue on file, its register known, no night there then). */
async function addLeadQuietly(c: Ctx, s: FlowSender, x: FlowItem): Promise<boolean> {
	const row = await suggestionOf(c, x.id);
	const n = (row?.payload as SuggestPayload | undefined)?.night;
	if (!row || !n?.venueId) return false;
	const v = await c.db.venue.findUnique({ where: { id: n.venueId }, select: { register: true, provisionalRegister: true } });
	if (!(v?.register ?? v?.provisionalRegister)) return false;
	const rule = n.repeat === 'weekly' ? standingRule('weekly', { day: n.day }) : null;
	const name = n.name?.trim() || defaultNightName({ lineup: s.kind === 'act' ? [s.name] : [], venueName: n.venueName, category: n.category });
	const there: VenueNight[] = clashes(await venueNights(c.week, c.db, n.venueId), n.venueId, rule && !('error' in rule) ? { rule, name } : { date: n.date, name });
	if (there.length) return false;
	return addLead(c, s, x, {});
}

// ─── The commands ────────────────────────────────────────────────────────

/** [Go through them]: the plan, frozen; then the first sender. Once per summary. */
export async function runGo(d: ReviewDeps, buttonId: string | null) {
	const db = d.db ?? prisma;
	const now = d.now ?? (() => new Date());
	const say = (text: string) => reply(db, d.send, d.reviewPhone, { text }, now());
	const fresh = await freshBatch(db, batchOfGo(buttonId), now());
	if (fresh.status !== 'ok') return say(STEP_OUT_OF_DATE).then(() => ({ status: 'out-of-date' as const }));
	const { batch, week } = fresh;
	const flowId = `flow_${batch.id}`;
	const existing = await db.inboxReviewStep.findUnique({ where: { id: flowId } });
	if (existing) return say(existing.answeredAt ? ALREADY_DONE : FLOW_RUNNING).then(() => ({ status: 'already' as const }));
	const { tap, also } = flowOrder(await flowPlan(week, db));
	// Locations from a number on exactly one venue: after that sender's items, or at the end.
	const pins = (await pendingLocations(db)).filter((o) => o.venues.length === 1).map((o): Entry => ({ t: 'pin', phone: o.phone, id: o.id, venueId: o.venues[0].id }));
	if (!tap.length && !also.length && !pins.length) return say(NOTHING_TO_GO_THROUGH).then(() => ({ status: 'nothing' as const }));
	const queue: Entry[] = tap.flatMap((s): Entry[] => [{ t: 'sender', phone: s.phone }, ...pins.filter((p) => p.phone === s.phone)]);
	queue.push(...pins.filter((p) => !tap.some((s) => s.phone === p.phone)));
	const data: FlowData = { week, senders: [...tap, ...also], also, queue, tally: noTally() };
	try {
		await db.inboxReviewStep.create({ data: { id: flowId, batchId: batch.id, kind: 'flow', data: data as never } });
	} catch {
		return say(FLOW_RUNNING).then(() => ({ status: 'already' as const })); // a second tap racing the first
	}
	const c: Ctx = { d, db, now, batchId: batch.id, flowId, data, week, ack: [] };
	await next(c);
	return { status: 'started' as const, flowId, senders: tap.length };
}

/** A tap answering a step: once; out of date after a newer read; then whatever comes next. */
export async function runAnswer(d: ReviewDeps, buttonId: string | null) {
	const db = d.db ?? prisma;
	const now = d.now ?? (() => new Date());
	const say = (text: string) => reply(db, d.send, d.reviewPhone, { text }, now());
	const a = answerOf(buttonId);
	const step = a ? await db.inboxReviewStep.findUnique({ where: { id: a.stepId }, include: { parent: true } }) : null;
	if (!a || !step || step.batchId !== a.batchId || !step.parent) return say(STEP_OUT_OF_DATE).then(() => ({ status: 'out-of-date' as const }));
	const fresh = await freshBatch(db, step.batchId, now());
	if (fresh.status !== 'ok' || step.parent.answer === 'stopped') return say(STEP_OUT_OF_DATE).then(() => ({ status: 'out-of-date' as const }));
	const sd = step.data as unknown as StepData;
	if (!sd.choices.includes(a.choice)) return say(STEP_OUT_OF_DATE).then(() => ({ status: 'out-of-date' as const }));
	// Taken once: a second tap (or a second delivery racing this one) finds it answered.
	const took = await db.inboxReviewStep.updateMany({ where: { id: step.id, answeredAt: null }, data: { answer: a.choice, answeredAt: now() } });
	if (!took.count) return say(STEP_ANSWERED).then(() => ({ status: 'already' as const }));
	const flow = await db.inboxReviewStep.findUniqueOrThrow({ where: { id: step.parent.id } });
	const c: Ctx = { d, db, now, batchId: step.batchId, flowId: flow.id, data: flow.data as unknown as FlowData, week: fresh.week, ack: [] };
	try {
		const asked = await answer(c, step, sd, a.choice);
		await db.inboxReviewStep.update({ where: { id: step.id }, data: { result: { ack: c.ack } as never } });
		if (asked) return save(c).then(() => ({ status: 'asked' as const }));
		await next(c);
		return { status: 'answered' as const };
	} catch (e) {
		console.error('whatsapp review flow: the answer failed', e);
		await save(c).catch(() => {});
		await say(`That didn’t go through — ${e instanceof Error ? e.message.slice(0, 200) : 'unknown error'}. Open the review: ${d.link(fresh.week)}`).catch(() => {});
		return { status: 'failed' as const };
	}
}
