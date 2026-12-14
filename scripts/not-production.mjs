// The guard for anything that touches a database from this machine: tests and
// scripts. Production's Supabase project is refused outright — tests write
// (in rolled-back transactions, but still), scripts write for real. Production
// migrations go through `npx dotenv -e .env.live -- prisma migrate deploy`,
// on purpose and by hand, never through a test or a script.
//
//   import { refuseProduction } from './not-production.mjs';
//   refuseProduction();            // checks DATABASE_URL and DIRECT_URL
//   refuseProduction(someUrl);     // or a URL you're about to use

export const PRODUCTION_REF = 'uwgqtunevdscqcpnbsvw';

export function refuseProduction(...urls) {
	const check = urls.length ? urls : [process.env.DATABASE_URL, process.env.DIRECT_URL];
	if (check.some((u) => typeof u === 'string' && u.includes(PRODUCTION_REF))) {
		console.error(`Refusing to run: the database URL is PRODUCTION (${PRODUCTION_REF}). Point .env at the dev database (PW Dev).`);
		process.exit(1);
	}
}
