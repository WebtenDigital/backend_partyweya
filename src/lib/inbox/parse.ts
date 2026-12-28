// Reading a Telnyx webhook into what the inbox stores. Pure — no database, no
// network — so every shape can be tested from a fixture.
//
// Written defensively: Telnyx doesn't publish a full inbound WhatsApp payload
// for coexistence, so text and media are looked for in more than one place
// (the coexistence shape, payload.body.<type>; the general messaging shape,
// payload.text / payload.media), and anything that can't be read is kept as
// UNPARSED with its raw JSON — never dropped. Tighten once a real payload is in.
//
// Two event types are messages: message.received (someone wrote to us; the
// contact is the sender) and message.echo (sent by us from the phone app; the
// contact is the recipient). Edits and revokes arrive as message.received with
// body.type "edit" / "revoke" and point at the original. whatsapp.account.update
// is the connection's lifecycle. Everything else is acknowledged and ignored.

import { toE164 } from '../phones.js';

export type Kind =
	| 'TEXT'
	| 'IMAGE'
	| 'VIDEO'
	| 'AUDIO'
	| 'VOICE'
	| 'DOCUMENT'
	| 'STICKER'
	| 'LOCATION'
	| 'CONTACT'
	| 'REACTION'
	| 'EDIT'
	| 'REVOKE'
	| 'UNPARSED';

export interface ParsedMessage {
	type: 'message';
	eventId: string;
	eventType: string;
	direction: 'IN' | 'OUT_ECHO';
	contactPhone: string; //     E.164 when it reads as a number; otherwise as given, or "unknown"
	messageId: string | null; // Telnyx's message id (payload.id)
	wamid: string | null; //     Meta's (payload.body.foreign_id)
	kind: Kind;
	text: string | null;
	caption: string | null;
	mediaMeta: unknown; //       whatever id / url / mime Telnyx gives — nothing is downloaded
	refersTo: string | null; //  an edit's or revoke's (or reaction's) original: a Telnyx UUID or a wamid
	buttonId: string | null; //  a tap on a reply button we sent: the id we gave it (stored as TEXT, its title the text)
	location?: SharedLocation | null; // a location (kind LOCATION) whose coordinates read: where, and the place if one was shared
	sentAt: Date; //             the message's own time — what a thread is ordered by
	receivedAt: Date;
}

/** A shared location: a dropped pin (coordinates only) or a place (with its name and address). */
export interface SharedLocation {
	lat: number;
	lng: number;
	name: string | null;
	address: string | null;
}

export interface ParsedAccount {
	type: 'account';
	eventId: string;
	eventType: string;
	wabaId: string | null;
	event: string;
	occurredAt: Date;
}

export type Parsed = ParsedMessage | ParsedAccount | { type: 'ignore'; eventId: string | null; eventType: string | null } | { type: 'invalid'; reason: string };

type J = Record<string, unknown>;
const obj = (v: unknown): J | null => (v && typeof v === 'object' && !Array.isArray(v) ? (v as J) : null);
const str = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v : null);

/** "1788344130" (unix seconds), an ISO string, or nothing. */
function when(v: unknown): Date | null {
	if (typeof v === 'number' || (typeof v === 'string' && /^\d{9,11}$/.test(v))) return new Date(Number(v) * 1000);
	if (typeof v === 'string') {
		const d = new Date(v);
		return Number.isNaN(+d) ? null : d;
	}
	return null;
}

/** A `to` that may be a string, one object, or a list of objects. */
function firstPhone(v: unknown): string | null {
	if (typeof v === 'string') return v;
	if (Array.isArray(v)) return firstPhone(v[0]);
	return str(obj(v)?.phone_number);
}

const MEDIA: Record<string, Kind> = { image: 'IMAGE', video: 'VIDEO', audio: 'AUDIO', voice: 'VOICE', document: 'DOCUMENT', sticker: 'STICKER' };

/** A coordinate as WhatsApp may send it: a number, or a decimal in a string. In range, or null. */
function coord(v: unknown, max: number): number | null {
	const n = typeof v === 'number' ? v : typeof v === 'string' && /^\s*-?\d+(\.\d+)?\s*$/.test(v) ? Number(v) : NaN;
	return Number.isFinite(n) && Math.abs(n) <= max ? n : null;
}

/**
 * A location object (Meta's shape, which Telnyx passes through for every other
 * kind: { latitude, longitude, name?, address?, url? }) read into coordinates.
 * Either coordinate unreadable or out of range: null — never offered as a pin.
 */
export function sharedLocation(part: J | null): SharedLocation | null {
	const lat = coord(part?.latitude, 90);
	const lng = coord(part?.longitude, 180);
	if (lat === null || lng === null) return null;
	return { lat, lng, name: str(part?.name)?.trim() ?? null, address: str(part?.address)?.trim() ?? null };
}

/** What the message is, from the coexistence body or the general messaging fields. */
function readBody(payload: J): Pick<ParsedMessage, 'kind' | 'text' | 'caption' | 'mediaMeta' | 'refersTo' | 'buttonId' | 'location'> {
	const none = { text: null, caption: null, mediaMeta: null, refersTo: null, buttonId: null, location: null };
	const body = obj(payload.body);
	const type = str(body?.type);
	if (body && type) {
		const part = obj(body[type]);
		if (type === 'text') {
			const text = str(part?.body) ?? str(body.text);
			if (text) return { ...none, kind: 'TEXT', text };
		}
		if (MEDIA[type]) {
			// A voice note is audio Meta marks voice: true.
			const kind = type === 'audio' && part?.voice === true ? 'VOICE' : MEDIA[type];
			return { ...none, kind, caption: str(part?.caption), mediaMeta: part ?? null };
		}
		if (type === 'location') return { ...none, kind: 'LOCATION', text: [str(part?.name), str(part?.address)].filter(Boolean).join(', ') || null, mediaMeta: part, location: sharedLocation(part) };
		if (type === 'contacts' || type === 'contact') return { ...none, kind: 'CONTACT', mediaMeta: body[type] ?? null };
		if (type === 'reaction') return { ...none, kind: 'REACTION', text: str(part?.emoji), refersTo: str(part?.message_id) };
		if (type === 'edit') {
			const edited = obj(part?.message);
			const original = str(part?.original_message_id);
			const text = str(obj(edited?.text)?.body) ?? str(obj(edited?.[str(edited?.type) ?? ''])?.caption);
			if (original) return { ...none, kind: 'EDIT', text, refersTo: original };
		}
		// A tap on a reply button we sent. Meta's shape, which Telnyx passes through (its own docs give no
		// sample): interactive.button_reply {id, title}; a list message's row, interactive.list_reply
		// {id, title, description}; a template's quick reply is button {payload, text}.
		if (type === 'interactive') {
			const reply = obj(part?.button_reply) ?? obj(part?.list_reply);
			const id = str(reply?.id);
			if (id) return { ...none, kind: 'TEXT', text: str(reply?.title) ?? id, buttonId: id };
		}
		if (type === 'button') {
			const id = str(part?.payload);
			if (id) return { ...none, kind: 'TEXT', text: str(part?.text) ?? id, buttonId: id };
		}
		if (type === 'revoke') {
			const original = str(part?.original_message_id);
			if (original) return { ...none, kind: 'REVOKE', refersTo: original };
		}
	}
	// A location with no body.type (the general messaging shape's body.location).
	const loose = obj(body?.location);
	if (loose && !type) return { ...none, kind: 'LOCATION', text: [str(loose.name), str(loose.address)].filter(Boolean).join(', ') || null, mediaMeta: loose, location: sharedLocation(loose) };
	// The general messaging shape.
	const media = Array.isArray(payload.media) ? payload.media : [];
	if (media.length) {
		const mime = str(obj(media[0])?.content_type) ?? '';
		const kind: Kind = mime.startsWith('image/') ? 'IMAGE' : mime.startsWith('video/') ? 'VIDEO' : mime.startsWith('audio/') ? 'AUDIO' : 'DOCUMENT';
		return { ...none, kind, caption: str(payload.text), mediaMeta: media };
	}
	const text = str(payload.text);
	if (text) return { ...none, kind: 'TEXT', text };
	return { ...none, kind: 'UNPARSED' };
}

/** A webhook body, already JSON-parsed, into what the inbox keeps. `now` stands in for a missing time. */
export function parseEvent(json: unknown, now: Date): Parsed {
	const data = obj(obj(json)?.data);
	const eventId = str(data?.id);
	if (!data || !eventId) return { type: 'invalid', reason: 'no data.id' };
	const eventType = str(data.event_type) ?? '';
	const payload = obj(data.payload) ?? {};
	const occurredAt = when(data.occurred_at);

	if (eventType === 'whatsapp.account.update') {
		return { type: 'account', eventId, eventType, wabaId: str(payload.waba_id), event: str(payload.event) ?? 'UNKNOWN', occurredAt: occurredAt ?? now };
	}
	if (eventType !== 'message.received' && eventType !== 'message.echo') return { type: 'ignore', eventId, eventType };

	const echo = eventType === 'message.echo';
	const rawContact = echo ? firstPhone(payload.to) : firstPhone(payload.from);
	const contactPhone = toE164(rawContact) ?? rawContact ?? 'unknown';
	const body = obj(payload.body);
	const foreign = str(body?.foreign_id) ?? (str(body?.id)?.startsWith('wamid.') ? str(body?.id) : null);
	const read = readBody(payload);
	const sentAt = when(body?.timestamp) ?? when(payload.sent_at) ?? occurredAt ?? now;
	return {
		type: 'message',
		eventId,
		eventType,
		direction: echo ? 'OUT_ECHO' : 'IN',
		contactPhone,
		messageId: str(payload.id),
		wamid: foreign,
		...read,
		// A message whose contact can't be read is kept, but marked so it's looked at.
		kind: toE164(rawContact) ? read.kind : 'UNPARSED',
		sentAt,
		receivedAt: when(payload.received_at) ?? occurredAt ?? now
	};
}
