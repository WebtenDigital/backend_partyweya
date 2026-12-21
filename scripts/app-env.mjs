// For one-off scripts that run the app's own code (lib/server/*) from this
// machine: loads .env (or ENV_FILE), stands in for SvelteKit's
// $app/env/private with the process's environment, and resolves the app's
// './x.js' and '#lib/x.js' imports to their .ts files the way Vite does.
//
// Refuses production — unless PW_ALLOW_PRODUCTION is set to production's
// ref, which is typed by hand, on purpose, for a run the user has approved.
//
//   node --import ./scripts/app-env.mjs scripts/inbox-media-backfill.ts
import { existsSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { PRODUCTION_REF, refuseProduction } from './not-production.mjs';

const file = process.env.ENV_FILE ?? '.env';
if (existsSync(file)) process.loadEnvFile(file);
// The database and Storage (PUBLIC_SUPABASE_URL) both: a dev script must touch neither of production's.
if (process.env.PW_ALLOW_PRODUCTION !== PRODUCTION_REF) refuseProduction({ DATABASE_URL: process.env.DATABASE_URL, DIRECT_URL: process.env.DIRECT_URL, PUBLIC_SUPABASE_URL: process.env.PUBLIC_SUPABASE_URL });
else console.warn(`app-env: PRODUCTION run allowed (${PRODUCTION_REF}) — approved by hand`);

const lib = new URL('../src/lib/', import.meta.url).href;

registerHooks({
	resolve(specifier, context, next) {
		if (specifier === '$app/env/private') {
			// Scripts use the session pooler, as migrations do.
			const env = { ...process.env, DATABASE_URL: process.env.DIRECT_URL ?? process.env.DATABASE_URL };
			const names = ['DATABASE_URL', 'CALLER_NAME', 'PUBLIC_SUPABASE_URL', 'SUPABASE_SECRET_KEY', 'CRON_SECRET', 'TELNYX_PUBLIC_KEY', 'ADMIN_PASSWORD', 'SESSION_SECRET', 'ANTHROPIC_API_KEY', 'SUGGEST_MODEL'];
			const value = (k) => (env[k] ?? '').trim().replace(k === 'PUBLIC_SUPABASE_URL' ? /\/+$/ : '', '');
			const src = names.map((k) => `export const ${k} = ${JSON.stringify(value(k))};`).join('');
			return { url: `data:text/javascript,${encodeURIComponent(src)}`, shortCircuit: true };
		}
		if (specifier.startsWith('#lib/')) specifier = lib + specifier.slice(5);
		try {
			return next(specifier, context);
		} catch (e) {
			if (e?.code !== 'ERR_MODULE_NOT_FOUND') throw e;
			return next(specifier.endsWith('.js') ? specifier.slice(0, -3) + '.ts' : `${specifier}.ts`, context);
		}
	}
});
