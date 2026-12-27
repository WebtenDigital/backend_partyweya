// For `npm run test:db`: query tests against the real database, each inside a
// transaction that is rolled back. Reads .env (DIRECT_URL), stands in for
// SvelteKit's $app/env/private, and resolves the app's './x.js' and '#lib/x.js'
// imports to their .ts files the way Vite does.
import { existsSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { connect } from 'node:net';
import { refuseProduction } from './not-production.mjs';

if (existsSync('.env')) process.loadEnvFile('.env');
// With TEST_DATABASE_URL set, the tests run on the local Postgres
// (scripts/test-pg.sh) instead of PW Dev: every URL a test can reach is that one.
// The dev server, dev scripts and seeds don't load this file and stay on PW Dev.
if (process.env.TEST_DATABASE_URL) {
	refuseProduction(process.env.TEST_DATABASE_URL);
	process.env.DATABASE_URL = process.env.DIRECT_URL = process.env.TEST_DATABASE_URL;
	const { hostname, port } = new URL(process.env.TEST_DATABASE_URL);
	const up = await new Promise((done) => {
		const s = connect({ host: hostname, port: Number(port) }, () => (s.end(), done(true)));
		s.on('error', () => done(false));
	});
	if (!up) {
		console.error(`The local test Postgres isn't running (${hostname}:${port}). Start it: sh scripts/test-pg.sh start`);
		process.exit(1);
	}
}
// Database tests never run against production — whatever .env says.
refuseProduction();

registerHooks({
	resolve(specifier, context, next) {
		if (specifier === '$app/env/private') {
			const env = { DATABASE_URL: process.env.DIRECT_URL ?? process.env.DATABASE_URL, CALLER_NAME: 'TEST' };
			const src = Object.entries(env).map(([k, v]) => `export const ${k} = ${JSON.stringify(v)};`).join('');
			return { url: `data:text/javascript,${encodeURIComponent(src)}`, shortCircuit: true };
		}
		// The app's prisma client, swappable for a test's transaction (tests/support/prisma.ts).
		if (specifier === '#lib/server/prisma.js' || (specifier === './prisma.js' && context.parentURL?.includes('/src/lib/server/')))
			return next(new URL('../tests/support/prisma.ts', import.meta.url).href, context);
		try {
			return next(specifier, context);
		} catch (e) {
			if (e?.code !== 'ERR_MODULE_NOT_FOUND' || !(specifier.startsWith('.') || specifier.startsWith('#'))) throw e;
			return next(specifier.endsWith('.js') ? specifier.slice(0, -3) + '.ts' : `${specifier}.ts`, context);
		}
	}
});
