// Who's on a date: the one function, checked against the inline rules it
// replaced — the week's, the claims', the night-out's — for every shape of night.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { claimLineupOn, lineupOn, ruleClaimLineup, ruleLineupOn, type RuleActs } from './actsOn.ts';

const D = '2026-12-20';
const rules: (RuleActs | null)[] = [
	null, //                                                  a one-off
	{ lineup: [], rotatingAct: false }, //                    no act on file
	{ lineup: ['Vipi Band'], rotatingAct: false }, //         a resident act
	{ lineup: ['House Band'], rotatingAct: true }, //         a house band plus a weekly guest
	{ lineup: [], rotatingAct: true } //                      a different act every week, nobody resident
];
const owns = [[], ['Quintet Band'], ['Quintet Band', 'DJ Shiru']];

// The rules as they were written inline before actsOn.ts.
const oldWeek = (r: RuleActs | null, own: string[]) => (own.length ? own : (r?.lineup ?? [])); //                week.ts, visit.ts, weekreview
const oldClaim = (r: RuleActs | null, own: string[]) => (own.length ? own : r && !r.rotatingAct ? r.lineup : []); // settle, provenance

test('lineupOn and claimLineupOn answer exactly as the inline rules did, for every shape of night', () => {
	for (const r of rules)
		for (const own of owns) {
			assert.deepEqual(lineupOn(r, own, D), oldWeek(r, own), JSON.stringify({ r, own }));
			assert.deepEqual(claimLineupOn(r, own, D), oldClaim(r, own), JSON.stringify({ r, own }));
		}
	for (const r of rules.filter((x): x is RuleActs => !!x)) {
		assert.deepEqual(ruleLineupOn(r, D), r.lineup); //                 a standing date with no row of its own
		assert.deepEqual(ruleClaimLineup(r), r.rotatingAct ? [] : r.lineup); // the standing night's own claim
	}
});
