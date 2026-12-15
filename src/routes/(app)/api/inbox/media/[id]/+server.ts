// One stored inbox file, streamed through the app from the private bucket.
// Behind the login (/(app)); the browser never gets a Storage link. Asked for
// by an <img loading="lazy"> or a click — so only media actually on screen is read.
// (Not a redirect to a signed link: SvelteKit refuses redirects to another site.)

import { serveMedia } from '#lib/server/media.js';
import { liveMedia } from '#lib/server/media-env.js';
import type { RequestHandler } from './$types';

export const GET: RequestHandler = ({ params, url }) => serveMedia(params.id, liveMedia(), { download: url.searchParams.has('download') });
