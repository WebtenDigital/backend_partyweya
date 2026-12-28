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
	PUBLIC_GOOGLE_MAPS_EMBED_KEY: {
		description: 'Google Maps Embed API key (browser key, locked by referrer to the app’s own URLs, Maps Embed API only). Shows a Google map with the pin under the zone sketch. Optional: without it the sketch shows alone.',
		public: true,
		schema: (value: string | undefined) => value?.trim() ?? ''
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
	REVIEW_PHONE: {
		description: 'The one number (E.164) whose WhatsApp "review" starts a read and whose [Apply plain confirms] tap applies. Optional: without it no message is a command.',
		schema: (value: string | undefined) => value?.trim() ?? ''
	},
	TELNYX_API_KEY: {
		description: 'Telnyx API key, server only: the WhatsApp review’s replies (POST /v2/messages/whatsapp). Optional: without it the review never starts.',
		schema: (value: string | undefined) => value?.trim() ?? ''
	},
	WHATSAPP_FROM: {
		description: 'The PartyWeya WhatsApp number (E.164) the review’s replies are sent from. Optional: without it the review never starts.',
		schema: (value: string | undefined) => value?.trim() ?? ''
	},
	TELNYX_MESSAGING_PROFILE_ID: {
		description: 'The Telnyx messaging profile the WhatsApp number is on — sent with each reply when set (Telnyx requires it for a number not bought from Telnyx). Optional.',
		schema: (value: string | undefined) => value?.trim() ?? ''
	},
	GOOGLE_OAUTH_CLIENT_ID: {
		description: 'Google OAuth client (Web), server only: the Drive grant posters are saved with (scope drive.file). Optional: without it posters are saved, their Drive copies FAILED until it is set.',
		schema: (value: string | undefined) => value?.trim() ?? ''
	},
	GOOGLE_OAUTH_CLIENT_SECRET: {
		description: 'That OAuth client’s secret, server only.',
		schema: (value: string | undefined) => value?.trim() ?? ''
	},
	POSTER_TOKEN_KEY: {
		description: 'Encrypts the stored Drive refresh token (AES-256-GCM): 32 random bytes, base64 (openssl rand -base64 32). One per environment; changing it means connecting Drive again.',
		schema: (value: string | undefined) => value?.trim() ?? ''
	},
	DRIVE_OWNER_EMAIL: {
		description: 'The one Google account posters are saved to: the consent page refuses any other.',
		schema: (value: string | undefined) => value?.trim() ?? ''
	},
	SESSION_SECRET: {
		description: 'HMAC key for the session cookie; rotate it to log everyone out',
		schema: required('SESSION_SECRET', 32)
	}
});
