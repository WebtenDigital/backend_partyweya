// The real dependencies for posters: the "posters" bucket, inbox-media (read,
// for a WhatsApp flyer's bytes), and Google Drive when its four values are
// set. Kept apart from posters.ts so the tests run that against fakes.
//
// The Drive folder follows the database: only production's database writes
// into "Posters - Library"; any other — the dev server on PW Dev, the test DB —
// gets "Posters - Library (dev)". Each database keeps its own Drive grant.

import { DATABASE_URL, DRIVE_OWNER_EMAIL, GOOGLE_OAUTH_CLIENT_ID, GOOGLE_OAUTH_CLIENT_SECRET, POSTER_TOKEN_KEY, PUBLIC_SUPABASE_URL, SUPABASE_SECRET_KEY } from '$app/env/private';
import { prisma } from './prisma.js';
import { supabaseStore, type FileStore } from './storage.js';
import { liveFiles, refOf } from './media-env.js';
import { configured, googleDrive, type DriveConfig } from './drive.js';
import { POSTER_BUCKET, libraryFolder } from '../posters.js';
import type { PosterDeps } from './posters.js';

const PRODUCTION_REF = 'uwgqtunevdscqcpnbsvw';
export const isProduction = () => refOf(DATABASE_URL) === PRODUCTION_REF;

let files: FileStore | null | undefined;
/** The posters bucket — or null without Storage, or when Storage and the database are different projects. */
export function posterFiles(): FileStore | null {
	if (files !== undefined) return files;
	files = null;
	if (!PUBLIC_SUPABASE_URL || !SUPABASE_SECRET_KEY) return files;
	const [db, storage] = [refOf(DATABASE_URL), refOf(PUBLIC_SUPABASE_URL)];
	if (db && storage && db !== storage) {
		console.error(`posters: Storage (${storage}) and the database (${db}) are different projects — posters not stored`);
		return files;
	}
	files = supabaseStore({ url: PUBLIC_SUPABASE_URL, key: SUPABASE_SECRET_KEY, bucket: POSTER_BUCKET });
	return files;
}

export const driveConfig = (): Partial<DriveConfig> => ({
	clientId: GOOGLE_OAUTH_CLIENT_ID,
	clientSecret: GOOGLE_OAUTH_CLIENT_SECRET,
	tokenKey: POSTER_TOKEN_KEY,
	ownerEmail: DRIVE_OWNER_EMAIL,
	folderName: libraryFolder(!isProduction())
});

export function livePosters(o: Partial<PosterDeps> = {}): PosterDeps {
	const c = driveConfig();
	return {
		files: posterFiles(),
		inbox: liveFiles(),
		drive: configured(c) ? googleDrive(prisma, c) : null,
		driveOff: configured(c) ? undefined : 'Google Drive isn’t configured (GOOGLE_OAUTH_CLIENT_ID, GOOGLE_OAUTH_CLIENT_SECRET, POSTER_TOKEN_KEY, DRIVE_OWNER_EMAIL)',
		...o
	};
}
