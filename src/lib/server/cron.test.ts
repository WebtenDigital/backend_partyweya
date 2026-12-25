import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cronRefusal } from './cron.ts';

test('3 a cron route refuses a wrong or missing CRON_SECRET, and refuses everyone when none is set', () => {
	assert.equal(cronRefusal('s3cret-value-1234', 'Bearer s3cret-value-1234'), null);
	assert.deepEqual(cronRefusal('s3cret-value-1234', 'Bearer wrong'), { status: 401, error: 'unauthorised' });
	assert.deepEqual(cronRefusal('s3cret-value-1234', null), { status: 401, error: 'unauthorised' });
	assert.deepEqual(cronRefusal('s3cret-value-1234', 's3cret-value-1234'), { status: 401, error: 'unauthorised' }, 'the bare secret, without Bearer');
	assert.deepEqual(cronRefusal(undefined, 'Bearer undefined'), { status: 503, error: 'CRON_SECRET is not set' });
	assert.deepEqual(cronRefusal('', 'Bearer '), { status: 503, error: 'CRON_SECRET is not set' });
});
