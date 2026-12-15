// Inbox media (stage 1c), the pure part: which media are stored, how each is
// shown, image sizes read from the bytes, and the expiry decision for files
// that several messages share. No database, no network — tested from fixtures.
//
// Stored: images (jpeg / png / webp / heic) and documents. Decided by the
// file's own MIME type, not the message kind — a photo sent "as a document"
// is image/jpeg and shows inline. Voice notes, audio, video and stickers are
// never stored, whatever their type says.

export const BUCKET = 'inbox-media';
export const KEEP_DAYS = 90;
export const MAX_ATTEMPTS = 10;
export const WARN_BYTES = 700 * 1024 * 1024; // log a warning above this (the Free plan has 1 GB)
export const SIGNED_SECONDS = 300; //           a signed link lives five minutes

/** A message's media as the pages get it (no path, no hash: the browser opens it through /api/inbox/media/[id]). */
export interface MediaRow {
	id: string;
	status: 'STORED' | 'FAILED' | 'EXPIRED';
	mimeType: string;
	fileName: string | null;
	bytes: number | null;
	width: number | null;
	height: number | null;
	attempts: number;
}
export const MEDIA_ROW = { id: true, status: true, mimeType: true, fileName: true, bytes: true, width: true, height: true, attempts: true } as const;

/** How a stored file is shown: an inline image, a PDF card, or a download link. */
export type View = 'image' | 'pdf' | 'file';

const INLINE = new Set(['image/jpeg', 'image/png', 'image/webp']);
const IMAGES = new Set([...INLINE, 'image/heic', 'image/heif']);
const NEVER = new Set(['VOICE', 'AUDIO', 'VIDEO', 'STICKER']);

const baseMime = (mime: string | null | undefined) => (mime ?? '').split(';')[0].trim().toLowerCase();

/**
 * Whether a message's media is stored, and as what — null when it isn't.
 * Only IMAGE and DOCUMENT messages; an image type stored as an image, a PDF
 * as a PDF, any other document as a file — but never audio or video, even
 * sent as a document.
 */
export function storeAs(kind: string, mime: string | null | undefined): View | null {
	if (NEVER.has(kind) || (kind !== 'IMAGE' && kind !== 'DOCUMENT')) return null;
	const m = baseMime(mime);
	if (IMAGES.has(m)) return 'image';
	if (m === 'application/pdf') return 'pdf';
	if (kind === 'IMAGE' || !m || m.startsWith('audio/') || m.startsWith('video/')) return null;
	return 'file';
}

/** How a stored file shows: inline only where every browser can draw it (HEIC can't — a link). */
export function viewOf(mime: string): View {
	const m = baseMime(mime);
	if (INLINE.has(m)) return 'image';
	if (m === 'application/pdf') return 'pdf';
	return 'file';
}

export interface Source {
	url: string;
	mime: string;
	fileName: string | null;
}

type J = Record<string, unknown>;
const obj = (v: unknown): J | null => (v && typeof v === 'object' && !Array.isArray(v) ? (v as J) : null);
const str = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v.trim() : null);

/**
 * Where to fetch a message's media, from the mediaMeta the parser kept:
 * the coexistence shape ({ url, mime_type, filename }) or the general
 * messaging shape ([{ url, content_type }]). Null without a URL.
 */
export function sourceOf(mediaMeta: unknown): Source | null {
	const part = obj(mediaMeta) ?? obj(Array.isArray(mediaMeta) ? mediaMeta[0] : null);
	const url = str(part?.url);
	if (!part || !url || !/^https:\/\//.test(url)) return null;
	return { url, mime: baseMime(str(part.mime_type) ?? str(part.content_type)) || 'application/octet-stream', fileName: str(part.filename) };
}

const EXT: Record<string, string> = {
	'image/jpeg': 'jpg',
	'image/png': 'png',
	'image/webp': 'webp',
	'image/heic': 'heic',
	'image/heif': 'heif',
	'application/pdf': 'pdf'
};

/** The storage path: by content, so one file serves every message that sent it. */
export function pathFor(sha256: string, mime: string, fileName: string | null): string {
	const fromName = fileName?.match(/\.([a-z0-9]{1,8})$/i)?.[1]?.toLowerCase();
	return `sha256/${sha256}.${EXT[baseMime(mime)] ?? fromName ?? 'bin'}`;
}

export const expiryOf = (storedAt: Date) => new Date(+storedAt + KEEP_DAYS * 86_400_000);

/** Width and height read from a JPEG, PNG or WebP header; null for anything else. */
export function imageSize(b: Uint8Array): { width: number; height: number } | null {
	const u16be = (i: number) => (b[i] << 8) | b[i + 1];
	const u32be = (i: number) => ((b[i] << 24) | (b[i + 1] << 16) | (b[i + 2] << 8) | b[i + 3]) >>> 0;
	const u24le = (i: number) => b[i] | (b[i + 1] << 8) | (b[i + 2] << 16);
	const ascii = (i: number, n: number) => String.fromCharCode(...b.subarray(i, i + n));
	// PNG: the IHDR chunk comes first.
	if (b.length >= 24 && b[0] === 0x89 && ascii(1, 3) === 'PNG') return { width: u32be(16), height: u32be(20) };
	// JPEG: walk the segments to the first start-of-frame.
	if (b.length >= 4 && b[0] === 0xff && b[1] === 0xd8) {
		let i = 2;
		while (i + 9 < b.length) {
			if (b[i] !== 0xff) return null;
			const marker = b[i + 1];
			if (marker === 0xff) { i++; continue; } // padding
			const len = u16be(i + 2);
			if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) return { width: u16be(i + 7), height: u16be(i + 5) };
			i += 2 + len;
		}
		return null;
	}
	// WebP: lossy (VP8), lossless (VP8L) or extended (VP8X).
	if (b.length >= 30 && ascii(0, 4) === 'RIFF' && ascii(8, 4) === 'WEBP') {
		const chunk = ascii(12, 4);
		if (chunk === 'VP8 ') return { width: u16le(b, 26) & 0x3fff, height: u16le(b, 28) & 0x3fff };
		if (chunk === 'VP8L') {
			const bits = b[21] | (b[22] << 8) | (b[23] << 16) | (b[24] << 24);
			return { width: (bits & 0x3fff) + 1, height: ((bits >> 14) & 0x3fff) + 1 };
		}
		if (chunk === 'VP8X') return { width: u24le(24) + 1, height: u24le(27) + 1 };
	}
	return null;
}
const u16le = (b: Uint8Array, i: number) => b[i] | (b[i + 1] << 8);

export interface Held {
	id: string;
	storagePath: string | null;
	status: 'STORED' | 'FAILED' | 'EXPIRED';
	expiresAt: Date | null;
}

/**
 * Expiry, given every row that points at the files in question: which rows
 * expire now (STORED, past expiresAt) and which files can go — only those no
 * unexpired STORED row still points at (a flyer sent again last week keeps
 * the file alive for the newer message).
 */
export function expiryPlan(rows: Held[], now: Date): { expire: string[]; deleteFiles: string[] } {
	const due = (r: Held) => r.status === 'STORED' && !!r.expiresAt && +r.expiresAt <= +now;
	const expire = rows.filter(due);
	const live = new Set(rows.filter((r) => r.status === 'STORED' && !due(r) && r.storagePath).map((r) => r.storagePath!));
	const deleteFiles = [...new Set(expire.map((r) => r.storagePath).filter((p): p is string => !!p && !live.has(p)))];
	return { expire: expire.map((r) => r.id), deleteFiles };
}

/** Whether a FAILED row is tried again. */
export const retryable = (m: { status: string; attempts: number }) => m.status === 'FAILED' && m.attempts < MAX_ATTEMPTS;

/** What the thread shows for a row that isn't a stored file. */
export function mediaNote(m: { status: string; attempts: number }): string {
	if (m.status === 'EXPIRED') return 'flyer deleted after 90 days';
	if (m.status === 'FAILED') return retryable(m) ? 'couldn’t fetch — retrying' : `failed after ${m.attempts} tries`;
	return '';
}

/** "312 MB" / "4.2 MB" / "820 KB". */
export function sizeLabel(bytes: number): string {
	if (bytes >= 100 * 1024 * 1024) return `${Math.round(bytes / 1024 / 1024)} MB`;
	if (bytes >= 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
	return bytes <= 0 ? '0 KB' : `${Math.max(1, Math.round(bytes / 1024))} KB`;
}
