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

const WHAT = { DATABASE_URL: 'the database URL', DIRECT_URL: 'the database URL (DIRECT_URL)', PUBLIC_SUPABASE_URL: 'the Storage URL (PUBLIC_SUPABASE_URL)' };

// Named URLs ({ DATABASE_URL: …, PUBLIC_SUPABASE_URL: … }) or bare ones; none → the database URLs.
export function refuseProduction(...urls) {
	const named =
		urls.length === 1 && urls[0] && typeof urls[0] === 'object'
			? Object.entries(urls[0])
			: urls.length
				? urls.map((u) => ['a URL', u])
				: [['DATABASE_URL', process.env.DATABASE_URL], ['DIRECT_URL', process.env.DIRECT_URL]];
	const hit = named.find(([, u]) => typeof u === 'string' && u.includes(PRODUCTION_REF));
	if (hit) {
		const [name] = hit;
		const fix = name === 'PUBLIC_SUPABASE_URL' ? 'Point it at PW Dev’s project.' : 'Point .env at the dev database (PW Dev).';
		console.error(`Refusing to run: ${WHAT[name] ?? name} is PRODUCTION (${PRODUCTION_REF}). ${fix}`);
		process.exit(1);
	}
}
