// The one fact: the single line that says what's special about a night on a
// date, taken from what the register already holds — no separate "special"
// field. In order: a guest on that date's lineup → else an offer running that
// date → else free entry → else the night's theme → else nothing.
// One function, used by every page and export that shows it. No database.

import type { Perk, Row } from './week.js';

/** Offer types, as every offer form lists them (PerkKind). OTHER stays for what fits none. */
export const OFFER_KINDS = ['DRINK', 'FOOD', 'ENTRY', 'THEME', 'OTHER'] as const;
export type OfferKind = (typeof OFFER_KINDS)[number];

export type FactKind = 'guest' | 'offer' | 'free' | 'theme';
export interface OneFact {
	kind: FactKind;
	text: string; // "Guest: Heaven Sam" · "Half-price cocktails, before 9pm" · "Free entry" · "Theme: 80s night"
}

const listed = (xs: string[]) => (xs.length < 2 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}`);
const running = (p: Pick<Perk, 'activeUntil'>, date: string) => p.activeUntil == null || p.activeUntil >= date;
const offerText = (p: Pick<Perk, 'label' | 'condition'>) => `${p.label.trim()}${p.condition?.trim() ? `, ${p.condition.trim()}` : ''}`;

/** The night's one fact on its date, or null. Offers in their own order; an expired one never counts. */
export function oneFact(row: Pick<Row, 'date' | 'perks'> & { guests?: string[]; price: { entry: string | null } }): OneFact | null {
	const guests = (row.guests ?? []).map((g) => g.trim()).filter(Boolean);
	if (guests.length) return { kind: 'guest', text: `Guest${guests.length > 1 ? 's' : ''}: ${listed(guests)}` };
	const live = row.perks.filter((p) => running(p, row.date));
	const offer = live.find((p) => p.kind !== 'THEME');
	if (offer) return { kind: 'offer', text: offerText(offer) };
	if (row.price.entry === 'Free') return { kind: 'free', text: 'Free entry' };
	const theme = live.find((p) => p.kind === 'THEME');
	if (theme) return { kind: 'theme', text: `Theme: ${offerText(theme)}` };
	return null;
}

const DAY = /^\d{4}-\d{2}-\d{2}$/;

/**
 * An offer as an offer form gives it: type, what it is, its condition, this
 * date or every week, and its last day. `scope` matters only on a standing night.
 */
export function offerFrom(o: { kind: string | null; label: string | null; condition: string | null; until: string | null; scope: string | null }):
	| { kind: OfferKind; label: string; condition: string | null; until: string | null; scope: 'date' | 'weekly' }
	| { error: string } {
	const kind = (o.kind ?? '').trim().toUpperCase();
	if (!(OFFER_KINDS as readonly string[]).includes(kind)) return { error: 'What kind of offer — drink, food, entry or theme?' };
	const label = (o.label ?? '').trim();
	if (!label) return { error: kind === 'THEME' ? 'The theme — “80s night”.' : 'What the offer is — “Half-price cocktails”.' };
	if (label.length > 120) return { error: 'The offer, in under 120 characters.' };
	const until = (o.until ?? '').trim() || null;
	if (until && !DAY.test(until)) return { error: 'Its last day must be a date.' };
	return { kind: kind as OfferKind, label, condition: (o.condition ?? '').trim().slice(0, 120) || null, until, scope: o.scope === 'weekly' ? 'weekly' : 'date' };
}
