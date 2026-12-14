import { error } from '@sveltejs/kit';
import { isWeek } from '#lib/server/register.js';
import { brief } from '#lib/server/roundup.js';
import { loadFrom, renderCover, renderEntry } from '#lib/server/slides.js';
import type { RequestHandler } from './$types';

// GET /build/roundup/slide/cover.png?week=YYYY-MM-DD
// GET /build/roundup/slide/<entry key>.png?week=YYYY-MM-DD
//
// Only an entry in this week's brief renders: the same publishable set, in the
// same order, the brief screen shows. Anything else is a 404, not a slide.
// Reads the register; writes nothing.

export const GET: RequestHandler = async ({ params, url, fetch }) => {
	const week = url.searchParams.get('week');
	if (!isWeek(week)) error(400, 'week must be a Monday, YYYY-MM-DD');
	if (!params.file.endsWith('.png')) error(404, 'Not a slide');
	const key = params.file.slice(0, -'.png'.length);

	const { entries, lines } = await brief(week);
	if (!entries) error(409, 'This week’s gate doesn’t pass — nothing renders until it does.');

	const load = loadFrom(fetch);
	let body: Buffer;
	if (key === 'cover') body = await renderCover(entries, week, load);
	else {
		const e = entries.find((x) => x.key === key);
		if (!e) error(404, 'Not in this week’s brief');
		body = await renderEntry(e, lines.get(e.key) ?? '', load);
	}
	return new Response(new Uint8Array(body), {
		headers: { 'content-type': 'image/png', 'cache-control': 'private, no-store' }
	});
};
