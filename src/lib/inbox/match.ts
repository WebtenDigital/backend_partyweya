// Who a WhatsApp number is, worked out at read time — so adding a phone to an
// act later re-labels its old messages. Pure: the caller loads the register.
//
// In order: an explicit InboxContact wins ("ignored" hides the thread; a
// collector — a number gathering flyers for us — is nobody to settle with);
// then an act's phone; a venue's verified number or any of its numbers; an
// organiser's; a night's advertised booking line. Register numbers are stored
// in mixed formats and compared through toE164, never rewritten. More than one
// match is ambiguous: every candidate is shown and none is picked.
//
// The person on the number (who.ts) rides along for display; it never takes
// part in the match.

import { toE164 } from '../phones.js';

export type CandidateType = 'act' | 'venue' | 'organiser' | 'booking';
export interface Candidate {
	type: CandidateType;
	id: string; //    the act, venue or organiser — for a booking line, the venue
	name: string;
	label: string; // "Act", "Venue", "Organiser", "booking line for <venue>"
	href: string;
}

export interface Register {
	contacts: { phone: string; label: string | null; person?: string | null; personRole?: string | null; ignored: boolean; collector?: boolean; act: { id: string; name: string } | null; venue: { id: string; name: string } | null; organiser: { id: string; name: string } | null }[];
	acts: { id: string; name: string; phone: string | null }[];
	venues: { id: string; name: string; phones: string[]; verifiedPhone: string | null }[];
	organisers: { id: string; name: string; phone: string | null }[];
	bookingLines: { phone: string; venueId: string; venueName: string }[];
}

/** The person on the number, when we've been told — on every kind of match. */
type Person = { person: string | null; personRole: string | null };

export type Match = Person &
	(
		| { status: 'ignored'; label: string | null }
		| { status: 'collector'; label: string | null } // gathers flyers for us: not a sender to settle, never unknown
		| { status: 'matched'; via: 'contact' | 'register'; candidate: Candidate; label: string | null }
		| { status: 'ambiguous'; candidates: Candidate[] }
		| { status: 'unknown'; label: string | null }
	);

const act = (a: { id: string; name: string }): Candidate => ({ type: 'act', id: a.id, name: a.name, label: 'Act', href: `/acts/${a.id}` });
const venue = (v: { id: string; name: string }): Candidate => ({ type: 'venue', id: v.id, name: v.name, label: 'Venue', href: `/venues/${v.id}` });
const organiser = (o: { id: string; name: string }): Candidate => ({ type: 'organiser', id: o.id, name: o.name, label: 'Organiser', href: `/calls/organiser/${o.id}` });

/** Every register number by its E.164 form, built once per page. */
export function indexRegister(r: Register) {
	const byPhone = new Map<string, Candidate[]>();
	const add = (raw: string | null, c: Candidate) => {
		const k = toE164(raw);
		if (!k) return;
		const list = byPhone.get(k) ?? [];
		if (!list.some((x) => x.type === c.type && x.id === c.id)) list.push(c);
		byPhone.set(k, list);
	};
	for (const a of r.acts) add(a.phone, act(a));
	for (const v of r.venues) for (const p of [v.verifiedPhone, ...v.phones]) add(p, venue(v));
	for (const o of r.organisers) add(o.phone, organiser(o));
	for (const b of r.bookingLines)
		add(b.phone, { type: 'booking', id: b.venueId, name: b.venueName, label: `booking line for ${b.venueName}`, href: `/venues/${b.venueId}` });
	const contacts = new Map(r.contacts.map((c) => [toE164(c.phone) ?? c.phone, c]));
	return { byPhone, contacts };
}

/**
 * The link "edit who" writes when it names the person: a match on a venue's,
 * act's or organiser's own number becomes attached by hand (so it holds even if
 * the number later moves). A booking line is the night's, not anyone's — that
 * still needs "This is them". Null when there is nothing to attach.
 */
export function ownNumberLink(m: Match): { venueId: string | null; actId: string | null; organiserId: string | null } | null {
	if (m.status !== 'matched' || m.via !== 'register' || m.candidate.type === 'booking') return null;
	const { type, id } = m.candidate;
	return { venueId: type === 'venue' ? id : null, actId: type === 'act' ? id : null, organiserId: type === 'organiser' ? id : null };
}

export function matchSender(phone: string, index: ReturnType<typeof indexRegister>): Match {
	const contact = index.contacts.get(phone);
	const who: Person = { person: contact?.person ?? null, personRole: contact?.personRole ?? null };
	if (contact?.ignored) return { status: 'ignored', label: contact.label, ...who };
	if (contact?.collector) return { status: 'collector', label: contact.label, ...who };
	const explicit = contact?.act ? act(contact.act) : contact?.venue ? venue(contact.venue) : contact?.organiser ? organiser(contact.organiser) : null;
	if (explicit) return { status: 'matched', via: 'contact', candidate: explicit, label: contact!.label, ...who };
	const found = index.byPhone.get(phone) ?? [];
	if (found.length === 1) return { status: 'matched', via: 'register', candidate: found[0], label: contact?.label ?? null, ...who };
	if (found.length > 1) return { status: 'ambiguous', candidates: found, ...who };
	return { status: 'unknown', label: contact?.label ?? null, ...who };
}
