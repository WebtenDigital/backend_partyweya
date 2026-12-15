// Retry FAILED media for the messages a page is showing — called by the
// thread and the week review once they've loaded, so opening them is never
// held up by a fetch. Behind the login.

import { json } from '@sveltejs/kit';
import { retryFailed } from '#lib/server/media.js';
import { liveMedia } from '#lib/server/media-env.js';
import type { RequestHandler } from './$types';

export const config = { maxDuration: 60 };

export const POST: RequestHandler = async ({ request }) => {
	const body = (await request.json().catch(() => ({}))) as { messageIds?: unknown };
	const ids = Array.isArray(body.messageIds) ? body.messageIds.filter((x): x is string => typeof x === 'string').slice(0, 20) : [];
	if (!ids.length) return json({});
	return json(await retryFailed(liveMedia(), { messageIds: ids, limit: ids.length }));
};
