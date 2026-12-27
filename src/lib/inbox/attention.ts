// Which senders need me this week: one rule for /inbox/week's filter and the
// WhatsApp summary's "N need you", so the two always agree.
//
// - Needs you: an open suggestion that isn't a pre-tickable plain confirm (a
//   time, price, lineup or offer, an Off, a new night, anything unsure or
//   outside the week, a flyer to log); or a "For YSM" note with nothing applied
//   since it was read; or any open suggestion from a sender whose word can't
//   settle its nights (a venue not attached by hand with a person); or a
//   sender not read yet, read before their latest message (stale), or whose
//   last read failed — after a "review" reads them, they drop out on their own.
// - Ready: nothing of that, and at least one plain confirm (they arrive ticked).
// - Done: everything else: all applied, or nothing suggested and no note.

import { choiceFrom, fillsRow, type RunView, type SuggestionView } from './suggest.js';
import type { Choice, Sender } from './weekreview.js';

export type Attention = 'needs' | 'ready' | 'done';
export const ATTENTION_ORDER: Record<Attention, number> = { needs: 0, ready: 1, done: 2 };
export const SHOWS = ['needs', 'ready', 'all'] as const;
export type Show = (typeof SHOWS)[number];
export const showOf = (v: string | null | undefined): Show => (SHOWS.includes(v as Show) ? (v as Show) : 'needs');

export interface AttentionIn {
	rows: readonly { key: string }[];
	/** The sender's suggestions as shown (any status; only OPEN ones count). */
	suggestions: readonly SuggestionView[];
	/** Their latest read this week; none: not read yet. */
	run?: RunView | null;
	/** The latest Apply on this sender's week (here or from WhatsApp). */
	appliedAt?: string | null;
	/** A venue whose word can't settle its nights: everything it says is for me. */
	unattached?: boolean;
}
export interface AttentionOut {
	state: Attention;
	need: number; //                                   what needs me: suggestions, plus 1 for a note
	plain: { key: string; choice: Choice }[]; //       the rows that arrive ticked
	note: boolean;
	/** Why their reading needs me: never read, newer messages than the read, the read failed. */
	read: 'unread' | 'stale' | 'failed' | null;
}

/** A venue matched from the register, or attached without a person: its word settles nothing. */
export const unattached = (s: Pick<Sender, 'kind' | 'via' | 'person'>) => s.kind === 'venue' && (s.via !== 'contact' || !s.person);

export function attentionOf(i: AttentionIn): AttentionOut {
	const open = i.suggestions.filter((s) => s.status === 'OPEN');
	const plain: AttentionOut['plain'] = [];
	const ticked = new Set<string>();
	if (!i.unattached)
		for (const r of i.rows) {
			const c = choiceFrom(r.key, open.filter((s) => s.key === r.key && fillsRow(s)));
			if (!c.ticked) continue;
			plain.push({ key: r.key, choice: c });
			if (c.suggestionId) ticked.add(c.suggestionId);
		}
	const note = !!(i.run && !i.run.error && i.run.notes.length && !(i.appliedAt && i.appliedAt > i.run.at));
	const read = !i.run ? 'unread' : i.run.error ? 'failed' : i.run.stale ? 'stale' : null;
	const need = open.filter((s) => !ticked.has(s.id)).length + (note ? 1 : 0);
	return { state: need || read ? 'needs' : plain.length ? 'ready' : 'done', need, plain, note, read };
}

const READ_WHY = { unread: 'not read yet', stale: 'new messages — re-read', failed: 'couldn’t read — retry' } as const;

/** The sender list's short status: "3 need you", "not read yet", "2 ready", "applied 00:36", "nothing to do". */
export function attentionLine(a: Pick<AttentionOut, 'state' | 'need' | 'plain'> & { read?: AttentionOut['read'] }, applied?: { at: string; via?: string } | null) {
	if (a.state === 'needs') return [a.need ? `${a.need} need${a.need === 1 ? 's' : ''} you` : null, a.read ? READ_WHY[a.read] : null].filter(Boolean).join(' · ');
	if (a.state === 'ready') return `${a.plain.length} ready`;
	if (!applied) return 'nothing to do';
	const t = new Date(applied.at).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', timeZone: 'Africa/Kampala' });
	return `applied ${t}${applied.via ? ` · via ${applied.via}` : ''}`;
}

/** Needs you, then Ready, then Done; by name within each. */
export const byAttention = <T extends { state: Attention; name: string }>(a: T, b: T) =>
	ATTENTION_ORDER[a.state] - ATTENTION_ORDER[b.state] || a.name.localeCompare(b.name, 'en', { sensitivity: 'base' });

/** The search: the sender's name, and the acts and venues on their nights ("villa" finds the bands at The Villa). */
export function matchesSearch(q: string, words: readonly (string | null | undefined)[]) {
	const needle = q.trim().toLowerCase();
	return !needle || words.some((w) => !!w && w.toLowerCase().includes(needle));
}

/** "Needs you 6 · Ready 2 · All 17". */
export function counts(states: readonly Attention[]) {
	return { needs: states.filter((s) => s === 'needs').length, ready: states.filter((s) => s === 'ready').length, all: states.length };
}

/** The link the WhatsApp replies carry: the week, opened on what needs me. */
export const reviewLink = (origin: string, week: string) => `${origin}/inbox/week?week=${week}&show=needs`;
