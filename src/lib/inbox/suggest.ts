// Stage 2 on screen: a suggestion as the week review shows it, what it fills
// a row's choice with, when it's pre-ticked, and whether what was applied is
// the suggestion as made (ACCEPTED) or changed first (EDITED). Pure, and safe
// in the browser — the reading itself is server-only (lib/server/suggest/).

import type { Choice } from './weekreview.js';

export type SuggestAction = 'CONFIRM' | 'TIME' | 'PRICE' | 'LINEUP' | 'OFF' | 'REMOVE' | 'ADD' | 'OFFER' | 'FLYER_LEAD';
export type Confidence = 'EXACT' | 'LIKELY' | 'UNSURE';
export type SuggestStatus = 'OPEN' | 'ACCEPTED' | 'EDITED' | 'DISMISSED' | 'STALE';

export interface NewNight {
	venueId: string | null; //  matched in the register, else null: a new venue, a lead
	venueName: string; //       the register's name, or as written
	venueAsWritten: string;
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

const ROW: SuggestAction[] = ['CONFIRM', 'TIME', 'PRICE', 'LINEUP', 'OFF', 'REMOVE'];
/** Fills the row's action slot (the rest — an offer, a new night, a flyer — have their own forms). */
export const fillsRow = (s: Pick<SuggestionView, 'action' | 'key'>) => !!s.key && ROW.includes(s.action);

/** Pre-ticked only when EXACT and a plain Confirm. Everything else arrives filled but unticked. */
export const preTicked = (s: Pick<SuggestionView, 'action' | 'confidence' | 'status'>) => s.status === 'OPEN' && s.confidence === 'EXACT' && s.action === 'CONFIRM';

/** The value a row action carries, as the row's field holds it. */
export function valueOf(action: SuggestAction, p: SuggestPayload): string {
	if (action === 'TIME') return p.startTime ?? '';
	if (action === 'PRICE') return p.price ?? '';
	if (action === 'LINEUP') return (p.lineup ?? []).join(', ');
	return '';
}

/** The row's starting choice from an open suggestion; a stale or decided one fills nothing. */
export function choiceFrom(key: string, s: SuggestionView | null | undefined): Choice {
	if (!s || s.status !== 'OPEN' || !fillsRow(s)) return { key, action: null, value: '', scope: 'date', ticked: false, suggestionId: null };
	return { key, action: s.action as Choice['action'], value: valueOf(s.action, s.payload), scope: 'date', ticked: preTicked(s), suggestionId: s.id };
}

const norm = (v: string) =>
	v
		.split(',')
		.map((x) => x.trim().toLowerCase())
		.filter(Boolean)
		.join(',');
/** What was applied is the suggestion as made — the same action, value and (for a time) this week only — or it was changed first. */
export function appliedAs(s: { action: string; payload: unknown }, applied: { action: string; value: string; scope: 'date' | 'standing' }): 'ACCEPTED' | 'EDITED' {
	const same = s.action === applied.action && norm(valueOf(s.action as SuggestAction, s.payload as SuggestPayload)) === norm(applied.value) && applied.scope === 'date';
	return same ? 'ACCEPTED' : 'EDITED';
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
		case 'CONFIRM':
			return p.endTime ? `Confirm (ends ${p.endTime})` : 'Confirm';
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
