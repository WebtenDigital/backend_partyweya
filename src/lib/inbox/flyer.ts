// "Lead from this flyer" (stage 1c-b), the pure part: the default source by
// sender, whose number is ours, which nights on file a flyer duplicates (the
// week review's rule, closest name first), and what a handled flyer shows.
// No database — tested from fixtures.

import { clashes, type VenueNight, type Wanted } from './weekreview.js';

/** Our own number: a contact whose label or person is the caller (CALLER_NAME, e.g. ROMANNI). */
export const isOwnContact = (c: { label?: string | null; person?: string | null } | null | undefined, callerName: string) =>
	!!c && !!callerName.trim() && [c.label, c.person].some((x) => x?.trim().toLowerCase() === callerName.trim().toLowerCase());

/** What a flyer is, as a source: a post we saw ourselves (our own number) or a flyer someone sent. */
export const defaultSource = (own: boolean) => (own ? 'SOCIAL_MEDIA' : 'FLYER') as 'SOCIAL_MEDIA' | 'FLYER';
export const FLYER_SOURCES = ['SOCIAL_MEDIA', 'FLYER', 'PROMOTER', 'TICKETING', 'PRESS', 'AUDIENCE'] as const;
export type FlyerSource = (typeof FLYER_SOURCES)[number];

const words = (s: string) =>
	new Set(
		s
			.normalize('NFD')
			.replace(/\p{M}/gu, '')
			.toLowerCase()
			.split(/[^a-z0-9]+/)
			.filter((w) => w.length > 1 && !['the', 'at', 'and', 'night', 'live'].includes(w))
	);

/** 0–1: how alike two names are, by shared words ("Fauti at Kyaddie" ~ "Live Band Sunday at Kyadi" is low). */
export function nameLikeness(a: string, b: string): number {
	const [x, y] = [words(a), words(b)];
	if (!x.size || !y.size) return 0;
	let both = 0;
	for (const w of x) if (y.has(w)) both++;
	return both / Math.min(x.size, y.size);
}

/**
 * The venue's nights a flyer's night would duplicate — the same rule the week
 * review's "Add a night" uses (venue + that date for one date, venue + weekday
 * or the same name for a standing night) — closest name first.
 */
export function flyerDuplicates(nights: VenueNight[], venueId: string, want: Wanted): VenueNight[] {
	const name = want.name ?? '';
	return clashes(nights, venueId, want).sort((a, b) => nameLikeness(b.eventName, name) - nameLikeness(a.eventName, name));
}

/** What a flyer settlement keeps in its value — with the media, how the week review tells it apart. */
export interface FlyerValue {
	flyer: true;
	mediaId: string;
	messageId: string;
	eventName: string; //       the night, named as it was then
	source?: string;
	whereSeen?: string | null;
	startTime?: string | null;
	lineup?: string[];
}
export const isFlyerValue = (v: unknown): v is FlyerValue => !!v && typeof v === 'object' && (v as { flyer?: unknown }).flyer === true;

/** A handled flyer, under it in the thread: "→ lead: Fauti at Kyaddie, Sun 20 Dec" / "→ evidence for: Live Band Sunday at Kyadi". */
export function handledLine(h: { action: 'ADD' | 'EVIDENCE'; eventName: string; dateLabel: string | null }): string {
	return h.action === 'ADD' ? `→ lead: ${h.eventName}${h.dateLabel ? `, ${h.dateLabel}` : ''}` : `→ evidence for: ${h.eventName}`;
}

/** The note a lead carries: where it came from, in the caller's words. */
export const flyerNote = (whereSeen: string | null | undefined, source: string) =>
	`From a flyer (${source === 'SOCIAL_MEDIA' ? 'social media' : source.toLowerCase().replaceAll('_', ' ')})${whereSeen?.trim() ? ` — ${whereSeen.trim()}` : ''}. Needs a call.`;
