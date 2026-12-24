import { test } from 'node:test';
import assert from 'node:assert/strict';
import { offBanner, offConfirm, offDay, offWord } from './off.ts';

test('an Off needs a reason (short) and who said it', () => {
	assert.deepEqual(offWord('  Closed   for a private event ', 'VENUE'), { reason: 'Closed for a private event', saidBy: 'VENUE' });
	assert.match((offWord('', 'VENUE') as { error: string }).error, /Say why it’s off/);
	assert.match((offWord('x'.repeat(201), 'US') as { error: string }).error, /Keep the reason short/);
	assert.match((offWord('rained off', 'NOBODY') as { error: string }).error, /Who said it’s off/);
});

test('the confirm line, and the warning on a date that has passed', () => {
	assert.equal(offDay('2026-12-27'), 'Sun 27 Dec');
	assert.equal(offConfirm('Live Band Sundays', '2026-12-27', '2026-12-24'), 'Take Live Band Sundays off on Sun 27 Dec? It drops from the build and the public listing for that date.');
	assert.match(offConfirm('Live Band Sundays', '2026-12-20', '2026-12-24'), /This date has passed/);
});

test('the banner on a cancelled date: when, why, who, and when it was said', () => {
	assert.equal(offBanner({ date: '2026-12-27', reason: 'Closed for Christmas', saidBy: 'VENUE', offAt: '2026-12-24T17:00:00.000Z' }), 'Off on Sun 27 Dec — Closed for Christmas (the venue, 24 Dec)');
});

test('an Off taken late in the evening is dated in Kampala', () => {
	assert.match(offBanner({ date: '2026-12-27', reason: 'x', saidBy: 'US', offAt: '2026-12-24T22:30:00.000Z' }), /\(us, 25 Dec\)$/);
});
