// Telnyx → us: every WhatsApp event on our number. Receive-only: store it and
// answer 200. Nothing is sent, nothing is replied to, nothing in the register
// changes. Outside /(app), so the login doesn't apply — the Ed25519 signature
// is what keeps it ours. The work itself is lib/server/telnyx-webhook.ts.

import { json } from '@sveltejs/kit';
import { TELNYX_PUBLIC_KEY } from '$app/env/private';
import { handleTelnyx } from '#lib/server/telnyx-webhook.js';
import { dbStore } from '#lib/server/inbox.js';
import type { RequestHandler } from './$types';

export const POST: RequestHandler = async ({ request }) => {
	const reply = await handleTelnyx({
		rawBody: await request.text(),
		signature: request.headers.get('telnyx-signature-ed25519'),
		timestamp: request.headers.get('telnyx-timestamp'),
		publicKey: TELNYX_PUBLIC_KEY,
		store: dbStore()
	});
	return json(reply.body, { status: reply.status });
};
