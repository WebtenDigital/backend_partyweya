// Telnyx → us: every WhatsApp event on our number. Receive-only: store it (and,
// once it's stored, copy an image or document into Storage) and answer 200.
// Nothing is sent, nothing is replied to, nothing in the register changes.
// Outside /(app), so the login doesn't apply — the Ed25519 signature is what
// keeps it ours. The work itself is lib/server/telnyx-webhook.ts.

import { json } from '@sveltejs/kit';
import { TELNYX_PUBLIC_KEY } from '$app/env/private';
import { handleTelnyx } from '#lib/server/telnyx-webhook.js';
import { dbStore } from '#lib/server/inbox.js';
import { storeMedia, wantsMedia, warnIfLarge } from '#lib/server/media.js';
import { liveMedia } from '#lib/server/media-env.js';
import type { RequestHandler } from './$types';

// Room for the media fetch and upload after the message is stored (Hobby allows up to 60 s).
export const config = { maxDuration: 30 };

export const POST: RequestHandler = async ({ request }) => {
	const reply = await handleTelnyx({
		rawBody: await request.text(),
		signature: request.headers.get('telnyx-signature-ed25519'),
		timestamp: request.headers.get('telnyx-timestamp'),
		publicKey: TELNYX_PUBLIC_KEY,
		store: dbStore(),
		wantsMedia,
		// Kept short: a slow fetch is recorded FAILED and retried, never allowed to hold the reply.
		afterStore: async (id) => {
			const d = liveMedia({ fetchMs: 6000, uploadMs: 8000 });
			if ((await storeMedia(id, d)) === 'stored') await warnIfLarge(d.db);
		}
	});
	return json(reply.body, { status: reply.status });
};
