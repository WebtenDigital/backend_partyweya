import { DISCONNECTED, latestAccountEvent, loadThreads, type Filter } from '#lib/server/inbox.js';
import { storedBytes } from '#lib/server/media.js';
import { prisma } from '#lib/server/prisma.js';
import { ownPhones, unhandledFlyers } from '#lib/server/flyer.js';
import type { PageServerLoad } from './$types';

const FILTERS: Filter[] = ['unreviewed', 'unknown', 'ignored', 'all'];

export const load: PageServerLoad = async ({ url }) => {
	const asked = url.searchParams.get('filter') as Filter | null;
	const filter: Filter = asked && FILTERS.includes(asked) ? asked : 'unreviewed';
	const [threads, account, mediaBytes, flyers] = await Promise.all([
		loadThreads(filter),
		latestAccountEvent(),
		storedBytes(prisma),
		ownPhones().then((own) => unhandledFlyers(own)) // our own numbers' flyers still to log
	]);
	return {
		filter,
		flyers,
		mediaBytes, // inbox images and documents in Storage — the Free plan has 1 GB
		threads: threads.map((t) => ({ ...t, lastAt: t.lastAt.toISOString() })),
		// The connection's last lifecycle event, when it says messages have stopped coming.
		disconnected: account && DISCONNECTED.includes(account.event) ? { event: account.event, at: account.occurredAt.toISOString() } : null
	};
};
