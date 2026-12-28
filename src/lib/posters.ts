// Posters, the pure part: which images are accepted, which links are refused,
// what a poster is called in Drive, and which poster a night shows on a date.
// No database, no network — tested from fixtures. The work is
// lib/server/posters.ts; the Drive upload lib/server/drive.ts.

export const POSTER_MAX_BYTES = 10 * 1024 * 1024;
export const DRIVE_MAX_PX = 1500; //  the JPEG copy's long side, at most
export const DRIVE_MAX_ATTEMPTS = 10;
export const POSTER_BUCKET = 'posters';

export type PosterScope = 'standing' | 'date';

/** The image type from the bytes themselves — never the name or the header. JPEG, PNG and WebP only. */
export function sniffImage(b: Uint8Array): 'image/jpeg' | 'image/png' | 'image/webp' | null {
	if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg';
	if (b.length >= 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47 && b[4] === 0x0d && b[5] === 0x0a && b[6] === 0x1a && b[7] === 0x0a) return 'image/png';
	if (b.length >= 12 && String.fromCharCode(...b.slice(0, 4)) === 'RIFF' && String.fromCharCode(...b.slice(8, 12)) === 'WEBP') return 'image/webp';
	return null;
}

export const EXT: Record<string, string> = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' };
export const posterPath = (sha256: string, mime: string) => `sha256/${sha256}.${EXT[mime] ?? 'bin'}`;

export const NOT_AN_IMAGE = 'That isn’t a JPEG, PNG or WebP image.';
export const TOO_LARGE = 'That image is over 10 MB — use a smaller copy.';
export const STANDING_IS_GENERIC = 'A flyer that shows a date or a guest can’t be the standing poster — choose “this date only”.';

// Pages, not images: a post or a profile. The image itself (its own address) is what's taken.
const PAGE_HOSTS = /(^|\.)(instagram\.com|instagr\.am|facebook\.com|fb\.com|fb\.me|tiktok\.com|x\.com|twitter\.com|threads\.net)$/i;

/**
 * Why an image URL is refused before anything is fetched, or null. Only a
 * direct link to an image: a social post or profile is a page (open the image
 * and copy its own address); never our own machine or a private network.
 */
export function refuseImageUrl(raw: string): string | null {
	let u: URL;
	try {
		u = new URL(raw.trim());
	} catch {
		return 'That isn’t a link.';
	}
	if (u.protocol !== 'https:' && u.protocol !== 'http:') return 'Only http(s) image links are read.';
	if (u.username || u.password) return 'A link with a login in it isn’t read.';
	if (PAGE_HOSTS.test(u.hostname)) return 'That’s a post or profile page, not an image. Open the image itself and copy its address — or download it and upload the file.';
	if (privateHost(u.hostname)) return 'That link points inside a private network — not read.';
	return null;
}

/** localhost, .local / .internal names, and IP literals in loopback, private, link-local or unique-local ranges. */
export function privateHost(host: string): boolean {
	const h = host.replace(/^\[|\]$/g, '').toLowerCase();
	if (h === 'localhost' || h.endsWith('.localhost') || h.endsWith('.local') || h.endsWith('.internal') || !h.includes('.') && !h.includes(':')) return true;
	const v4 = h.match(/^(\d+)\.(\d+)\.(\d+)\.(\d+)$/);
	if (v4) {
		const [a, b] = [Number(v4[1]), Number(v4[2])];
		return a === 0 || a === 10 || a === 127 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127) || a >= 224;
	}
	if (h.includes(':')) return h === '::1' || h === '::' || h.startsWith('fc') || h.startsWith('fd') || h.startsWith('fe80') || h.startsWith('::ffff:');
	return false;
}

const clean = (s: string) => s.replace(/[\\/:*?"<>|\u0000-\u001f]+/g, ' ').replace(/\s+/g, ' ').trim();

/** The Drive file's name: "<venue> - <night>.jpg", or "… - YYYY-MM-DD.jpg" for one date's poster. */
export function driveName(venue: string, night: string, date: string | null) {
	return `${clean(venue)} - ${clean(night)}${date ? ` - ${date}` : ''}.jpg`;
}

export const driveLink = (fileId: string) => `https://drive.google.com/file/d/${fileId}/view`;

/** The folder posters go in: production's, or dev's own — never the other's. */
export const libraryFolder = (dev: boolean) => (dev ? 'Posters - Library (dev)' : 'Posters - Library');

// ── Which poster a night shows ───────────────────────────────────────────

export interface LivePoster {
	id: string;
	residencyId: string | null;
	occurrenceId: string | null;
	date: string | null; // YYYY-MM-DD
	showsDate: boolean;
	showsGuest: boolean;
	driveFileId: string | null;
	driveStatus: 'PENDING' | 'STORED' | 'FAILED';
	retiredAt: string | null;
}

/** A night on a date, as the week's rows give it: a standing night's date, an override of one, or a one-off. */
export interface NightOn {
	residencyId: string | null; // the standing night behind it, if any
	occurrenceId: string | null; // a dated row (an override or a one-off)
	date: string;
}

export type PosterRule = 'date' | 'standing';

/**
 * The poster a night shows on a date: that date's own, else the night's live
 * standing one (never one that names a date or a guest), else none. A poster
 * whose Drive copy isn't made yet counts as none — Cora couldn't open it.
 */
export function pickPoster(n: NightOn, posters: readonly LivePoster[]): { poster: LivePoster; rule: PosterRule } | null {
	const usable = (p: LivePoster) => !p.retiredAt && p.driveStatus === 'STORED' && !!p.driveFileId;
	const dated = posters.find(
		(p) => usable(p) && ((n.occurrenceId && p.occurrenceId === n.occurrenceId) || (n.residencyId && p.residencyId === n.residencyId && p.date === n.date))
	);
	if (dated) return { poster: dated, rule: 'date' };
	const standing = posters.find((p) => usable(p) && n.residencyId && p.residencyId === n.residencyId && p.date === null && !p.showsDate && !p.showsGuest);
	return standing ? { poster: standing, rule: 'standing' } : null;
}

/** A week row's night: STANDING and OVERRIDE rows carry their standing night; OVERRIDE and ONE-OFF rows are dated rows (key = occurrence id). */
export const nightOfRow = (r: { key: string; kind: string; residencyId?: string; date: string }): NightOn => ({
	residencyId: r.residencyId ?? null,
	occurrenceId: r.kind === 'STANDING' ? null : r.key,
	date: r.date
});
