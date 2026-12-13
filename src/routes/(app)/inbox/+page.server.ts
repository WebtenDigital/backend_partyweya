import { DISCONNECTED, latestAccountEvent, loadThreads, type Filter } from '#lib/server/inbox.js';
import type { PageServerLoad } from './$types';

const FILTERS: Filter[] = ['unreviewed', 'unknown', 'ignored', 'all'];

export const load: PageServerLoad = async ({ url }) => {
	const asked = url.searchParams.get('filter') as Filter | null;
	const filter: Filter = asked && FILTERS.includes(asked) ? asked : 'unreviewed';
	const [threads, account] = await Promise.all([loadThreads(filter), latestAccountEvent()]);
	return {
		filter,
		threads: threads.map((t) => ({ ...t, lastAt: t.lastAt.toISOString() })),
		// The connection's last lifecycle event, when it says messages have stopped coming.
		disconnected: account && DISCONNECTED.includes(account.event) ? { event: account.event, at: account.occurredAt.toISOString() } : null
	};
};
