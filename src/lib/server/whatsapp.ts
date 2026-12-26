// Sending on WhatsApp, through Telnyx (POST /v2/messages/whatsapp) — for the
// WhatsApp review only, and only to REVIEW_PHONE (wa-review.ts decides that).
// Free-form text and reply buttons are allowed only inside the 24-hour window
// the recipient's own message opens; the review only ever answers a message
// from that number, so the window is open. No templates.
//
// A message sent through the API never comes back as message.echo (that's the
// phone app's), so each one is stored here as it's sent: OUT_SYSTEM, the
// system's, never "you, from phone".

import type { Tx } from './db.js';

export interface Outbound {
	text: string;
	/** One reply button. Its title: 20 characters at most. */
	button?: { id: string; title: string };
}

export interface WhatsAppSend {
	send(to: string, m: Outbound): Promise<{ id: string }>;
}

const INTERACTIVE_BODY = 1024; // WhatsApp's limits
const TEXT_BODY = 4096;

/** The request body Telnyx takes, for one message. */
export function telnyxBody(o: { from: string; to: string; profileId?: string | null }, m: Outbound) {
	const whatsapp_message = m.button
		? {
				type: 'interactive',
				interactive: {
					type: 'button',
					body: { text: m.text.slice(0, INTERACTIVE_BODY) },
					action: { buttons: [{ type: 'reply', reply: { id: m.button.id, title: m.button.title.slice(0, 20) } }] }
				}
			}
		: { type: 'text', text: { body: m.text.slice(0, TEXT_BODY), preview_url: false } };
	return { from: o.from, to: o.to, whatsapp_message, ...(o.profileId && { messaging_profile_id: o.profileId }) };
}

/** The real sender. The key is read by the caller from the environment and never logged. */
export function telnyxSender(o: { apiKey: string; from: string; profileId?: string | null; fetch?: typeof fetch; timeoutMs?: number }): WhatsAppSend {
	const go = o.fetch ?? fetch;
	return {
		async send(to, m) {
			const res = await go('https://api.telnyx.com/v2/messages/whatsapp', {
				method: 'POST',
				headers: { authorization: `Bearer ${o.apiKey}`, 'content-type': 'application/json' },
				body: JSON.stringify(telnyxBody({ from: o.from, to, profileId: o.profileId }, m)),
				signal: AbortSignal.timeout(o.timeoutMs ?? 15_000)
			});
			const body = (await res.json().catch(() => null)) as { data?: { id?: string }; errors?: { code?: string; title?: string; detail?: string }[] } | null;
			if (!res.ok || !body?.data?.id) {
				const e = body?.errors?.[0];
				throw new Error(`Telnyx refused the message (${res.status}${e?.code ? ` ${e.code}` : ''}${e?.title ? `: ${e.title}` : ''}${e?.detail ? ` — ${e.detail}` : ''})`);
			}
			return { id: body.data.id };
		}
	};
}

/** Send, then store it as the system's (OUT_SYSTEM) in the recipient's thread. */
export async function sendAndStore(db: Tx, sender: WhatsAppSend, to: string, m: Outbound, now = new Date()) {
	const { id } = await sender.send(to, m);
	await db.inboxMessage.create({
		data: {
			telnyxEventId: `sent:${id}`, // not a webhook event: unique all the same
			messageId: id, //             should Telnyx ever echo it, the echo is a duplicate
			direction: 'OUT_SYSTEM',
			contactPhone: to,
			eventType: 'api.sent',
			kind: 'TEXT',
			text: m.button ? `${m.text}\n[${m.button.title}]` : m.text,
			sentAt: now,
			receivedAt: now,
			reviewedAt: now,
			raw: { whatsapp_message: telnyxBody({ from: '', to }, m).whatsapp_message, telnyxId: id } as never
		}
	});
	return id;
}
