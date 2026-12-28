// WhatsApp locations as venue pins: what the review says about one. Pure — the
// numbers come from lib/server/locations.ts, the write from venues.ts
// (pinFromLocation → pinWrite: the venue page's own pin path).
//
// A location is only ever a question. "Set as pin for <venue>? <zone>" with
// [Yes] [No] on WhatsApp — for a number attached to exactly one venue — and on
// the web review page, where any other number gets a venue picker. Nothing is
// set without a tap.

import { mapsLink } from '../pin.js';

export interface PinState {
	zoneName: string | null;
	zoneSource: 'COMPUTED' | 'OVERRIDE' | null;
	nearLine: string[];
}

/** What setting this location as the venue's pin would do — every number the question shows. */
export interface PinPreview {
	venueName: string;
	lat: number;
	lng: number;
	/** The zone the pin is in, and any zone a line within NEAR_LINE_M could put it in (the pin's own first). */
	at: { zone: string | null; candidates: string[]; lines: { zone: string; metres: number }[] };
	before: PinState; // the venue's zone now
	after: PinState; //  its zone with this pin (pins.ts zoneForPin)
	/** The pin it would replace, if it has one: where it came from and how far away it is. */
	replaces: { source: string | null; metres: number } | null;
	place: string | null; // a shared place's name and address, as WhatsApp gave them
}

/** "KOLOLO", "KOLOLO or NAKASERO", or no zone at all. */
export function zoneWords(at: PinPreview['at']) {
	if (!at.zone) return 'no zone (outside every district)';
	return at.candidates.length > 1 ? `${at.candidates.join(' or ')} — near the line` : at.zone;
}

const SOURCE: Record<string, string> = { MANUAL: 'a pasted pin', WHATSAPP: 'an earlier WhatsApp location', GOOGLE: 'Google', OSM: 'OpenStreetMap' };
const far = (m: number) => (m >= 1000 ? `${(m / 1000).toFixed(1)} km` : `${Math.round(m)} m`);

/** What Yes would do to the venue's zone, in a line or two — the pin rules, not new ones. */
export function pinOutcome(p: PinPreview): string[] {
	const out: string[] = [];
	const { at, before, after } = p;
	if (!at.zone) out.push('It’s outside every district on the map — check it before saying yes.');
	else if (after.nearLine.length) {
		const lines = at.lines.map((l) => `${l.metres} m from ${l.zone}`).join(', ');
		const kept = before.zoneName && (before.zoneSource === 'OVERRIDE' || before.zoneSource === null);
		out.push(
			kept
				? `Near the line (${lines}): its zone stays ${before.zoneName}, flagged for you to pick on the page.`
				: before.zoneName
					? `Near the line (${lines}): its zone ${before.zoneName} is cleared for you to pick on the page.`
					: `Near the line (${lines}): the zone is left for you to pick on the page.`
		);
	} else if (after.zoneName === at.zone && after.zoneSource === 'COMPUTED') {
		if (before.zoneName === at.zone) out.push(`Its zone stays ${at.zone}.`);
		else if (before.zoneName) out.push(`Moves it from ${before.zoneName} to ${at.zone}.`);
		else out.push(`Puts it in ${at.zone}.`);
	} else if (before.zoneSource === 'OVERRIDE') out.push(before.zoneName === at.zone ? `Its zone stays ${at.zone} (set by hand).` : `Its zone stays ${before.zoneName} (set by hand); the pin says ${at.zone}.`);
	else if (before.zoneName) out.push(`Its zone stays ${before.zoneName}; the pin says ${at.zone}, so it goes on Pin disagrees.`);
	if (p.replaces) out.push(`Replaces its pin from ${SOURCE[p.replaces.source ?? ''] ?? 'before'}, ${far(p.replaces.metres)} away.`);
	return out;
}

export const PIN_BUTTONS = [
	{ choice: 'y', title: 'Yes' },
	{ choice: 'n', title: 'No' }
];

/** The WhatsApp question: "Set as pin for Arrow's Bar? KOLOLO", what it would do, where it is. */
export function pinQuestion(p: PinPreview) {
	const lines = [`Set as pin for ${p.venueName}? ${zoneWords(p.at)}`, ...(p.place ? [`Shared: ${p.place}`] : []), ...pinOutcome(p), mapsLink(p.lat, p.lng)];
	return { text: lines.join('\n').slice(0, 1000), buttons: PIN_BUTTONS };
}

/** The ✓ line after the tap. */
export function pinAck(venueName: string, answer: 'SET' | 'NO', after?: PinState) {
	if (answer === 'NO') return `Pin not set: ${venueName}`;
	if (after?.nearLine.length) return `Pin set: ${venueName} — near the line, zone for you on the page`;
	return `Pin set: ${venueName}${after?.zoneName ? ` → ${after.zoneName}` : ''}`;
}

/** The summary's lines about locations waiting. */
export function locationLines(offered: string[], unplaced: number) {
	const lines: string[] = [];
	if (offered.length) lines.push(`${offered.length} location${offered.length === 1 ? '' : 's'} to set as ${offered.length === 1 ? 'a pin' : 'pins'} (${offered.join(', ')}).`);
	if (unplaced) lines.push(`${unplaced} location${unplaced === 1 ? '' : 's'} from ${unplaced === 1 ? 'a number' : 'numbers'} with no single venue — pick the venue on the page.`);
	return lines;
}

/** For YSM to send himself, as a broadcast: asking each venue for its location. */
export const LOCATION_BROADCAST =
	'Hi from PartyWeya 👋 To put you on the right spot on our map, please share your venue’s location here: tap 📎 (or +) → Location → Send your current location while you’re at the venue. Thank you!';
