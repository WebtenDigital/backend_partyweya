// /posters: the gaps — standing nights with no live standing poster, by venue —
// and live posters whose Drive copy failed, with Drive's state: connected,
// not connected, or revoked (then a reconnect link). Retry tries the failed
// copies again now.

import { fail } from '@sveltejs/kit';
import { prisma } from '#lib/server/prisma.js';
import { configured, grantState } from '#lib/server/drive.js';
import { driveConfig, livePosters } from '#lib/server/posters-env.js';
import { posterGaps, retryDrive } from '#lib/server/posters.js';
import { DRIVE_MAX_ATTEMPTS } from '#lib/posters.js';
import type { Actions, PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ url }) => {
	const c = driveConfig();
	const [gaps, grant] = await Promise.all([posterGaps(), grantState(prisma)]);
	return { ...gaps, grant, configured: configured(c), folderName: c.folderName ?? null, notice: url.searchParams.get('drive'), maxAttempts: DRIVE_MAX_ATTEMPTS };
};

export const actions: Actions = {
	retry: async () => {
		try {
			const r = await retryDrive(livePosters(), { limit: 20 });
			return { retried: `${r.stored} copied to Drive${r.failed ? ` · ${r.failed} still failing` : ''}.` };
		} catch (e) {
			console.error(e);
			return fail(500, { error: 'The retry failed.' });
		}
	}
};
