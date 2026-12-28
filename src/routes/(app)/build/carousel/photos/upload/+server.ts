import { error, json } from '@sveltejs/kit';
import { posterFiles } from '#lib/server/posters-env.js';
import { incomingPath } from '#lib/server/carousel.js';
import type { RequestHandler } from './$types';

// POST /build/carousel/photos/upload — a one-time Storage link the browser
// PUTs one photo to, straight to Supabase (photos are often over Vercel's
// 4.5 MB request limit). The page then asks ?/add to take it in.

export const POST: RequestHandler = async () => {
	const files = posterFiles();
	if (!files?.signUpload) error(503, 'Storage isn’t configured.');
	const path = incomingPath();
	return json({ path, url: await files.signUpload(path) });
};
