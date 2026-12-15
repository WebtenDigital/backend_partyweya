// Who's on a night on a given date: the one place it's worked out. The week
// (Build, the round-up, the call queue, the week review), the claims (settle,
// /calls, /add), the night-out write-up and the week review's off nights all
// ask here, so billing and claims can't drift apart.
//
// Two answers, because two questions are asked:
//  - lineupOn: who's billed — what the week shows and publishes.
//  - claimLineupOn: who a claim rests on — the same, except a rotating night's
//    week with nobody named bills nobody ("a new act every week" is a promise
//    about an unnamed person, and transfers nothing).
//
// Acts that take turns (Residency.rotation): an ordered list and one anchor
// date when the first plays. The turn on a date counts the night's own
// recurrence from the anchor — weeks, fortnights, months — either way, so a
// date before the anchor works too. A cancelled week still uses its turn
// (venues keep the order). The SQL trigger asks rotation_act(), the same rule.
//
// Pure, dates as YYYY-MM-DD.

import { addDays, daysBetween, shortDate } from './week.js';
import { DAYS, isoDay, nextOn } from './add.js';
import { ORDINALS, placeOn } from './recurrence.js';

/** A standing night's act, as the rule holds it — and, for a rotation, the rule's dates. */
export interface RuleActs {
	lineup: string[];
	rotatingAct?: boolean; //         a different act every week: that date's act lives on the date's own row
	rotation?: string[]; //           acts that take turns, in order
	rotationAnchor?: string | null; // a date the night falls on when rotation[0] plays
	dayOfWeek?: number;
	recurrence?: string;
	anchorDate?: string | null; //    fortnightly: its weeks
	monthlyOrdinal?: string | null; // monthly: which of the month's weekdays
}

const norm = (s: string) => s.trim().toLowerCase();
const mod = (a: number, n: number) => ((a % n) + n) % n;
const monthIndex = (d: string) => Number(d.slice(0, 4)) * 12 + Number(d.slice(5, 7)) - 1;

/** Does the night run on this date (its weekday, and its fortnight or week of the month)? */
export function runsOn(rule: RuleActs, date: string): boolean {
	if (typeof rule.dayOfWeek !== 'number' || !rule.recurrence || isoDay(date) !== rule.dayOfWeek) return false;
	const p = placeOn({ recurrence: rule.recurrence, anchorDate: rule.anchorDate, monthlyOrdinal: rule.monthlyOrdinal }, date);
	return 'on' in p && p.on;
}

/** Turns of the night's own recurrence from one of its dates to another; negative going back. Null: no turns (seasonal). */
export function turnsBetween(rule: RuleActs, from: string, to: string): number | null {
	switch (rule.recurrence) {
		case 'WEEKLY':
			return Math.round(daysBetween(from, to) / 7);
		case 'FORTNIGHTLY':
			return Math.round(daysBetween(from, to) / 14);
		case 'MONTHLY':
			return monthIndex(to) - monthIndex(from);
		default:
			return null;
	}
}

/** Whose turn a date is — null with no rotation, on a date the night doesn't run, or for a seasonal night. */
export function turnOn(rule: RuleActs, date: string): string | null {
	const rot = rule.rotation ?? [];
	if (rot.length < 2 || !rule.rotationAnchor || !runsOn(rule, date)) return null;
	const t = turnsBetween(rule, rule.rotationAnchor, date);
	return t == null ? null : rot[mod(t, rot.length)];
}

/** The `ordinal` (FIRST … LAST) weekday `dow` of the month `index` (year * 12 + month0). */
function nthInMonth(index: number, dow: number, ordinal: string): string {
	const first = `${Math.floor(index / 12)}-${String((index % 12) + 1).padStart(2, '0')}-01`;
	const firstDow = addDays(first, (dow - isoDay(first) + 7) % 7);
	if (ordinal !== 'LAST') return addDays(firstDow, 7 * (ORDINALS as readonly string[]).indexOf(ordinal));
	const fifth = addDays(firstDow, 28);
	return monthIndex(fifth) === index ? fifth : addDays(firstDow, 21);
}

/** The night's date `k` turns from `date` (one of its dates); negative goes back. */
export function shiftTurns(rule: RuleActs, date: string, k: number): string {
	if (rule.recurrence === 'FORTNIGHTLY') return addDays(date, 14 * k);
	if (rule.recurrence === 'MONTHLY') return nthInMonth(monthIndex(date) + k, rule.dayOfWeek ?? isoDay(date), rule.monthlyOrdinal ?? 'LAST');
	return addDays(date, 7 * k);
}

/** The anchor that makes `date` `act`'s turn — "the order has moved": every later week follows. */
export function anchorFor(rule: RuleActs, date: string, act: string): string {
	const i = (rule.rotation ?? []).findIndex((n) => norm(n) === norm(act));
	return shiftTurns(rule, date, -Math.max(i, 0));
}

/** The night's next `n` dates from `from` (inclusive), and whose turn each is. */
export function nextTurns(rule: RuleActs, from: string, n: number): { date: string; act: string | null }[] {
	const out: { date: string; act: string | null }[] = [];
	if (typeof rule.dayOfWeek !== 'number') return out;
	for (let d = nextOn(from, rule.dayOfWeek), i = 0; out.length < n && i < 60; d = addDays(d, 7), i++) if (runsOn(rule, d)) out.push({ date: d, act: turnOn(rule, d) });
	return out;
}

const TWICE = 'An act is in the rotation twice — each takes one turn per round.';
const TOO_FEW = 'Acts take turns: name at least two. One act every week is the resident act.';

/** Why a rotation can't be saved, or null. The database checks the shape again (Residency_rotation_check). */
export function rotationError(rule: RuleActs): string | null {
	const rot = rule.rotation ?? [];
	if (!rot.length) return null;
	if (new Set(rot.map(norm)).size !== rot.length) return TWICE;
	if (rot.length < 2) return TOO_FEW;
	if (rule.rotatingAct) return 'Either the acts take turns, or it’s a different act every week — not both.';
	if (!rule.rotationAnchor) return 'Say whose turn one date is, so the order is known.';
	if (turnsBetween(rule, rule.rotationAnchor, rule.rotationAnchor) == null) return 'A seasonal night has no turns to count.';
	if (!runsOn(rule, rule.rotationAnchor))
		return `${DAYS[isoDay(rule.rotationAnchor)].slice(0, 3)} ${shortDate(rule.rotationAnchor)} isn’t one of this night’s dates — pick a date it runs.`;
	return null;
}

/** The act on a standing night: one resident act (or none), a different act every week, or acts that take turns. */
export type ActMode = 'resident' | 'rotating' | 'turns';

/**
 * What the act choice saves: "acts take turns" with its order and "On [date]
 * it's [act]" (the anchor worked out here), or neither. An error says why not.
 */
export function actChoice(
	rule: Omit<RuleActs, 'rotation' | 'rotationAnchor' | 'rotatingAct'>,
	mode: ActMode,
	given: { rotation: string[]; on: string | null; act: string | null }
): { rotatingAct: boolean; rotation: string[]; rotationAnchor: string | null } | { error: string } {
	if (mode !== 'turns') return { rotatingAct: mode === 'rotating', rotation: [], rotationAnchor: null };
	const rotation = given.rotation;
	if (new Set(rotation.map(norm)).size !== rotation.length) return { error: TWICE };
	if (rotation.length < 2) return { error: TOO_FEW };
	if (!given.on || !/^\d{4}-\d{2}-\d{2}$/.test(given.on)) return { error: 'Say whose turn one date is, so the order is known.' };
	const act = rotation.find((n) => norm(n) === norm(given.act ?? ''));
	if (!act) return { error: 'Whose turn is that date — one of the acts in the order.' };
	const base = { ...rule, rotation };
	if (!runsOn(base, given.on)) return { error: rotationError({ ...base, rotationAnchor: given.on })! };
	const rotationAnchor = anchorFor(base, given.on, act);
	const error = rotationError({ ...base, rotationAnchor });
	return error ? { error } : { rotatingAct: false, rotation, rotationAnchor };
}

/** Acts that take turns can't also bill every week — the standing lineup would put
 *  each of them on the other's turns too. Takes the turn order's acts out of the
 *  standing lineup (by name, as ruleLineupOn compares) and says which went. */
export function offEveryWeek(lineup: string[], rotation: string[]): { lineup: string[]; removed: string[] } {
	const turns = new Set(rotation.map(norm));
	return { lineup: lineup.filter((n) => !turns.has(norm(n))), removed: lineup.filter((n) => turns.has(norm(n))) };
}

/** The save confirmation for each act offEveryWeek took out. */
export const offEveryWeekLine = (name: string) => `${name} removed from ‘every week’ — it’s in the turn order`;

/** "Quintet Band and Vipi Band", "A, B and C". */
export const rotationWords = (rot: string[]) => (rot.length <= 2 ? rot.join(' and ') : `${rot.slice(0, -1).join(', ')} and ${rot.at(-1)}`);

/** The rule's own billing on a date: whose turn it is first, then the rest of the standing lineup (a resident DJ). */
export function ruleLineupOn(rule: RuleActs, date: string): string[] {
	const act = turnOn(rule, date);
	return act ? [act, ...rule.lineup.filter((n) => norm(n) !== norm(act))] : rule.lineup;
}

/** Who's billed on a date: the date's own lineup if it has one (a one-week swap always wins), else its standing night's. */
export function lineupOn(rule: RuleActs | null | undefined, own: string[], date: string): string[] {
	return own.length ? own : rule ? ruleLineupOn(rule, date) : [];
}

/** Who a date's claim rests on: as lineupOn, but a rotating night's unnamed week bills nobody. */
export function claimLineupOn(rule: RuleActs | null | undefined, own: string[], date: string): string[] {
	return own.length ? own : rule && !rule.rotatingAct ? ruleLineupOn(rule, date) : [];
}

/** Who a standing night's own claim rests on: nobody, for a rotating one. With a rotation, see turnLineups. */
export const ruleClaimLineup = (rule: RuleActs) => (rule.rotatingAct ? [] : rule.lineup);

/** Each turn's billing — for the night's own claim, which transfers only if every turn does (server/provenance.ts). */
export const turnLineups = (rule: RuleActs) => (rule.rotation ?? []).map((a) => [a, ...rule.lineup.filter((n) => norm(n) !== norm(a))]);

/** A Residency row as Prisma returns it (dates as Date) → RuleActs. */
export function ruleActs(r: {
	lineup: string[];
	rotatingAct?: boolean;
	rotation?: string[] | null;
	rotationAnchor?: Date | string | null;
	dayOfWeek?: number;
	recurrence?: string;
	anchorDate?: Date | string | null;
	monthlyOrdinal?: string | null;
}): RuleActs {
	const iso = (d: Date | string | null | undefined) => (d == null ? null : typeof d === 'string' ? d.slice(0, 10) : d.toISOString().slice(0, 10));
	return { ...r, rotation: r.rotation ?? [], rotationAnchor: iso(r.rotationAnchor), anchorDate: iso(r.anchorDate) };
}

// ─── One act, two venues, one date ───────────────────────────────────────

/** A night as billed on a date (lineupOn's answer): what the clash check compares. */
export interface BilledNight {
	key: string; //       nightKey: "<residencyId>|<date>" or the one-off's id
	residencyId: string | null;
	occurrenceId: string | null;
	venueId: string;
	venueName: string;
	date: string;
	lineup: string[];
}
/** `act` is billed on night `key` and also at `venueName` the same date. */
export interface Clash {
	key: string;
	date: string;
	act: string;
	venueName: string;
}

/**
 * The same act billed at two different venues on one date — whether by
 * whose turn it is, a standing lineup or a date's own: each night is
 * flagged, naming the other venue. Names match by `idOf` (an act's aliases
 * resolve to one id); two nights at one venue are not a clash.
 */
export function actClashes(nights: BilledNight[], idOf: (name: string) => string = norm): Clash[] {
	const out: Clash[] = [];
	const byDate = new Map<string, BilledNight[]>();
	for (const n of nights) byDate.set(n.date, [...(byDate.get(n.date) ?? []), n]);
	for (const day of byDate.values())
		for (const a of day)
			for (const b of day) {
				if (a === b || a.venueId === b.venueId) continue;
				const theirs = new Set(b.lineup.map(idOf));
				for (const act of a.lineup) if (theirs.has(idOf(act)) && !out.some((c) => c.key === a.key && idOf(c.act) === idOf(act) && c.venueName === b.venueName)) out.push({ key: a.key, date: a.date, act, venueName: b.venueName });
			}
	return out;
}

/** The callNote a clash leaves: "Week review: Fauti Band is also on at Jolly Court Hotel this date". */
export const clashNote = (c: Pick<Clash, 'act' | 'venueName'>) => `Week review: ${c.act} is also on at ${c.venueName} this date`;
