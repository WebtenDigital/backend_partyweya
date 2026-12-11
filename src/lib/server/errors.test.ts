// node --test src/lib/server/errors.test.ts — no database needed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { errorDetail } from './errors.ts';

test('an unexpected error reads as its Prisma code and real reason, not a generic line', () => {
	const prisma = Object.assign(new Error('\nInvalid `prisma.occurrence.create()` invocation:\n\n\nTransaction already closed: A query cannot be executed on an expired transaction. The timeout for this transaction was 5000 ms, however 5128 ms passed.'), { code: 'P2028' });
	assert.equal(errorDetail(prisma), 'P2028: Transaction already closed: A query cannot be executed on an expired transaction. The timeout for this transaction was 5000 ms, however 5128 ms passed.');
	assert.equal(errorDetail(new Error('boom')), 'boom');
	assert.equal(errorDetail('plain string'), 'plain string');
});
