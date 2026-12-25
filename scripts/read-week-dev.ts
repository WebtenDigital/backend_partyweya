// "Read replies" for a week on the DEV database, without a browser: every
// sender due is read by Claude (one call each), suggestions stored exactly as
// the button stores them, and each sender's tokens and cost printed. Makes
// real API calls (billed). Refuses production — the database and Storage both.
//
//   node --import ./scripts/app-env.mjs scripts/read-week-dev.ts [week] [--all]   (default 2026-12-21)
//   --all: re-read every sender, not just those due (like Re-read on each block)

import { refuseProduction } from './not-production.mjs';
import { prisma } from '../src/lib/server/prisma.ts';
import { liveReader } from '../src/lib/server/suggest/live.ts';
import { readers, readSender, weekTally, type ReadResult } from '../src/lib/server/suggest/run.ts';
import { readAll } from '../src/lib/server/suggest/readweek.ts';

refuseProduction({ DATABASE_URL: process.env.DATABASE_URL, DIRECT_URL: process.env.DIRECT_URL, PUBLIC_SUPABASE_URL: process.env.PUBLIC_SUPABASE_URL });
if (process.env.PW_ALLOW_PRODUCTION) {
	console.error('Refusing: this script never runs with PW_ALLOW_PRODUCTION set.');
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
const args = process.argv.slice(2);
const week = args.find((a) => !a.startsWith('--')) ?? '2026-12-21';
const all = args.includes('--all');
const deps = liveReader();
console.log(`Database: ${host(process.env.DIRECT_URL ?? process.env.DATABASE_URL)} · model ${deps.model} · week of ${week}`);

const started = Date.now();
const show = (r: ReadResult) => {
	if (!r.ok) return console.log(`✖ ${r.name}: couldn't read — ${r.error}`);
	console.log(`✔ ${r.name}: ${r.suggestions} suggestion${r.suggestions === 1 ? '' : 's'}, ${r.notes} note${r.notes === 1 ? '' : 's'}, $${r.costUsd.toFixed(4)}`);
};
if (all) {
	for (const s of await readers(week, deps.db)) {
		try {
			show(await readSender(week, s.phone, deps));
		} catch (e) {
			show({ phone: s.phone, name: s.name, ok: false, runId: '', error: e instanceof Error ? e.message.slice(0, 300) : 'the read failed' });
		}
	}
} else await readAll(week, deps, show);
const runs = await prisma.inboxSuggestionRun.findMany({ where: { week: new Date(`${week}T00:00:00Z`), startedAt: { gte: new Date(started) } }, orderBy: { startedAt: 'asc' } });
console.log('\nPer call (input / cache read / cache write / output tokens):');
for (const r of runs) console.log(`  ${r.contactPhone.slice(-2)} · ${r.inputTokens} / ${r.cacheReadTokens} / ${r.cacheWriteTokens} / ${r.outputTokens} · $${r.costUsd.toFixed(4)} · ${Math.round((+(r.finishedAt ?? r.startedAt) - +r.startedAt) / 1000)}s`);
const t = await weekTally(week, prisma);
console.log(`\nWeek: ${JSON.stringify(t)}`);
await prisma.$disconnect();
