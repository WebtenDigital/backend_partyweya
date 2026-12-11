// Turning an unexpected error into something a page can show. Pure — no
// imports — so it loads anywhere, tests included.

/**
 * An unexpected error as one readable line: the Prisma code, if any, and the
 * message's last meaningful line — Prisma's begins with "Invalid `prisma.x()`
 * invocation:" and puts the reason at the end ("Transaction already closed…").
 */
export function errorDetail(e: unknown): string {
	const err = e as { code?: unknown; message?: unknown };
	const lines = String(err?.message ?? e).split('\n').map((l) => l.trim()).filter(Boolean);
	const reason = lines.filter((l) => !/^Invalid `.*` invocation/.test(l)).at(-1) ?? lines.at(-1) ?? 'no message';
	return typeof err?.code === 'string' && err.code ? `${err.code}: ${reason}` : reason;
}
