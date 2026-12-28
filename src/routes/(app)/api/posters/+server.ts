// GET /api/posters?week=YYYY-MM-DD — one row per night that week: its Drive
// link or null, and the rule that picked it ("date", "standing" or null).
// A poster whose Drive copy isn't made yet counts as none. Behind the login.

import { json } from '@sveltejs/kit';
import { isWeek } from '#lib/server/register.js';
import { weekPosters } from '#lib/server/posters.js';
import type { RequestHandler } from './$types';

export const GET: RequestHandler = async ({ url }) => {
	const week = url.searchParams.get('week');
	if (!isWeek(week)) return json({ error: 'week=YYYY-MM-DD, a Monday' }, { status: 400 });
	return json({ week, nights: await weekPosters(week) });
};
