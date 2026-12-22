// A place named in a message must agree with the venue it's matched to.
// "Arrows bar Hoima" is not our Arrow's Bar in Kampala, however close the
// names: a town or area said beside a venue's name is part of which venue it
// is. Pure — the checks (check.ts) use it on every new night's venue, so it
// holds whatever the model matched.

/** Towns outside Kampala: never matched to a Kampala venue on its name alone. */
export const UPCOUNTRY = [
	'Arua', 'Busia', 'Bushenyi', 'Entebbe', 'Fort Portal', 'Gulu', 'Hoima', 'Iganga', 'Jinja', 'Kabale', 'Kalangala', 'Kasese', 'Kayunga', 'Kitgum', 'Kyotera',
	'Lira', 'Lugazi', 'Luweero', 'Masaka', 'Masindi', 'Mbale', 'Mbarara', 'Mityana', 'Mubende', 'Mukono', 'Njeru', 'Ntungamo', 'Soroti', 'Tororo'
] as const;

const lower = (s: string) => s.toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '');
// A road named after a town is not the town: "off Hoima Rd.", "Entebbe Rd. South", "Jinja-Kmpla highway".
const ROADS = /\b[a-z]+(?:\s*[-–]\s*[a-z]+)*\.?\s+(?:rd|road|highway|hwy|expressway|express\s+highway)\b\.?/g;
/** Text as places are read in it: lowercased, accents and roads gone, words only. */
export const placeText = (s: string) =>
	` ${lower(s)
		.replace(ROADS, ' ')
		.replace(/[^a-z0-9]+/g, ' ')
		.trim()} `;
const has = (text: string, place: string) => placeText(text).includes(` ${placeText(place).trim()} `);

/** The upcountry towns a piece of text names (roads named after them don't count). */
export const townsIn = (text: string) => UPCOUNTRY.filter((t) => has(text, t));

export interface PlacedVenue {
	name: string;
	zone?: string | null; //      "UPCOUNTRY", "KOLOLO"
	division?: string | null; //  the zone's division: "Kampala Central", "Outside Kampala region"
	areas?: string[];
	location?: string | null;
}

const where = (v: PlacedVenue) => [v.name, v.zone ?? '', v.division ?? '', ...(v.areas ?? []), v.location ?? ''].join(' · ');
const placed = (v: PlacedVenue) => !!(v.zone || v.areas?.length || v.location);
/** Outside Kampala: the upcountry zone, or a town named in its zone, areas or address. */
const outOfKampala = (v: PlacedVenue) => v.zone === 'UPCOUNTRY' || /outside kampala/i.test(v.division ?? '') || townsIn(where(v)).length > 0;

/**
 * Whether `place` (said beside the venue's name in a message) agrees with
 * the venue: true when the venue's zone, areas, address or name say it;
 * false when they say otherwise; null when the venue isn't placed at all, so
 * nothing can be told — except for an upcountry town, which a venue must
 * positively be in: on a name alone it never agrees.
 */
export function placeAgrees(place: string, v: PlacedVenue): boolean | null {
	const p = placeText(place).trim();
	if (!p) return true;
	if (p === 'kampala' || p === 'kla') return !outOfKampala(v);
	if (has(where(v), place)) return true;
	if (UPCOUNTRY.some((t) => placeText(t).trim() === p)) return false;
	return placed(v) ? false : null;
}

/** "Arrows bar Hoima" → "Arrows Bar, Hoima": the venue as written, with the town it was said in set apart. */
export function newVenueName(asWritten: string, place: string) {
	const title = (t: string) => t.replace(/(^|\s)([a-z])/g, (_, sp, c) => sp + c.toUpperCase()); // "arrow's bar" → "Arrow's Bar"
	const town = title(place.trim());
	const words = asWritten
		.replace(new RegExp(String.raw`[,\s]*\b${town.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\b\s*$`, 'i'), '')
		.trim();
	return `${title(words || asWritten.trim())}, ${town}`;
}
