import { error, redirect } from '@sveltejs/kit';
import { isWeek } from '#lib/server/register.js';
import { posterFiles } from '#lib/server/posters-env.js';
import { currentVersion, type Renders } from '#lib/server/carousel.js';
import type { RequestHandler } from './$types';

// GET /build/carousel/download?week=YYYY-MM-DD — the current version's zip,
// through a short-lived Storage link: the zip is too big for Vercel to send
// itself (4.5 MB). Only a render of the current version, with nothing blocking.

export const GET: RequestHandler = async ({ url }) => {
	const week = url.searchParams.get('week');
	if (!isWeek(week)) error(400, 'week must be a Monday, YYYY-MM-DD');
	const files = posterFiles();
	if (!files) error(503, 'Storage isn’t configured.');
	const v = await currentVersion(week);
	const r = (v?.renders as Renders | null) ?? null;
	if (!v || !r || r.n !== v.n) error(409, 'Render the current version first.');
	if (!r.zip) error(409, `No zip: ${r.blocked.join(' ')}`);
	const signed = await files.sign(r.zip.path, 300);
	redirect(303, signed, { external: [new URL(signed).origin] });
};
