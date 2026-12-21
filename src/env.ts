import { defineEnvVars } from '@sveltejs/kit/env';

const required = (name: string, minLength = 1) => (value: string | undefined) => {
	if (!value || value.length < minLength)
		throw new Error(`${name} must be set (at least ${minLength} characters)`);
	return value;
};

export const variables = defineEnvVars({
	DATABASE_URL: {
		description: 'Supabase transaction pooler (port 6543), used by the app at runtime',
		schema: required('DATABASE_URL')
	},
	ADMIN_PASSWORD: {
		description: 'The single login password for the internal tool',
		schema: required('ADMIN_PASSWORD', 16)
	},
	CALLER_NAME: {
		description: 'Who is logging calls; written to confirmedBy (e.g. "YSM")',
		schema: required('CALLER_NAME', 2)
	},
	TELNYX_PUBLIC_KEY: {
		description: 'Telnyx webhook public key (base64; Mission Control → Keys & Credentials → Public Key). Optional: without it the WhatsApp webhook refuses everything and the rest of the app runs.',
		schema: (value: string | undefined) => value?.trim() ?? ''
	},
	PUBLIC_SUPABASE_URL: {
		description: 'The Supabase project URL (https://<ref>.supabase.co) — Storage for inbox media is reached through it',
		schema: (value: string | undefined) => value?.trim().replace(/\/+$/, '') ?? ''
	},
	SUPABASE_SECRET_KEY: {
		description: 'Supabase secret (service-role) key, server only: uploads to and signs links from the private "inbox-media" bucket. Optional: without it inbox media isn’t stored (messages still are).',
		schema: (value: string | undefined) => value?.trim() ?? ''
	},
	CRON_SECRET: {
		description: 'Vercel sends it as "Authorization: Bearer …" to the daily cron (/api/cron/inbox-media). Optional: without it the cron refuses.',
		schema: (value: string | undefined) => value?.trim() ?? ''
	},
	ANTHROPIC_API_KEY: {
		description: 'Anthropic API key, server only: "Read replies" on /inbox/week (stage 2). Optional: without it reading is off and the week review works by hand.',
		schema: (value: string | undefined) => value?.trim() ?? ''
	},
	SUGGEST_MODEL: {
		description: 'The Claude model that reads the week’s replies. Default claude-sonnet-5-5.',
		schema: (value: string | undefined) => value?.trim() || 'claude-sonnet-5-5'
	},
	SESSION_SECRET: {
		description: 'HMAC key for the session cookie; rotate it to log everyone out',
		schema: required('SESSION_SECRET', 32)
	}
});
