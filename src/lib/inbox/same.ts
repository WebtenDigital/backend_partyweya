// "Same": an act's whole answer to the week's message is "same" — a plain
// confirm of every night billing it that week, as sure as a click (EXACT), so
// it arrives ticked and goes in [Apply plain confirms]. Decided here, by rule,
// not by the model: no call is made. Anything more than "same" ("same apart
// from 30th Dec", "same as last week", a voice note with it) is the model's to
// read, and stays LIKELY at most.
//
// Pure: the read (lib/server/suggest/run.ts) hands in the thread as the
// request would show it.

const GREETING = new Set([
	'hi',
	'hii',
	'hello',
	'helo',
	'hey',
	'heyy',
	'yo',
	'dear',
	'morning',
	'afternoon',
	'evening',
	'good',
	'gm',
	'boss',
	'bro',
	'sir',
	'madam',
	'partyweya',
	'team',
	'ok',
	'okay',
	'oky',
	'thanks',
	'thank',
	'you',
	'thx'
]);

/** The words of a message, with emoji, punctuation and case gone. */
const wordsOf = (text: string) =>
	text
		.normalize('NFKC')
		.toLowerCase()
		.replace(/[^\p{L}\p{N}\s]/gu, ' ')
		.split(/\s+/)
		.filter(Boolean);

/** "Same", "same 👍", "Hi, SAME!", "Good morning — same same": nothing but "same", greetings around it allowed. */
export function isOnlySame(text: string | null | undefined): boolean {
	const words = wordsOf(text ?? '');
	return words.includes('same') && words.every((w) => w === 'same' || GREETING.has(w));
}

export interface ThreadMessage {
	id: string;
	at: string;
	from: 'sender' | 'partyweya';
	kind: string;
	text: string | null;
	deleted: boolean;
}

/**
 * The act's messages that make the week a plain "same", or null. Every message
 * of theirs in the week — none deleted, each a text — is only "same", and the
 * first came after the week's message from us (the broadcast: our first in the
 * window). No broadcast, nothing to be the same as: null.
 */
export function sameReply(messages: readonly ThreadMessage[]): string[] | null {
	const broadcast = messages.filter((m) => m.from === 'partyweya').sort((a, b) => a.at.localeCompare(b.at))[0];
	if (!broadcast) return null;
	const theirs = messages.filter((m) => m.from === 'sender' && !m.deleted);
	if (!theirs.length) return null;
	if (theirs.some((m) => m.at < broadcast.at)) return null;
	if (!theirs.every((m) => m.kind === 'TEXT' && isOnlySame(m.text))) return null;
	return theirs.map((m) => m.id);
}

export const SAME_REASON = 'Replied “same” to the week’s message: every night billing them this week, as on file.';
export const SAME_MODEL = 'rule:same'; // the run's model: no call was made
