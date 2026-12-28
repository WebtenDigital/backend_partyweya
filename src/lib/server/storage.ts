// Supabase Storage over its REST API — upload, read, delete and sign, for the
// private "inbox-media" bucket. Server only: the secret key never leaves it;
// the browser gets files through /api/inbox/media/[id], never a Storage link.
// No client library: five calls don’t need one.

import { BUCKET } from '#lib/inbox/media.js';

export interface FileStore {
	/** Upload (or overwrite) one file. */
	put(path: string, bytes: Uint8Array, mime: string, timeoutMs?: number): Promise<void>;
	/** Delete files; a missing one isn't an error. */
	remove(paths: string[]): Promise<void>;
	/** A link that opens the file for `seconds`. */
	sign(path: string, seconds: number): Promise<string>;
	/** The file itself, streamed; null when it isn't there. */
	get(path: string, timeoutMs?: number): Promise<{ body: ReadableStream<Uint8Array>; length: number | null } | null>;
	/** A one-time link the browser PUTs one file to (two hours), straight to Storage — past Vercel's 4.5 MB request limit. */
	signUpload?(path: string): Promise<string>;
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
		async get(path, timeoutMs = 20_000) {
			// The bucket is private: read with the secret key, server side.
			const res = await f(`${api}/object/authenticated/${bucket}/${enc(path)}`, { headers: auth, signal: AbortSignal.timeout(timeoutMs) });
			if (res.status === 404 || res.status === 400) {
				await res.body?.cancel();
				return null;
			}
			if (!res.ok || !res.body) await fail('read', res);
			const length = Number(res.headers.get('content-length'));
			return { body: res.body!, length: Number.isFinite(length) && length > 0 ? length : null };
		},
		async signUpload(path) {
			await ensureBucket();
			const res = await f(`${api}/object/upload/sign/${bucket}/${enc(path)}`, { method: 'POST', headers: { ...auth, 'Content-Type': 'application/json' }, body: '{}' });
			if (!res.ok) await fail('sign upload', res);
			const { url } = (await res.json()) as { url: string };
			return `${api}${url.startsWith('/') ? '' : '/'}${url}`;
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
