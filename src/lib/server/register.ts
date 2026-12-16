// Reading the register into the shapes the build and call-round logic use.

import { prisma } from './prisma.js';
import type { Tx } from './db.js';
import type { Prisma } from '../../generated/prisma/client';
import { billingKey, billings } from './acts.js';
import { PRICE_ORDER, priceRow } from './price.js';
import {
	addDays,
	buildWeek,
	gate,
	isMonday,
	kampalaToday,
	type OccurrenceIn,
	type PerkIn,
	type Register,
	type ResidencyIn,
	type VenueIn
} from '#lib/build/week.js';
import { dialNumber } from '#lib/phones.js';
import { markPaid } from './paid.js';

// Timestamps → the Kampala calendar date; @db.Date columns are already dates.
export const kampalaDate = (d: Date | null) => (d ? kampalaToday(d) : null);
export const isoDate = (d: Date) => d.toISOString().slice(0, 10);
export const asDate = (day: string) => new Date(`${day}T00:00:00Z`);

export const isWeek = (week: string | null): week is string =>
	!!week && /^\d{4}-\d{2}-\d{2}$/.test(week) && isMonday(week);

const perkIn = (p: {
	kind: string;
	label: string;
	condition: string | null;
	activeUntil: Date | null;
	sortOrder: number;
}): PerkIn => ({ ...p, activeUntil: kampalaDate(p.activeUntil) });

type VenueRow = {
	id: string;
	name: string;
	phones: string[];
	verifiedPhone: string | null;
	zone: { name: string; division: string } | null;
};
const venueIn = (v: VenueRow): VenueIn => ({
	id: v.id,
	name: v.name,
	phone: dialNumber(v),
	zone: v.zone?.name ?? null,
	division: v.zone?.division ?? null
});

/** What a night is read with, for buildWeek: its venue and zone, perks and prices. */
export const NIGHT_INCLUDE = { venue: { include: { zone: true } }, perks: true, prices: { orderBy: PRICE_ORDER } } as const;

type ResidencyRow = Prisma.ResidencyGetPayload<{ include: typeof NIGHT_INCLUDE }>;
type OccurrenceRow = Prisma.OccurrenceGetPayload<{ include: typeof NIGHT_INCLUDE }>;

/** A Residency read with NIGHT_INCLUDE → what buildWeek takes. */
export const residencyIn = (r: ResidencyRow): ResidencyIn => ({
	id: r.id,
	venue: venueIn(r.venue),
	eventName: r.eventName,
	category: r.category,
	dayOfWeek: r.dayOfWeek,
	startTime: r.startTime,
	endTime: r.endTime,
	prices: r.prices.map(priceRow),
	register: r.register as Register,
	recurrence: r.recurrence,
	anchorDate: r.anchorDate ? isoDate(r.anchorDate) : null,
	monthlyOrdinal: r.monthlyOrdinal,
	claimType: r.claimType,
	source: r.source,
	lastConfirmed: kampalaDate(r.lastConfirmed),
	runningSince: kampalaDate(r.runningSince),
	firstConfirmedAt: kampalaDate(r.firstConfirmedAt),
	rotatingAct: r.rotatingAct,
	rotation: r.rotation,
	rotationAnchor: r.rotationAnchor ? isoDate(r.rotationAnchor) : null,
	attendedAt: r.attendedAt ? isoDate(r.attendedAt) : null,
	attendedBy: r.attendedBy,
	clearsF2: r.clearsF2,
	lineup: r.lineup,
	perks: r.perks.map(perkIn),
	organiserId: r.organiserId
});

/** An Occurrence read with NIGHT_INCLUDE → what buildWeek takes. */
export const occurrenceIn = (o: OccurrenceRow): OccurrenceIn => ({
	id: o.id,
	date: isoDate(o.date),
	venue: venueIn(o.venue),
	residencyId: o.residencyId,
	eventName: o.eventName,
	category: o.category,
	startTime: o.startTime,
	endTime: o.endTime,
	prices: o.prices.map(priceRow),
	register: o.register as Register | null,
	claimType: o.claimType,
	source: o.source,
	status: o.status,
	confirmedOn: kampalaDate(o.confirmedOn),
	attendedAt: o.attendedAt ? isoDate(o.attendedAt) : null,
	attendedBy: o.attendedBy,
	clearsF2: o.clearsF2,
	lineup: o.lineup,
	perks: o.perks.map(perkIn),
	organiserId: o.organiserId
});

/**
 * One Mon–Sun week: the active residencies it was built from, its rows and its
 * gate. `standingOnly` expands the standing nights alone — the durable rule,
 * with no one-offs and no overrides — through the same buildWeek.
 */
export async function loadWeek(week: string, db: Tx = prisma, { standingOnly = false, paid = false } = {}) {
	const weekEnd = addDays(week, 6);
	const [residencies, occurrences] = await Promise.all([
		db.residency.findMany({ where: { active: true }, include: NIGHT_INCLUDE }),
		db.occurrence.findMany({
			where: standingOnly ? { id: { in: [] } } : { date: { gte: asDate(week), lte: asDate(weekEnd) } },
			include: NIGHT_INCLUDE
		})
	]);

	const rows = buildWeek(week, residencies.map(residencyIn), occurrences.map(occurrenceIn));

	// The billing line for every row, composed by the one SQL function.
	const lines = await billings(rows.map((r) => r.lineup));
	for (const r of rows) r.billing = r.lineup.length ? (lines.get(billingKey(r.lineup)) ?? r.lineup.join(', ')) : null;
	// Who pays on each row's date — for the build pages that show it (paid.ts). Never changes a row's place.
	if (paid) await markPaid(rows, db);

	return { weekEnd, residencies, rows, gate: gate(week, rows) };
}
