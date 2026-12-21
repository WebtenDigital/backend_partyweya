import { error, fail, redirect } from '@sveltejs/kit';
import { CALLER_NAME } from '$app/env/private';
import {
	prisma,
	Category,
	ContactRole,
	ConversationTest,
	Register,
	Source
} from '#lib/server/prisma.js';
import { asDate, isWeek, isoDate, kampalaDate } from '#lib/server/register.js';
import { Q6 } from '#lib/build/calls.js';
import { addPerks, offersAnswered, parsePerks, savePerks } from '#lib/server/perks.js';
import { PRICE_ORDER, parsePrices, priceRow, savePrices } from '#lib/server/price.js';
import { lineupFrom, lineupSuggestions, newActsParam, unclassified } from '#lib/server/acts.js';
import { Invalid, failureMessage, oneOf, phoneList, text, time } from '#lib/server/forms.js';
import { answeredOn, dialNumber, samePhone, withPhones } from '#lib/phones.js';
import { addDays, kampalaToday, nextMonday } from '#lib/build/week.js';
import { reminders } from '#lib/server/reminders.js';
import { describeVenueTier, type Night } from '#lib/server/tier.js';
import { organiserFrom, organiserOptions } from '#lib/server/organisers.js';
import { billedLineup } from '#lib/server/provenance.js';
import { RULE_ACTS, confirmStanding, dateRow, fillTurn, provenance as provenanceOf, reanchor, saveDated, swapTurn } from '#lib/server/settle.js';
import { ruleActs, turnOn } from '#lib/build/actsOn.js';
import { whoToCall, type NightContact, type Who } from '#lib/build/who.js';
import { noteClashes } from '#lib/server/clashes.js';
import { engagementsFor } from '#lib/server/paid.js';
import type { Actions, PageServerLoad } from './$types';

const editablePerk = (p: { id: string; kind: string; label: string; condition: string | null; activeUntil: Date | null; confirmedOn: Date | null }) => ({
	id: p.id,
	kind: p.kind,
	label: p.label,
	condition: p.condition,
	activeUntil: kampalaDate(p.activeUntil),
	confirmedOn: kampalaDate(p.confirmedOn)
});

export const load: PageServerLoad = async ({ params, url }) => {
	const today = kampalaToday();
	const venue = await prisma.venue.findUnique({
		where: { id: params.venueId },
		include: {
			zone: true,
			residencies: {
				where: { active: true },
				orderBy: { dayOfWeek: 'asc' },
				include: {
					organiser: { select: { id: true, name: true, contactName: true, role: true, phone: true, whatsapp: true } },
					perks: { orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }] },
					prices: { orderBy: PRICE_ORDER }
				}
			},
			occurrences: {
				where: { date: { gte: asDate(today) }, status: { not: 'CANCELLED' } },
				orderBy: { date: 'asc' },
				include: {
					organiser: { select: { id: true, name: true, contactName: true, role: true, phone: true, whatsapp: true } },
					perks: { orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }] },
					prices: { orderBy: PRICE_ORDER }
				}
			}
		}
	});
	if (!venue) error(404, 'No such venue');

	// ?ref= is any record's id — a standing night or a dated one here. The older
	// ?residency= / ?occurrence= the queue writes still work.
	const ref = url.searchParams.get('ref');
	const residencyId = url.searchParams.get('residency') ?? (ref && venue.residencies.some((r) => r.id === ref) ? ref : null);
	const occurrenceId = url.searchParams.get('occurrence') ?? (ref && venue.occurrences.some((o) => o.id === ref) ? ref : null);
	// Who this call dials: the venue, the night's organiser, or the number its flyer
	// printed. Unsaid, it's whoever the rule picks for the night it opened on.
	const opened = occurrenceId ? venue.occurrences.find((o) => o.id === occurrenceId) : null;
	const openedWho = opened
		? whoToCall(opened, venue.residencies.find((r) => r.id === opened.residencyId))
		: whoToCall(null, venue.residencies.find((r) => r.id === residencyId));
	const asked = url.searchParams.get('dial');
	const dial = asked === 'venue' || asked === 'organiser' || asked === 'booking' ? asked : ({ VENUE: 'venue', ORGANISER: 'organiser', UNKNOWN: 'booking' } as const)[openedWho.kind];
	const week = url.searchParams.get('week');

	return {
		suggestions: await lineupSuggestions(),
		organisers: await organiserOptions(),
		dial,
		caller: CALLER_NAME,
		week: isWeek(week) ? week : nextMonday(today),
		today,
		venue: {
			id: venue.id,
			name: venue.name,
			location: venue.location,
			zone: venue.zone?.name ?? null,
			division: venue.zone?.division ?? null,
			contactName: venue.contactName,
			contactRole: venue.contactRole,
			phone: dialNumber(venue), //  what this call dials: the answered number, else the first
			phones: venue.phones,
			verifiedPhone: venue.verifiedPhone,
			whatsapp: venue.whatsapp,
			bestTimeToReach: venue.bestTimeToReach,
			conversationTest: venue.conversationTest,
			provisionalRegister: venue.provisionalRegister,
			register: venue.register, //  judged in the room — only a write-up sets it
			registerJudgedAt: kampalaDate(venue.registerJudgedAt),
			lastContacted: kampalaDate(venue.lastContacted),
			lastAttended: kampalaDate(venue.lastAttended),
			// Venue-level, derived: does any night here clear? (The verdict is per night.)
			clearsF2: [...venue.residencies, ...venue.occurrences].some((x) => x.clearsF2 === true)
				? true
				: [...venue.residencies, ...venue.occurrences].some((x) => x.clearsF2 === false)
					? false
					: null,
			// Paying today (a dated engagement, paid.ts) — not the old yes/no flag.
			paidNow: (await engagementsFor({ venueId: venue.id })).filter((e) => e.state === 'active').map((e) => ({ product: e.product, endDate: e.endDate }))
		},
		residencies: venue.residencies.map((r) => ({
			id: r.id,
			eventName: r.eventName,
			category: r.category,
			categoryAskedAt: kampalaDate(r.categoryAskedAt),
			dayOfWeek: r.dayOfWeek,
			startTime: r.startTime,
			endTime: r.endTime,
			prices: r.prices.map(priceRow),
			offersAskedAt: kampalaDate(r.offersAskedAt),
			register: r.register,
			attendedAt: r.attendedAt ? isoDate(r.attendedAt) : null,
			source: r.source,
			lastConfirmed: kampalaDate(r.lastConfirmed),
			runningSince: kampalaDate(r.runningSince),
			lineup: r.lineup,
			rotatingAct: r.rotatingAct,
			// Acts that take turns: the order, and whose turn the build week's date is.
			rotation: r.rotation,
			turn: turnOn(ruleActs(r), addDays(isWeek(week) ? week : nextMonday(today), r.dayOfWeek - 1)),
			organiser: r.organiser,
			organiserId: r.organiserId,
			bookingPhone: r.bookingPhone,
			bookingPhoneNote: r.bookingPhoneNote,
			perks: r.perks.map(editablePerk)
		})),
		occurrences: venue.occurrences.map((o) => ({
			id: o.id,
			date: isoDate(o.date),
			eventName: o.eventName,
			category: o.category,
			startTime: o.startTime,
			endTime: o.endTime,
			prices: o.prices.map(priceRow),
			offersAskedAt: kampalaDate(o.offersAskedAt),
			callNote: o.callNote, //   why it's on the call list — the sweep's NEEDS A CALL
			priceNote: o.priceNote, // the price as advertised, when the sheet's couldn't be read
			lineup: o.lineup,
			register: o.register,
			status: o.status,
			organiser: o.organiser,
			organiserId: o.organiserId,
			residencyId: o.residencyId,
			bookingPhone: o.bookingPhone,
			bookingPhoneNote: o.bookingPhoneNote,
			perks: o.perks.map(editablePerk)
		})),
		// Where the queue sent this call.
		mode: occurrenceId ? 'dated' : residencyId ? 'standing' : 'none',
		residencyId: residencyId ?? venue.residencies.find((r) => !r.startTime)?.id ?? venue.residencies[0]?.id ?? null,
		occurrenceId: occurrenceId ?? 'new',
		// What the system concluded from the nights, and why — shown, never set here (tier.ts).
		tier: describeVenueTier(
			[
				...venue.residencies.map(
					(r): Night => ({
						kind: 'standing',
						lastConfirmed: kampalaDate(r.lastConfirmed),
						runningSince: kampalaDate(r.runningSince),
						firstConfirmedAt: kampalaDate(r.firstConfirmedAt),
						rotating: r.rotatingAct
					})
				),
				...venue.occurrences.filter((o) => !o.residencyId).map((o): Night => ({ kind: 'one-off', date: isoDate(o.date), confirmed: o.status === 'CONFIRMED' }))
			],
			today
		),
		// Open reminders for this venue and its nights — in the sidebar while you're on the phone.
		reminders: await reminders({ venue: venue.id }, today)
	};
};

export const actions: Actions = {
	save: async ({ params, request }) => {
		const f = await request.formData();
		const now = new Date();
		const today = kampalaToday(now);
		const week = text(f, 'week');

		try {
			const outcome = text(f, 'outcome');
			if (!outcome || !['reached', 'no-answer', 'call-back'].includes(outcome))
				throw new Invalid('Say how the call went: reached them, no answer, or call back.');
			const reached = outcome === 'reached';
			const mode = text(f, 'mode') ?? 'none';

			// The claim is derived from the source and the lineup (claimFor); a posted claimType is ignored.
			const source = oneOf(Source, text(f, 'source'), 'source') ?? 'OWNER';
			if (source === 'ATTENDED') throw new Invalid('A call is not attendance.');

			const test = oneOf(ConversationTest, text(f, 'q6'), 'answer to question 6');
			const register = test ? Q6.find((q) => q.test === test)!.register : null;
			// A venue's cadence is derived from its nights (tier.ts) — nothing here sets one.
			// An organiser's has its own column: a month for a standing night, a week for a
			// dated one; no answer or call back, try again tomorrow.
			const organiserNext = new Date(now.getTime() + (reached ? (mode === 'dated' ? 7 : 28) : 1) * 86_400_000);

			const venue = await prisma.venue.findUnique({
				where: { id: params.venueId },
				select: { id: true, notes: true, phones: true, verifiedPhone: true }
			});
			if (!venue) throw new Invalid('No such venue');

			// The night this call is about, and who the rule says owns it.
			const contact = { organiserId: true, bookingPhone: true, bookingPhoneNote: true } as const;
			const nightId = mode === 'standing' ? text(f, 'residencyId') : mode === 'dated' ? text(f, 'occurrenceId') : null;
			let who: Who = { kind: 'VENUE' };
			let levels: { occurrence?: string; residency?: string } = {};
			if (mode === 'standing' && nightId) {
				const r = await prisma.residency.findFirst({ where: { id: nightId, venueId: venue.id }, select: contact });
				who = whoToCall(null, r);
				levels = { residency: nightId };
			} else if (mode === 'dated' && nightId && nightId !== 'new') {
				const o = await prisma.occurrence.findFirst({
					where: { id: nightId, venueId: venue.id },
					select: { ...contact, residencyId: true, residency: { select: contact } }
				});
				who = whoToCall(o as NightContact | null, o?.residency);
				levels = { occurrence: nightId, residency: o?.residencyId ?? undefined };
			}

			// Who was dialled decides whose cadence moves. Nothing here is automatic:
			// an unknown number is only attributed by the caller saying whose it was.
			const dial = text(f, 'dial') ?? 'venue';
			if (dial === 'organiser' && who.kind !== 'ORGANISER') throw new Invalid('This night has no organiser to have called — log it as a call to the venue.');
			if (dial === 'booking' && who.kind !== 'UNKNOWN') throw new Invalid('This night has no flyer number to have called.');
			const ident = dial === 'booking' && reached ? text(f, 'ident') : null;
			if (dial === 'booking' && reached && !['promoter', 'venue', 'neither'].includes(ident ?? ''))
				throw new Invalid('Say whose number it turned out to be: a promoter, the venue, or neither.');
			const callee: 'venue' | 'organiser' | null =
				dial === 'venue' ? 'venue' : dial === 'organiser' ? 'organiser' : ident === 'promoter' ? 'organiser' : ident === 'venue' ? 'venue' : null;

			const comingUp = text(f, 'comingUp');
			// The venue's numbers: edited on the call if the field was, then — reached on the
			// number actually dialled — that one is verified and goes to the front.
			let numbers: { phones: string[]; verifiedPhone: string | null; phoneVerifiedAt?: Date | null } = f.has('phone')
				? withPhones(venue, phoneList(f, 'phone'))
				: { phones: venue.phones, verifiedPhone: venue.verifiedPhone };
			const dialled = text(f, 'dialled');
			if (reached && dial === 'venue' && dialled && numbers.phones.some((p) => samePhone(p, dialled)))
				numbers = { ...answeredOn(numbers.phones, dialled), phoneVerifiedAt: now };

			await prisma.$transaction(async (tx) => {
				// Identification first: it decides who the rest of the call was with.
				let organiserId = who.kind === 'ORGANISER' ? who.organiserId : null;
				if (who.kind === 'UNKNOWN' && (ident === 'promoter' || ident === 'venue')) {
					const level = who.from === 'occurrence' ? levels.occurrence : levels.residency;
					if (!level) throw new Invalid('Couldn’t find the night that number is on.');
					if (ident === 'promoter') {
						organiserId = (await organiserFrom(tx, f, 'ident', who.phone)) ?? null;
						if (!organiserId) throw new Invalid('Name the promoter — pick them or add them.');
						// The number moves to them: it lives in exactly one place.
						await tx.organiser.update({ where: { id: organiserId }, data: { phone: who.phone } });
					} else {
						// Their number now, tried first; nobody has answered it as the venue's yet.
						const phones = [who.phone, ...venue.phones.filter((p) => !samePhone(p, who.phone))];
						await tx.venue.update({ where: { id: venue.id }, data: withPhones(venue, phones) });
					}
					const moved = { ...(ident === 'promoter' && { organiserId }), bookingPhone: null, bookingPhoneNote: null };
					if (who.from === 'occurrence') await tx.occurrence.update({ where: { id: level }, data: moved });
					else await tx.residency.update({ where: { id: level }, data: moved });
				}

				// Contact details save whatever happened — finding a number is progress.
				await tx.venue.update({
					where: { id: venue.id },
					data: {
						// Only fields the form sent, so a partial post never blanks the rest.
						...(f.has('contactName') && { contactName: text(f, 'contactName') }),
						...(f.has('contactRole') && { contactRole: oneOf(ContactRole, text(f, 'contactRole'), 'role') }),
						...numbers,
						...(f.has('phone') && { whatsapp: f.get('whatsapp') === 'on' }),
						...(f.has('bestTime') && { bestTimeToReach: text(f, 'bestTime') }),
						// No answer counts toward unreachable; anyone picking up (even "call back") resets it.
						...(callee === 'venue' && { contactAttempts: outcome === 'no-answer' ? { increment: 1 } : 0 }),
						...(reached && callee === 'venue' && { lastContacted: now }),
						// Question 6 is about the room, so only the venue's answer counts.
						// It updates the GUESS and when it was made; a judged register (Venue.register) is untouched.
						...(reached && callee === 'venue' && test && { conversationTest: test, provisionalRegister: register, conversationTestAt: now }),
						...(reached && comingUp && {
							notes: [venue.notes, `${today} coming up: ${comingUp}`].filter(Boolean).join('\n')
						})
					}
				});
				if (callee === 'organiser' && organiserId) {
					await tx.organiser.update({
						where: { id: organiserId },
						data: {
							nextContactDue: organiserNext,
							...(reached && { lastContacted: now, phoneVerifiedAt: now })
						}
					});
				}
				if (!reached) return;

				// Question 6 classes the room, so every standing night here takes its answer —
				// except one we have stood in: the room's judgement outranks a phone answer.
				if (register && callee === 'venue') {
					await tx.residency.updateMany({
						where: { venueId: venue.id, active: true, attendedAt: null },
						data: { register }
					});
				}
				// An offer heard on this call is confirmed by it — its own date, not the night's.
				const heard = { at: now, by: CALLER_NAME };
				const offers = parsePerks(f);
				const answered = offersAnswered(offers, f.get('perk_none')) && { offersAskedAt: now };

				// Question 8 — who to call about this night from now on. Reroutes every future call.
				const q8 = await organiserFrom(tx, f, 'q8');
				const routed = q8 !== undefined ? { organiserId: q8 } : {};

				// What the row will bill decides TRANSFERRED: doubt an act, leave them off the lineup.
				// A call never overwrites attendance (sourceAfter): it moves lastConfirmed, not the vouch.
				const provenance = (billed: string[], stored: Source | null) => provenanceOf(tx, billed, stored, source);

				if (mode === 'standing') {
					const id = text(f, 'residencyId');
					if (!id) throw new Invalid('Pick the standing night you fixed.');
					const rule = await tx.residency.findFirst({
						where: { id, venueId: venue.id },
						select: { source: true, eventName: true, category: true, ...RULE_ACTS }
					});
					if (!rule) throw new Invalid('That standing night isn’t at this venue.');
					const sLineup = lineupFrom(f, 's_lineup');
					// "Different act every week" — an answer, recorded; it never clears the resident act.
					// Acts that take turns already say who's on each week: never both (Residency_rotation_check).
					const rotatingAct = rule.rotation.length ? false : f.has('s_rotating') ? f.get('s_rotating') === '1' : rule.rotatingAct;
					const resident = sLineup?.length ? sLineup : rule.lineup;
					// This week's act on a rotating night, or a guest beside the resident: that date's, never the rule's.
					// Acts that take turns name theirs through the turn instead.
					const guest = rule.rotation.length ? [] : (lineupFrom(f, 's_guest') ?? []);
					const thisWeek = addDays(isWeek(week) ? week : nextMonday(today), rule.dayOfWeek - 1);
					// Question 5, asked only while the category is still an inference.
					const category = oneOf(Category, text(f, 's_category'), 'category');
					// The standing confirmation (settle.ts): lastConfirmed now and its provenance, with the call's changes.
					await confirmStanding(tx, { id, venueId: venue.id }, {
						reported: source,
						stored: rule.source,
						rule: { ...ruleActs(rule), lineup: resident, rotatingAct },
						now,
						data: {
							// Only what the call supplied; a blank field leaves the rule's value alone.
							...(text(f, 's_start') && { startTime: time(f, 's_start', 'Start') }),
							...(text(f, 's_end') && { endTime: time(f, 's_end', 'Wrap') }),
							...(category && { category, categoryAskedAt: now }),
							...answered,
							...(sLineup?.length && { lineup: sLineup }),
							rotatingAct,
							// Question 4: how long has it been running? Skippable; the month, as discovery takes it.
							...(/^\d{4}-\d{2}$/.test(text(f, 's_since') ?? '') && { runningSince: new Date(`${text(f, 's_since')}-01T00:00:00+03:00`) }),
							...routed
						}
					});
					// Acts that take turns: whose turn this week is, as the venue says. The order's
					// answer needs nothing; another act is a swap this week only, or the order moved.
					const said = text(f, 's_turn');
					const due = turnOn(ruleActs(rule), thisWeek);
					if (rule.rotation.length && said && due && said.trim().toLowerCase() !== due.trim().toLowerCase()) {
						const move = text(f, 's_turnMove');
						const who = { reported: source, now, by: CALLER_NAME };
						if (move === 'swap') await swapTurn(tx, { residencyId: id, date: thisWeek }, said, who);
						else if (move === 'reanchor') await reanchor(tx, { residencyId: id, date: thisWeek }, said);
						else throw new Invalid(`By the order it’s ${due} this week, not ${said} — swap this week only, or has the order moved?`);
					}
					if (guest.length) {
						// The guest headlines that date; a house band beside them is billed after.
						const after = await tx.residency.findUniqueOrThrow({ where: { id }, select: { source: true, claimType: true } });
						const occurrenceId = await dateRow(tx, { residencyId: id, venueId: venue.id, date: thisWeek, eventName: rule.eventName, category: category ?? rule.category, ...after }, now);
						const lineup = [...guest, ...resident.filter((n) => !guest.includes(n))];
						const o = await tx.occurrence.findUniqueOrThrow({ where: { id: occurrenceId }, select: { source: true } });
						await tx.occurrence.update({ where: { id: occurrenceId }, data: { lineup, ...(await provenance(lineup, o.source)) } });
					}
					// Question 3: what entry costs — every price they volunteer, as rows.
					await savePrices(tx, { residencyId: id }, parsePrices(f));
					// "Every week, or just this one?" Weekly offers are the rule's; a one-off goes on
					// this week's date of it — never the other way round.
					if (offers) {
						await savePerks(tx, { residencyId: id }, offers.filter((p) => p.scope !== 'once'), heard);
						const once = offers.filter((p) => p.scope === 'once');
						if (once.length) {
							const after = await tx.residency.findUniqueOrThrow({ where: { id }, select: { source: true, claimType: true } });
							const occurrenceId = await dateRow(tx, { residencyId: id, venueId: venue.id, date: thisWeek, eventName: rule.eventName, category: category ?? rule.category, ...after }, now);
							await addPerks(tx, { occurrenceId }, once, heard);
						}
					}
				}

				if (mode === 'dated') {
					const lineup = lineupFrom(f, 'd_lineup') ?? [];
					const existing = text(f, 'occurrenceId');
					const stored =
						existing && existing !== 'new'
							? await tx.occurrence.findFirst({ where: { id: existing, venueId: venue.id }, select: { source: true, residency: { select: RULE_ACTS } } })
							: null;
					const date = text(f, 'd_date');
					const eventName = text(f, 'd_name');
					if (!date || !/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Invalid('A dated night needs its date.');
					if (!eventName) throw new Invalid('A dated night needs its name.');
					const fields = {
						date: asDate(date),
						eventName,
						category: oneOf(Category, text(f, 'd_category'), 'category') ?? 'OTHER',
						startTime: time(f, 'd_start', 'Start'),
						endTime: time(f, 'd_end', 'Wrap'),
						lineup,
						register: oneOf(Register, text(f, 'd_register'), 'register'),
						status: 'CONFIRMED' as const,
						confirmedOn: now,
						confirmedBy: CALLER_NAME,
						callNote: null, // the call answered whatever put it on the list
						...answered,
						...routed,
						...(await provenance(billedLineup(lineup, stored?.residency && ruleActs(stored.residency), date), stored?.source ?? null)) // a rotating night's empty date bills nobody
					};
					// Write the dated night (settle.ts): the row it is, or a new one under a readable id.
					const o = await saveDated(tx, { existingId: existing && existing !== 'new' ? existing : null, venueId: venue.id, data: fields });
					await fillTurn(tx, o.id); // confirmed: a rotation night's date carries its turn
					if (existing && existing !== 'new') {
						await savePrices(tx, { occurrenceId: existing }, parsePrices(f));
						// On a standing night's date, an offer can be every week's — then it's the rule's.
						const weekly = o.residencyId ? (offers ?? []).filter((p) => p.scope === 'weekly') : [];
						await savePerks(tx, { occurrenceId: existing }, offers && offers.filter((p) => !weekly.includes(p)), heard);
						if (weekly.length) await addPerks(tx, { residencyId: o.residencyId! }, weekly, heard);
					} else {
						await savePrices(tx, { occurrenceId: o.id }, parsePrices(f));
						await savePerks(tx, { occurrenceId: o.id }, offers, heard);
					}
				}
				// One act at two venues the same date: noted on each night (server/clashes.ts), for Wednesday.
				const callWeek = isWeek(week) ? week! : nextMonday(today);
				await noteClashes(tx, [0, 1, 2, 3, 4, 5, 6].map((i) => addDays(callWeek, i)));
			});
		} catch (e) {
			const message = failureMessage(e);
			if (message) return fail(400, { error: message });
			console.error(e);
			return fail(500, { error: 'The save failed. Nothing was written.' });
		}

		const billed = text(f, 'outcome') === 'reached' ? [...(lineupFrom(f, 's_lineup') ?? []), ...(lineupFrom(f, 's_guest') ?? []), ...(lineupFrom(f, 'd_lineup') ?? [])] : [];
		redirect(303, `/calls?week=${isWeek(week) ? week : nextMonday(today)}${newActsParam(await unclassified(billed))}`);
	}
};
