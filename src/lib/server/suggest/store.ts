// A suggestion used by an Apply: the settlement records it, and it becomes
// ACCEPTED (applied as suggested) or EDITED (changed first). Only the
// sender's own open (or stale) suggestion for that week counts — anything
// else is ignored and the settlement is written without one, as a hand-made
// choice. Called inside the Apply's own transaction: no new write path.

import type { Tx } from '../db.js';

export async function useSuggestion(
	tx: Tx,
	id: string | null | undefined,
	o: { week: string; phone: string; status: 'ACCEPTED' | 'EDITED'; now?: Date }
): Promise<string | null> {
	if (!id) return null;
	const s = await tx.inboxSuggestion.findUnique({ where: { id }, select: { id: true, week: true, contactPhone: true, status: true } });
	if (!s || s.contactPhone !== o.phone || s.week.toISOString().slice(0, 10) !== o.week || !['OPEN', 'STALE'].includes(s.status)) return null;
	await tx.inboxSuggestion.update({ where: { id }, data: { status: o.status, decidedAt: o.now ?? new Date() } });
	return id;
}

/** The suggestion's action and payload, to judge ACCEPTED vs EDITED against what was applied. */
export const suggestionOf = (tx: Tx, id: string | null | undefined) =>
	id ? tx.inboxSuggestion.findUnique({ where: { id }, select: { id: true, action: true, payload: true, residencyId: true, occurrenceId: true, date: true } }) : Promise.resolve(null);
