// /build/carousel/photos — the carousel's photo library: covers and
// backgrounds, uploaded once (the backend can't read the Drive folders), each
// with its credit, focus point and zoom, and its last use. The MEDIA LOG can
// be pasted once to record what was used before the library existed.

import { fail } from '@sveltejs/kit';
import { failureMessage, Invalid, text } from '#lib/server/forms.js';
import { posterFiles } from '#lib/server/posters-env.js';
import { loadFrom } from '#lib/server/carousel-render.js';
import { addUploaded, importMediaLog, library, thumbPath, updatePhoto } from '#lib/server/carousel.js';
import type { Actions, PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ url }) => {
	const files = posterFiles();
	const photos = await library();
	return {
		storage: !!files?.signUpload,
		back: url.searchParams.get('week'),
		photos: await Promise.all(
			photos.map(async (p) => ({
				id: p.id,
				kind: p.kind,
				fileName: p.fileName,
				credit: p.credit,
				width: p.width,
				height: p.height,
				focusX: p.focusX,
				focusY: p.focusY,
				zoom: p.zoom,
				usedBefore: p.usedBefore,
				weeks: p.weeks,
				lastUse: p.lastUse,
				thumb: files ? await files.sign(thumbPath(p.storagePath), 3600).catch(() => null) : null
			}))
		)
	};
};

const num = (f: FormData, k: string) => {
	const v = text(f, k);
	return v == null ? undefined : Number(v);
};

export const actions: Actions = {
	add: async ({ request, fetch }) => {
		const f = await request.formData();
		try {
			const kind = text(f, 'kind');
			if (kind !== 'COVER' && kind !== 'BACKGROUND') throw new Invalid('Cover or background?');
			const p = await addUploaded({ path: text(f, 'path') ?? '', fileName: text(f, 'fileName') ?? 'photo', kind }, { files: posterFiles(), load: loadFrom(fetch) });
			return { added: p.id, notice: `${p.fileName} added — set its focus point below.` };
		} catch (e) {
			const msg = failureMessage(e);
			if (!msg) console.error(e);
			return fail(400, { error: msg ?? 'The photo wasn’t added.' });
		}
	},
	photo: async ({ request }) => {
		const f = await request.formData();
		const id = text(f, 'id') ?? '';
		try {
			await updatePhoto(id, {
				credit: f.has('credit') ? String(f.get('credit')) : undefined,
				focusX: num(f, 'focusX'),
				focusY: num(f, 'focusY'),
				zoom: num(f, 'zoom'),
				usedBefore: f.has('usedBefore') ? text(f, 'usedBefore') : undefined
			});
			return { saved: id, notice: 'Saved.' };
		} catch (e) {
			return fail(400, { error: failureMessage(e) ?? 'That didn’t save.', id });
		}
	},
	retire: async ({ request }) => {
		const f = await request.formData();
		await updatePhoto(text(f, 'id') ?? '', { retire: true });
		return { notice: 'Taken out of the library (kept as history).' };
	},
	mediaLog: async ({ request }) => {
		const f = await request.formData();
		const r = await importMediaLog(String(f.get('log') ?? ''));
		return { notice: `MEDIA LOG read: ${r.matched} photo${r.matched === 1 ? '' : 's'} marked as used before.${r.unread.length ? ` Rows not read (no week): ${r.unread.join(', ')}.` : ''}` };
	}
};
