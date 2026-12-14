import { error } from '@sveltejs/kit';
import { zipSync } from 'fflate';
import { isWeek } from '#lib/server/register.js';
import { brief } from '#lib/server/roundup.js';
import { loadFrom, renderCover, renderEntry } from '#lib/server/slides.js';
import { slideFiles } from '#lib/build/slide.js';
import type { RequestHandler } from './$types';

// GET /build/roundup/slides.zip?week=YYYY-MM-DD — every slide, cover first,
// numbered by position so the upload order is the order decided on the brief.
// Item one is seen ~22× more than the last; the number is load-bearing.

export const GET: RequestHandler = async ({ url, fetch }) => {
	const week = url.searchParams.get('week');
	if (!isWeek(week)) error(400, 'week must be a Monday, YYYY-MM-DD');
	const { entries, lines } = await brief(week);
	if (!entries) error(409, 'This week’s gate doesn’t pass — nothing renders until it does.');

	const load = loadFrom(fetch);
	const byKey = new Map(entries.map((e) => [e.key, e]));
	// The week's Monday as every file's timestamp: the same set zips to the same bytes.
	const mtime = new Date(`${week}T00:00:00Z`);
	const files: Record<string, [Uint8Array, { mtime: Date }]> = {};
	for (const f of slideFiles(entries)) {
		const png = f.key == null ? await renderCover(entries, week, load) : await renderEntry(byKey.get(f.key)!, lines.get(f.key) ?? '', load);
		files[f.name] = [new Uint8Array(png), { mtime }];
	}
	const zip = zipSync(files, { level: 0 }); // PNGs are already compressed

	return new Response(new Uint8Array(zip), {
		headers: {
			'content-type': 'application/zip',
			'content-disposition': `attachment; filename="partyweya-roundup-${week}.zip"`,
			'cache-control': 'private, no-store'
		}
	});
};
