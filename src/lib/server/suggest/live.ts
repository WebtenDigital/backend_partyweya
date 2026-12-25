// The real dependencies for reading replies: the Anthropic API (the key read
// from the environment, never logged), this deployment's Storage for the
// flyers, and the app's database. Kept apart from run.ts so the tests run
// that against a fake API without any env.

import Anthropic from '@anthropic-ai/sdk';
import { ANTHROPIC_API_KEY, SUGGEST_MODEL } from '$app/env/private';
import { prisma } from '../prisma.js';
import { liveFiles } from '../media-env.js';
import type { ReadDeps } from './run.js';

/** Whether this deployment can read replies at all (a key is set). */
export const readingOn = () => !!ANTHROPIC_API_KEY;

const clients = new Map<string, Anthropic>();
/**
 * The button: one sender per request, so a long call can take up to 240 s and
 * the SDK retries a 429 / 5xx twice itself. A scheduled batch passes its own
 * call timeout and no SDK retries: it backs off and retries once itself, and
 * leaves the sender for later if that fails too.
 */
export function liveReader(o: { timeoutMs?: number; maxRetries?: number } = {}): ReadDeps {
	if (!ANTHROPIC_API_KEY) throw new Error('Reading replies is off here: ANTHROPIC_API_KEY isn’t set.');
	const timeout = o.timeoutMs ?? 240_000;
	const maxRetries = o.maxRetries ?? 2;
	const key = `${timeout}/${maxRetries}`;
	let client = clients.get(key);
	if (!client) clients.set(key, (client = new Anthropic({ apiKey: ANTHROPIC_API_KEY, maxRetries, timeout })));
	return { db: prisma, files: liveFiles(), client, model: SUGGEST_MODEL || 'claude-sonnet-5-5' };
}
