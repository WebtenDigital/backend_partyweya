// The WhatsApp review, step 2, as words: [Go through them] — the week's open
// suggestions, one sender at a time, each answered by a tap. Pure: who comes
// first, what each line says, which items [Accept all] takes, each message's
// buttons and the closing tally. The work is lib/server/wa-flow.ts.
//
// Nothing here writes. A button's id names its read batch and the step it
// answers (a stored InboxReviewStep: which sender or suggestion it stands
// for), so a second tap finds the step answered and a tap from an older read
// finds its batch out of date.

import { dayLabel } from '../build/search.js';
import { addDays } from '../build/week.js';
import { bills, inRotation, type NightRow, type Sender } from './weekreview.js';
import { actionName, type SuggestionView } from './suggest.js';
import { REGISTER_LABEL } from '../build/roundup.js';
import { nameWords, nearVenues } from '../build/import.js';
import { placeAgrees } from '../server/suggest/place.js';

// ─── Ids ─────────────────────────────────────────────────────────────────

export const GO_PREFIX = 'go:';
export const goButtonId = (batchId: string) => `${GO_PREFIX}${batchId}`;
export const batchOfGo = (id: string | null | undefined) => (id?.startsWith(GO_PREFIX) ? id.slice(GO_PREFIX.length) || null : null);
export const GO_TITLE = 'Go through them';

/** An answer: rv:<batch>:<step>:<choice>. */
export const ANSWER_PREFIX = 'rv:';
export const answerId = (batchId: string, stepId: string, choice: string) => `${ANSWER_PREFIX}${batchId}:${stepId}:${choice}`;
export function answerOf(id: string | null | undefined): { batchId: string; stepId: string; choice: string } | null {
	if (!id?.startsWith(ANSWER_PREFIX)) return null;
	const [batchId, stepId, choice] = id.slice(ANSWER_PREFIX.length).split(':');
	return batchId && stepId && choice ? { batchId, stepId, choice } : null;
}

// ─── What each sender has ────────────────────────────────────────────────

export type ItemKind = 'confirm' | 'add' | 'off' | 'remove' | 'clash';
export interface FlowItem {
	id: string; //                   the suggestion (a clash: its ADD)
	kind: ItemKind;
	key: string | null; //           the night it settles (a confirm, an off, a "no longer plays"); null for a new night
	line: string; //                 "Confirm Thu 31 Dec Belle Ville 21:00"
	date: string;
	inAll: boolean; //               [Accept all] takes it: an EXACT or LIKELY confirm or add, never an off, a "no longer plays" or a clash
	/** A clash: the register's night that date, and the act's own OFF on it if the read made one (folded in, not asked apart). */
	clash?: { key: string; label: string; venueName: string; billsThisAct: boolean; billing: string[]; offId: string | null };
}
export interface FlowSender {
	phone: string;
	name: string;
	kind: 'act' | 'venue' | 'collector';
	names: string[]; //              an act's billing names
	items: FlowItem[];
	notes: string[]; //              plain text under the lines: the read's notes, flyers to log on the page
}

const time = (t: string | null | undefined) => (t ? ` ${t}` : '');
const TIER: Record<string, number> = { EXACT: 0, LIKELY: 1, UNSURE: 2 };

/** One night's line, as the sender message lists it. */
export function itemLine(kind: ItemKind, s: SuggestionView, row: NightRow | null, actName: string, clash?: FlowItem['clash']): string {
	const p = s.payload ?? {};
	if (kind === 'confirm' && row) {
		const extra = [p.price ? p.price : null, p.lineup?.length ? `with ${p.lineup.join(', ')}` : null, p.offer ? p.offer.label : null].filter(Boolean);
		return `Confirm ${dayLabel(row.date)} ${row.venueName}${time(p.startTime ?? row.startTime)}${p.endTime ? `–${p.endTime}` : ''}${extra.length ? ` · ${extra.join(' · ')}` : ''}${s.confidence === 'UNSURE' ? ' (unsure)' : ''}`;
	}
	if (kind === 'off' && row) return `Off ${dayLabel(row.date)} ${row.venueName}`;
	if (kind === 'remove' && row) return `No longer plays ${row.eventName} at ${row.venueName}`;
	const n = p.night!;
	if (kind === 'clash' && clash)
		return `${actName} says ${dayLabel(n.date)} ${n.venueAsWritten}${time(p.startTime)}; register has ${clash.venueName}${clash.billsThisAct ? '' : ` (billing ${clash.billing.join(', ') || 'nobody'})`}`;
	const where = n.guessed ? `${n.venueAsWritten} (lead — ${n.venueName}?)` : `${n.venueName}${time(p.startTime)} (lead${n.venueId ? '' : ', new venue'})`;
	return `Add ${dayLabel(n.date)} ${n.guessed ? `${n.venueAsWritten}${time(p.startTime)} (lead — ${n.venueName}?)` : where}${s.confidence === 'UNSURE' ? ' — unsure' : ''}`;
}

/**
 * A clash: an act's new night on a date the register has them elsewhere — on
 * their own night there (its OFF folded in), or on a night whose acts take
 * turns that bills another act that date. Only inside the week.
 */
function clashOf(s: SuggestionView, sender: Pick<Sender, 'kind' | 'names'>, own: NightRow[], week: NightRow[], open: SuggestionView[]): FlowItem['clash'] | undefined {
	const n = s.payload?.night;
	if (sender.kind !== 'act' || !n || n.outsideWeek) return;
	const mine = own.find((r) => r.date === n.date && r.state !== 'off' && r.venueId !== n.venueId);
	if (mine) {
		const off = open.find((x) => x.key === mine.key && x.action === 'OFF');
		return { key: mine.key, label: `${dayLabel(mine.date)} ${mine.venueName}`, venueName: mine.venueName, billsThisAct: true, billing: mine.lineup, offId: off?.id ?? null };
	}
	const turn = week.find((r) => r.date === n.date && r.state !== 'off' && r.venueId !== n.venueId && inRotation(r, sender.names) && !bills(r, sender.names));
	if (turn) return { key: turn.key, label: `${dayLabel(turn.date)} ${turn.venueName}`, venueName: turn.venueName, billsThisAct: false, billing: turn.lineup, offId: null };
}

export interface PlanIn {
	sender: Pick<Sender, 'phone' | 'name' | 'kind' | 'names'> | { phone: string; name: string; kind: 'collector'; names: string[] };
	rows: NightRow[]; //               the sender's own nights this week (their block)
	week: NightRow[]; //               every night this week: a turn-taking night billing another act that date
	suggestions: SuggestionView[]; //  theirs, as shown
	notes: string[]; //                their read's notes, when they still stand (attentionOf's `note`)
	refused?: (row: NightRow, s: SuggestionView) => string | null; // a row this sender's word can't settle: listed, never offered
}

/** One sender's open suggestions as the flow offers them; null if nothing of theirs is open. */
export function senderPlan(i: PlanIn): FlowSender | null {
	const open = i.suggestions.filter((s) => s.status === 'OPEN');
	const notes = [...i.notes];
	const items: FlowItem[] = [];
	const folded = new Set<string>();
	const flyers: string[] = [];
	const rowOf = (s: SuggestionView) => (s.key ? (i.rows.find((r) => r.key === s.key) ?? null) : null);
	for (const s of open) {
		if (s.action !== 'ADD') continue;
		const clash = i.sender.kind === 'collector' ? undefined : clashOf(s, i.sender, i.rows, i.week, open);
		if (!clash) continue;
		if (clash.offId) folded.add(clash.offId);
		items.push({ id: s.id, kind: 'clash', key: null, date: s.payload.night!.date, line: itemLine('clash', s, null, i.sender.name, clash), inAll: false, clash });
	}
	for (const s of open) {
		if (folded.has(s.id) || items.some((x) => x.id === s.id)) continue;
		if (s.action === 'FLYER_LEAD') {
			const n = s.payload?.night;
			flyers.push(n ? `${dayLabel(n.date)} ${n.venueName}` : 'a night');
			continue;
		}
		const row = rowOf(s);
		const kind: ItemKind | null =
			s.action === 'ADD' ? 'add' : s.action === 'OFF' ? 'off' : s.action === 'REMOVE' ? 'remove' : ['CONFIRM', 'TIME', 'PRICE', 'LINEUP', 'OFFER'].includes(s.action) ? 'confirm' : null;
		if (!kind || (kind !== 'add' && !row)) {
			notes.push(`${actionName(s.action)}: on the page.`);
			continue;
		}
		const no = row && i.refused?.(row, s);
		if (no) {
			notes.push(`${itemLine(kind, s, row, i.sender.name)} — ${no}`);
			continue;
		}
		items.push({ id: s.id, kind, key: s.key, date: row?.date ?? s.payload.night!.date, line: itemLine(kind, s, row, i.sender.name), inAll: (kind === 'confirm' || kind === 'add') && TIER[s.confidence] <= 1 });
	}
	if (flyers.length) notes.push(`${flyers.length} flyer${flyers.length === 1 ? '' : 's'} for Lead from this flyer / Skip, on the page: ${flyers.join('; ')}.`);
	if (!items.length && !notes.length) return null;
	// Accept all's first, by date; then what's asked on its own: offs, "no longer plays", clashes, anything unsure.
	const rank = (x: FlowItem) => (x.inAll ? 0 : x.kind === 'off' || x.kind === 'remove' ? 1 : x.kind === 'clash' ? 2 : 3);
	items.sort((a, b) => rank(a) - rank(b) || a.date.localeCompare(b.date));
	return { phone: i.sender.phone, name: i.sender.name, kind: i.sender.kind, names: i.sender.names, items, notes };
}

/** Clashes first; then by how much is open, most first; then by name. Senders with nothing to tap go in the closing "Also". */
export function flowOrder(senders: FlowSender[]): { tap: FlowSender[]; also: FlowSender[] } {
	const tap = senders.filter((s) => s.items.length);
	const clash = (s: FlowSender) => (s.items.some((x) => x.kind === 'clash') ? 0 : 1);
	tap.sort((a, b) => clash(a) - clash(b) || b.items.length - a.items.length || a.name.localeCompare(b.name, 'en', { sensitivity: 'base' }));
	return { tap, also: senders.filter((s) => !s.items.length).sort((a, b) => a.name.localeCompare(b.name, 'en', { sensitivity: 'base' })) };
}

// ─── The messages ────────────────────────────────────────────────────────

export interface Button {
	choice: string;
	title: string; // 20 characters at most
}

const BODY = 1000; // WhatsApp's 1024, with room for the ack line

function clip(lines: string[], max = BODY) {
	const out: string[] = [];
	let n = 0;
	for (const l of lines) {
		if (n + l.length + 1 > max) {
			out.push('… more on the page.');
			break;
		}
		out.push(l);
		n += l.length + 1;
	}
	return out.join('\n');
}

export const ALL_CHOICE = 'all';
export const senderButtons = (s: FlowSender): Button[] => {
	const all = s.items.filter((x) => x.inAll).length;
	return [...(all ? [{ choice: ALL_CHOICE, title: `Accept all (${all})` }] : []), { choice: 'one', title: 'One by one' }, { choice: 'skip', title: 'Skip sender' }];
};

export function senderText(s: FlowSender, ack: string[] = []) {
	const lines = [...ack.map((a) => `✓ ${a}`), ...(ack.length ? [''] : []), `${s.name} · ${s.items.length}`, ...s.items.map((x) => `• ${x.line}`)];
	if (s.notes.length) lines.push('', ...s.notes);
	return clip(lines);
}

/** A suggestion's own message: the question, and its buttons. */
export function itemMessage(s: Pick<FlowSender, 'name' | 'kind'>, x: FlowItem): { text: string; buttons: Button[] } {
	const actKind = s.kind;
	switch (x.kind) {
		case 'confirm':
			return { text: `${s.name}: ${x.line}?`, buttons: [{ choice: 'c', title: 'Confirm' }, LEAVE] };
		case 'add':
			return { text: `${s.name}: ${x.line}?`, buttons: [{ choice: 'a', title: 'Add as lead' }, LEAVE] };
		case 'off':
			return { text: `Mark ${x.line.replace(/^Off /, '')} off${actKind === 'act' ? ` for ${s.name}` : ''}?`, buttons: YES_NO };
		case 'remove':
			return { text: `${s.name}: ${x.line.replace(/^No longer plays/, 'no longer plays')} — take them off its lineup for good?`, buttons: YES_NO };
		case 'clash':
			return {
				text: `${x.line}.`,
				buttons: [
					{ choice: 'b', title: actKind === 'act' ? 'Band’s word' : 'Their word' },
					{ choice: 'k', title: 'Keep register' },
					{ choice: 'w', title: 'Wednesday call' }
				]
			};
	}
}
const LEAVE: Button = { choice: 'l', title: 'Leave' };
export const YES_NO: Button[] = [
	{ choice: 'y', title: 'Yes' },
	{ choice: 'n', title: 'No' }
];

const GENERIC = new Set(['bar', 'bars', 'lounge', 'hotel', 'club', 'arena', 'garden', 'gardens', 'restaurant', 'pub', 'grill', 'cafe', 'kitchen', 'place', 'resort', 'spot', 'inn', 'motel', 'hall', 'lodge', 'sports', 'bistro', 'terrace', 'rooftop', 'joint', 'night', 'nite', 'live', 'band', 'and', 'the', 'of']);
type Placed = { id: string; name: string; zoneName: string | null; areas: string[]; location: string | null; division?: string | null };

/**
 * The register's venues a new venue's name might be: the near-matcher's
 * (build/import.ts), and any sharing a distinctive word of its name ("Palms"
 * in "Palms Arena"; never "bar" or "lounge"). A place the sender named that a
 * venue's zone, areas or address contradict rules it out (place.ts); one that
 * agrees ranks it first. At most eight: a list message's ten rows, with New
 * venue and Leave.
 */
export function venueMatches(asWritten: string, place: string | null | undefined, venues: Placed[]): Placed[] {
	const words = nameWords(asWritten.split(',')[0]).filter((w) => w.length >= 4 && !GENERIC.has(w));
	const near = new Set(nearVenues(asWritten, venues));
	for (const v of venues) if (nameWords(v.name).some((w) => words.includes(w))) near.add(v);
	const said = place?.trim() || null;
	const where = (v: Placed) => ({ name: v.name, zone: v.zoneName, division: v.division ?? null, areas: v.areas, location: v.location });
	return [...near]
		.filter((v) => !said || placeAgrees(said, where(v)) !== false)
		.map((v) => ({ v, rank: said && placeAgrees(said, where(v)) ? 0 : 1, shared: nameWords(v.name).filter((w) => words.includes(w)).length }))
		.sort((a, b) => a.rank - b.rank || b.shared - a.shared || a.v.name.localeCompare(b.v.name))
		.slice(0, 8)
		.map((x) => x.v);
}

/** "Is Palms Arena = Palms Lounge?": one match as buttons; several as a list (more than three choices). */
export function venueQuestion(asWritten: string, matches: { id: string; name: string; where: string | null }[]) {
	if (matches.length === 1) {
		const m = matches[0];
		return { text: `Is ${asWritten} = ${m.name}${m.where ? ` (${m.where})` : ''}?`, buttons: [{ choice: 'v0', title: 'That one' }, { choice: 'new', title: 'New venue' }, LEAVE] };
	}
	return {
		text: `Is ${asWritten} one of these?\n${matches.map((m, i) => `${i + 1}. ${m.name}${m.where ? ` (${m.where})` : ''}`).join('\n')}`,
		list: {
			button: 'Choose',
			rows: [...matches.map((m, i) => ({ choice: `v${i}`, title: `${i + 1}. ${m.name}` })), { choice: 'new', title: 'New venue' }, LEAVE]
		}
	};
}

export const registerQuestion = (venueName: string) => ({
	text: `${venueName} has no register yet. Which, for this lead?`,
	buttons: (['CHILL', 'SOCIAL', 'HIGH_ENERGY'] as const).map((r) => ({ choice: r, title: REGISTER_LABEL[r] }))
});

export const joinQuestion = (venueName: string, night: { eventName: string; date: string; lineup: string[] }, canJoin: boolean) => ({
	text: `${venueName} already has ${night.eventName} ${dayLabel(night.date)}${night.lineup.length ? ` (billing ${night.lineup.join(', ')})` : ''}.`,
	buttons: [...(canJoin ? [{ choice: 'j', title: 'Add to that night' }] : []), { choice: 's', title: 'Separate night' }, LEAVE]
});

export const clashOffQuestion = (label: string, actName: string) => ({ text: `Mark ${label} off for ${actName}?`, buttons: YES_NO });

export interface Tally {
	applied: number;
	left: number;
	call: number;
	kept: number; // Keep register: settled as dismissed, nothing written
	pins?: number; // locations set as a venue's pin (absent in a flow started before pins were asked)
}
export const noTally = (): Tally => ({ applied: 0, left: 0, call: 0, kept: 0, pins: 0 });

/** The closing message: the tally, then the senders with nothing to tap, then the link. */
export function doneText(t: Tally, also: FlowSender[], link: string, ack: string[] = []) {
	const lines = [...ack.map((a) => `✓ ${a}`), ...(ack.length ? [''] : [])];
	lines.push(`Done · applied ${t.applied} · left ${t.left} · Wednesday call ${t.call}${t.kept ? ` · register kept ${t.kept}` : ''}${t.pins ? ` · pins set ${t.pins}` : ''}`);
	if (also.length) lines.push('', 'Also:', ...also.map((s) => `• ${s.name}: ${s.notes.join(' ')}`));
	return `${clip(lines, 3800)}\n\nReview: ${link}`;
}

export const NOTHING_TO_GO_THROUGH = 'Nothing to go through: no open suggestions or locations this week.';
export const STEP_ANSWERED = 'Already answered — nothing more was written.';
export const STEP_OUT_OF_DATE = 'Out of date: send review again.';
export const FLOW_RUNNING = 'Already going through this summary — answer the last message.';
export const stoppedText = (error: string) => `The review stopped: a message didn’t send (${error.slice(0, 160)}). Nothing more was written. Send review to start again.`;

/** The day the week's last night is on: a date beyond it is outside the week. */
export const weekEnd = (week: string) => addDays(week, 6);
