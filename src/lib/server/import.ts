// Importing the Upcoming Events sheet: the database half. Reading the file is
// lib/build/import.ts; this matches each row's venue against the register,
// finds nights already on file, and writes.
//
// Two calls, both stateless: planImport() only reads, so the preview changes
// nothing; commitImport() plans the same file again inside one transaction
// and writes it, so a register that changed between preview and save is
// judged as it is now. All of it lands or none does.
//
// Every write goes through the same functions /add uses — createVenue(),
// savePrices(), claimFor() — so an imported night can't differ from a typed one.

import { prisma } from './prisma.js';
import type { Tx } from './db.js';
import { createVenue } from './venues.js';
import { savePrices } from './price.js';
import { lineupTransfers } from './provenance.js';
import { Invalid, slug } from './forms.js';
import { asDate, isoDate } from './register.js';
import { claimFor } from '#lib/provenance.js';
import { confirms, nearVenues, parseImport, sameVenue, venueKey, type ImportRow } from '#lib/build/import.js';
import { splitPhones } from '#lib/phones.js';

type VenueRef = { id: string; name: string; zone: string | null };

export type VenuePlan = { kind: 'existing'; venue: VenueRef } | { kind: 'new'; near: VenueRef[] };

export interface PlannedRow extends ImportRow {
	plan: VenuePlan;
	/** Already in the register (same venue, date and name): left alone. */
	exists: { id: string } | null;
	/** What's missing to create the venue. Errors when it can only be new; with near matches, they only count if "new" is chosen. */
	newVenueNeeds: string[];
	/** A new venue with neither zone nor type: made an event host with no zone, to be placed later. */
	zoneNeeded: boolean;
	status: 'CONFIRMED' | 'LEAD';
}

/**
 * Confirmed only when the source confirms (/add's rule), it has a start time,
 * and nobody flagged it NEEDS A CALL. Anything else is a lead for Wednesday.
 */
const statusOf = (r: ImportRow): 'CONFIRMED' | 'LEAD' => (r.source && confirms(r.source) && r.startTime && !r.callNote ? 'CONFIRMED' : 'LEAD');

const DAYS = ['', 'Mondays', 'Tuesdays', 'Wednesdays', 'Thursdays', 'Fridays', 'Saturdays', 'Sundays'];
const isoDay = (date: string) => ((new Date(`${date}T00:00:00Z`).getUTCDay() + 6) % 7) + 1;

/** A phone as /add accepts it: 9 to 15 digits, an optional leading +. */
function tidyPhone(v: string) {
	const tidy = v.replace(/[-().]/g, ' ').replace(/\s+/g, ' ').trim();
	const digits = tidy.replace(/\D/g, '');
	return /^\+?[\d ]+$/.test(tidy) && digits.length >= 9 && digits.length <= 15 ? tidy : null;
}

/** Read only. What each Ready row would do, and why any can't. */
export async function planImport(csv: string, today: string, db: Tx = prisma) {
	const file = parseImport(csv, today);
	if (file.problem) return { ...file, rows: [] as PlannedRow[] };

	const [venues, zones] = await Promise.all([
		db.venue.findMany({ select: { id: true, name: true, zoneName: true } }),
		db.zone.findMany({ where: { active: true }, select: { name: true } })
	]);
	const refs: VenueRef[] = venues.map((v) => ({ id: v.id, name: v.name, zone: v.zoneName }));
	const zoneNames = new Set(zones.map((z) => z.name));

	const rows: PlannedRow[] = file.rows.map((r) => {
		const match = r.venue ? sameVenue(r.venue, refs) : undefined;
		const plan: VenuePlan = match ? { kind: 'existing', venue: match } : { kind: 'new', near: r.venue ? nearVenues(r.venue, refs) : [] };
		const errors = [...r.errors];
		const warnings = [...r.warnings];
		const needs: string[] = [];
		// Most one-offs are at places the register doesn't hold — show grounds, hotels — and the sheet
		// has no zone or type for them. With neither given: an event host, no zone, flagged.
		const zoneNeeded = plan.kind === 'new' && !!r.venue && !r.zone && !r.venueType;
		if (zoneNeeded) warnings.push(`Zone needed: ${r.venue} would be added as an event host with no zone — place it afterwards.`);
		if (r.callNote) warnings.push(`Needs a call: ${r.callNote}`);
		if (plan.kind === 'new' && r.venue && !zoneNeeded) {
			// What creating the venue takes. With a near match it may turn out to be a
			// venue already on file, and then none of this is used.
			if (!r.zone) needs.push(`${r.venue} isn’t in the register: give it a zone.`);
			else if (!zoneNames.has(r.zone)) needs.push(`Unknown zone: “${r.zone}”.`);
			if (!r.venueType) needs.push(`${r.venue} isn’t in the register: say whether it’s Nightlife or an Event host.`);
			if (r.venuePhone && splitPhones(r.venuePhone).some((p) => !tidyPhone(p))) needs.push(`Venue phone “${r.venuePhone}” isn’t a phone number.`);
		}
		if (r.bookingPhone && !tidyPhone(r.bookingPhone)) errors.push(`Booking phone “${r.bookingPhone}” isn’t a phone number.`);
		const onlyNew = plan.kind === 'new' && !plan.near.length;
		return {
			...r,
			errors: onlyNew ? [...errors, ...needs] : errors,
			warnings,
			plan,
			exists: null,
			newVenueNeeds: onlyNew ? [] : needs,
			zoneNeeded,
			status: statusOf(r)
		};
	});

	// What's already on file for the venues and dates in the file.
	const known = rows.filter((r) => r.plan.kind === 'existing' && r.date);
	const venueIds = [...new Set(known.map((r) => (r.plan as Extract<VenuePlan, { kind: 'existing' }>).venue.id))];
	const [onFile, standing] = venueIds.length
		? await Promise.all([
				db.occurrence.findMany({
					where: { venueId: { in: venueIds }, date: { in: [...new Set(known.map((r) => asDate(r.date!)))] } },
					select: { id: true, venueId: true, date: true, eventName: true, status: true }
				}),
				db.residency.findMany({ where: { venueId: { in: venueIds }, active: true }, select: { venueId: true, eventName: true, dayOfWeek: true } })
			])
		: [[], []];

	for (const r of known) {
		const venueId = (r.plan as Extract<VenuePlan, { kind: 'existing' }>).venue.id;
		const that = onFile.filter((o) => o.venueId === venueId && isoDate(o.date) === r.date && o.status !== 'CANCELLED');
		const same = that.find((o) => venueKey(o.eventName) === venueKey(r.eventName));
		if (same) r.exists = { id: same.id };
		for (const o of that.filter((o) => o !== same)) r.warnings.push(`${o.eventName} is already on file at this venue that night.`);
		// A one-off on a standing night's day may be replacing it — /add has a way to say so.
		for (const s of standing.filter((s) => s.venueId === venueId && s.dayOfWeek === isoDay(r.date!)))
			r.warnings.push(`${s.eventName} runs here on ${DAYS[s.dayOfWeek]}. If this replaces it that night, add it on /add as “instead of the usual” rather than importing it.`);
	}

	return { ...file, rows };
}

export type Plan = Awaited<ReturnType<typeof planImport>>;

/** What happened to one line of the file — for writing IMPORTED back into the sheet. */
export interface ImportLine {
	line: number;
	eventName: string;
	date: string | null;
	outcome: 'created' | 'already_on_file' | 'refused';
	status: 'CONFIRMED' | 'LEAD' | null; // created rows only
	reason: string | null; //               refused rows only
}

/** For each new-venue row with near matches: an existing venue's id, or "new". Keyed by line. */
export type Choices = Map<number, string>;

const venueNote = (source: string | null) =>
	`Event host: puts on one-off events rather than a weekly programme. Added by the sheet import${source ? ` (from ${source.toLowerCase().replace('_', ' ')})` : ''}.`;

/**
 * Write every importable row, in one transaction. A row with errors, or one
 * already in the register, is passed over and counted — not a reason to stop
 * the rest. A row whose venue has near matches needs an answer in `choices`.
 */
export async function commitImport(csv: string, choices: Choices, opts: { today: string; caller: string; now?: Date }) {
	const now = opts.now ?? new Date();
	return prisma.$transaction(async (tx) => {
		const plan = await planImport(csv, opts.today, tx);
		if (plan.problem) throw new Invalid(plan.problem);

		// Answer every question before writing anything.
		for (const r of plan.rows) {
			if (r.errors.length || r.plan.kind !== 'new' || !r.plan.near.length) continue;
			const c = choices.get(r.line);
			if (!c) throw new Invalid(`Line ${r.line}: say whether ${r.venue} is ${r.plan.near.map((v) => v.name).join(' or ')}, or a new venue.`);
			if (c !== 'new' && !r.plan.near.some((v) => v.id === c)) throw new Invalid(`Line ${r.line}: that venue isn’t one of the matches — preview the file again.`);
			if (c === 'new' && r.newVenueNeeds.length) throw new Invalid(`Line ${r.line}: ${r.newVenueNeeds.join(' ')}`);
		}

		const created: { id: string; eventName: string; date: string; venue: string }[] = [];
		const venuesCreated: { id: string; name: string; eventHost: boolean; zoneNeeded: boolean }[] = [];
		const newByKey = new Map<string, string>(); // two rows at one new venue create it once
		// One entry per line read, so the sweep can mark exactly those rows IMPORTED in the sheet.
		const lines: ImportLine[] = [];
		const refuse = (r: PlannedRow, reason: string) => lines.push({ line: r.line, eventName: r.eventName, date: r.date, outcome: 'refused', status: null, reason });

		for (const r of plan.rows) {
			if (r.errors.length) {
				refuse(r, r.errors.join(' '));
				continue;
			}
			let venueId: string;
			let venueName = r.venue;
			if (r.plan.kind === 'existing') venueId = r.plan.venue.id;
			else {
				const c = choices.get(r.line);
				const chosen = c && c !== 'new' ? r.plan.near.find((v) => v.id === c) : undefined;
				if (chosen) {
					venueId = chosen.id;
					venueName = chosen.name;
				} else if (newByKey.has(venueKey(r.venue))) venueId = newByKey.get(venueKey(r.venue))!;
				else if (r.newVenueNeeds.length) {
					// "New" was chosen, but the row lacks what a new venue needs.
					refuse(r, r.newVenueNeeds.join(' '));
					continue;
				} else {
					const v = await createVenue(tx, {
						name: r.venue,
						location: r.venueAddress,
						zoneName: r.zone, // null for a zone-needed event host: placed later
						phones: splitPhones(r.venuePhone).map((p) => tidyPhone(p)!)
					});
					const eventHost = r.venueType === 'EVENT_HOST' || r.zoneNeeded;
					if (eventHost) await tx.venue.update({ where: { id: v.id }, data: { notes: venueNote(r.source) } });
					venueId = v.id;
					newByKey.set(venueKey(r.venue), v.id);
					venuesCreated.push({ id: v.id, name: v.name, eventHost, zoneNeeded: r.zoneNeeded });
				}
			}

			// Chosen as an existing venue: it may already have this night.
			const existing =
				r.exists ??
				(await tx.occurrence.findFirst({
					where: { venueId, date: asDate(r.date!), eventName: { equals: r.eventName, mode: 'insensitive' } },
					select: { id: true }
				}));
			if (existing) {
				lines.push({ line: r.line, eventName: r.eventName, date: r.date, outcome: 'already_on_file', status: null, reason: null });
				continue;
			}

			const confirmed = r.status === 'CONFIRMED';
			let id = `${slug(r.eventName)}-${r.date}`;
			if (await tx.occurrence.findUnique({ where: { id } })) id = `${venueId}-${id}`;
			for (let n = 2; await tx.occurrence.findUnique({ where: { id } }); n++) id = `${venueId}-${slug(r.eventName)}-${r.date}-${n}`;

			await tx.occurrence.create({
				data: {
					id,
					venueId,
					date: asDate(r.date!),
					eventName: r.eventName,
					category: r.category!,
					startTime: r.startTime,
					endTime: r.endTime,
					register: r.register,
					lineup: r.lineup,
					source: r.source,
					// The claim, from the source and the billed lineup — never from the sheet.
					claimType: claimFor(r.source, await lineupTransfers(r.lineup, tx)),
					status: confirmed ? 'CONFIRMED' : 'LEAD',
					confirmedOn: confirmed ? now : null,
					confirmedBy: confirmed ? opts.caller : null,
					priceNote: r.priceNote, // the price cell as advertised, kept whether or not it parsed
					callNote: r.callNote,
					...(r.bookingPhone && { bookingPhone: tidyPhone(r.bookingPhone) })
				}
			});
			await savePrices(
				tx,
				{ occurrenceId: id },
				r.prices.map((p, sortOrder) => ({ id: null, label: p.label, amount: p.amount, timing: p.timing, availableUntil: null, perTable: p.perTable, seats: null, sortOrder }))
			);
			created.push({ id, eventName: r.eventName, date: r.date!, venue: venueName });
			lines.push({ line: r.line, eventName: r.eventName, date: r.date, outcome: 'created', status: r.status, reason: null });
		}
		lines.sort((a, b) => a.line - b.line);
		return {
			created,
			venuesCreated,
			lines,
			alreadyOnFile: lines.filter((l) => l.outcome === 'already_on_file').length,
			refused: lines.filter((l) => l.outcome === 'refused').length,
			skipped: plan.skipped
		};
	});
}
