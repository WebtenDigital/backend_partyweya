// One-off: copy every image and document received or echoed since 14 Dec 2026
// into Storage — all still inside Telnyx's 30-day link life. Idempotent: a
// message already STORED is skipped, a FAILED one tried again.
//
//   node --import ./scripts/app-env.mjs scripts/inbox-media-backfill.ts      (dev, .env)
//
// Production only when the user says so (see app-env.mjs).

import { prisma } from '../src/lib/server/prisma.ts';
import { liveMedia } from '../src/lib/server/media-env.ts';
import { storeMedia, warnIfLarge } from '../src/lib/server/media.ts';
import { sizeLabel, sourceOf, storeAs } from '../src/lib/inbox/media.ts';

const SINCE = new Date('2026-12-13T21:00:00Z'); // 14 Dec 2026, 00:00 Kampala
const MEDIA_KINDS = ['IMAGE', 'DOCUMENT', 'VIDEO', 'AUDIO', 'VOICE', 'STICKER'] as const;

const url = new URL(process.env.DIRECT_URL ?? process.env.DATABASE_URL!);
console.log('host', url.hostname, 'ref', url.username.split('.')[1]);
const d = liveMedia();
if (!d.files) {
	console.error('SUPABASE_SECRET_KEY / PUBLIC_SUPABASE_URL not set — nothing to store into.');
	process.exit(1);
}

const messages = await prisma.inboxMessage.findMany({
	where: { sentAt: { gte: SINCE }, kind: { in: [...MEDIA_KINDS] } },
	orderBy: { sentAt: 'asc' },
	select: { id: true, kind: true, mediaMeta: true }
});
const counts: Record<string, number> = {};
const skippedByType: Record<string, number> = {};
const failures: string[] = [];
for (const m of messages) {
	if (!storeAs(m.kind, sourceOf(m.mediaMeta)?.mime ?? (m.mediaMeta as { mime_type?: string } | null)?.mime_type)) {
		const key = `${m.kind}${sourceOf(m.mediaMeta)?.mime ? ` (${sourceOf(m.mediaMeta)!.mime})` : ''}`;
		skippedByType[key] = (skippedByType[key] ?? 0) + 1;
		continue;
	}
	const got = await storeMedia(m.id, d);
	counts[got] = (counts[got] ?? 0) + 1;
	if (got === 'failed') {
		const row = await prisma.inboxMedia.findUnique({ where: { messageId: m.id }, select: { lastError: true } });
		failures.push(`${m.id}: ${row?.lastError}`);
	}
}
console.log(`media messages since 14 Dec: ${messages.length}`);
console.log('stored / deduplicated / already / failed:', counts);
console.log('skipped by type:', skippedByType);
failures.forEach((f) => console.log('  failed', f));
console.log('in Storage now:', sizeLabel(await warnIfLarge(prisma)));
await prisma.$disconnect();
