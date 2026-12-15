// One stored inbox file, opened through a link signed for five minutes.
// Behind the login (/(app)); the bucket is private, so this is the only way in.
// Asked for by an <img loading="lazy"> or a click — so only media actually on
// screen ever gets a link.

import { error, redirect } from '@sveltejs/kit';
import { prisma } from '#lib/server/prisma.js';
import { liveFiles } from '#lib/server/media-env.js';
import { SIGNED_SECONDS } from '#lib/inbox/media.js';
import type { RequestHandler } from './$types';

export const GET: RequestHandler = async ({ params, url, setHeaders }) => {
	const m = await prisma.inboxMedia.findUnique({ where: { id: params.id }, select: { status: true, storagePath: true, fileName: true } });
	if (!m || m.status !== 'STORED' || !m.storagePath) error(404, 'Not stored');
	const files = liveFiles();
	if (!files) error(503, 'Storage isn’t configured');
	let link = await files.sign(m.storagePath, SIGNED_SECONDS);
	// "Download" keeps a document's own file name.
	if (url.searchParams.has('download')) link += `&download=${encodeURIComponent(m.fileName ?? '')}`;
	// The browser may reuse the redirect a little while — well inside the link's life.
	setHeaders({ 'cache-control': 'private, max-age=240' });
	redirect(302, link);
};
