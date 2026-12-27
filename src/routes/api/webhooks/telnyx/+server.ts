// Telnyx → us: every WhatsApp event on our number. Store it (and, once it's
// stored, copy an image or document into Storage) and answer 200. Outside
// /(app), so the login doesn't apply — the Ed25519 signature is what keeps it
// ours. The work itself is lib/server/telnyx-webhook.ts.
//
// One exception to receive-only: a command from REVIEW_PHONE ("review", a tap
// on [Apply plain confirms] or [Go through them], or a tap answering one of
// the review's questions) starts the WhatsApp review, which replies to that
// number only (lib/server/wa-review.ts, lib/server/wa-flow.ts). It runs after the answer, under
// waitUntil — Telnyx waits 10 s and retries — within this route's 300 s.

import { reviewLink } from '#lib/inbox/attention.js';
import { json } from '@sveltejs/kit';
import { waitUntil } from '@vercel/functions';
import { REVIEW_PHONE, TELNYX_API_KEY, TELNYX_MESSAGING_PROFILE_ID, TELNYX_PUBLIC_KEY, WHATSAPP_FROM } from '$app/env/private';
import { handleTelnyx, type CommandIn } from '#lib/server/telnyx-webhook.js';
import { dbStore } from '#lib/server/inbox.js';
import { storeMedia, wantsMedia, warnIfLarge } from '#lib/server/media.js';
import { liveMedia } from '#lib/server/media-env.js';
import { telnyxSender } from '#lib/server/whatsapp.js';
import { runApply, runReview, type ReviewDeps } from '#lib/server/wa-review.js';
import { runAnswer, runGo } from '#lib/server/wa-flow.js';
import { liveReader } from '#lib/server/suggest/live.js';
import { SCHEDULED } from '#lib/server/suggest/readweek.js';
import { toE164 } from '#lib/phones.js';
import type { RequestHandler } from './$types';

// The review's read runs after the reply, inside the same invocation: room for it (Hobby allows up to 300 s).
export const config = { maxDuration: 300 };

// Commands only when the review can answer: its number, a key to send with, and the number to send from.
const reviewPhone = TELNYX_API_KEY && WHATSAPP_FROM ? toE164(REVIEW_PHONE) : null;

export const POST: RequestHandler = async ({ request, url }) => {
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
		},
		reviewPhone,
		onCommand: reviewPhone ? (c) => waitUntil(command(c, reviewPhone, url.origin)) : undefined
	});
	return json(reply.body, { status: reply.status });
};

async function command(c: CommandIn, phone: string, origin: string) {
	const deps: ReviewDeps = {
		send: telnyxSender({ apiKey: TELNYX_API_KEY, from: WHATSAPP_FROM, profileId: TELNYX_MESSAGING_PROFILE_ID || null }),
		reader: () => liveReader({ timeoutMs: SCHEDULED.budget.callMs, maxRetries: 0 }),
		reviewPhone: phone,
		link: (week) => reviewLink(origin, week) // opens on what needs me
	};
	try {
		if (c.command === 'review') await runReview(deps, c.messageId);
		else if (c.command === 'apply') await runApply(deps, c.buttonId);
		else if (c.command === 'go') await runGo(deps, c.buttonId);
		else await runAnswer(deps, c.buttonId);
	} catch (e) {
		console.error('whatsapp command failed', { command: c.command, messageId: c.messageId, error: e });
	}
}
