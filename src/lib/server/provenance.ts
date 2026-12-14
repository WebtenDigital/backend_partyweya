// The database half of the claim: does a lineup bill an act whose own record
// transfers? Resolved by act_for() — the same resolver the TRANSFERRED trigger
// uses — so the app can never derive a claim the database would then refuse.

import { prisma } from './prisma.js';
import type { Tx } from './db.js';
import { claimLineupOn, ruleClaimLineup, turnLineups, type RuleActs } from '../build/actsOn.js';

/**
 * The lineup a date's claim is judged on — the same rule as the TRANSFERRED
 * trigger (lib/build/actsOn.ts): its own lineup; with none, its standing
 * night's on that date — unless that night rotates, when an empty date bills
 * nobody: "a new celebrity every week" is a promise about an unnamed person.
 */
export const billedLineup = (own: string[], rule: RuleActs | null | undefined, date: string) => claimLineupOn(rule, own, date);

/** A standing night's own claim: a rotating one is never judged on a name. */
export const ruleBills = (rule: RuleActs) => ruleClaimLineup(rule);

/**
 * Does a standing night's own claim transfer? A rotating night never; a night
 * whose acts take turns only if every turn does (each act billed with the
 * rest of the lineup) — whoever's turn it is; otherwise its lineup's.
 * The same as the TRANSFERRED trigger.
 */
export async function ruleTransfers(rule: RuleActs, db: Tx = prisma): Promise<boolean> {
	if (rule.rotatingAct) return false;
	if (await lineupTransfers(ruleClaimLineup(rule), db)) return true;
	const turns = turnLineups(rule);
	if (!turns.length) return false;
	for (const t of turns) if (!(await lineupTransfers(t, db))) return false;
	return true;
}

export async function lineupTransfers(lineup: string[], db: Tx = prisma): Promise<boolean> {
	if (!lineup.length) return false;
	const [row] = await db.$queryRaw<{ t: boolean }[]>`
		SELECT EXISTS (SELECT 1 FROM unnest(${lineup}::text[]) n WHERE (act_for(n))."transfers") AS t`;
	return row.t;
}

/**
 * Of these names, the ones whose act transfers — every name in one query, by
 * the same act_for() resolver. For a batch (the sheet import) that must not
 * ask once per row inside a transaction.
 */
export async function transferringNames(names: string[], db: Tx = prisma): Promise<Set<string>> {
	const unique = [...new Set(names.filter(Boolean))];
	if (!unique.length) return new Set();
	const rows = await db.$queryRaw<{ n: string }[]>`
		SELECT n FROM unnest(${unique}::text[]) n WHERE (act_for(n))."transfers"`;
	return new Set(rows.map((r) => r.n));
}

