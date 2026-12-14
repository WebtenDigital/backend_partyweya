// Who we're speaking to on a number: the person and their role, kept on the
// inbox's own contact — one act or venue can have several numbers, each a
// different person. Display and contact data only: matching a number to a
// record (match.ts) doesn't look at them. Pure.

import { toE164 } from '../phones.js';

export const PERSON_ROLES = ['MANAGER', 'OWNER', 'MARKETING', 'PROMOTER', 'HOST', 'BAND_LEADER', 'MEMBER', 'AGENT'] as const;
export type PersonRole = (typeof PERSON_ROLES)[number];

/** "BAND_LEADER" → "band leader": the role in plain words. */
export const roleWord = (role: string) => role.replaceAll('_', ' ').toLowerCase();

/**
 * The small-caps label beside a name: TYPE, then the person and their role
 * when we know them — "ACT · MOSES, MANAGER", "VENUE · SARAH, OWNER",
 * "ACT · PETER", or just "ACT".
 */
export function whoLabel(type: string, person: string | null | undefined, role: string | null | undefined): string {
	const who = [person?.trim(), role ? roleWord(role) : null].filter(Boolean).join(', ');
	return (who ? `${type} · ${who}` : type).toUpperCase();
}

/** The roles a venue's or organiser's own contactRole can hold (ContactRole). A band leader, member or agent isn't one. */
const CONTACT_ROLES = ['MANAGER', 'MARKETING', 'PROMOTER', 'OWNER', 'HOST'] as const;
export type ContactRole = (typeof CONTACT_ROLES)[number];
export const asContactRole = (role: string | null | undefined): ContactRole | null =>
	role && (CONTACT_ROLES as readonly string[]).includes(role) ? (role as ContactRole) : null;

type Who = { person: string | null; personRole: string | null };
const empty = (v: string | null | undefined) => !v || !v.trim();

/** An act's contact fields to fill from the number's person — only those still empty. */
export function actFill(act: { contactName: string | null }, who: Who) {
	return empty(act.contactName) && who.person ? { contactName: who.person } : {};
}

/** A venue's — contactName and contactRole, each only if empty; the role only if a venue can hold it. */
export function venueFill(venue: { contactName: string | null; contactRole: string | null }, who: Who) {
	const role = asContactRole(who.personRole);
	return {
		...(empty(venue.contactName) && who.person && { contactName: who.person }),
		...(empty(venue.contactRole) && role && { contactRole: role })
	};
}

/** An organiser's — contactName and role, likewise. */
export function organiserFill(organiser: { contactName: string | null; role: string | null }, who: Who) {
	const role = asContactRole(who.personRole);
	return {
		...(empty(organiser.contactName) && who.person && { contactName: who.person }),
		...(empty(organiser.role) && role && { role })
	};
}

/**
 * A venue's numbers with this one added if it isn't there already, and whether
 * to set whatsapp: only when the venue had no number at all (the flag is about
 * the number dialled, and this becomes it).
 */
export function venueWithNumber(venue: { phones: string[] }, phone: string) {
	const has = venue.phones.some((p) => (toE164(p) ?? p) === phone);
	return has ? null : { phones: [...venue.phones, phone], ...(venue.phones.length === 0 && { whatsapp: true }) };
}
