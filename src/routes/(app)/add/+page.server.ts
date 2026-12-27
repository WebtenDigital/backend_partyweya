import { fail, redirect } from '@sveltejs/kit';
import { CALLER_NAME } from '$app/env/private';
import { prisma, Category, Register } from '#lib/server/prisma.js';
import { addPerks } from '#lib/server/perks.js';
import { parsePrices, savePrices } from '#lib/server/price.js';
import { lineupFrom, lineupSuggestions, newActsParam, unclassified } from '#lib/server/acts.js';
import { Invalid, failureMessage, oneOf, phone, slug, text, time } from '#lib/server/forms.js';
import { organiserFrom, organiserOptions } from '#lib/server/organisers.js';
import { billedLineup } from '#lib/server/provenance.js';
import { actChoice, nextTurns, offEveryWeek, ruleActs, type ActMode } from '#lib/build/actsOn.js';
import { noteClashes } from '#lib/server/clashes.js';
import { cancelDate, ruleProvenance, provenance as provenanceOf, saveDated } from '#lib/server/settle.js';
import { offWord } from '#lib/build/off.js';
import { createVenue, pinFrom } from '#lib/server/venues.js';
import type { Source } from '#lib/server/prisma.js';
import { asDate, kampalaDate } from '#lib/server/register.js';
import { PROVENANCE, REPEATS, STANDING_REPEATS, firstRun, isoDay, mondayOf, standingRule, type Repeat } from '#lib/build/add.js';
import { kampalaToday } from '#lib/build/week.js';
import type { Actions, PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ url }) => {
	const [venues, residencies, zones, suggestions, organisers] = await Promise.all([
		prisma.venue.findMany({
			orderBy: { name: 'asc' },
			select: {
				id: true,
				name: true,
				location: true,
				conversationTest: true,
				zone: { select: { name: true, division: true } }
			}
		}),
		prisma.residency.findMany({
			where: { active: true },
			orderBy: { dayOfWeek: 'asc' },
			select: {
				id: true,
				venueId: true,
				eventName: true,
				category: true,
				dayOfWeek: true,
				startTime: true,
				endTime: true,
				register: true,
				lineup: true,
				runningSince: true
			}
		}),
		prisma.zone.findMany({ where: { active: true }, orderBy: { sortOrder: 'asc' } }),
		lineupSuggestions(),
		organiserOptions()
	]);

	return {
		caller: CALLER_NAME,
		suggestions,
		organisers,
		today: kampalaToday(),
		venueId: url.searchParams.get('venue'),
		venues: venues.map((v) => ({
			id: v.id,
			name: v.name,
			location: v.location,
			zone: v.zone?.name ?? null,
			division: v.zone?.division ?? null,
			tested: v.conversationTest != null
		})),
		residencies: residencies.map((r) => ({ ...r, runningSince: kampalaDate(r.runningSince)?.slice(0, 7) ?? null })),
		zones: zones.map((z) => ({ name: z.name, division: z.division }))
	};
};

export const actions: Actions = {
	save: async ({ request }) => {
		const f = await request.formData();
		const now = new Date();
		const today = kampalaToday(now);
		let landing: { week: string; highlight: string | null };
		let offTurns: string[] = []; // taken off 'every week' because they're in the turn order

		try {
			const repeat = REPEATS.find((r) => r.key === text(f, 'repeat'))?.key as Repeat | undefined;
			if (!repeat) throw new Invalid('Say whether it repeats.');
			// 5 · provenance first: it decides what everything else may claim. An Off takes none —
			// who said it goes on the Off itself, and the date keeps its own source.
			const prov = PROVENANCE.find((p) => p.key === text(f, 'provenance'));
			if (!prov && repeat !== 'cancelled') throw new Invalid('Say where this came from — there is no default.');
			const source = text(f, 'source') ?? prov?.sources[0].key;
			if (prov && !prov.sources.some((s) => s.key === source)) throw new Invalid('That source doesn’t match the answer.');
			// The source decides the claim, through claimFor(). No form can set it.
			if (f.has('vetted') || f.has('claimType')) throw new Invalid('The claim comes from the source; it can’t be set here.');
			const confirmed = prov?.confirms ?? false;


			// A new venue's pin, read before the transaction: a short link has to be followed first.
			const newPin = text(f, 'venueId') ? null : await pinFrom(f, 'new_pin');
			landing = await prisma.$transaction(async (tx) => {
				// 1 · where
				let venueId = text(f, 'venueId');
				if (venueId) {
					if (!(await tx.venue.findUnique({ where: { id: venueId } }))) throw new Invalid('That venue isn’t in the register.');
				} else {
					const name = text(f, 'new_name');
					if (!name) throw new Invalid('Pick the venue, or add it — nothing can be saved without one.');
					venueId = (await createVenue(tx, { name, location: text(f, 'new_location'), zoneName: text(f, 'new_zone'), pin: newPin })).id;
				}
				if (prov?.key === 'attended') {
					await tx.venue.update({ where: { id: venueId }, data: { lastAttended: now } });
				}

				// Derived from the source and the lineup the row will actually bill, in this transaction.
				// Merging into a night already attended keeps the attendance (sourceAfter).
				const provenance = (billed: string[], stored: Source | null = null) => provenanceOf(tx, billed, stored, source as Source);
				const startTime = time(f, 'start', 'Start');
				const endTime = time(f, 'end', 'Wrap');
				// Prices from the flyer replace the night's when any are given; none given keeps them.
				const prices = parsePrices(f);
				const putPrices = (parent: { residencyId: string } | { occurrenceId: string }) => (prices?.length ? savePrices(tx, parent, prices) : null);
				const register = oneOf(Register, text(f, 'register'), 'register');
				// The act: overwritten on a merge only when one is given.
				const lineup = lineupFrom(f) ?? [];
				// Routing, internal: who runs it — only when a promoter or agent told you, and only
				// if you say so (they sometimes pass on nights that aren't theirs) — and the flyer's number.
				const organiserId = source === 'PROMOTER' || source === 'AGENT' ? await organiserFrom(tx, f, 'who') : undefined;
				const bookingPhone = phone(f, 'bookingPhone');
				const routing = {
					...(organiserId && { organiserId }),
					...(bookingPhone && { bookingPhone, bookingPhoneNote: text(f, 'bookingPhoneNote') })
				};

				// 3 · the answer to "does it repeat?" picks the table.
				if (STANDING_REPEATS.includes(repeat)) {
					const eventName = text(f, 'eventName');
					const category = oneOf(Category, text(f, 'category'), 'category');
					if (!eventName) throw new Invalid('Give it a name, as they brand it.');
					if (!category) throw new Invalid('Pick a category.');
					if (!(Number(text(f, 'day')) >= 1 && Number(text(f, 'day')) <= 7)) throw new Invalid('Which night of the week?');
					// The rule (lib/build/add.ts, shared with the week review): one that can't be placed is not saved.
					const rule = standingRule(repeat as 'weekly' | 'fortnightly' | 'monthly', {
						day: Number(text(f, 'day')) || null,
						anchorDate: text(f, 'anchorDate'),
						monthlyOrdinal: text(f, 'monthlyOrdinal')
					});
					if ('error' in rule) throw new Invalid(rule.error);
					const day = rule.dayOfWeek;
					if (!register)
						throw new Invalid('A standing night needs a register — your best guess, until question 6 makes it a fact.');
					const running = text(f, 'runningSince');
					if (running && !/^\d{4}-\d{2}$/.test(running)) throw new Invalid('How long it’s been running: a month, like 2025-03.');

					const data = {
						eventName,
						category,
						dayOfWeek: day,
						recurrence: rule.recurrence,
						anchorDate: rule.anchorDate ? asDate(rule.anchorDate) : null,
						monthlyOrdinal: rule.monthlyOrdinal,
						startTime,
						endTime,
						register,
						active: true,
						...(lineup.length && { lineup }),
						...(running && { runningSince: asDate(`${running}-01`) }),
						lastConfirmed: confirmed ? now : null,
						...routing
					};
					const existing =
						f.get('duplicate') !== 'separate'
							? await tx.residency.findFirst({
									where: { venueId, active: true, eventName: { equals: eventName, mode: 'insensitive' } }
								})
							: null;
					// A merge with no act given keeps the night's existing one — and is judged on it.
					// The act's shape — "different act every week", "acts take turns" — is recorded when said;
					// a merge that doesn't say leaves it as it was.
					let billed = lineup.length ? lineup : (existing?.lineup ?? []);
					const said = text(f, 'actMode') as ActMode | null;
					const shape = (
						said === 'rotating' || said === 'turns' || said === 'resident'
							? actChoice(
									{ lineup: billed, dayOfWeek: day, recurrence: rule.recurrence, anchorDate: rule.anchorDate, monthlyOrdinal: rule.monthlyOrdinal },
									said,
									{ rotation: lineupFrom(f, 'rotation') ?? [], on: text(f, 'rotationOn'), act: text(f, 'rotationAct') }
								)
							: existing
								? { rotatingAct: existing.rotatingAct, rotation: existing.rotation, rotationAnchor: existing.rotationAnchor?.toISOString().slice(0, 10) ?? null }
								: { rotatingAct: false, rotation: [], rotationAnchor: null }
					);
					if ('error' in shape) throw new Invalid(shape.error);
					// An act in the turn order can't also bill every week — it would play the other act's turns too.
					if (shape.rotation.length) {
						const split = offEveryWeek(billed, shape.rotation);
						if (split.removed.length) {
							billed = split.lineup;
							offTurns = split.removed;
							Object.assign(data, { lineup: billed });
						}
					}
					// A rotation's claim transfers only if every turn does (ruleProvenance → ruleTransfers).
					const turns = { ...rule, lineup: billed, ...shape };
					Object.assign(
						data,
						{ rotatingAct: shape.rotatingAct, rotation: shape.rotation, rotationAnchor: shape.rotationAnchor ? asDate(shape.rotationAnchor) : null },
						await ruleProvenance(tx, turns, existing?.source ?? null, source as Source)
					);
					let id: string;
					if (existing) {
						id = existing.id;
						await tx.residency.update({ where: { id }, data });
					} else {
						id = `${venueId}-${slug(eventName)}`;
						if (await tx.residency.findUnique({ where: { id } })) id = `${id}-${day}`;
						await tx.residency.create({ data: { id, venueId, ...data } });
					}
					await putPrices({ residencyId: id });
					// Offers are added, never replaced — in the same transaction as the night.
					await addPerks(tx, { residencyId: id }, f);
					// The next date the rule actually runs — an off-week of a fortnightly night isn't it.
					const date = firstRun(rule, today);
					// One act at two venues the same date, over its next six dates: noted on each night, for Wednesday.
					await noteClashes(tx, nextTurns(turns, today, 6).map((t) => t.date));
					return { week: mondayOf(date), highlight: `${id}|${date}` };
				}

				// Dated rows.
				const date = text(f, 'date');
				if (!date || !/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Invalid('Which date?');

				let residency = null;
				if (repeat === 'override' || repeat === 'cancelled') {
					residency = await tx.residency.findFirst({ where: { id: text(f, 'residencyId') ?? '', venueId } });
					if (!residency) throw new Invalid('Pick the standing night this replaces.');
					if (isoDay(date) !== residency.dayOfWeek)
						throw new Invalid(`${residency.eventName} is on ${['', 'Mondays', 'Tuesdays', 'Wednesdays', 'Thursdays', 'Fridays', 'Saturdays', 'Sundays'][residency.dayOfWeek]} — pick a date that falls on one.`);
				}

				// Off that date: one path (settle.ts), with why and who said it — never a row written here.
				if (repeat === 'cancelled') {
					const word = offWord(text(f, 'offReason'), text(f, 'offSaidBy'));
					if ('error' in word) throw new Invalid(word.error);
					await cancelDate(tx, { residencyId: residency!.id, date }, { reported: 'OWNER', now, by: CALLER_NAME }, { ...word, via: 'add' });
					return { week: mondayOf(date), highlight: null };
				}

				const eventName = text(f, 'eventName') ?? residency?.eventName;
				const category = oneOf(Category, text(f, 'category'), 'category') ?? residency?.category;
				if (!eventName) throw new Invalid('Give it a name, as they brand it.');
				if (!category) throw new Invalid('Pick a category.');

				const data = {
					category,
					startTime,
					endTime,
					register,
					...(lineup.length && { lineup }),
					...routing,
					status: confirmed ? ('CONFIRMED' as const) : ('LEAD' as const)
				};
				const existing = await tx.occurrence.findUnique({
					where: { venueId_date_eventName: { venueId, date: asDate(date), eventName } }
				});
				// An empty lineup shows the standing night's, so that's what the claim is judged on —
				// as the database's TRANSFERRED check judges it.
				const billed = lineup.length ? lineup : existing?.lineup.length ? existing.lineup : billedLineup([], residency && ruleActs(residency), date);
				const fields = {
					...data,
					...(await provenance(billed, existing?.source)),
					residencyId: residency?.id ?? null,
					confirmedOn: confirmed ? now : null,
					confirmedBy: confirmed ? CALLER_NAME : null
				};
				// Write the dated night (settle.ts): the row on file, or a new one under a readable id.
				const { id } = await saveDated(tx, { existingId: existing?.id ?? null, venueId, data: { date: asDate(date), eventName, ...fields }, createOnly: { category } });
				await putPrices({ occurrenceId: id });
				await addPerks(tx, { occurrenceId: id }, f);
				await noteClashes(tx, [date]);
				return { week: mondayOf(date), highlight: id };
			});
		} catch (e) {
			const message = failureMessage(e);
			if (message) return fail(400, { error: message });
			console.error(e);
			return fail(500, { error: 'The save failed. Nothing was written.' });
		}

		const fresh = text(f, 'repeat') === 'cancelled' ? [] : await unclassified(lineupFrom(f) ?? []);
		const off = offTurns.length ? `&offturns=${encodeURIComponent(offTurns.join('|'))}` : '';
		redirect(
			303,
			`/build?week=${landing.week}${landing.highlight ? `&highlight=${encodeURIComponent(landing.highlight)}` : ''}${newActsParam(fresh)}${off}`
		);
	}
};
