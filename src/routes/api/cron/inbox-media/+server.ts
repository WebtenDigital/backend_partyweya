// The daily inbox-media job (vercel.json → crons): retry the FAILED media no
// page has retried, expire files past 90 days, and log a warning if Storage
// is getting full; and retry posters' failed Drive copies. Vercel calls it with "Authorization: Bearer $CRON_SECRET";
// without that secret set, it refuses.

import { json } from '@sveltejs/kit';
import { CRON_SECRET } from '$app/env/private';
import { expireDue, retryFailed, warnIfLarge } from '#lib/server/media.js';
import { liveMedia } from '#lib/server/media-env.js';
import { sizeLabel } from '#lib/inbox/media.js';
import { retryDrive } from '#lib/server/posters.js';
import { livePosters } from '#lib/server/posters-env.js';
import type { RequestHandler } from './$types';

export const config = { maxDuration: 60 };

export const GET: RequestHandler = async ({ request }) => {
	if (!CRON_SECRET) return json({ error: 'CRON_SECRET is not set' }, { status: 503 });
	if (request.headers.get('authorization') !== `Bearer ${CRON_SECRET}`) return json({ error: 'unauthorised' }, { status: 401 });
	const d = liveMedia();
	if (!d.files) return json({ error: 'Storage isn’t configured' }, { status: 503 });
	const retried = await retryFailed(d, { limit: 30 });
	const expired = await expireDue(d);
	const stored = await warnIfLarge(d.db);
	// Posters whose Drive copy failed (or was cut off): tried again, a few a day, never past 10 attempts.
	const posters = await retryDrive(livePosters(), { limit: 10 }).catch((e) => (console.error('posters: Drive retry failed', e), null));
	return json({ retried, ...expired, stored: sizeLabel(stored), posters });
};
