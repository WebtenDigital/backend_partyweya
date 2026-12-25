// The morning read of the week's replies (vercel.json → crons): "morning" at
// 03:00 UTC and "catch-up" at 04:00 UTC — Hobby fires each somewhere in its
// hour, so the morning run lands 06:00–06:59 in Kampala. Each reads the week
// containing today (its window starts the Sunday before, so Monday's run picks
// up Sunday evening), suggestions only, through the same readWeek the button
// uses. The catch-up reads whoever the morning run left, and anyone who wrote
// since. Vercel calls it with "Authorization: Bearer $CRON_SECRET"; without
// that secret set, it refuses.

import { json } from '@sveltejs/kit';
import { CRON_SECRET } from '$app/env/private';
import { prisma } from '#lib/server/prisma.js';
import { cronRefusal } from '#lib/server/cron.js';
import { kampalaToday } from '#lib/build/week.js';
import { mondayOf } from '#lib/build/add.js';
import { readWeek, SCHEDULED } from '#lib/server/suggest/readweek.js';
import { liveReader, readingOn } from '#lib/server/suggest/live.js';
import type { RequestHandler } from './$types';

export const config = { maxDuration: 300 };

const JOBS = { morning: null, 'catch-up': 'morning' } as const;

export const GET: RequestHandler = async ({ request, params }) => {
	const refused = cronRefusal(CRON_SECRET, request.headers.get('authorization'));
	if (refused) return json({ error: refused.error }, { status: refused.status });
	if (!(params.job in JOBS)) return json({ error: 'no such job' }, { status: 404 });
	const job = params.job as keyof typeof JOBS;
	const today = kampalaToday();
	const week = mondayOf(today);
	const slot = `${job}:${today}`;
	if (!readingOn()) {
		// Recorded, so the page says why the morning read didn't happen.
		await prisma.inboxReadBatch.create({ data: { slot, week: new Date(`${week}T00:00:00Z`), trigger: 'SCHEDULED', finishedAt: new Date(), error: 'Reading replies is off here: no API key set.' } }).catch(() => {});
		return json({ error: 'no API key' }, { status: 503 });
	}
	const after = JOBS[job];
	const r = await readWeek(
		{ week, trigger: 'SCHEDULED', slot, after: after ? `${after}:${today}` : undefined, ...SCHEDULED },
		liveReader({ timeoutMs: SCHEDULED.budget.callMs, maxRetries: 0 })
	);
	// Counts and states only — never message text or numbers.
	if (r.status === 'duplicate') return json({ job, week, status: 'duplicate' });
	if (r.status === 'failed') return json({ job, week, status: 'failed', error: r.error }, { status: 500 });
	return json({ job, week, status: r.status, read: r.results.filter((x) => x.ok).length, failed: r.results.filter((x) => !x.ok).length, left: r.left.length, stoppedBy: r.stoppedBy, costUsd: Number(r.costUsd.toFixed(4)) });
};
