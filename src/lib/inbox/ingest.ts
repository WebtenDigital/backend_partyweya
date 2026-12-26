// Storing a parsed webhook: dedupe, then insert, then link edits and revokes
// to their originals. Pure logic over a small store interface — the webhook
// uses the database (lib/server/inbox.ts); the tests use memory.
//
// Idempotent twice over: Telnyx may deliver the same event again (same
// data.id), and the same message can arrive under two event ids (the WABA
// webhook and the profile webhook both carrying it). Either is a duplicate.
//
// Events don't arrive in order, so an edit or a revoke can come before the
// message it changes. Each keeps the original's id (refersTo); when the
// original arrives later, the waiting edits and revokes are linked to it.

import type { ParsedAccount, ParsedMessage } from './parse.js';

export interface InboxStore {
	/** Already stored: this Telnyx event, as a message or an account event. */
	hasEvent(eventId: string): Promise<boolean>;
	/** A stored message whose Telnyx id or wamid is `ref`. */
	findByRef(ref: string): Promise<{ id: string } | null>;
	insertMessage(m: ParsedMessage & { command?: string | null; editsMessageId: string | null; revokesMessageId: string | null; raw: unknown }): Promise<{ id: string }>;
	/** Point every waiting edit / revoke whose refersTo is one of `refs` at `originalId`. */
	linkWaiting(originalId: string, refs: string[]): Promise<void>;
	insertAccountEvent(a: ParsedAccount & { raw: unknown }): Promise<void>;
}

export type Outcome = 'stored' | 'duplicate_event' | 'duplicate_message';

/** `stored` hears the new message's id once it's in — for its media, fetched only after the message is safe. */
export async function ingestMessage(store: InboxStore, m: ParsedMessage & { command?: string | null }, raw: unknown, stored?: (id: string) => void): Promise<Outcome> {
	if (await store.hasEvent(m.eventId)) return 'duplicate_event';
	for (const ref of [m.messageId, m.wamid]) if (ref && (await store.findByRef(ref))) return 'duplicate_message';

	const original = m.refersTo && (m.kind === 'EDIT' || m.kind === 'REVOKE') ? await store.findByRef(m.refersTo) : null;
	const saved = await store.insertMessage({
		...m,
		raw,
		editsMessageId: m.kind === 'EDIT' ? (original?.id ?? null) : null,
		revokesMessageId: m.kind === 'REVOKE' ? (original?.id ?? null) : null
	});
	// Edits and revokes that came first, waiting for this message.
	const refs = [m.messageId, m.wamid].filter((r): r is string => !!r);
	if (refs.length) await store.linkWaiting(saved.id, refs);
	stored?.(saved.id);
	return 'stored';
}

export async function ingestAccount(store: InboxStore, a: ParsedAccount, raw: unknown): Promise<Outcome> {
	if (await store.hasEvent(a.eventId)) return 'duplicate_event';
	await store.insertAccountEvent({ ...a, raw });
	return 'stored';
}
