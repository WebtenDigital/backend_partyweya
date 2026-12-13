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
	try {
		outcome = event.type === 'account' ? await ingestAccount(o.store, event, body) : await ingestMessage(o.store, event, body);
	} catch (e) {
		if (isUniqueViolation(e)) outcome = 'duplicate_event';
		else {
			// Telnyx tries once more and then drops it: this log line may be the only copy left.
			log.error('telnyx webhook: store failed', { eventId: event.eventId, eventType: event.eventType, rawBody: o.rawBody, error: e });
			return { status: 500, body: { error: 'store failed' } };
		}
	}
	return { status: 200, body: { ok: true, outcome } };
}
