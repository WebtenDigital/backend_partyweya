// "Lead from this flyer" (stage 1c-b), the pure part: the default source by
// sender (a collector's: social media), which nights on file a flyer duplicates (the
// week review's rule, closest name first), and what a handled flyer shows.
// No database — tested from fixtures.

import { clashes, type VenueNight, type Wanted } from './weekreview.js';

/** What a flyer is, as a source: a post a collector saw (our own numbers, anyone gathering for us) or a flyer someone sent. */
export const defaultSource = (collector: boolean) => (collector ? 'SOCIAL_MEDIA' : 'FLYER') as 'SOCIAL_MEDIA' | 'FLYER';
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
	reason?: string | null; //  a skip's: "past date"
	added?: FlyerAdded; //       evidence that also filled in what the night lacked
	noted?: string | null; //    the differences, as written to its call note
}
/** What an "Attach + add" put on the night: only what it lacked. */
export interface FlyerAdded {
	acts: string[];
	startTime: string | null;
	price: string | null; //    as the flyer words it
	offer?: FlyerOffer | null; // an offer the night didn't have
}
/** An offer as the flyer shows it. */
export interface FlyerOffer {
	kind: string; //            DRINK · FOOD · ENTRY · THEME · OTHER
	label: string;
	condition: string | null;
	until: string | null;
}
export const isFlyerValue = (v: unknown): v is FlyerValue => !!v && typeof v === 'object' && (v as { flyer?: unknown }).flyer === true;

export type FlyerAction = 'ADD' | 'EVIDENCE' | 'SKIP';
/** A handled flyer, under it: "→ lead: Fauti at Kyaddie, Sun 20 Dec" / "→ evidence for: Live Band Sunday at Kyadi" / "→ skipped: past date". */
export function handledLine(h: { action: FlyerAction; eventName: string; dateLabel: string | null; reason?: string | null }): string {
	if (h.action === 'SKIP') return `→ skipped${h.reason?.trim() ? `: ${h.reason.trim()}` : ''}`;
	return h.action === 'ADD' ? `→ lead: ${h.eventName}${h.dateLabel ? `, ${h.dateLabel}` : ''}` : `→ evidence for: ${h.eventName}`;
}

/** The note a lead carries: where it came from, in the caller's words. */
export const flyerNote = (whereSeen: string | null | undefined, source: string) =>
	`From a flyer (${source === 'SOCIAL_MEDIA' ? 'social media' : source.toLowerCase().replaceAll('_', ' ')})${whereSeen?.trim() ? ` — ${whereSeen.trim()}` : ''}. Needs a call.`;

/** A night on file, as the flyer is held against it. */
export interface OnFile {
	billed: string[]; //        its lineup, and the acts that take turns
	startTime: string | null;
	priced: boolean; //         any price at all: rows, gate, advance or the words
	amounts: number[]; //       its price rows' amounts
	priceWords: string | null; // a one-off's price as advertised
	offers?: { kind: string; label: string }[]; // its offers (the standing night's, and that date's)
}
/** What the form says. `amounts`: the price read as prices — null when any part doesn't read. */
export interface FromFlyer {
	lineup: string[];
	startTime: string | null;
	price: string | null;
	amounts: number[] | null;
	offer?: FlyerOffer | null;
}
export interface FlyerAdds extends FlyerAdded {
	differs: string[]; //       "starts 22:00 on the flyer, 21:00 on file" — for the call note, never written over the night
}

const same = (a: string, b: string) => a.trim().toLowerCase().replace(/\s+/g, ' ') === b.trim().toLowerCase().replace(/\s+/g, ' ');
const sorted = (xs: number[]) => [...xs].sort((a, b) => a - b).join(',');

/**
 * What a flyer could add to the night it matched: acts not billed, a start
 * time or a price the night lacks. Never what the night already has — where
 * the flyer says otherwise, that's a difference, for the call note.
 */
export function flyerAdds(night: OnFile, flyer: FromFlyer): FlyerAdds {
	const acts = flyer.lineup.map((n) => n.trim()).filter((n, i, all) => n && all.findIndex((m) => same(m, n)) === i && !night.billed.some((b) => same(b, n)));
	const differs: string[] = [];
	let startTime: string | null = null;
	if (flyer.startTime) {
		if (!night.startTime) startTime = flyer.startTime;
		else if (night.startTime !== flyer.startTime) differs.push(`starts ${flyer.startTime} on the flyer, ${night.startTime} on file`);
	}
	let price: string | null = null;
	const words = flyer.price?.trim() || null;
	if (words) {
		if (!night.priced) price = words;
		else {
			const agrees = (night.priceWords && same(night.priceWords, words)) || (flyer.amounts?.length && night.amounts.length && sorted(flyer.amounts) === sorted(night.amounts));
			if (!agrees) differs.push(`price on the flyer: ${words}${night.priceWords ? ` (on file: ${night.priceWords})` : ''}`);
		}
	}
	// An offer the night doesn't have — the same type and wording counts as had. Added beside its others, never instead.
	const offer = flyer.offer && !(night.offers ?? []).some((o) => o.kind === flyer.offer!.kind && same(o.label, flyer.offer!.label)) ? flyer.offer : null;
	return { acts, startTime, price, offer, differs };
}

const listed = (xs: string[]) => (xs.length < 2 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}`);

/** The second answer to "Already on file?": "Attach + add Heaven Sam to the lineup" — null when the flyer adds nothing and differs in nothing. */
export function attachAddLabel(a: FlyerAdds): string | null {
	const parts = [
		a.acts.length ? `${listed(a.acts)} to the lineup` : '',
		a.startTime ? `the start time (${a.startTime})` : '',
		a.price ? `the price (${a.price})` : '',
		a.offer ? `the ${a.offer.kind === 'THEME' ? 'theme' : 'offer'} (${a.offer.label})` : ''
	].filter(Boolean);
	if (parts.length) return `Attach + add ${listed(parts)}${a.differs.length ? ', and note what differs' : ''}`;
	return a.differs.length ? 'Attach + note what differs for a call' : null;
}

/** The call-note line for what the flyer says otherwise. */
export const differsNote = (differs: string[], source: string) =>
	differs.length ? `Flyer (${source === 'SOCIAL_MEDIA' ? 'social media' : source.toLowerCase().replaceAll('_', ' ')}) differs: ${differs.join('; ')}. Needs a call.` : null;
