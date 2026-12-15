// The real dependencies for inbox media: this deployment's Supabase Storage
// (when its secret key is set) and the app's database. Kept apart from
// media.ts so the tests can run that against fakes without any env.

import { DATABASE_URL, PUBLIC_SUPABASE_URL, SUPABASE_SECRET_KEY } from '$app/env/private';
import { prisma } from './prisma.js';
import { supabaseStore, type FileStore } from './storage.js';
import type { MediaDeps } from './media.js';

let files: FileStore | null | undefined;

/** The project ref in a database URL's user (postgres.<ref>) or a Supabase URL's host (<ref>.supabase.co). */
export const refOf = (url: string) => {
	try {
		const u = new URL(url);
		return u.username.split('.')[1] || u.hostname.split('.')[0] || null;
	} catch {
		return null;
	}
};

/**
 * Storage, or null when this deployment has no secret key (media then isn't
 * stored; messages still are) — or when Storage and the database are
 * different Supabase projects: dev rows pointing at production's files (or
 * the reverse) is never right, so that refuses, loudly.
 */
export function liveFiles(): FileStore | null {
	if (files !== undefined) return files;
	files = null;
	if (!PUBLIC_SUPABASE_URL || !SUPABASE_SECRET_KEY) return files;
	const [db, storage] = [refOf(DATABASE_URL), refOf(PUBLIC_SUPABASE_URL)];
	if (db && storage && db !== storage) {
		console.error(`inbox media: Storage (${storage}) and the database (${db}) are different projects — media not stored`);
		return files;
	}
	files = supabaseStore({ url: PUBLIC_SUPABASE_URL, key: SUPABASE_SECRET_KEY });
	return files;
}

export const liveMedia = (o: Partial<MediaDeps> = {}): MediaDeps => ({ db: prisma, files: liveFiles(), ...o });
