// Paid engagements: read for the build pages, and kept from the venue, act and
// organiser pages. Internal only — nothing here is read by a public view or an
// unauthenticated route. The rule itself is pure (lib/build/paid.ts).

import { prisma } from './prisma.js';
import type { Tx } from './db.js';
import { Invalid, failureMessage } from './forms.js';
import { fail } from '@sveltejs/kit';

const asDate = (day: string) => new Date(`${day}T00:00:00Z`);
const isoDate = (d: Date) => d.toISOString().slice(0, 10);
import { resolveAct, type ActRef } from '#lib/build/acts.js';
import { engagementFrom, engagementState, paidOn, type Engagement } from '#lib/build/paid.js';
import { kampalaToday } from '#lib/build/week.js';

export type Client = { venueId: string } | { actId: string } | { organiserId: string };

const SELECT = { id: true, venueId: true, actId: true, organiserId: true, product: true, startDate: true, endDate: true } as const;
const engagementOf = (e: { id: string; venueId: string | null; actId: string | null; organiserId: string | null; product: string; startDate: Date; endDate: Date }): Engagement => ({
	...e,
	startDate: isoDate(e.startDate),
	endDate: isoDate(e.endDate)
});

/** Engagements that overlap from…to (inclusive). */
export async function engagementsBetween(from: string, to: string, db: Tx = prisma): Promise<Engagement[]> {
	const rows = await db.paidEngagement.findMany({ where: { startDate: { lte: asDate(to) }, endDate: { gte: asDate(from) } }, select: SELECT });
	return rows.map(engagementOf);
}

/**
 * Sets each row's `paid` for its date: its venue, an act billed that date, its
 * organiser. Information only — the rows' order and contents are untouched.
 */
export async function markPaid<R extends { date: string; venue: { id: string }; lineup: string[]; organiserId?: string | null; paid?: string[] }>(rows: R[], db: Tx = prisma) {
	if (!rows.length) return;
	const dates = rows.map((r) => r.date).sort();
	const engagements = await engagementsBetween(dates[0], dates[dates.length - 1], db);
	let actOf: (billed: string) => string | null = () => null;
	if (engagements.some((e) => e.actId)) {
		const acts: ActRef[] = (await db.act.findMany({ select: { id: true, name: true, aliases: true, role: true, transfers: true } })).map((a) => ({ ...a, role: a.role as ActRef['role'] }));
		actOf = (billed) => resolveAct(billed, acts)?.id ?? null;
	}
	for (const r of rows) r.paid = paidOn(r, engagements, actOf);
}

/** A client's engagements, latest first, each with whether it's on today. */
export async function engagementsFor(client: Client, db: Tx = prisma) {
	const today = kampalaToday();
	const rows = await db.paidEngagement.findMany({ where: client, select: SELECT, orderBy: [{ startDate: 'desc' }, { createdAt: 'desc' }] });
	return rows.map(engagementOf).map((e) => ({ ...e, state: engagementState(e, today) }));
}

const field = (f: FormData, k: string) => {
	const v = f.get(k);
	return v == null ? null : String(v);
};

/** Add an engagement, or edit one of this client's (id given). The end defaults to the start month's last day. */
export async function saveEngagement(client: Client, f: FormData, db: Tx = prisma) {
	const e = engagementFrom({ product: field(f, 'product'), startDate: field(f, 'startDate'), endDate: field(f, 'endDate') });
	if ('error' in e) throw new Invalid(e.error);
	const data = { product: e.product, startDate: asDate(e.startDate), endDate: asDate(e.endDate) };
	const id = field(f, 'engagementId')?.trim();
	if (id) {
		const { count } = await db.paidEngagement.updateMany({ where: { id, ...client }, data });
		if (!count) throw new Invalid('That engagement isn’t this one’s — reload and try again.');
	} else await db.paidEngagement.create({ data: { ...client, ...data } });
	return { message: id ? 'Engagement saved.' : 'Engagement added.' };
}

/**
 * End an engagement today: paid through today, not after. One that hasn't
 * started yet never ran, so it's removed; one already over is left as it is.
 */
export async function endEngagement(client: Client, id: string, db: Tx = prisma) {
	const today = kampalaToday();
	const e = await db.paidEngagement.findFirst({ where: { id, ...client }, select: SELECT });
	if (!e) throw new Invalid('That engagement isn’t this one’s — reload and try again.');
	const state = engagementState(engagementOf(e), today);
	if (state === 'ended') throw new Invalid('That engagement has already ended.');
	if (state === 'upcoming') {
		await db.paidEngagement.delete({ where: { id } });
		return { message: 'Engagement removed — it hadn’t started.' };
	}
	await db.paidEngagement.update({ where: { id }, data: { endDate: asDate(today) } });
	return { message: `Engagement ended — paid through today.` };
}

/** The two form actions a client's page takes: save (add / edit) and end. */
export function engagementActions(clientOf: (params: Record<string, string>) => Client) {
	const run = async (fn: () => Promise<{ message: string }>) => {
		try {
			return { engagement: await fn() };
		} catch (e) {
			const message = failureMessage(e);
			if (message) return fail(400, { engagementError: message });
			console.error(e);
			return fail(500, { engagementError: 'The save failed. Nothing was written.' });
		}
	};
	return {
		engagementSave: async ({ params, request }: { params: Record<string, string>; request: Request }) => {
			const f = await request.formData();
			return run(() => saveEngagement(clientOf(params), f));
		},
		engagementEnd: async ({ params, request }: { params: Record<string, string>; request: Request }) => {
			const f = await request.formData();
			return run(() => endEngagement(clientOf(params), String(f.get('engagementId') ?? '')));
		}
	};
}
