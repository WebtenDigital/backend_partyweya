import { json } from '@sveltejs/kit';
import { GROUPS, search, type Group } from '#lib/server/search.js';
import type { RequestHandler } from './$types';

// GET /api/search?q=…[&all=nights|venues|acts] — the nav's search. Behind the
// login like every (app) route (hooks.server.ts). Read-only.
export const GET: RequestHandler = async ({ url }) => {
	const all = url.searchParams.get('all');
	const result = await search(url.searchParams.get('q') ?? '', { all: GROUPS.includes(all as Group) ? (all as Group) : null });
	return json(result, { headers: { 'cache-control': 'no-store' } });
};
