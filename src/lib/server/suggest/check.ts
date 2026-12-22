// The server's checks on what Claude returned, before anything is stored.
// Pure. A suggestion that fails is dropped into the notes as "couldn't use: …"
// — never stored as a suggestion, never applied. The rules are the week
// review's own (refusal), so a suggestion can only offer what a click could do.

import { addDays } from '../../build/week.js';
import { isoDay, DAYS } from '../../build/add.js';
import { formatPrices, parsePrices } from '../../build/import.js';
import { nameWords, nearVenues, sameVenue } from '../../build/import.js';
import { newVenueName, placeAgrees, placeText, townsIn, type PlacedVenue } from './place.js';
import { offerFrom } from '../../build/fact.js';
import { refusal, type Action, type NightRow, type Sender } from '../../inbox/weekreview.js';
import type { SuggestPayload } from '../../inbox/suggest.js';
import type { Confidence, RawOutput, RawSuggestion, SuggestActionName } from './schema.js';

export interface CheckContext {
	week: string;
	kind: 'act' | 'venue' | 'collector';
	sender: Sender | null; //  null for a collector
	nights: (NightRow & { ref: string })[];
	/** Every message Claude was shown, by ref: whose it was, its text (or caption), and its stored file if any. */
	messages: Map<string, { id: string; from: 'sender' | 'partyweya'; mediaId: string | null; text?: string | null }>;
	/** The register's venues, with where each is: a place named in a message must agree with the match (place.ts). */
	venues: (PlacedVenue & { id: string })[];
}

export interface Checked {
	action: SuggestActionName;
	key: string | null; //          the row's key (weekreview nightKey), null for ADD / FLYER_LEAD
	residencyId: string | null;
	occurrenceId: string | null;
	date: string | null;
	payload: SuggestPayload;
	confidence: Confidence;
	reason: string;
	evidenceMessageIds: string[];
}

/** Which actions a sender's word may suggest. A venue nobody's named on: leads only. */
export function allowedActions(kind: CheckContext['kind'], sender: Pick<Sender, 'via' | 'person'> | null): SuggestActionName[] {
	if (kind === 'collector') return ['FLYER_LEAD'];
	if (kind === 'act') return ['CONFIRM', 'TIME', 'LINEUP', 'OFF', 'REMOVE', 'ADD'];
	if (sender?.via !== 'contact' || !sender.person) return ['ADD'];
	return ['CONFIRM', 'TIME', 'PRICE', 'LINEUP', 'OFFER', 'OFF', 'ADD'];
}

const HHMM = /^([01]?\d|2[0-3])[:.]([0-5]\d)$/;
/** "9:30" → "09:30"; anything else → null. */
export const hhmm = (t: string | null | undefined) => {
	const m = (t ?? '').trim().match(HHMM);
	return m ? `${m[1].padStart(2, '0')}:${m[2]}` : null;
};
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const ROW_ACTIONS = new Set<SuggestActionName>(['CONFIRM', 'TIME', 'PRICE', 'LINEUP', 'OFF', 'REMOVE', 'OFFER']);
const LESS: Record<Confidence, number> = { EXACT: 0, LIKELY: 1, UNSURE: 2 };
const atMost = (c: Confidence, cap: Confidence): Confidence => (LESS[c] >= LESS[cap] ? c : cap);
const oneLine = (s: string) => {
	const t = s.replace(/\s+/g, ' ').trim();
	return t.length > 400 ? `${t.slice(0, 399).trimEnd()}…` : t;
};

const WORD: Record<SuggestActionName, string> = {
	CONFIRM: 'confirm',
	TIME: 'confirm + time',
	PRICE: 'set price',
	LINEUP: 'lineup',
	OFF: 'off this week',
	REMOVE: 'no longer plays here',
	ADD: 'add a night',
	OFFER: 'add offer',
	FLYER_LEAD: 'lead from this flyer'
};
const where = (n: NightRow) => `${DAYS[isoDay(n.date)].slice(0, 3)} ${n.venueName}`;

/** The venue a new night names: the list's name Claude matched, else the near-matcher's single match, else a new venue (a lead). */
function venueOf(night: { venueName: string; venueMatch: string | null }, venues: CheckContext['venues']) {
	const exact = night.venueMatch ? (sameVenue(night.venueMatch, venues) ?? null) : null;
	if (exact) return { venueId: exact.id, venueName: exact.name, guessed: false };
	const own = sameVenue(night.venueName, venues);
	if (own) return { venueId: own.id, venueName: own.name, guessed: false };
	const near = nearVenues(night.venueName, venues);
	if (near.length === 1) return { venueId: near[0].id, venueName: near[0].name, guessed: true };
	return { venueId: null, venueName: night.venueName.trim(), guessed: false };
}

/**
 * The places said for a new night's venue: the one the model gave, and any
 * upcountry town in the venue as written or on the evidence lines that name
 * it — found here, so the rule holds even when the model misses it.
 */
function placesSaid(night: { venueName: string; venuePlace?: string | null; date: string }, texts: string[]) {
	const word = nameWords(night.venueName)[0];
	const lines = word ? texts.flatMap((t) => t.split(/\n/)).filter((l) => placeText(l).includes(` ${word} `)) : [];
	// "Friday – Arrow's bar / Saturday – Arrows bar Hoima": the line for the night's own day, when one says its day.
	const day = DAYS[isoDay(night.date)].toLowerCase();
	const own = lines.filter((l) => new RegExp(String.raw` (?:${day}|${day.slice(0, 3)}) `).test(placeText(l)));
	const saidOn = own.length ? own : lines;
	const said = [night.venuePlace?.trim() ?? '', ...townsIn(night.venueName), ...saidOn.flatMap(townsIn)].filter(Boolean);
	return [...new Map(said.map((p) => [placeText(p), p])).values()];
}

export function checkOutput(out: RawOutput, ctx: CheckContext): { kept: Checked[]; notes: string[] } {
	const notes = out.forYsm.map(oneLine).filter(Boolean);
	const kept: Checked[] = [];
	const allowed = allowedActions(ctx.kind, ctx.sender);
	const nightsByRef = new Map(ctx.nights.map((n) => [n.ref.toUpperCase(), n]));
	const weekEnd = addDays(ctx.week, 6);
	const slotTaken = new Set<string>(); // one row action per night; an offer is its own

	for (const s of out.suggestions) {
		const night = s.target ? nightsByRef.get(s.target.trim().toUpperCase()) : undefined;
		const label = `${WORD[s.action] ?? s.action}${night ? ` ${where(night)}` : s.payload.night ? ` ${s.payload.night.venueName} ${s.payload.night.date}` : ''}`;
		const r = checkOne(s, night, ctx, allowed, weekEnd);
		if ('no' in r) {
			notes.push(`couldn't use: ${label} — ${r.no}`);
			continue;
		}
		if (r.key && r.action !== 'OFFER') {
			if (slotTaken.has(r.key)) {
				notes.push(`couldn't use: ${label} — another suggestion already fills that night (${oneLine(s.reason)})`);
				continue;
			}
			slotTaken.add(r.key);
		}
		const { note, ...k } = r;
		if (note) notes.push(note);
		kept.push(k);
	}
	return { kept, notes };
}

/**
 * A price as the register writes it, one part per tier ("Adults 125K; Kids 4–10 75K",
 * "Entry 20K; Table of 8 300K") — read by the one parser the Set price form and
 * /add/import use, and written back the same way. Null when it doesn't parse.
 */
function priceOf(v: string | null): string | null {
	const t = (v ?? '').trim();
	if (!t) return null;
	const read = parsePrices(t);
	return read.bad.length || !read.prices.length ? null : formatPrices(read.prices);
}

function checkOne(
	s: RawSuggestion,
	night: (NightRow & { ref: string }) | undefined,
	ctx: CheckContext,
	allowed: SuggestActionName[],
	weekEnd: string
): (Checked & { note?: string }) | { no: string } {
	if (!allowed.includes(s.action))
		return {
			no:
				ctx.kind === 'venue' && allowed.length === 1
					? 'this number isn’t attached by hand with a person, so its word only adds leads'
					: `${ctx.kind === 'collector' ? 'a collector' : `${ctx.kind === 'act' ? 'an act' : 'a venue'}`} can’t ${WORD[s.action]}`
		};

	// Evidence: messages from the sender in this thread — our own echoes are context, never evidence.
	const evidence = [...new Set(s.evidence.map((e) => e.trim().toUpperCase()))]
		.map((ref) => ctx.messages.get(ref))
		.filter((m): m is NonNullable<typeof m> => !!m && m.from === 'sender')
		.map((m) => m.id);
	let confidence = s.confidence;
	let reason = oneLine(s.reason);
	if (!reason) return { no: 'no reason given' };
	const p = s.payload;
	const payload: SuggestPayload = {};

	if (ROW_ACTIONS.has(s.action)) {
		if (!s.target) return { no: 'no night named' };
		if (!night) return { no: `${s.target} isn’t one of their nights this week` };
		if (night.state === 'off' && s.action !== 'CONFIRM') return { no: 'that night is already off this week' };
		if (s.action !== 'OFFER') {
			const no = ctx.sender ? refusal(ctx.sender, night, s.action as Action) : 'not a sender who settles nights';
			if (no) return { no };
		} else {
			if (ctx.sender?.kind !== 'venue' || night.venueId !== ctx.sender.id) return { no: 'offers are the venue’s own to say' };
		}
		if (!evidence.length) return { no: 'no message of theirs given as evidence' };

		switch (s.action) {
			case 'TIME': {
				const start = hhmm(p.startTime);
				if (!start) return { no: `“${p.startTime ?? ''}” isn’t a time` };
				const end = p.endTime ? hhmm(p.endTime) : null;
				if (p.endTime && !end) return { no: `“${p.endTime}” isn’t an end time` };
				// The time they gave is the one on file: a plain confirm.
				if (start === night.startTime) {
					return { ...base(night, 'CONFIRM', confidence, reason, evidence), payload: end ? { endTime: end } : {} };
				}
				Object.assign(payload, { startTime: start }, end && { endTime: end });
				break;
			}
			case 'CONFIRM': {
				const end = p.endTime ? hhmm(p.endTime) : null;
				if (end) payload.endTime = end;
				break;
			}
			case 'PRICE': {
				const price = priceOf(p.price);
				if (!price) return { no: `“${p.price ?? ''}” isn’t a price` };
				payload.price = price;
				break;
			}
			case 'LINEUP': {
				const lineup = [...new Set(p.lineup.map((n) => n.trim()).filter(Boolean))];
				if (!lineup.length) return { no: 'no names for the lineup' };
				payload.lineup = lineup;
				break;
			}
			case 'OFFER': {
				if (!p.offer) return { no: 'no offer given' };
				const o = offerFrom({ ...p.offer, scope: night.residencyId ? p.offer.scope : 'date' });
				if ('error' in o) return { no: o.error };
				if (o.until && o.until < night.date) return { no: `the offer ends ${o.until}, before the night` };
				payload.offer = o;
				break;
			}
		}
		return { ...base(night, s.action, confidence, reason, evidence), payload };
	}

	// A new night (ADD), or a collector's flyer (FLYER_LEAD): no row, the night in the payload.
	const n = p.night;
	if (!n) return { no: 'no night described' };
	if (!DATE.test(n.date) || Number.isNaN(Date.parse(n.date))) return { no: `“${n.date}” isn’t a date` };
	if (n.date < ctx.week) return { no: `${n.date} is before this week` };
	const outside = n.date > weekEnd;
	if (s.action === 'ADD' && outside) confidence = 'UNSURE'; // rule: outside the week, a lead, unsure
	let venue = venueOf(n, ctx.venues);
	if (venue.guessed) confidence = atMost(confidence, 'LIKELY');
	// A place named in the message must agree with the venue matched: "Arrows bar Hoima" isn't a Kampala Arrow's Bar.
	if (venue.venueId) {
		const matched = ctx.venues.find((v) => v.id === venue.venueId)!;
		const texts = evidence.map((id) => [...ctx.messages.values()].find((m) => m.id === id)?.text ?? '').filter(Boolean);
		const place = placesSaid(n, texts).find((p) => placeAgrees(p, matched) === false);
		if (place) {
			venue = { venueId: null, venueName: newVenueName(n.venueName, place), guessed: false };
			confidence = 'UNSURE';
			reason = oneLine(`${reason} Looked like ${matched.name}${matched.zone ? ` (${matched.zone})` : ''}, but the message says ${place} — added as a new venue.`);
		}
	}
	if (ctx.kind === 'venue' && venue.venueId !== ctx.sender!.id) return { no: `a venue adds nights at its own venue only (named ${n.venueName})` };
	const start = p.startTime ? hhmm(p.startTime) : null;
	if (p.startTime && !start) return { no: `“${p.startTime}” isn’t a time` };
	const end = p.endTime ? hhmm(p.endTime) : null;
	// A price that doesn't read is left out — the night itself still stands.
	const price = priceOf(p.price);
	const note = p.price?.trim() && !price ? `${WORD[s.action]} ${n.venueName} ${n.date}: price “${oneLine(p.price)}” left out — not readable` : undefined;
	let flyerMessageId: string | null = null;
	if (s.action === 'FLYER_LEAD') {
		const f = p.flyer ? ctx.messages.get(p.flyer.trim().toUpperCase()) : undefined;
		if (!f || f.from !== 'sender' || !f.mediaId) return { no: 'no stored flyer of theirs named' };
		flyerMessageId = f.id;
		if (!evidence.includes(f.id)) evidence.unshift(f.id);
	}
	if (!evidence.length) return { no: 'no message of theirs given as evidence' };
	const acts = [...new Set(n.acts.map((a) => a.trim()).filter(Boolean))];
	// An offer the flyer shows: with the new lead (the flyer form's own offer field).
	let offer: SuggestPayload['offer'];
	if (p.offer) {
		const o = offerFrom({ ...p.offer, scope: 'date' });
		if (!('error' in o)) offer = o;
	}
	Object.assign(payload, {
		night: {
			venueId: venue.venueId,
			venueName: venue.venueName,
			venueAsWritten: n.venueName.trim(),
			date: n.date,
			repeat: n.repeat === 'weekly' ? 'weekly' : 'once',
			day: isoDay(n.date),
			name: n.name?.trim() || null,
			acts: ctx.kind === 'act' && !acts.length && ctx.sender ? [ctx.sender.name] : acts,
			category: n.category,
			// A lead, not confirmed: a venue nobody's sure of, a date outside the week, a flyer — or any venue's word.
			lead: s.action === 'FLYER_LEAD' || ctx.kind !== 'act' || !venue.venueId || outside,
			outsideWeek: outside
		},
		...(start && { startTime: start }),
		...(end && { endTime: end }),
		...(price && { price }),
		...(offer && { offer }),
		...(flyerMessageId && { flyerMessageId, mediaId: ctx.messages.get(p.flyer!.trim().toUpperCase())!.mediaId })
	});
	return { action: s.action, key: null, residencyId: null, occurrenceId: null, date: n.date, payload, confidence, reason, evidenceMessageIds: evidence, ...(note && { note }) };
}

const base = (night: NightRow, action: SuggestActionName, confidence: Confidence, reason: string, evidence: string[]) => ({
	action,
	key: night.key,
	residencyId: night.residencyId,
	occurrenceId: night.residencyId ? null : night.occurrenceId,
	date: night.date,
	confidence,
	reason,
	evidenceMessageIds: evidence
});

