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

let client: Anthropic | null = null;
export function liveReader(): ReadDeps {
	if (!ANTHROPIC_API_KEY) throw new Error('Reading replies is off here: ANTHROPIC_API_KEY isn’t set.');
	// One request per sender; the SDK retries a 429 / 5xx twice itself.
	client ??= new Anthropic({ apiKey: ANTHROPIC_API_KEY, maxRetries: 2, timeout: 240_000 });
	return { db: prisma, files: liveFiles(), client, model: SUGGEST_MODEL || 'claude-sonnet-5-5' };
}
