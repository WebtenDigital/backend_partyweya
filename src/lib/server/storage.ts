// Supabase Storage over its REST API — upload, delete and sign, for the
// private "inbox-media" bucket. Server only: the secret key never leaves it,
// and the browser only ever gets a signed link that dies in minutes.
// No client library: four calls don't need one.

import { BUCKET } from '#lib/inbox/media.js';

export interface FileStore {
	/** Upload (or overwrite) one file. */
	put(path: string, bytes: Uint8Array, mime: string, timeoutMs?: number): Promise<void>;
	/** Delete files; a missing one isn't an error. */
	remove(paths: string[]): Promise<void>;
	/** A link that opens the file for `seconds`. */
	sign(path: string, seconds: number): Promise<string>;
}

export class StorageError extends Error {}

export function supabaseStore(o: { url: string; key: string; bucket?: string; fetch?: typeof fetch }): FileStore {
	const bucket = o.bucket ?? BUCKET;
	const f = o.fetch ?? fetch;
	const api = `${o.url.replace(/\/+$/, '')}/storage/v1`;
	// New-style secret keys (sb_secret_…) go in apikey only; a legacy service-role JWT also as the bearer.
	const auth: Record<string, string> = { apikey: o.key, ...(o.key.startsWith('eyJ') && { Authorization: `Bearer ${o.key}` }) };
	const enc = (p: string) => p.split('/').map(encodeURIComponent).join('/');
	let bucketReady: Promise<void> | null = null;

	async function fail(what: string, res: Response): Promise<never> {
		const body = (await res.text().catch(() => '')).slice(0, 300);
		throw new StorageError(`storage ${what}: HTTP ${res.status} ${body}`);
	}

	/** The bucket, private, created on first use — "already exists" is fine. */
	function ensureBucket() {
		bucketReady ??= (async () => {
			const res = await f(`${api}/bucket`, {
				method: 'POST',
				headers: { ...auth, 'Content-Type': 'application/json' },
				body: JSON.stringify({ id: bucket, name: bucket, public: false })
			});
			if (res.ok) return;
			const text = await res.text().catch(() => '');
			if (res.status === 409 || /already exists|Duplicate/i.test(text)) return;
			throw new StorageError(`storage bucket: HTTP ${res.status} ${text.slice(0, 300)}`);
		})().catch((e) => {
			bucketReady = null; // try again next time
			throw e;
		});
		return bucketReady;
	}

	return {
		async put(path, bytes, mime, timeoutMs = 8000) {
			await ensureBucket();
			// Cached no longer than a signed link lives (SIGNED_SECONDS), so a deleted file stops serving soon after.
			const res = await f(`${api}/object/${bucket}/${enc(path)}`, {
				method: 'POST',
				headers: { ...auth, 'Content-Type': mime, 'x-upsert': 'true', 'Cache-Control': 'max-age=300' },
				body: bytes as BodyInit,
				signal: AbortSignal.timeout(timeoutMs)
			});
			if (!res.ok) await fail('upload', res);
		},
		async remove(paths) {
			if (!paths.length) return;
			const res = await f(`${api}/object/${bucket}`, {
				method: 'DELETE',
				headers: { ...auth, 'Content-Type': 'application/json' },
				body: JSON.stringify({ prefixes: paths })
			});
			if (!res.ok) await fail('delete', res);
		},
		async sign(path, seconds) {
			const res = await f(`${api}/object/sign/${bucket}/${enc(path)}`, {
				method: 'POST',
				headers: { ...auth, 'Content-Type': 'application/json' },
				body: JSON.stringify({ expiresIn: seconds })
			});
			if (!res.ok) await fail('sign', res);
			const { signedURL } = (await res.json()) as { signedURL: string };
			return `${api}${signedURL.startsWith('/') ? '' : '/'}${signedURL}`;
		}
	};
}
