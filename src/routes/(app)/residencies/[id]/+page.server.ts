import { error, fail } from '@sveltejs/kit';
import { prisma, Category, Register } from '#lib/server/prisma.js';
import { Invalid, failureMessage, oneOf, phone, text, time } from '#lib/server/forms.js';
import { organiserFrom, organiserOptions } from '#lib/server/organisers.js';
import { callPanel, whoToCall } from '#lib/build/who.js';
import { savePerks } from '#lib/server/perks.js';
import { PRICE_ORDER, parsePrices, priceRow, savePrices } from '#lib/server/price.js';
import { billingKey, billings, lineupFrom, lineupSuggestions, unclassified } from '#lib/server/acts.js';
import { asDate, isoDate, kampalaDate } from '#lib/server/register.js';
import { kampalaToday, nextMonday } from '#lib/build/week.js';
import { reminders } from '#lib/server/reminders.js';
import { actChoice, nextTurns, offEveryWeek, ruleActs, type ActMode } from '#lib/build/actsOn.js';
import { RULE_ACTS } from '#lib/server/settle.js';
import { clashesOn, noteClashes } from '#lib/server/clashes.js';
import { dialNumber } from '#lib/phones.js';
import { offStandingForm, offsOfStanding, undoForm } from '#lib/server/offs.js';
import { posterPanel } from '#lib/server/posters.js';
import { nightPosterForm } from '#lib/server/poster-form.js';
import type { Actions, PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ params, url }) => {
	const [r, standing, chill, noted, suggestions, organisers] = await Promise.all([
		prisma.residency.findUnique({
			where: { id: params.id },
			include: {
				venue: { select: { id: true, name: true, phones: true, verifiedPhone: true, whatsapp: true, zone: { select: { name: true, division: true } } } },
				organiser: { select: { id: true, name: true, contactName: true, role: true, phone: true, whatsapp: true } },
				perks: { orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }] },
				prices: { orderBy: PRICE_ORDER }
			}
		}),
		prisma.residency.count({ where: { active: true } }),
		prisma.residency.count({ where: { active: true, register: 'CHILL' } }),
		// Standing nights whose act may still be sitting in an internal note.
		prisma.residency.count({ where: { active: true, id: { not: params.id }, lineup: { isEmpty: true }, notes: { not: null } } }),
		lineupSuggestions(),
		organiserOptions()
	]);
	if (!r) error(404, 'No such standing night');
	// Its next six dates, and any where one of its acts is also on at another venue.
	const next = nextTurns(ruleActs(r), kampalaToday(), 6).map((t) => t.date);
	const { clashes } = await clashesOn(next);
	const clashing = clashes.filter((c) => c.key.startsWith(`${r.id}|`)).map(({ date, act, venueName }) => ({ date, act, venueName }));
	const billing = r.lineup.length ? ((await billings([r.lineup])).get(billingKey(r.lineup)) ?? null) : null;
	const venue = { id: r.venue.id, name: r.venue.name, phone: dialNumber(r.venue), whatsapp: r.venue.whatsapp };
	return {
		suggestions,
		billing,
		organisers,
		call: callPanel(whoToCall(null, r), venue, r.organiser, r.id),
		today: kampalaToday(),
		poster: { ...(await posterPanel({ residencyId: r.id }, next[0] ?? kampalaToday())), dates: next },
		week: nextMonday(kampalaToday()),
		justLogged: url.searchParams.get('attended'),
		reminders: await reminders({ residency: r.id }),
		dateOffs: await offsOfStanding(r.id, kampalaToday()), // internal: why and who, never public
		clashes: clashing,
		residency: {
			id: r.id,
			venue: { id: r.venue.id, name: r.venue.name, phone: dialNumber(r.venue), whatsapp: r.venue.whatsapp },
			zone: r.venue.zone?.name ?? null,
			division: r.venue.zone?.division ?? null,
			organiser: r.organiser,
			organiserId: r.organiserId,
			bookingPhone: r.bookingPhone,
			bookingPhoneNote: r.bookingPhoneNote,
			eventName: r.eventName,
			category: r.category,
			dayOfWeek: r.dayOfWeek,
			startTime: r.startTime,
			endTime: r.endTime,
			prices: r.prices.map(priceRow),
			register: r.register,
			lineup: r.lineup,
			rotatingAct: r.rotatingAct,
			rotation: r.rotation,
			rotationAnchor: r.rotationAnchor ? isoDate(r.rotationAnchor) : null,
			recurrence: r.recurrence,
			anchorDate: r.anchorDate ? isoDate(r.anchorDate) : null,
			monthlyOrdinal: r.monthlyOrdinal,
			runningSince: kampalaDate(r.runningSince)?.slice(0, 7) ?? null,
			active: r.active,
			stoppedReason: r.stoppedReason,
			stoppedAt: kampalaDate(r.stoppedAt),
			notes: r.notes,
			lastConfirmed: kampalaDate(r.lastConfirmed),
			attendedAt: r.attendedAt ? isoDate(r.attendedAt) : null,
			attendedBy: r.attendedBy,
			updatedAt: r.updatedAt.toISOString()
		},
		perks: r.perks.map((p) => ({
			id: p.id,
			kind: p.kind,
			label: p.label,
			condition: p.condition,
			activeUntil: kampalaDate(p.activeUntil)
		})),
		supply: { standing, chill, noted }
	};
};

const run = async (fn: () => Promise<unknown>) => {
	try {
		await fn();
		return { done: true };
	} catch (e) {
		const message = failureMessage(e);
		if (message) return fail(400, { error: message });
		console.error(e);
		return fail(500, { error: 'The save failed. Nothing was written.' });
	}
};

export const actions: Actions = {
	// The night's poster: an upload or a direct image link → savePoster (the posters bucket, then Drive). Evidence, never a confirm.
	poster: async ({ params, request }) => {
		try {
			const r = await nightPosterForm({ residencyId: params.id }, await request.formData());
			return { poster: r.message };
		} catch (e) {
			const message = failureMessage(e);
			if (message) return fail(400, { posterError: message });
			console.error(e);
			return fail(500, { posterError: 'The poster didn’t save. Nothing was written.' });
		}
	},
	// Off one of its dates (settle.ts' cancelDate: the date's row, never the standing night), and its Undo.
	off: async ({ params, request }) => run(async () => offStandingForm(params.id, await request.formData())),
	undo: async ({ params, request }) => run(async () => undoForm(await request.formData(), { residencyId: params.id })),
	// Saving the night is not a call: it changes no confirmation, claim or call
	// cadence — only a logged call says the venue confirmed it.
	save: async ({ params, request }) => {
		const f = await request.formData();
		const intent = text(f, 'intent'); // 'deactivate' | 'reactivate' | null
		let lineup = lineupFrom(f);
		let offTurns: string[] = []; // taken off 'every week' because they're in the turn order
		try {
			// Stopping a night says why, so whoever looks it up later isn't left guessing.
			const stoppedReason = text(f, 'stoppedReason');
			if (intent === 'deactivate' && !stoppedReason) throw new Invalid('Say why it stopped — “ended”, “on break until December”, “never existed”.');
			const eventName = text(f, 'eventName');
			if (!eventName) throw new Invalid('The night needs its name.');
			const category = oneOf(Category, text(f, 'category'), 'category');
			if (!category) throw new Invalid('Pick a category.');
			const register = oneOf(Register, text(f, 'register'), 'register');
			if (!register) throw new Invalid('A standing night needs a register — your best guess until question 6.');
			const day = Number(text(f, 'dayOfWeek'));
			if (!(Number.isInteger(day) && day >= 1 && day <= 7)) throw new Invalid('Which night of the week?');
			const running = text(f, 'runningSince');
			if (running && !/^\d{4}-\d{2}$/.test(running)) throw new Invalid('Running since: a month, like 2025-03.');
			const seen = text(f, 'updatedAt');
			if (!seen) throw new Invalid('Reload the page and try again.');
			// The act: one resident act, a different one every week, or acts that take turns (checked on the day as saved).
			const mode = text(f, 'actMode') as ActMode | null;
			let acts: { rotatingAct: boolean; rotation: string[]; rotationAnchor: Date | null } | undefined;
			if (mode === 'resident' || mode === 'rotating' || mode === 'turns') {
				const rule = await prisma.residency.findUniqueOrThrow({ where: { id: params.id }, select: { recurrence: true, anchorDate: true, monthlyOrdinal: true, lineup: true } });
				const c = actChoice(
					{ lineup: lineup ?? [], dayOfWeek: day, recurrence: rule.recurrence, anchorDate: rule.anchorDate ? isoDate(rule.anchorDate) : null, monthlyOrdinal: rule.monthlyOrdinal },
					mode,
					{ rotation: lineupFrom(f, 'rotation') ?? [], on: text(f, 'rotationOn'), act: text(f, 'rotationAct') }
				);
				if ('error' in c) throw new Invalid(c.error);
				acts = { ...c, rotationAnchor: c.rotationAnchor ? asDate(c.rotationAnchor) : null };
				// An act in the turn order can't also bill every week — it would play the other act's turns too.
				if (c.rotation.length) {
					const split = offEveryWeek(lineup ?? rule.lineup, c.rotation);
					if (split.removed.length) ({ lineup, removed: offTurns } = split);
				}
			}

			const bookingPhone = phone(f, 'bookingPhone');
			await prisma.$transaction(async (tx) => {
				// Routing, not a call: who runs the night, and the number its flyer prints.
				const organiserId = await organiserFrom(tx, f, 'org');
				const { count } = await tx.residency.updateMany({
					where: { id: params.id, updatedAt: new Date(seen) },
					data: {
						eventName,
						category,
						dayOfWeek: day,
						startTime: time(f, 'startTime', 'Start'),
						endTime: time(f, 'endTime', 'Wrap'),
						register,
						...(lineup !== undefined && { lineup }),
						...acts,
						runningSince: running ? asDate(`${running}-01`) : null,
						notes: text(f, 'notes'),
						...(organiserId !== undefined && { organiserId }),
						bookingPhone,
						bookingPhoneNote: bookingPhone ? text(f, 'bookingPhoneNote') : null,
						...(intent === 'deactivate' && { active: false, stoppedReason, stoppedAt: new Date() }),
						...(intent === 'reactivate' && { active: true, stoppedReason: null, stoppedAt: null })
					}
				});
				if (count === 0) throw new Invalid('This standing night changed since you loaded the page — reload to see the latest.');
				await savePrices(tx, { residencyId: params.id }, parsePrices(f));
				await savePerks(tx, { residencyId: params.id }, f);
				// One act at two venues the same date, over the next six of its dates: noted on each night, for Wednesday.
				const saved = await tx.residency.findUniqueOrThrow({ where: { id: params.id }, select: { source: true, active: true, ...RULE_ACTS } });
				if (saved.active) await noteClashes(tx, nextTurns(ruleActs(saved), kampalaToday(), 6).map((t) => t.date));
			});
		} catch (e) {
			const message = failureMessage(e);
			if (message) return fail(400, { error: message });
			console.error(e);
			return fail(500, { error: 'The save failed. Nothing was written.' });
		}
		return { saved: intent ?? 'save', offTurns, newNames: await unclassified(lineup ?? []) };
	}
};
