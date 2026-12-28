// One poster's stored original, streamed from the private "posters" bucket.
// Behind the login; the browser never gets a Storage link.

import { posterFile } from '#lib/server/posters.js';
import { posterFiles } from '#lib/server/posters-env.js';
import type { RequestHandler } from './$types';

export const GET: RequestHandler = async ({ params }) => {
	const got = await posterFile(params.id, posterFiles()).catch(() => null);
	if (!got) return new Response('No such poster file', { status: 404, headers: { 'content-type': 'text/plain; charset=utf-8' } });
	return new Response(got.body, { headers: { 'content-type': got.mimeType, 'cache-control': 'private, max-age=86400', 'x-content-type-options': 'nosniff' } });
};
