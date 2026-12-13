// node --test src/lib/phones.test.ts — no database needed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { answeredOn, dialNumber, showPhones, splitPhones, toE164, withPhones } from './phones.ts';

test('a bio’s two numbers paste straight in, by slash or comma', () => {
	assert.deepEqual(splitPhones('0773814441 / 0703944142'), ['0773814441', '0703944142']);
	assert.deepEqual(splitPhones('0773814441, 0703944142'), ['0773814441', '0703944142']);
	assert.deepEqual(splitPhones(' 0773814441 /, / 0703944142 / 0773 814441 '), ['0773814441', '0703944142']);
	assert.deepEqual(splitPhones(''), []);
	assert.equal(showPhones(['0773814441', '0703944142']), '0773814441 / 0703944142');
});

test('dial the answered number, else the first', () => {
	assert.equal(dialNumber({ phones: ['a1', 'b2'], verifiedPhone: null }), 'a1');
	assert.equal(dialNumber({ phones: ['a1', 'b2'], verifiedPhone: 'b2' }), 'b2');
	assert.equal(dialNumber({ phones: [], verifiedPhone: null }), null);
});

test('verification survives a reorder or an added number, not a change to it', () => {
	const v = { phones: ['0773814441'], verifiedPhone: '0773814441' };
	assert.deepEqual(withPhones(v, ['0703944142', '0773814441']), { phones: ['0703944142', '0773814441'], verifiedPhone: '0773814441' });
	assert.deepEqual(withPhones(v, ['0773 814441']), { phones: ['0773 814441'], verifiedPhone: '0773 814441' });
	assert.deepEqual(withPhones(v, ['0773814442']), { phones: ['0773814442'], verifiedPhone: null, phoneVerifiedAt: null });
	assert.deepEqual(withPhones(v, []), { phones: [], verifiedPhone: null, phoneVerifiedAt: null });
});

test('reached on the second number: it becomes verified and moves to the front', () => {
	assert.deepEqual(answeredOn(['0773814441', '0703944142'], '0703944142'), {
		phones: ['0703944142', '0773814441'],
		verifiedPhone: '0703944142'
	});
});


test('toE164: Ugandan numbers in every way they are written', () => {
	for (const raw of ['0772 123 456', '0772-123-456', '(0772) 123456', '256772123456', '+256772123456', '+256 772 123 456', '772123456', '00256772123456'])
		assert.equal(toE164(raw), '+256772123456', raw);
	assert.equal(toE164('0414 123 456'), '+256414123456'); // a landline
});

test('toE164: a foreign number keeps its country; nonsense is null', () => {
	assert.equal(toE164('+44 20 7946 0958'), '+442079460958');
	assert.equal(toE164('+1 (415) 555-0100'), '+14155550100');
	assert.equal(toE164('0044 20 7946 0958'), '+442079460958');
	assert.equal(toE164('12345'), null);
	assert.equal(toE164('call the manager'), null);
	assert.equal(toE164(null), null);
});
