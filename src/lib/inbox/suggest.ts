// Stage 2 on screen: a suggestion as the week review shows it, what it fills
// a row's choice with, when it's pre-ticked, and whether what was applied is
// the suggestion as made (ACCEPTED) or changed first (EDITED). Pure, and safe
// in the browser — the reading itself is server-only (lib/server/suggest/).

import { noChoice, type Choice, type Planned, type Status } from './weekreview.js';

export type SuggestAction = 'CONFIRM' | 'TIME' | 'PRICE' | 'LINEUP' | 'OFF' | 'REMOVE' | 'ADD' | 'OFFER' | 'FLYER_LEAD';
export type Confidence = 'EXACT' | 'LIKELY' | 'UNSURE';
export type SuggestStatus = 'OPEN' | 'ACCEPTED' | 'EDITED' | 'DISMISSED' | 'STALE';

export interface NewNight {
	venueId: string | null; //  matched in the register, else null: a new venue, a lead
	venueName: string; //       the register's name, or as written
	venueAsWritten: string;
	place?: string | null; //   the town or area the message named for it ("Kololo"): matching only
	location?: string | null; // where the sender said it is, in their own words: a new venue's location (what its pin is found from)
	guessed?: boolean; //       the venue is the near-matcher's one guess, not a name on the list: asked before it's used
	date: string;
	repeat: 'once' | 'weekly';
	day: number; //             ISO weekday of `date`
	name: string | null;
	acts: string[];
	category: string | null;
	lead: boolean; //           saved as a lead, not confirmed
	outsideWeek: boolean;
}
export interface SuggestPayload {
	startTime?: string;
	endTime?: string;
	price?: string;
	lineup?: string[];
	offer?: { kind: string; label: string; condition: string | null; until: string | null; scope: 'date' | 'weekly' };
	night?: NewNight;
	flyerMessageId?: string;
	mediaId?: string | null;
}

export interface SuggestionView {
	id: string;
	contactPhone: string;
	key: string | null; //      the row it fills; null: a new night or a flyer
	action: SuggestAction;
	payload: SuggestPayload;
	confidence: Confidence;
	reason: string;
	evidence: { id: string; at: string }[]; // the messages, with their times ("from: Mon 09:12")
	status: SuggestStatus;
}

/** A run as the block shows it: its notes, whether it failed, and whether the sender has written since. */
export interface RunView {
	id: string;
	at: string;
	notes: string[];
	error: string | null;
	stale: boolean; //          newer messages than the run read
	mediaOmitted: number;
}

const ROW: SuggestAction[] = ['CONFIRM', 'TIME', 'PRICE', 'LINEUP', 'OFF', 'REMOVE', 'OFFER'];
/** Fills a row: its status, its details. (A new night and a flyer have their own forms.) Before 22 Dec a time, a price, a lineup or an offer came as its own suggestion: each still fills its detail. */
export const fillsRow = (s: Pick<SuggestionView, 'action' | 'key'>) => !!s.key && ROW.includes(s.action);

/** The details a suggestion carries: a time, a price, a lineup, an offer. */
export const hasDetails = (p: SuggestPayload) => !!(p.startTime || p.endTime || p.price || p.lineup?.length || p.offer);

/** Pre-ticked only when EXACT and a plain Confirm — no new time, price, lineup or offer. Everything else arrives filled but unticked, to be seen first. */
export const preTicked = (s: Pick<SuggestionView, 'action' | 'confidence' | 'status' | 'payload'>) =>
	s.status === 'OPEN' && s.confidence === 'EXACT' && s.action === 'CONFIRM' && !hasDetails(s.payload ?? {});

/** What a suggestion proposes for a row: a status, and with a Confirm its details. A lone detail (the older shape) is a Confirm with it. */
export function proposed(s: { action: string; payload: unknown }): { status: Status | null; payload: SuggestPayload } {
	const p = (s.payload ?? {}) as SuggestPayload;
	if (s.action === 'OFF' || s.action === 'REMOVE') return { status: s.action, payload: {} };
	if (['CONFIRM', 'TIME', 'PRICE', 'LINEUP', 'OFFER'].includes(s.action)) return { status: 'CONFIRM', payload: p };
	return { status: null, payload: {} };
}

/**
 * The row's starting choice from its open suggestions (one, now; several from
 * before 22 Dec): the status from the first that has one, each detail from the
 * suggestion that gave it. A stale or decided one fills nothing.
 */
export function choiceFrom(key: string, list: SuggestionView | SuggestionView[] | null | undefined): Choice {
	const c = noChoice(key);
	const open = (Array.isArray(list) ? list : list ? [list] : []).filter((s) => s.status === 'OPEN' && fillsRow(s));
	if (!open.length) return c;
	const lead = open.find((s) => s.action === 'CONFIRM' || s.action === 'OFF' || s.action === 'REMOVE') ?? open[0];
	c.status = proposed(lead).status;
	c.suggestionId = lead.id;
	if (c.status === 'CONFIRM')
		for (const s of open) {
			const p = proposed(s).payload;
			if ((p.startTime || p.endTime) && !c.time.suggestionId) c.time = { start: p.startTime ?? '', end: p.endTime ?? '', scope: 'date', suggestionId: s.id };
			if (p.price && !c.price.suggestionId) c.price = { value: p.price, suggestionId: s.id };
			if (p.lineup?.length && !c.lineup.suggestionId) c.lineup = { value: p.lineup.join(', '), suggestionId: s.id };
			if (p.offer && !c.offer.suggestionId)
				c.offer = { kind: p.offer.kind, label: p.offer.label, condition: p.offer.condition ?? '', until: p.offer.until ?? '', scope: p.offer.scope, suggestionId: s.id };
		}
	c.ticked = open.length === 1 && preTicked(lead);
	return c;
}

const norm = (v: string) =>
	v
		.split(/[,;]/)
		.map((x) => x.trim().replace(/\s+/g, ' ').toLowerCase())
		.filter(Boolean)
		.join(',');
type PartName = 'STATUS' | 'TIME' | 'PRICE' | 'LINEUP' | 'OFFER';
/** Whether a part was applied as the suggestion made it (ACCEPTED) or changed first (EDITED). */
export function partAs(s: { action: string; payload: unknown }, part: PartName, applied: Planned): 'ACCEPTED' | 'EDITED' {
	const { status, payload: p } = proposed(s);
	const same = (() => {
		switch (part) {
			case 'STATUS':
				return status === applied.status;
			case 'TIME':
				return !!applied.time && (p.startTime ?? null) === applied.time.start && (p.endTime ?? null) === applied.time.end && applied.time.scope === 'date';
			case 'PRICE':
				return !!applied.price && norm(p.price ?? '') === norm(applied.price.value);
			case 'LINEUP':
				return !!applied.lineup && norm((p.lineup ?? []).join(',')) === norm(applied.lineup.names.join(','));
			case 'OFFER': {
				const o = applied.offer;
				return !!o && !!p.offer && p.offer.kind === o.kind && p.offer.label === o.label && (p.offer.condition ?? '') === o.condition && (p.offer.until ?? '') === o.until && p.offer.scope === o.scope;
			}
		}
	})();
	return same ? 'ACCEPTED' : 'EDITED';
}

/**
 * The suggestion as a whole: ACCEPTED only if every part it proposed was
 * applied as proposed — a detail cleared before Apply makes it EDITED too.
 */
export function suggestionAs(s: { id: string; action: string; payload: unknown }, applied: Planned): 'ACCEPTED' | 'EDITED' {
	const { status, payload: p } = proposed(s);
	if (status !== applied.status) return 'EDITED';
	const parts: PartName[] = [];
	if (s.action === 'CONFIRM' || s.action === 'OFF' || s.action === 'REMOVE') parts.push('STATUS');
	if (status === 'CONFIRM') {
		if (p.startTime || p.endTime) parts.push('TIME');
		if (p.price) parts.push('PRICE');
		if (p.lineup?.length) parts.push('LINEUP');
		if (p.offer) parts.push('OFFER');
	}
	const cites: Record<PartName, string | null | undefined> = {
		STATUS: applied.suggestionId,
		TIME: applied.time?.suggestionId,
		PRICE: applied.price?.suggestionId,
		LINEUP: applied.lineup?.suggestionId,
		OFFER: applied.offer?.suggestionId
	};
	return parts.every((part) => cites[part] === s.id && partAs(s, part, applied) === 'ACCEPTED') ? 'ACCEPTED' : 'EDITED';
}

const WORD: Record<SuggestAction, string> = {
	CONFIRM: 'Confirm',
	TIME: 'Confirm + time',
	PRICE: 'Set price',
	LINEUP: 'Lineup',
	OFF: 'Off this week',
	REMOVE: 'No longer plays here',
	ADD: 'Add a night',
	OFFER: 'Add offer',
	FLYER_LEAD: 'Lead from this flyer'
};
/** The chip: "Confirm + time 20:00 – 23:00", "Add offer: Half-price cocktails, before 9pm". */
export function chip(s: Pick<SuggestionView, 'action' | 'payload'>): string {
	const p = s.payload;
	switch (s.action) {
		case 'TIME':
			return `${WORD.TIME} ${p.startTime}${p.endTime ? ` – ${p.endTime}` : ''}`;
		case 'CONFIRM': {
			// One suggestion per night: the confirm, and what comes with it.
			const time = p.startTime || p.endTime ? `${p.startTime ?? 'as on file'}${p.endTime ? ` – ${p.endTime}` : ''}` : null;
			const offer = p.offer ? `offer: ${p.offer.kind === 'THEME' ? 'Theme: ' : ''}${p.offer.label}${p.offer.condition ? `, ${p.offer.condition}` : ''}` : null;
			const parts = [time, p.price, p.lineup?.length ? `lineup: ${p.lineup.join(', ')}` : null, offer].filter(Boolean);
			return parts.length ? `Confirm · ${parts.join(' · ')}` : 'Confirm';
		}
		case 'PRICE':
			return `${WORD.PRICE}: ${p.price}`;
		case 'LINEUP':
			return `${WORD.LINEUP}: ${(p.lineup ?? []).join(', ')}`;
		case 'OFFER':
			return `${WORD.OFFER}: ${p.offer?.kind === 'THEME' ? 'Theme: ' : ''}${p.offer?.label}${p.offer?.condition ? `, ${p.offer.condition}` : ''}${p.offer?.scope === 'weekly' ? ' — every week' : ''}${p.offer?.until ? `, until ${p.offer.until}` : ''}`;
		case 'ADD':
		case 'FLYER_LEAD': {
			const n = p.night!;
			const what = n.name ?? (n.acts.length ? n.acts.join(', ') : 'a night');
			const time = p.startTime ? ` ${p.startTime}${p.endTime ? `–${p.endTime}` : ''}` : '';
			return `${WORD[s.action]}: ${what} at ${n.venueName}${n.venueId ? '' : ' (new venue)'}, ${n.repeat === 'weekly' ? 'weekly from ' : ''}${n.date}${time}${p.price ? ` · ${p.price}` : ''}${n.lead ? ' · a lead' : ''}`;
		}
		default:
			return WORD[s.action];
	}
}
export const actionName = (a: SuggestAction) => WORD[a];

/** The footer: this week's runs, tokens, estimated cost, and what became of the suggestions. */
export interface WeekTally {
	runs: number;
	failed: number;
	inputTokens: number; //   all input, cached or not
	outputTokens: number;
	costUsd: number;
	open: number;
	accepted: number;
	edited: number;
	dismissed: number;
	stale: number;
}
export const tallyLine = (t: WeekTally) =>
	`This week: ${t.runs} read${t.runs === 1 ? '' : 's'}${t.failed ? ` (${t.failed} failed)` : ''} · ${t.inputTokens.toLocaleString('en-GB')} tokens in, ${t.outputTokens.toLocaleString('en-GB')} out · about $${t.costUsd.toFixed(2)} · suggestions: ${t.accepted} accepted, ${t.edited} edited, ${t.dismissed} dismissed, ${t.open} open${t.stale ? `, ${t.stale} stale` : ''}`;

/** One of the footer's last reads (MorningView from lib/server/suggest/readweek.ts), as the footer says it. */
export interface MorningLineIn {
	kind?: 'morning' | 'catch-up' | 'whatsapp';
	at: string;
	read: number;
	costUsd: number;
	failed: { phone: string; error: string }[];
	left: string[];
	stoppedBy: 'time' | 'cost' | null;
	error: string | null;
}
const LABEL = { morning: 'Morning read', 'catch-up': 'Catch-up', whatsapp: 'WhatsApp review' } as const;
const atKampala = (iso: string) =>
	new Date(iso).toLocaleString('en-GB', { timeZone: 'Africa/Kampala', weekday: 'short', hour: '2-digit', minute: '2-digit', hour12: false }).replace(',', '');
export function morningLine(m: MorningLineIn, nameOf: (phone: string) => string = (p) => p): { line: string; failed: boolean; partial: string | null } {
	const failures = m.failed.map((f) => `${nameOf(f.phone)}: ${f.error}`).join('; ');
	const partial = m.left.length
		? `${m.left.length} sender${m.left.length === 1 ? '' : 's'} still unread${m.stoppedBy === 'cost' ? ' — stopped at the $2 cap' : m.stoppedBy === 'time' ? ' — out of time' : ''}`
		: null;
	const label = LABEL[m.kind ?? 'morning'];
	if (m.error || (!m.read && m.failed.length)) return { line: `${label} failed — Read replies to retry · ${m.error ?? failures}`, failed: true, partial };
	if (!m.read && !partial) return { line: `${label} · ${atKampala(m.at)} · nothing new`, failed: false, partial: null };
	const line = `${label} · ${atKampala(m.at)} · ${m.read} sender${m.read === 1 ? '' : 's'} · $${m.costUsd.toFixed(2)}`;
	return { line: failures ? `${line} · couldn’t read ${failures}` : line, failed: !!failures, partial };
}
