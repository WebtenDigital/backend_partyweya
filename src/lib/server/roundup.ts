// The round-up brief for one week, as read by the brief screen and by the
// slide renderer: the same entries, in the same decided order, with the
// lines as typed. Read-only against the register.

import { prisma } from './prisma.js';
import { asDate, loadWeek } from './register.js';
import { entryOf, ordered } from '#lib/build/roundup.js';

/** The week's publishable entries in the decided order, or the checks that failed. */
export async function brief(week: string) {
	const { rows, gate } = await loadWeek(week, undefined, { paid: true });
	if (!gate.publishable) return { gate, entries: null };
	const draft = await prisma.roundup.findUnique({ where: { week: asDate(week) }, include: { entries: true } });
	const positions = new Map(draft?.entries.map((e) => [e.key, e.position]) ?? []);
	const entries = ordered(rows.filter((r) => r.state === 'publishable').map(entryOf), positions);
	const lines = new Map(draft?.entries.map((e) => [e.key, e.line]) ?? []);
	return { gate, entries, draft, lines };
}
