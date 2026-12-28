// /build/carousel?week=YYYY-MM-DD — the week's carousel, drawn by the backend
// from the pasted card list. Paste (preview first), save as a version, edit a
// card, give an unresolved card its image, choose the photos, render, download.
// Writes only the carousel's own tables and the posters bucket's carousel/
// folder: the card list is what's printed, never a register edit.

import { fail, redirect } from '@sveltejs/kit';
import { failureMessage, Invalid, text } from '#lib/server/forms.js';
import { isWeek } from '#lib/server/register.js';
import { posterFiles } from '#lib/server/posters-env.js';
import { loadFrom } from '#lib/server/carousel-render.js';
import {
	blockers,
	cardsOf,
	checkPaste,
	currentVersion,
	editCard,
	history,
	library,
	photosOf,
	renderWeek,
	savePaste,
	setCardImage,
	setPhotos,
	type CarouselDeps,
	type Photos,
	type Renders
} from '#lib/server/carousel.js';
import { columnsOf, defaultRanges, MOODS, posterState, slideNames, type Mood } from '#lib/build/carousel.js';
import { thumbPath } from '#lib/server/carousel.js';
import { addDays, kampalaToday } from '#lib/build/week.js';
import { mondayOf } from '#lib/build/add.js';
import type { Actions, PageServerLoad } from './$types';

const SIGNED = 60 * 60; // an hour: previews, thumbnails and the zip open from Storage directly

/** On a Sunday the week ahead; any other day this week. */
const defaultWeek = (today: string) => (new Date(`${today}T00:00:00Z`).getUTCDay() === 0 ? addDays(today, 1) : mondayOf(today));

export const load: PageServerLoad = async ({ url }) => {
	const week = url.searchParams.get('week');
	if (!isWeek(week)) redirect(307, `/build/carousel?week=${defaultWeek(kampalaToday())}`);
	const files = posterFiles();
	const [cur, versions, photos] = await Promise.all([currentVersion(week), history(week), library()]);
	const cards = cardsOf(cur);
	const columns = columnsOf(cards);
	const chosen = photosOf(cur);
	const renders = (cur?.renders as Renders | null) ?? null;
	const sign = async (p: string) => (files ? files.sign(p, SIGNED).catch(() => null) : null);
	return {
		week,
		storage: !!files,
		n: cur?.n ?? null,
		cards: cards.map((c, i) => ({ ...c, index: i, state: posterState(c) })),
		slides: slideNames(columns, 'IG'),
		columns: columns.length,
		photos: chosen,
		defaults: defaultRanges(columns.length),
		library: await Promise.all(
			photos.map(async (p) => ({
				id: p.id,
				kind: p.kind,
				fileName: p.fileName,
				credit: p.credit,
				lastUse: p.lastUse,
				weeks: p.weeks,
				thumb: await sign(thumbPath(p.storagePath))
			}))
		),
		blocked: cur ? blockers(cards, chosen) : [],
		renders: renders
			? {
					n: renders.n,
					current: renders.n === cur?.n,
					ms: renders.ms,
					ig: await sign(renders.previews.ig),
					tt: await sign(renders.previews.tt),
					zip: renders.zip && renders.n === cur?.n ? `/build/carousel/download?week=${week}` : null,
					blocked: renders.blocked,
					largest: Math.max(...renders.files.map((f) => f.bytes))
				}
			: null,
		history: versions.map((v) => ({ n: v.n, note: v.note, savedBy: v.savedBy, savedAt: v.savedAt.toISOString(), rendered: !!v.renderedAt }))
	};
};

const deps = (fetch: typeof globalThis.fetch): CarouselDeps => ({ files: posterFiles(), load: loadFrom(fetch) });
const weekOf = (url: URL) => {
	const w = url.searchParams.get('week');
	if (!isWeek(w)) throw new Invalid('Which week? (a Monday, YYYY-MM-DD)');
	return w;
};
const failed = <K extends string>(e: unknown, what: K) => {
	const msg = failureMessage(e);
	if (!msg) console.error(e);
	return fail(400, { [what]: msg ?? 'That didn’t work — nothing was saved.' } as { [P in K]: string });
};

export const actions: Actions = {
	/** Check a paste without saving: what's refused, by row, or the cards it would print. */
	preview: async ({ request, url, fetch }) => {
		const f = await request.formData();
		const paste = String(f.get('paste') ?? '');
		try {
			const r = await checkPaste(paste, weekOf(url), loadFrom(fetch));
			return { paste, preview: { errors: r.errors, cards: r.cards.map((c) => ({ column: c.column, day: c.day, event: c.event, venue: c.venue, area: c.area, start: c.start, mood: c.mood, price: c.price, line: c.line, poster: c.poster })) } };
		} catch (e) {
			return failed(e, 'pasteError');
		}
	},
	save: async ({ request, url, fetch }) => {
		const f = await request.formData();
		const paste = String(f.get('paste') ?? '');
		try {
			const v = await savePaste(paste, weekOf(url), deps(fetch));
			return { saved: `Saved as version ${v.n}.` };
		} catch (e) {
			const r = failed(e, 'pasteError');
			return fail(400, { ...r.data, paste });
		}
	},
	card: async ({ request, url, fetch }) => {
		const f = await request.formData();
		const index = Number(f.get('index'));
		try {
			const mood = String(f.get('mood') ?? '') as Mood;
			const edit = {
				event: String(f.get('event') ?? ''),
				venue: String(f.get('venue') ?? ''),
				area: String(f.get('area') ?? ''),
				start: String(f.get('start') ?? ''),
				mood: MOODS.includes(mood) ? mood : (mood as Mood),
				price: String(f.get('price') ?? ''),
				line: String(f.get('line') ?? ''),
				poster: String(f.get('poster') ?? '')
			};
			const v = await editCard(weekOf(url), index, edit, deps(fetch));
			return { cardSaved: index, saved: `Card ${index + 1} saved — version ${v.n}. Render again to see it.` };
		} catch (e) {
			return fail(400, { cardError: failureMessage(e) ?? 'That didn’t save.', cardIndex: index });
		}
	},
	image: async ({ request, url, fetch }) => {
		const f = await request.formData();
		const index = Number(f.get('index'));
		try {
			const file = f.get('file');
			const link = text(f, 'imageUrl');
			const from = file instanceof File && file.size ? { bytes: new Uint8Array(await file.arrayBuffer()) } : link ? { url: link } : null;
			if (!from) throw new Invalid('Choose the flyer, or paste a direct image link.');
			const v = await setCardImage(weekOf(url), index, from, deps(fetch));
			return { saved: `Card ${index + 1}’s poster added — version ${v.n}.` };
		} catch (e) {
			return fail(400, { cardError: failureMessage(e) ?? 'That didn’t save.', cardIndex: index });
		}
	},
	photos: async ({ request, url, fetch }) => {
		const f = await request.formData();
		try {
			const backgrounds = [0, 1, 2]
				.map((i) => ({ photoId: text(f, `bg${i}`), from: Number(f.get(`bg${i}from`)), to: Number(f.get(`bg${i}to`)) }))
				.filter((b): b is { photoId: string; from: number; to: number } => !!b.photoId);
			const photos: Photos = { coverId: text(f, 'cover'), credit: String(f.get('credit') ?? ''), backgrounds };
			const v = await setPhotos(weekOf(url), photos, deps(fetch));
			return { saved: `Photos saved — version ${v.n}.` };
		} catch (e) {
			return failed(e, 'photosError');
		}
	},
	render: async ({ url, fetch }) => {
		try {
			const r = await renderWeek(weekOf(url), deps(fetch));
			return { saved: `Rendered version ${r.n} in ${((r.ms.ig + r.ms.tt) / 1000).toFixed(1)} s.${r.blocked.length ? ' No zip yet: ' + r.blocked.join(' ') : ''}` };
		} catch (e) {
			const msg = failureMessage(e) ?? (e instanceof Error ? e.message : null);
			console.error(e);
			return fail(400, { renderError: msg ?? 'The render failed.' });
		}
	}
};
