// The webhook's work, apart from the route so it can be tested without a
// database: verify, parse, store, answer. The route passes in the real store
// and console; a test passes a store that fails and a logger that records.
//
// Telnyx retries a failed delivery once, immediately, then drops it. So when
// storing fails, the event's id, type and full raw body go to the error log
// before the 500 — the only copy left, recoverable from Vercel's logs.

import { verifyTelnyx } from './telnyx.js';
import { parseEvent } from '../inbox/parse.js';
import { ingestAccount, ingestMessage, type InboxStore, type Outcome } from '../inbox/ingest.js';
import { commandOf, type Command } from '../inbox/wa-review.js';

/** A command, stored and new: what the route hands to the work that runs after the reply. */
export interface CommandIn {
	command: Command;
	messageId: string; // the stored InboxMessage
	buttonId: string | null;
}

export interface Reply {
	status: number;
	body: Record<string, unknown>;
}

type Log = Pick<Console, 'error' | 'warn'>;

/** A unique-key clash: the same delivery landing twice at once — a duplicate, not a failure. */
const isUniqueViolation = (e: unknown) => (e as { code?: string })?.code === 'P2002';

export async function handleTelnyx(o: {
	rawBody: string;
	signature: string | null;
	timestamp: string | null;
	publicKey: string;
	store: InboxStore;
	/** After a new message is stored: copy its image or document (stage 1c). Its failure never fails the reply. */
	afterStore?: (messageId: string) => Promise<unknown>;
	wantsMedia?: (m: { kind: string; mediaMeta: unknown }) => boolean;
	/** REVIEW_PHONE, E.164: the one number whose "review" (and button taps) are commands. Unset: no commands. */
	reviewPhone?: string | null;
	/**
	 * A new command, once it's stored: started, not awaited — the reply goes back to Telnyx at once
	 * (it waits 10 s, then retries). A duplicate delivery is never stored twice, so it never starts twice.
	 */
	onCommand?: (c: CommandIn) => void;
	log?: Log;
	now?: Date;
}): Promise<Reply> {
	const log = o.log ?? console;
	if (!o.publicKey) {
		log.error('telnyx webhook: TELNYX_PUBLIC_KEY is not set — refusing');
		return { status: 503, body: { error: 'not configured' } };
	}
	// The exact bytes Telnyx signed — verified before anything is parsed.
	const verdict = verifyTelnyx({ rawBody: o.rawBody, signature: o.signature, timestamp: o.timestamp, publicKey: o.publicKey, now: o.now });
	if (!verdict.ok) {
		log.warn(`telnyx webhook: refused — ${verdict.reason}`);
		return { status: 401, body: { error: 'bad signature' } };
	}

	let body: unknown;
	try {
		body = JSON.parse(o.rawBody);
	} catch {
		return { status: 400, body: { error: 'not JSON' } };
	}
	const event = parseEvent(body, o.now ?? new Date());
	if (event.type === 'invalid') return { status: 400, body: { error: event.reason } };
	if (event.type === 'ignore') return { status: 200, body: { ok: true, ignored: event.eventType } };

	let outcome: Outcome;
	let savedId: string | null = null;
	const command = event.type === 'message' ? commandOf(event, o.reviewPhone ?? null) : null;
	try {
		outcome = event.type === 'account' ? await ingestAccount(o.store, event, body) : await ingestMessage(o.store, { ...event, command }, body, (id) => (savedId = id));
	} catch (e) {
		if (isUniqueViolation(e)) outcome = 'duplicate_event';
		else {
			// Telnyx tries once more and then drops it: this log line may be the only copy left.
			log.error('telnyx webhook: store failed', { eventId: event.eventId, eventType: event.eventType, rawBody: o.rawBody, error: e });
			return { status: 500, body: { error: 'store failed' } };
		}
	}
	// A command, new and stored: handed off before anything slow. Only `stored` — a duplicate never starts it again.
	if (savedId && command && outcome === 'stored' && o.onCommand && event.type === 'message') {
		try {
			o.onCommand({ command, messageId: savedId, buttonId: event.buttonId });
		} catch (e) {
			log.error('telnyx webhook: command not started (the message is stored)', { eventId: event.eventId, error: e });
		}
	}
	// The message is safe; now its media. A failure here is recorded (FAILED, retried later) or logged — never a 500.
	if (savedId && event.type === 'message' && o.afterStore && (o.wantsMedia?.(event) ?? true)) {
		try {
			await o.afterStore(savedId);
		} catch (e) {
			log.error('telnyx webhook: media not stored (the message is)', { eventId: event.eventId, error: e });
		}
	}
	return { status: 200, body: { ok: true, outcome } };
}
