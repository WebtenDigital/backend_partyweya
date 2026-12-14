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
// Pure, dates as YYYY-MM-DD.

/** A standing night's act, as the rule holds it. */
export interface RuleActs {
	lineup: string[];
	rotatingAct?: boolean; // a different act every week: that date's act lives on the date's own row
}

/** The rule's own billing on a date. */
// eslint-disable-next-line @typescript-eslint/no-unused-vars
export function ruleLineupOn(rule: RuleActs, date: string): string[] {
	return rule.lineup;
}

/** Who's billed on a date: the date's own lineup if it has one, else its standing night's. */
export function lineupOn(rule: RuleActs | null | undefined, own: string[], date: string): string[] {
	return own.length ? own : rule ? ruleLineupOn(rule, date) : [];
}

/** Who a date's claim rests on: as lineupOn, but a rotating night's unnamed week bills nobody. */
export function claimLineupOn(rule: RuleActs | null | undefined, own: string[], date: string): string[] {
	return own.length ? own : rule && !rule.rotatingAct ? ruleLineupOn(rule, date) : [];
}

/** Who a standing night's own claim rests on: nobody, for a rotating one. */
export const ruleClaimLineup = (rule: RuleActs) => (rule.rotatingAct ? [] : rule.lineup);
