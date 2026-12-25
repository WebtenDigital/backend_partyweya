// The check every cron route makes before doing anything: Vercel sends
// "Authorization: Bearer $CRON_SECRET". No secret set → refused, never open.

export function cronRefusal(secret: string | undefined, authorization: string | null): { status: number; error: string } | null {
	if (!secret) return { status: 503, error: 'CRON_SECRET is not set' };
	if (authorization !== `Bearer ${secret}`) return { status: 401, error: 'unauthorised' };
	return null;
}
