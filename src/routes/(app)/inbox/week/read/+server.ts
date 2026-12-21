// "Read replies" (stage 2), signed in only — under (app). GET: who's due a read
// this week. POST { week, phone }: read that one sender now. One sender per
// request, so a long read never holds the others up and one failing never
// stops them: the page walks the list and shows each sender's progress.
// Nothing here writes to the register — only suggestions.

import { json, error } from '@sveltejs/kit';
import { prisma } from '#lib/server/prisma.js';
import { isWeek } from '#lib/server/register.js';
import { readSender, toRead } from '#lib/server/suggest/run.js';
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
	const { week, phone } = (await request.json().catch(() => ({}))) as { week?: string; phone?: string };
	if (!isWeek(week ?? null) || !phone) error(400, 'Which week, and whose replies?');
	if (!readingOn()) return json({ phone, ok: false, error: 'Reading replies is off here: no API key set.' });
	try {
		return json(await readSender(week!, phone, liveReader()));
	} catch (e) {
		// The reason, never the request or the key.
		return json({ phone, ok: false, error: e instanceof Error ? e.message.slice(0, 300) : 'The read failed.' });
	}
};
