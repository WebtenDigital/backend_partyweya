// "Read replies" (stage 2), signed in only — under (app). GET: who's due a read
// this week. POST { week, phone }: read that one sender now. One sender per
// request, so a long read never holds the others up and one failing never
// stops them: the page walks the list and shows each sender's progress.
// Both go through readWeek, as the morning cron does (api/cron/inbox-read).
// Nothing here writes to the register — only suggestions.

import { json, error } from '@sveltejs/kit';
import { prisma } from '#lib/server/prisma.js';
import { isWeek } from '#lib/server/register.js';
import { toRead } from '#lib/server/suggest/run.js';
import { readWeek } from '#lib/server/suggest/readweek.js';
import { liveReader, readingOn } from '#lib/server/suggest/live.js';
import type { RequestHandler } from './$types';

// One sender's read: a single API call, with flyers — well under this.
export const config = { maxDuration: 300 };

export const GET: RequestHandler = async ({ url }) => {
	const week = url.searchParams.get('week');
	if (!isWeek(week)) error(400, 'Which week?');
	return json({ on: readingOn(), due: readingOn() ? await toRead(week, prisma) : [] });
};

export const POST: RequestHandler = async ({ request }) => {
	const { week, phone, reread } = (await request.json().catch(() => ({}))) as { week?: string; phone?: string; reread?: boolean };
	if (!isWeek(week ?? null) || !phone) error(400, 'Which week, and whose replies?');
	if (!readingOn()) return json({ phone, ok: false, error: 'Reading replies is off here: no API key set.' });
	try {
		// The same read the morning cron runs, for this one sender — whatever they have, new or not.
		const r = await readWeek({ week: week!, trigger: reread ? 'REREAD' : 'BUTTON', phones: [phone] }, liveReader());
		if (r.status === 'failed') return json({ phone, ok: false, error: r.error });
		if (r.status === 'duplicate' || !r.results[0]) return json({ phone, ok: false, error: 'The read failed.' });
		return json(r.results[0]);
	} catch (e) {
		// The reason, never the request or the key.
		return json({ phone, ok: false, error: e instanceof Error ? e.message.slice(0, 300) : 'The read failed.' });
	}
};
