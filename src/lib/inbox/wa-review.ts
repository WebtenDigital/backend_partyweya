// The WhatsApp review, step 1, as words: which message is a command, and what
// the system says back. Pure — no database, no network — so every reply is
// tested as text. The work is lib/server/wa-review.ts.
//
// Only REVIEW_PHONE commands: the whole text "review" (trimmed, any case), a
// tap on the [Apply plain confirms] or [Go through them] button a summary
// carried, and a tap answering one of step 2's questions (lib/inbox/wa-flow.ts).
// Anything else from that number is an ordinary message.

import type { ParsedMessage } from './parse.js';
import { answerOf, batchOfGo } from './wa-flow.js';
import { locationLines } from './locations.js';

export type Command = 'review' | 'apply' | 'go' | 'answer';

/** The button's id: the read batch its summary came from. */
export const APPLY_PREFIX = 'apply:';
export const applyButtonId = (batchId: string) => `${APPLY_PREFIX}${batchId}`;
export const batchOfButton = (id: string | null | undefined) => (id?.startsWith(APPLY_PREFIX) ? id.slice(APPLY_PREFIX.length) || null : null);
export const APPLY_TITLE = 'Apply plain confirms'; // 20 characters: WhatsApp's limit for a button title

export const isReviewText = (text: string | null | undefined) => (text ?? '').trim().toLowerCase() === 'review';

/** A command, or null: an incoming message from the review number only — never an echo, never another number. */
export function commandOf(m: Pick<ParsedMessage, 'direction' | 'contactPhone' | 'kind' | 'text' | 'buttonId'>, reviewPhone: string | null): Command | null {
	if (!reviewPhone || m.direction !== 'IN' || m.contactPhone !== reviewPhone) return null;
	if (batchOfButton(m.buttonId)) return 'apply';
	if (batchOfGo(m.buttonId)) return 'go';
	if (answerOf(m.buttonId)) return 'answer';
	if (m.kind === 'TEXT' && !m.buttonId && isReviewText(m.text)) return 'review';
	return null;
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const money = (usd: number) => `$${usd.toFixed(2)}`;

export const READING = 'Reading replies…';

export interface Waiting {
	plain: number; //       pre-tickable plain confirms, open, this week
	needYou: string[]; //   senders with anything else open: their names
	pins?: string[]; //     locations to ask as a pin on WhatsApp: the venue each is for
	unplaced?: number; //   locations from a number on no venue, or several: the page's, with a picker
}

function waitingLines(w: Waiting, fresh: boolean) {
	const lines: string[] = [];
	if (w.plain) lines.push(`${plural(w.plain, 'plain confirm')} ${fresh ? 'ready' : 'still waiting'}.`);
	if (w.needYou.length) lines.push(`${w.needYou.length} need${w.needYou.length === 1 ? 's' : ''} you (${w.needYou.join(', ')}).`);
	lines.push(...locationLines(w.pins ?? [], w.unplaced ?? 0));
	if (!lines.length) lines.push('Nothing waiting for you this week.');
	return lines;
}

export type ReadOutcome =
	| { kind: 'nothing-new' }
	| { kind: 'done' | 'partial'; read: number; failed: string[]; costUsd: number; left: number; stoppedBy: 'time' | 'cost' | null }
	| { kind: 'failed'; error: string };

/** The summary after a read. The link goes in the text (WhatsApp makes it tappable); the button only when there's something to apply. */
export function summaryText(o: ReadOutcome, w: Waiting, link: string): string {
	const head = (() => {
		switch (o.kind) {
			case 'nothing-new':
				return ['Nothing new since the last read.'];
			case 'failed':
				return [`The read failed — ${o.error.slice(0, 200).replace(/[.\s]+$/, '')}. Open the review to retry.`];
			default: {
				const first = `Read ${plural(o.read, 'sender')} · ${money(o.costUsd)}.`;
				const more: string[] = [];
				if (o.failed.length) more.push(`Couldn’t read ${o.failed.join(', ')}.`);
				if (o.kind === 'partial') more.push(`${plural(o.left, 'sender')} still unread — ${o.stoppedBy === 'cost' ? 'stopped at the $2 cap' : 'out of time'}; Read replies on the page reads them.`);
				return [first, ...more];
			}
		}
	})();
	const body = o.kind === 'failed' ? head : [...head, ...waitingLines(w, o.kind !== 'nothing-new')];
	return [...body, '', `Review: ${link}`].join('\n');
}

export const showsApply = (o: ReadOutcome, w: Waiting) => o.kind !== 'failed' && w.plain > 0;

export interface Applied {
	written: number;
	failed: { name: string; error: string }[]; // each night that couldn't be written, named
	needYou: number; //                           what's left open for the page
}

export function appliedText(a: Applied, link: string): string {
	const lines = [`Applied ${a.written} · ${a.failed.length} failed.`];
	for (const f of a.failed) lines.push(`Not written: ${f.name} — ${f.error}`);
	if (a.needYou) lines.push(`Open review for the ${a.needYou} that need${a.needYou === 1 ? 's' : ''} you: ${link}`);
	else lines.push(`Review: ${link}`);
	return lines.join('\n');
}

export const ALREADY_APPLIED = 'Already applied — nothing more was written. Send review for a new summary.';
export const OUT_OF_DATE = 'That summary is out of date — send review again.';
