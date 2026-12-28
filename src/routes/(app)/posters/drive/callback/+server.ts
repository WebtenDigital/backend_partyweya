// Google's answer to the consent page: the state checked, the code exchanged
// (drive.ts' connect — the owner's account only, the refresh token stored
// encrypted, the Library folder made), then back to /posters.

import { redirect } from '@sveltejs/kit';
import { connect, configured } from '#lib/server/drive.js';
import { driveConfig } from '#lib/server/posters-env.js';
import { prisma } from '#lib/server/prisma.js';
import type { RequestHandler } from './$types';

const back = (q: Record<string, string>) => `/posters?${new URLSearchParams(q)}`;

export const GET: RequestHandler = async ({ url, cookies }) => {
	const want = cookies.get('pw_drive_state');
	cookies.delete('pw_drive_state', { path: '/posters/drive' });
	const c = driveConfig();
	if (!configured(c)) redirect(303, back({ drive: 'Google Drive isn’t configured.' }));
	if (url.searchParams.get('error')) redirect(303, back({ drive: `Not connected — Google said “${url.searchParams.get('error')}”.` }));
	const state = url.searchParams.get('state');
	const code = url.searchParams.get('code');
	if (!want || !state || state !== want || !code) redirect(303, back({ drive: 'That sign-in didn’t start here (or took over 10 minutes) — connect again.' }));
	let message: string;
	try {
		const { email } = await connect(prisma, c, code, `${url.origin}/posters/drive/callback`);
		message = `Connected — posters go to ${email}’s Drive, in “${c.folderName}”.`;
	} catch (e) {
		console.error('drive: connect failed', e instanceof Error ? e.message : e);
		message = e instanceof Error ? e.message : 'Connecting Drive failed.';
	}
	redirect(303, back({ drive: message }));
};
