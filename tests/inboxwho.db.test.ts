// npm run test:db — "edit who" on a thread, against the dev database: naming
// the person on a number matched by a venue's, act's or organiser's own number
// attaches it (as by hand); a booking line, an ambiguous number or a blank
// name attaches nothing. Every test builds its own rows inside a transaction
// and rolls it back. No message is sent: the action writes InboxContact only.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { createPrisma, type Tx } from '../src/lib/server/db.ts';
import { use, reset, disconnect } from './support/prisma.ts';
import { actions } from '../src/routes/(app)/inbox/[phone]/+page.server.ts';
import { guard } from './support/guard.ts';

const db = createPrisma(process.env.DIRECT_URL ?? process.env.DATABASE_URL!);
after(async () => {
	await db.$disconnect();
	await disconnect();
});

class Rollback extends Error {}
async function rolledBack(fn: (tx: Tx) => Promise<void>) {
	await db
		.$transaction(
			async (tx) => {
				await guard(tx);
				use(tx);
				try {
					await fn(tx);
				} finally {
					reset();
				}
				throw new Rollback();
			},
			{ timeout: 120_000, maxWait: 20_000 }
		)
		.catch((e) => {
			if (!(e instanceof Rollback)) throw e;
		});
}

// Numbers no real contact has (+999 is no country).
const ACT = '+999300000001';
const VENUE = '+999300000002';
const ORGANISER = '+999300000003';
const BOOKING = '+999300000004';
const BOTH = '+999300000005'; // on the venue and on the act: ambiguous

async function seed(tx: Tx) {
	await tx.venue.create({ data: { id: 'zz-who-lounge', name: 'ZZ Who Lounge', phones: [VENUE, BOTH] } });
	await tx.act.create({ data: { id: 'zz-who-band', name: 'ZZ Who Band', phone: ACT } });
	await tx.act.create({ data: { id: 'zz-who-duo', name: 'ZZ Who Duo', phone: BOTH } });
	await tx.organiser.create({ data: { id: 'zz-who-promo', name: 'ZZ Who Promo', phone: ORGANISER } });
	await tx.residency.create({
		data: { id: 'zz-who-fridays', venueId: 'zz-who-lounge', eventName: 'ZZ Who Fridays', category: 'DJ', dayOfWeek: 5, register: 'SOCIAL', bookingPhone: BOOKING }
	});
}

function who(phone: string, person: string, personRole = '') {
	const f = new FormData();
	f.set('person', person);
	f.set('personRole', personRole);
	return (actions.who as (e: unknown) => Promise<unknown>)({ params: { phone }, request: new Request('http://x/', { method: 'POST', body: f }) });
}
const link = async (tx: Tx, phone: string) => {
	const c = await tx.inboxContact.findUnique({ where: { phone } });
	return c && [c.person, c.venueId, c.actId, c.organiserId];
};

test('"edit who" on a record’s own number attaches the number to it, with the person', () =>
	rolledBack(async (tx) => {
		await seed(tx);
		await who(ACT, 'Moses', 'BAND_LEADER');
		assert.deepEqual(await link(tx, ACT), ['Moses', null, 'zz-who-band', null]);
		await who(VENUE, 'Grace');
		assert.deepEqual(await link(tx, VENUE), ['Grace', 'zz-who-lounge', null, null]);
		await who(ORGANISER, 'Ivan');
		assert.deepEqual(await link(tx, ORGANISER), ['Ivan', null, null, 'zz-who-promo']);
		// Attached by hand now: it holds when the act's own number changes.
		await tx.act.update({ where: { id: 'zz-who-band' }, data: { phone: null } });
		await who(ACT, 'Moses K');
		assert.deepEqual(await link(tx, ACT), ['Moses K', null, 'zz-who-band', null]);
	}));

test('a booking line, an ambiguous number and a blank name attach nothing', () =>
	rolledBack(async (tx) => {
		await seed(tx);
		await who(BOOKING, 'Reception');
		assert.deepEqual(await link(tx, BOOKING), ['Reception', null, null, null]); // the night's line: "This is them" still decides
		await who(BOTH, 'Sam');
		assert.deepEqual(await link(tx, BOTH), ['Sam', null, null, null]);
		await who(VENUE, '');
		assert.deepEqual(await link(tx, VENUE), [null, null, null, null]);
	}));
