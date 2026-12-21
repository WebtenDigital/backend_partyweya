// Seeds the stage-2 test cases into the DEV database (scripts/inbox-cases.ts):
// nine senders' messages for the week of 21 Dec 2026, their flyers (uploaded
// to dev Storage), and the nights the cases need billed. Re-running replaces
// what it made before. Refuses production — the database and Storage both.
//
//   node --import ./scripts/app-env.mjs scripts/seed-inbox-dev.ts           seed (replacing the last seed)
//   node --import ./scripts/app-env.mjs scripts/seed-inbox-dev.ts --clear   take the seed away
//
// Then open /inbox/week?week=2026-12-21 and press "Read replies".

import { refuseProduction } from './not-production.mjs';
import { prisma } from '../src/lib/server/prisma.ts';
import { liveFiles } from '../src/lib/server/media-env.ts';
import { clearCases, seedCases, CASES } from './inbox-cases.ts';

// app-env.mjs already refused; this script writes, so it checks again itself.
refuseProduction({ DATABASE_URL: process.env.DATABASE_URL, DIRECT_URL: process.env.DIRECT_URL, PUBLIC_SUPABASE_URL: process.env.PUBLIC_SUPABASE_URL });
if (process.env.PW_ALLOW_PRODUCTION) {
	console.error('Refusing: the seed never runs with PW_ALLOW_PRODUCTION set.');
	process.exit(1);
}

const host = (u: string | undefined) => {
	try {
		const x = new URL(u ?? '');
		return `${x.hostname} (ref ${x.username.split('.')[1] ?? x.hostname.split('.')[0]})`;
	} catch {
		return 'unknown';
	}
};
console.log(`Database: ${host(process.env.DIRECT_URL ?? process.env.DATABASE_URL)}`);

await prisma.$transaction(async (tx) => clearCases(tx), { timeout: 60_000 });
if (process.argv.includes('--clear')) {
	console.log('Cleared the stage-2 seed.');
	await prisma.$disconnect();
	process.exit(0);
}
const seeded = await prisma.$transaction(async (tx) => seedCases(tx), { timeout: 120_000, maxWait: 20_000 });

// The flyers' bytes, to dev Storage (deduplicated by sha256, as the app stores them).
const files = liveFiles();
if (!files) console.warn('No Storage configured (PUBLIC_SUPABASE_URL / SUPABASE_SECRET_KEY): flyers are rows only and won’t be sent to Claude.');
else for (const f of seeded.flyers) await files.put(f.storagePath, f.bytes, 'image/jpeg');

console.log(`Seeded ${CASES.length} senders, ${seeded.messages} messages, ${seeded.flyers.length} flyers${files ? ' (uploaded)' : ''}.`);
if (seeded.nightsMade.length) console.log(`Nights the register didn’t have, made as one-offs:\n  ${seeded.nightsMade.join('\n  ')}`);
console.log('Open /inbox/week?week=2026-12-21 and press “Read replies”.');
await prisma.$disconnect();
