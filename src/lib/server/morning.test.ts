import { test } from 'node:test';
import assert from 'node:assert/strict';
import { morningLine } from '../inbox/suggest.ts';

const base = { at: '2026-12-25T03:12:00Z', read: 3, costUsd: 0.0412, failed: [], left: [], stoppedBy: null, error: null };

test('the footer’s morning line: read, nothing new, failed, partial', () => {
	assert.deepEqual(morningLine(base), { line: 'Morning read · Fri 06:12 · 3 senders · $0.04', failed: false, partial: null });
	assert.equal(morningLine({ ...base, read: 0 }).line, 'Morning read · nothing new');
	assert.deepEqual(morningLine({ ...base, read: 0, error: 'Reading replies is off here: no API key set.' }), { line: 'Morning read failed — Read replies to retry · Reading replies is off here: no API key set.', failed: true, partial: null });
	assert.equal(morningLine({ ...base, read: 1, left: ['+1', '+2'], stoppedBy: 'time' }).partial, '2 senders still unread — out of time');
	assert.equal(morningLine({ ...base, read: 0, left: ['+1'], stoppedBy: null }).line, 'Morning read · Fri 06:12 · 0 senders · $0.04');
});
