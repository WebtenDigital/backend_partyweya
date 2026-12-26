// A thread as it reads: messages in their own time order, an edit shown as
// the message's new text (the original kept, collapsed), a revoke as "deleted
// by sender" — never as fresh messages of their own. An edit or revoke whose
// original never arrived stays visible as itself, so nothing goes missing.
// Pure.

import type { MediaRow } from './media.js';

export interface Row {
	id: string;
	kind: string;
	direction: 'IN' | 'OUT_ECHO' | 'OUT_SYSTEM';
	text: string | null;
	caption: string | null;
	sentAt: Date | string;
	editsMessageId: string | null;
	revokesMessageId: string | null;
	reviewedAt: Date | string | null;
	reviewNote: string | null;
	raw?: unknown;
	media?: MediaRow | null; //  a stored image / document (stage 1c)
}

export interface Shown {
	row: Row;
	text: string | null; //          the latest edit's text, else the message's own
	originalText: string | null; //  when edited: what it said first
	edited: boolean;
	deleted: boolean; //             revoked by the sender
	orphan: boolean; //              an edit / revoke whose original we never received
}

const t = (d: Date | string) => +new Date(d);

export function threadOf(rows: Row[]): Shown[] {
	const sorted = [...rows].sort((a, b) => t(a.sentAt) - t(b.sentAt));
	const edits = new Map<string, Row[]>();
	const revoked = new Set<string>();
	for (const r of sorted) {
		if (r.kind === 'EDIT' && r.editsMessageId) edits.set(r.editsMessageId, [...(edits.get(r.editsMessageId) ?? []), r]);
		if (r.kind === 'REVOKE' && r.revokesMessageId) revoked.add(r.revokesMessageId);
	}
	return sorted
		.filter((r) => !((r.kind === 'EDIT' && r.editsMessageId) || (r.kind === 'REVOKE' && r.revokesMessageId)))
		.map((row) => {
			const changes = edits.get(row.id) ?? [];
			const last = changes.at(-1);
			return {
				row,
				text: last ? (last.text ?? row.text) : row.text,
				originalText: last ? row.text ?? row.caption : null,
				edited: !!last,
				deleted: revoked.has(row.id),
				orphan: row.kind === 'EDIT' || row.kind === 'REVOKE'
			};
		});
}
