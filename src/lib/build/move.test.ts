import { test } from 'node:test';
import assert from 'node:assert/strict';
import { dayLabel, isDate, moveQuestion, movedId } from './move.js';

test('the question asked before a move', () => {
	assert.equal(moveQuestion('Rise & Rave', '2026-12-21', '2027-01-04'), 'Move Rise & Rave from Mon 21 Dec to Mon 4 Jan?');
	assert.equal(dayLabel('2026-12-23'), 'Wed 23 Dec');
});

test('a moved night’s id: the date swapped when the id ends with it, else kept', () => {
	assert.equal(movedId('rise-rave-breakfast-beats-sunrise-2026-12-21', '2026-12-21', '2026-12-28'), 'rise-rave-breakfast-beats-sunrise-2026-12-28');
	assert.equal(movedId('the-villa-quiz-night-2026-12-21', '2026-12-21', '2027-01-02'), 'the-villa-quiz-night-2027-01-02');
	assert.equal(movedId('cmabc123', '2026-12-21', '2026-12-28'), null);
	assert.equal(movedId('night-2026-12-20', '2026-12-21', '2026-12-28'), null, 'another date in the id is left alone');
});

test('a real calendar date only', () => {
	for (const ok of ['2026-12-31', '2028-02-29']) assert.ok(isDate(ok), ok);
	for (const bad of ['2026-02-30', '2027-02-29', '2026-13-01', '21/12/2026', '', '2026-12-1']) assert.ok(!isDate(bad), bad);
});
