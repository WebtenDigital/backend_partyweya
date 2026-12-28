// Google Drive, for posters: YSM's own account, scope drive.file only — the
// backend sees and writes only the files it made. One grant per database
// (DriveGrant), its refresh token encrypted with POSTER_TOKEN_KEY. The backend
// makes its Library folder itself, at the top of My Drive, the first time it
// uploads; YSM may move it anywhere — it keeps access. Nothing is ever deleted
// and no sharing is changed. No client library: four calls don't need one.
// Everything takes a `fetch`, so the tests fake Google whole.

import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import type { Tx } from './db.js';

export const DRIVE_SCOPE = 'https://www.googleapis.com/auth/drive.file';
const AUTH = 'https://accounts.google.com/o/oauth2/v2/auth';
const TOKEN = 'https://oauth2.googleapis.com/token';
const API = 'https://www.googleapis.com/drive/v3';
const UPLOAD = 'https://www.googleapis.com/upload/drive/v3/files';

export interface DriveConfig {
	clientId: string;
	clientSecret: string;
	tokenKey: string; //    POSTER_TOKEN_KEY
	ownerEmail: string; //  DRIVE_OWNER_EMAIL: the only account a grant is taken from
	folderName: string; //  "Posters - Library", or dev's "Posters - Library (dev)"
	fetch?: typeof fetch;
}

/** Not connected, or the grant was revoked or expired: /posters links to reconnect. */
export class DriveNotConnected extends Error {}
export class DriveError extends Error {}

export const configured = (c: Partial<DriveConfig>): c is DriveConfig => !!(c.clientId && c.clientSecret && c.tokenKey && c.ownerEmail && c.folderName);

// ── The refresh token, encrypted ─────────────────────────────────────────

/** 32 bytes from the key: itself if it is base64 of 32 bytes (openssl rand -base64 32), else its SHA-256. */
function keyBytes(key: string) {
	const b = Buffer.from(key, 'base64');
	return b.length === 32 ? b : createHash('sha256').update(key).digest();
}
export function sealToken(key: string, token: string) {
	const iv = randomBytes(12);
	const c = createCipheriv('aes-256-gcm', keyBytes(key), iv);
	const body = Buffer.concat([c.update(token, 'utf8'), c.final()]);
	return [iv, c.getAuthTag(), body].map((b) => b.toString('base64url')).join('.');
}
export function openToken(key: string, sealed: string) {
	const [iv, tag, body] = sealed.split('.').map((s) => Buffer.from(s, 'base64url'));
	const d = createDecipheriv('aes-256-gcm', keyBytes(key), iv);
	d.setAuthTag(tag);
	return Buffer.concat([d.update(body), d.final()]).toString('utf8');
}

// ── Consent ──────────────────────────────────────────────────────────────

/** Google's consent page: drive.file only, offline (a refresh token), consent asked every time so one is always issued. */
export function authUrl(c: Pick<DriveConfig, 'clientId' | 'ownerEmail'>, redirectUri: string, state: string) {
	const q = new URLSearchParams({
		client_id: c.clientId,
		redirect_uri: redirectUri,
		response_type: 'code',
		scope: DRIVE_SCOPE,
		access_type: 'offline',
		prompt: 'consent',
		include_granted_scopes: 'false',
		login_hint: c.ownerEmail,
		state
	});
	return `${AUTH}?${q}`;
}

async function tokenCall(c: DriveConfig, body: Record<string, string>) {
	const res = await (c.fetch ?? fetch)(TOKEN, {
		method: 'POST',
		headers: { 'content-type': 'application/x-www-form-urlencoded' },
		body: new URLSearchParams({ client_id: c.clientId, client_secret: c.clientSecret, ...body }),
		signal: AbortSignal.timeout(10_000)
	});
	const j = (await res.json().catch(() => ({}))) as { access_token?: string; refresh_token?: string; expires_in?: number; error?: string; error_description?: string };
	return { ok: res.ok, status: res.status, ...j };
}

/** Whose Drive a token opens — read through Drive itself (about.get), so no scope beyond drive.file is asked. */
async function whoseDrive(c: DriveConfig, access: string) {
	const res = await (c.fetch ?? fetch)(`${API}/about?fields=user(emailAddress)`, { headers: { authorization: `Bearer ${access}` }, signal: AbortSignal.timeout(10_000) });
	if (!res.ok) throw new DriveError(`Drive about: HTTP ${res.status}`);
	return ((await res.json()) as { user?: { emailAddress?: string } }).user?.emailAddress ?? null;
}

/**
 * The consent page's answer: the code exchanged, the account checked against
 * DRIVE_OWNER_EMAIL (any other account is refused and nothing is kept), the
 * refresh token stored encrypted, the Library folder made if it isn't there.
 */
export async function connect(db: Tx, c: DriveConfig, code: string, redirectUri: string) {
	const t = await tokenCall(c, { code, redirect_uri: redirectUri, grant_type: 'authorization_code' });
	if (!t.ok || !t.access_token) throw new DriveError(`Google refused the sign-in (${t.error ?? t.status}).`);
	if (!t.refresh_token) throw new DriveError('Google gave no refresh token — remove the app’s access in your Google Account, then connect again.');
	const email = await whoseDrive(c, t.access_token);
	if (!email || email.toLowerCase() !== c.ownerEmail.trim().toLowerCase()) throw new DriveError('That Google account isn’t the one posters are saved to. Sign in with the owner’s account.');
	const sealed = sealToken(c.tokenKey, t.refresh_token);
	await db.driveGrant.upsert({
		where: { id: 'drive' },
		create: { email, refreshToken: sealed },
		update: { email, refreshToken: sealed, grantedAt: new Date(), lastError: null, lastErrorAt: null }
	});
	cached = { sealed, access: t.access_token, until: Date.now() + (t.expires_in ?? 3000) * 1000 - 60_000 };
	await folder(db, c);
	return { email };
}

// ── Uploads ──────────────────────────────────────────────────────────────

let cached: { sealed: string; access: string; until: number } | null = null;

async function grantOf(db: Tx) {
	const g = await db.driveGrant.findUnique({ where: { id: 'drive' } });
	if (!g) throw new DriveNotConnected('Google Drive isn’t connected — connect it on /posters.');
	if (g.lastError?.startsWith('invalid_grant')) throw new DriveNotConnected('Drive access was revoked or has expired — reconnect on /posters.');
	return g;
}

async function accessToken(db: Tx, c: DriveConfig) {
	const g = await grantOf(db);
	if (cached && cached.sealed === g.refreshToken && cached.until > Date.now()) return cached.access;
	let refresh: string;
	try {
		refresh = openToken(c.tokenKey, g.refreshToken);
	} catch {
		throw new DriveNotConnected('The stored Drive grant can’t be read with this POSTER_TOKEN_KEY — reconnect on /posters.');
	}
	const t = await tokenCall(c, { refresh_token: refresh, grant_type: 'refresh_token' });
	if (t.error === 'invalid_grant') {
		await db.driveGrant.update({ where: { id: 'drive' }, data: { lastError: `invalid_grant: ${t.error_description ?? 'revoked or expired'}`.slice(0, 300), lastErrorAt: new Date() } });
		throw new DriveNotConnected('Drive access was revoked or has expired — reconnect on /posters.');
	}
	if (!t.ok || !t.access_token) throw new DriveError(`Google token: ${t.error ?? `HTTP ${t.status}`}`);
	cached = { sealed: g.refreshToken, access: t.access_token, until: Date.now() + (t.expires_in ?? 3000) * 1000 - 60_000 };
	return t.access_token;
}

async function api(c: DriveConfig, access: string, url: string, init: RequestInit = {}) {
	return (c.fetch ?? fetch)(url, { ...init, headers: { ...(init.headers as Record<string, string>), authorization: `Bearer ${access}` }, signal: AbortSignal.timeout(30_000) });
}

/** The Library folder's id: the one this grant made, if it's still there (not trashed), else a new one at the top of My Drive. */
async function folder(db: Tx, c: DriveConfig) {
	const access = await accessToken(db, c);
	const g = await grantOf(db);
	if (g.folderId && g.folderName === c.folderName) {
		const res = await api(c, access, `${API}/files/${encodeURIComponent(g.folderId)}?fields=id,trashed`);
		if (res.ok && !((await res.json()) as { trashed?: boolean }).trashed) return g.folderId;
		if (res.status !== 404 && !res.ok) throw new DriveError(`Drive folder: HTTP ${res.status}`);
	}
	const res = await api(c, access, `${API}/files?fields=id`, {
		method: 'POST',
		headers: { 'content-type': 'application/json' },
		body: JSON.stringify({ name: c.folderName, mimeType: 'application/vnd.google-apps.folder' })
	});
	if (!res.ok) throw new DriveError(`Drive folder create: HTTP ${res.status} ${(await res.text().catch(() => '')).slice(0, 200)}`);
	const id = ((await res.json()) as { id: string }).id;
	await db.driveGrant.update({ where: { id: 'drive' }, data: { folderId: id, folderName: c.folderName } });
	return id;
}

export interface Drive {
	/** Upload one file into the Library folder; its Drive file id. */
	upload(name: string, bytes: Uint8Array, mime: string): Promise<string>;
}

export function googleDrive(db: Tx, c: DriveConfig): Drive {
	return {
		async upload(name, bytes, mime) {
			const parent = await folder(db, c);
			const access = await accessToken(db, c);
			const boundary = `pw${randomBytes(12).toString('hex')}`;
			const meta = JSON.stringify({ name, parents: [parent], mimeType: mime });
			const body = Buffer.concat([
				Buffer.from(`--${boundary}\r\ncontent-type: application/json; charset=UTF-8\r\n\r\n${meta}\r\n--${boundary}\r\ncontent-type: ${mime}\r\n\r\n`),
				Buffer.from(bytes),
				Buffer.from(`\r\n--${boundary}--\r\n`)
			]);
			const res = await api(c, access, `${UPLOAD}?uploadType=multipart&fields=id`, { method: 'POST', headers: { 'content-type': `multipart/related; boundary=${boundary}` }, body });
			if (res.status === 401) {
				cached = null;
				throw new DriveError('Drive refused the token (401) — retried later.');
			}
			if (!res.ok) throw new DriveError(`Drive upload: HTTP ${res.status} ${(await res.text().catch(() => '')).slice(0, 200)}`);
			return ((await res.json()) as { id: string }).id;
		}
	};
}

/** What /posters says about the grant. */
export async function grantState(db: Tx): Promise<{ connected: boolean; email: string | null; folderName: string | null; error: string | null }> {
	const g = await db.driveGrant.findUnique({ where: { id: 'drive' }, select: { email: true, folderName: true, lastError: true } });
	if (!g) return { connected: false, email: null, folderName: null, error: null };
	return { connected: !g.lastError?.startsWith('invalid_grant'), email: g.email, folderName: g.folderName, error: g.lastError };
}

/** Forget the cached access token (tests). */
export const forgetToken = () => (cached = null);
