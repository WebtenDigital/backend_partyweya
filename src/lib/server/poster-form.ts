// The poster forms, read: a night page's (upload or image URL) and a flyer's
// "Use as poster". Both go through savePoster with the real dependencies.

import { Invalid } from './forms.js';
import { posterFromFlyer, savePoster, type PosterDeps, type PosterFrom } from './posters.js';
import { POSTER_MAX_BYTES, TOO_LARGE, type PosterScope } from '../posters.js';

const str = (f: FormData, k: string) => String(f.get(k) ?? '').trim() || null;
const scopeOf = (f: FormData): PosterScope => (str(f, 'scope') === 'standing' ? 'standing' : 'date');
const on = (f: FormData, k: string) => f.get(k) === 'on';
// The real Storage and Drive, loaded when a poster is saved — so a page that imports this (and its tests) needn't load them.
const real = async () => (await import('./posters-env.js')).livePosters();

/** A night page's poster form: a file, else an image URL. */
export async function nightPosterForm(night: { residencyId?: string; occurrenceId?: string }, f: FormData, deps?: PosterDeps) {
	const d = deps ?? (await real());
	const file = f.get('file');
	let from: PosterFrom;
	if (file instanceof File && file.size > 0) {
		if (file.size > POSTER_MAX_BYTES) throw new Invalid(TOO_LARGE);
		from = { kind: 'UPLOAD', bytes: new Uint8Array(await file.arrayBuffer()) };
	} else if (str(f, 'imageUrl')) from = { kind: 'URL', url: str(f, 'imageUrl')! };
	else throw new Invalid('Choose an image file, or paste a direct image link.');
	return savePoster({ night, scope: scopeOf(f), date: str(f, 'date'), showsDate: on(f, 'showsDate'), showsGuest: on(f, 'showsGuest'), from, originalUrl: str(f, 'originalUrl') }, d);
}

/** "Use as poster" on an EVIDENCE flyer (the week review, a thread). */
export const flyerPosterForm = async (f: FormData, d?: PosterDeps) =>
	posterFromFlyer({ mediaId: str(f, 'mediaId') ?? '', scope: scopeOf(f), showsDate: on(f, 'showsDate'), showsGuest: on(f, 'showsGuest') }, d ?? (await real()));
