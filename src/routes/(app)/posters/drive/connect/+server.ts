// Connect Google Drive (drive.file only): a state cookie against forged
// callbacks, then Google's consent page. Behind the login.

import { redirect, error } from '@sveltejs/kit';
import { randomBytes } from 'node:crypto';
import { dev } from '$app/env';
import { authUrl, configured } from '#lib/server/drive.js';
import { driveConfig } from '#lib/server/posters-env.js';
import type { RequestHandler } from './$types';

const STATE_COOKIE = 'pw_drive_state';

export const GET: RequestHandler = ({ url, cookies }) => {
	const c = driveConfig();
	if (!configured(c)) error(503, 'Google Drive isn’t configured — GOOGLE_OAUTH_CLIENT_ID, GOOGLE_OAUTH_CLIENT_SECRET, POSTER_TOKEN_KEY and DRIVE_OWNER_EMAIL.');
	const state = randomBytes(24).toString('base64url');
	cookies.set(STATE_COOKIE, state, { path: '/posters/drive', httpOnly: true, secure: !dev, sameSite: 'lax', maxAge: 600 });
	// SvelteKit refuses redirects to another site unless its origin is allowed: Google's consent page only.
	redirect(303, authUrl(c, `${url.origin}/posters/drive/callback`, state), { external: ['https://accounts.google.com'] });
};
