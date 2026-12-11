import { fail } from '@sveltejs/kit';
import { CALLER_NAME } from '$app/env/private';
import { commitImport, planImport, type Choices } from '#lib/server/import.js';
import { failureMessage } from '#lib/server/forms.js';
import { errorDetail } from '#lib/server/errors.js';
import { mondayOf } from '#lib/build/add.js';
import { kampalaToday } from '#lib/build/week.js';
import type { Actions } from './$types';

const MAX_BYTES = 1_000_000;

/** The CSV, from the file picker or pasted. */
async function csvFrom(f: FormData) {
	const file = f.get('file');
	if (file instanceof File && file.size > 0) {
		if (file.size > MAX_BYTES) return { error: 'That file is over 1 MB — the Events tab alone is a few KB. Is it the right file?' };
		return { csv: await file.text() };
	}
	const pasted = f.get('csv');
	if (typeof pasted === 'string' && pasted.trim()) return { csv: pasted };
	return { error: 'Choose the CSV you downloaded from the sheet, or paste it.' };
}

export const actions: Actions = {
	// Reads only: nothing is written until "Import".
	preview: async ({ request }) => {
		const got = await csvFrom(await request.formData());
		if ('error' in got) return fail(400, { error: got.error });
		const plan = await planImport(got.csv, kampalaToday());
		if (plan.problem) return fail(400, { error: plan.problem });
		return { csv: got.csv, plan };
	},

	save: async ({ request }) => {
		const f = await request.formData();
		const csv = f.get('csv');
		if (typeof csv !== 'string' || !csv.trim()) return fail(400, { error: 'The file went missing — preview it again.' });
		const choices: Choices = new Map();
		for (const [k, v] of f.entries()) {
			const m = k.match(/^venue_(\d+)$/);
			if (m && typeof v === 'string' && v) choices.set(Number(m[1]), v);
		}
		const today = kampalaToday();
		try {
			const result = await commitImport(csv, choices, { today, caller: CALLER_NAME });
			const first = result.created.map((c) => c.date).sort()[0];
			return { result, week: first ? mondayOf(first) : mondayOf(today) };
		} catch (e) {
			const message = failureMessage(e);
			// Keep the preview on screen, so the answer can be fixed and saved again — if it can still be read.
			const plan = await planImport(csv, today).catch(() => null);
			if (message) return fail(400, { error: message, csv, plan });
			console.error(e);
			// The real reason, on the page: "The import failed. Nothing was written." alone sent us to the logs.
			return fail(500, { error: `The import failed. Nothing was written. ${errorDetail(e)}`, csv, plan });
		}
	}
};
