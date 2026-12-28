// npm run test:db — WhatsApp locations as venue pins (Zone Stage 3, item 3):
// stored with their coordinates, asked as "Set as pin for <venue>? <zone>",
// set only by a tap, through the venue page's pin path. Each test runs in a
// transaction that is rolled back; Telnyx is faked (nothing is sent) and the
// model is a fake that fails the test if it is ever called.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { generateKeyPairSync, sign } from 'node:crypto';
import { createPrisma, type Tx } from '../src/lib/server/db.ts';
import { createVenue, pinFromLocation } from '../src/lib/server/venues.ts';
import { pendingLocations, pinPreview } from '../src/lib/server/locations.ts';
import { pinDisagreements } from '../src/lib/server/pins.ts';
import { parseEvent } from '../src/lib/inbox/parse.ts';
import { ingestMessage } from '../src/lib/inbox/ingest.ts';
import { dbStore } from '../src/lib/server/inbox.ts';
import { handleTelnyx } from '../src/lib/server/telnyx-webhook.ts';
import { runReview, type ReviewDeps } from '../src/lib/server/wa-review.ts';
import { runAnswer, runGo } from '../src/lib/server/wa-flow.ts';
import { GO_TITLE, STEP_ANSWERED } from '../src/lib/inbox/wa-flow.ts';
import { pinOutcome } from '../src/lib/inbox/locations.ts';
import type { MessagesApi, ReadDeps } from '../src/lib/server/suggest/run.ts';
import type { Outbound } from '../src/lib/server/whatsapp.ts';
import { use, reset, disconnect, prisma as appPrisma } from './support/prisma.ts';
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
			{ timeout: 300_000, maxWait: 20_000 }
		)
		.catch((e) => {
			if (!(e instanceof Rollback)) throw e;
		});
}

// A week no fixture writes in, so the review reads nobody else.
const NOW = new Date('2027-06-08T10:00:00+03:00'); // Tue 8 Jun 2027
const ME = '+999200009999'; //  the review number
const US = '+256704398395';
const P = (n: number) => `+9992000099${String(n).padStart(2, '0')}`;
// From the pins tests: deep in KOLOLO, and DSTRKT24 (39 m from the MULAGO–MAKERERE line).
const KOLOLO = { latitude: 0.329, longitude: 32.59 };
const NEAR = { latitude: 0.335979, longitude: 32.5788914 };

const unix = (d: Date) => String(Math.floor(+d / 1000));
let seq = 0;
const inbound = (from: string, body: object, at = new Date(+NOW - 60 * 60_000)) => {
	const id = `loc-evt-${++seq}-${Math.random().toString(36).slice(2)}`;
	return { data: { id, event_type: 'message.received', occurred_at: at.toISOString(), payload: { id: `msg-${id}`, from: { phone_number: from }, to: US, body: { foreign_id: `wamid.${id}`, timestamp: unix(at), ...body } } } };
};

/** A location, as Telnyx would deliver it, through the webhook's own store. */
async function share(tx: Tx, from: string, location: object) {
	const json = inbound(from, { type: 'location', location });
	const m = parseEvent(json, NOW);
	assert.equal(m.type, 'message');
	await ingestMessage(dbStore(tx), m as never, json);
	return tx.inboxMessage.findFirstOrThrow({ where: { telnyxEventId: json.data.id } });
}

const pinOf = (tx: Tx, id: string) =>
	tx.venue.findUniqueOrThrow({ where: { id }, select: { lat: true, lng: true, pinSource: true, parish: true, zoneName: true, zoneSource: true, nearLine: true } });

test('a shared location is stored with its coordinates; the migration reads those stored before it', () =>
	rolledBack(async (tx) => {
		const m = await share(tx, P(1), { ...KOLOLO, name: 'ZZ Loc Bar', address: 'Kira Rd, Kampala' });
		assert.deepEqual([m.kind, m.lat, m.lng, m.placeName, m.placeAddress, m.text], ['LOCATION', 0.329, 32.59, 'ZZ Loc Bar', 'Kira Rd, Kampala', 'ZZ Loc Bar, Kira Rd, Kampala']);
		const pin = await share(tx, P(1), { latitude: '0.3476', longitude: '32.5825' });
		assert.deepEqual([pin.lat, pin.lng, pin.placeName], [0.3476, 32.5825, null]);
		const junk = await share(tx, P(1), { latitude: 'Kira', longitude: 32.5 });
		assert.deepEqual([junk.kind, junk.lat], ['LOCATION', null]);

		// Rows stored before the migration: coordinates only in mediaMeta. Its UPDATE, exactly as written.
		const row = (id: string, mediaMeta: object) =>
			tx.inboxMessage.create({
				data: { telnyxEventId: id, direction: 'IN', contactPhone: P(1), eventType: 'message.received', kind: 'LOCATION', mediaMeta, sentAt: NOW, receivedAt: NOW, raw: {} },
				select: { id: true }
			});
		const old = await row('loc-old-1', { latitude: '0.329', longitude: 32.59, name: ' Old Bar ', address: '' });
		const off = await row('loc-old-2', { latitude: 95, longitude: 32.59 });
		const bad = await row('loc-old-3', { latitude: '0.3; drop', longitude: '32.5' });
		const sql = readFileSync('prisma/migrations/20261228090000_inbox_locations/migration.sql', 'utf8');
		await tx.$executeRawUnsafe(sql.slice(sql.indexOf('UPDATE "InboxMessage"')));
		const got = await tx.inboxMessage.findMany({ where: { id: { in: [old.id, off.id, bad.id] } }, select: { id: true, lat: true, lng: true, placeName: true, placeAddress: true } });
		const of = (id: string) => got.find((g) => g.id === id)!;
		assert.deepEqual({ ...of(old.id), id: 0 }, { id: 0, lat: 0.329, lng: 32.59, placeName: 'Old Bar', placeAddress: null });
		assert.deepEqual([of(off.id).lat, of(bad.id).lat], [null, null], 'out of range, or not a plain number: never read');
	}));

test('who is asked: a number on one venue gets the question; none or several, the picker; ignored numbers and unreadable ones, nothing', () =>
	rolledBack(async (tx) => {
		const own = await createVenue(tx, { name: 'ZZ Loc Own Number', phones: [P(2)] });
		const byHand = await createVenue(tx, { name: 'ZZ Loc By Hand' });
		await tx.inboxContact.create({ data: { phone: P(3), venueId: byHand.id, person: 'Moses' } });
		const second = await createVenue(tx, { name: 'ZZ Loc Second', phones: [P(4)] });
		await tx.inboxContact.create({ data: { phone: P(4), venueId: byHand.id } }); // P4: on two venues
		await tx.inboxContact.create({ data: { phone: P(6), ignored: true } });
		const a = await share(tx, P(2), KOLOLO);
		const b = await share(tx, P(3), KOLOLO);
		const c = await share(tx, P(4), KOLOLO);
		const d = await share(tx, P(5), KOLOLO); //  nobody's
		await share(tx, P(6), KOLOLO); //            personal
		await share(tx, P(2), { latitude: 'here' }); // no coordinates
		const pending = await pendingLocations(tx);
		const venues = (id: string) => pending.find((o) => o.id === id)?.venues.map((v) => v.name);
		assert.deepEqual(pending.map((o) => o.id).sort(), [a.id, b.id, c.id, d.id].sort());
		assert.deepEqual(venues(a.id), ['ZZ Loc Own Number']);
		assert.deepEqual(venues(b.id), ['ZZ Loc By Hand']);
		assert.deepEqual(venues(c.id), ['ZZ Loc By Hand', 'ZZ Loc Second']);
		assert.deepEqual(venues(d.id), []);
		assert.equal(pending.find((o) => o.id === b.id)!.who, 'Moses');
		assert.equal(pending.find((o) => o.id === a.id)!.at.zone, 'KOLOLO');
		assert.ok(own && second);
	}));

test('Yes sets the pin through the pin path (pinSource WHATSAPP): clear of a line it takes the zone; near one it is left for me; a legacy zone waits on Pin disagrees', () =>
	rolledBack(async (tx) => {
		const fresh = await createVenue(tx, { name: 'ZZ Loc Fresh' });
		const computed = await createVenue(tx, { name: 'ZZ Loc Computed', pin: { lat: 0.329, lng: 32.59, source: 'MANUAL' } });
		const legacy = await createVenue(tx, { name: 'ZZ Loc Legacy', zoneName: 'MULAGO–MAKERERE' });
		const m1 = await share(tx, P(7), KOLOLO);
		const m2 = await share(tx, P(7), NEAR);
		const m3 = await share(tx, P(7), KOLOLO);

		const r = await pinFromLocation({ messageId: m1.id, venueId: fresh.id, answer: 'SET', via: 'WHATSAPP', now: NOW });
		assert.deepEqual(r.after, { zoneName: 'KOLOLO', zoneSource: 'COMPUTED', nearLine: [] });
		assert.deepEqual(await pinOf(tx, fresh.id), { lat: 0.329, lng: 32.59, pinSource: 'WHATSAPP', parish: 'KOLOLO II', zoneName: 'KOLOLO', zoneSource: 'COMPUTED', nearLine: [] });
		const answered = await tx.inboxMessage.findUniqueOrThrow({ where: { id: m1.id } });
		assert.deepEqual([answered.pinAnswer, answered.pinVenueId, answered.pinVia, answered.pinAnsweredAt?.toISOString()], ['SET', fresh.id, 'WHATSAPP', NOW.toISOString()]);

		// Near the line: the question says so before the tap; the computed zone is cleared for me.
		const offer = (await pendingLocations(tx, { ids: [m2.id] }))[0];
		const p = (await pinPreview(tx, offer, computed.id))!;
		assert.match(pinOutcome(p).join(' '), /Near the line \(39 m from MULAGO–MAKERERE\): its zone KOLOLO is cleared for you to pick on the page\./);
		assert.match(pinOutcome(p).join(' '), /Replaces its pin from a pasted pin, 1\.5 km away\./);
		await pinFromLocation({ messageId: m2.id, venueId: computed.id, answer: 'SET', via: 'WHATSAPP' });
		assert.deepEqual(await pinOf(tx, computed.id), { lat: 0.335979, lng: 32.5788914, pinSource: 'WHATSAPP', parish: 'KOLOLO III', zoneName: null, zoneSource: null, nearLine: ['KOLOLO', 'MULAGO–MAKERERE'] });

		// A legacy zone the pin disagrees with: kept, and listed.
		await pinFromLocation({ messageId: m3.id, venueId: legacy.id, answer: 'SET', via: null });
		const l = await pinOf(tx, legacy.id);
		assert.deepEqual([l.pinSource, l.zoneName, l.zoneSource], ['WHATSAPP', 'MULAGO–MAKERERE', null]);
		assert.deepEqual((await pinDisagreements(tx)).find((d) => d.id === legacy.id), { id: legacy.id, name: 'ZZ Loc Legacy', from: 'MULAGO–MAKERERE', to: 'KOLOLO' });

		// Answered once: a second answer, from either screen, writes nothing.
		await assert.rejects(pinFromLocation({ messageId: m1.id, venueId: legacy.id, answer: 'SET', via: null }), /already answered/);
		assert.equal((await pinOf(tx, legacy.id)).lat, 0.329);
		assert.deepEqual(await pendingLocations(tx), []);
	}));

test('No writes nothing to the venue; a picker answer needs a venue to set', () =>
	rolledBack(async (tx) => {
		const v = await createVenue(tx, { name: 'ZZ Loc Declined', phones: [P(8)] });
		const m = await share(tx, P(8), KOLOLO);
		const n = await share(tx, P(9), KOLOLO);
		await assert.rejects(pinFromLocation({ messageId: n.id, venueId: null, answer: 'SET', via: null }), /pick one/);
		await pinFromLocation({ messageId: m.id, venueId: v.id, answer: 'NO', via: 'WHATSAPP' });
		assert.deepEqual([(await pinOf(tx, v.id)).lat, (await pinOf(tx, v.id)).pinSource], [null, null]);
		assert.deepEqual((await tx.inboxMessage.findUniqueOrThrow({ where: { id: m.id } })).pinAnswer, 'NO');
		await pinFromLocation({ messageId: n.id, venueId: null, answer: 'NO', via: null }); // turned down from the page, no venue picked
		assert.deepEqual(await pendingLocations(tx), []);
	}));

// ─── On WhatsApp ────────────────────────────────────────────────────────

function rig() {
	const sent: ({ to: string } & Outbound)[] = [];
	let calls = 0;
	const api: MessagesApi = {
		beta: {
			messages: {
				create: async () => {
					calls++;
					throw new Error('a location must never cost a model call');
				}
			}
		}
	};
	const d: ReviewDeps = {
		send: { send: async (to: string, m: Outbound) => (sent.push({ to, ...m }), { id: `wa-loc-${sent.length}` }) },
		reader: () => ({ db: appPrisma as never, files: null, client: api, model: 'claude-sonnet-5-5' }) as ReadDeps,
		reviewPhone: ME,
		link: (w) => `https://backend.example/inbox/week?week=${w}`,
		db: appPrisma as never,
		now: () => NOW,
		read: { sleep: async () => {} }
	};
	const { publicKey, privateKey } = generateKeyPairSync('ed25519');
	const key = (publicKey.export({ format: 'der', type: 'spki' }) as Buffer).toString('base64');
	async function deliver(json: unknown) {
		const raw = JSON.stringify(json);
		const t = new Date();
		const pending: Promise<unknown>[] = [];
		const r = await handleTelnyx({
			rawBody: raw,
			signature: sign(null, Buffer.from(`${unix(t)}|${raw}`), privateKey).toString('base64'),
			timestamp: unix(t),
			publicKey: key,
			store: dbStore(appPrisma as never),
			now: t,
			reviewPhone: ME,
			onCommand: (c) => {
				const run = { review: () => runReview(d, c.messageId), apply: async () => {}, go: () => runGo(d, c.buttonId), answer: () => runAnswer(d, c.buttonId) }[c.command];
				pending.push(run());
			}
		});
		assert.equal(r.status, 200);
		await Promise.all(pending);
	}
	return { sent, deliver, calls: () => calls };
}
const text = (t: string) => inbound(ME, { type: 'text', text: { body: t } }, new Date(+NOW - 5 * 60_000));
const tap = (id: string) => inbound(ME, { type: 'interactive', interactive: { type: 'button_reply', button_reply: { id, title: 'tap' } } }, new Date(+NOW - 4 * 60_000));
const button = (m: Outbound, title: string) => {
	const b = (m.buttons ?? []).find((x) => x.title === title);
	if (!b) throw new Error(`no ${title} in: ${m.text}`);
	return b.id;
};

test('WhatsApp: the summary counts the locations, [Go through them] asks “Set as pin for <venue>? <zone>” — Yes sets it; no model call; a number on no venue is never asked', () =>
	rolledBack(async (tx) => {
		const v = await createVenue(tx, { name: 'ZZ Loc Arrow', phones: [P(10)] });
		await share(tx, P(10), { ...KOLOLO, name: 'Arrow Bar', address: 'Kololo' });
		const stray = await share(tx, P(11), NEAR); // nobody's number: the page's, with a picker
		const r = rig();

		await r.deliver(text('review'));
		const summary = r.sent.at(-1)!;
		assert.match(summary.text, /^1 location to set as a pin \(ZZ Loc Arrow\)\.$/m);
		assert.match(summary.text, /^1 location from a number with no single venue — pick the venue on the page\.$/m);
		assert.equal(r.calls(), 0, 'a location alone is never read by the model');

		await r.deliver(tap(button(summary, GO_TITLE)));
		const q = r.sent.at(-1)!;
		assert.equal(q.text.split('\n')[0], 'Set as pin for ZZ Loc Arrow? KOLOLO');
		assert.match(q.text, /^Shared: Arrow Bar, Kololo$/m);
		assert.match(q.text, /^Puts it in KOLOLO\.$/m);
		assert.deepEqual(q.buttons!.map((b) => b.title), ['Yes', 'No']);
		assert.equal((await pinOf(tx, v.id)).lat, null, 'nothing before the tap');

		await r.deliver(tap(button(q, 'Yes')));
		const done = r.sent.at(-1)!;
		assert.match(done.text, /^✓ Pin set: ZZ Loc Arrow → KOLOLO$/m);
		assert.match(done.text, / · pins set 1/);
		assert.deepEqual(await pinOf(tx, v.id), { lat: 0.329, lng: 32.59, pinSource: 'WHATSAPP', parish: 'KOLOLO II', zoneName: 'KOLOLO', zoneSource: 'COMPUTED', nearLine: [] });
		assert.ok(!r.sent.some((m) => m.text.includes('0.335979')), 'the stray location is never asked on WhatsApp');
		assert.deepEqual((await pendingLocations(tx)).map((o) => o.id), [stray.id]);

		await r.deliver(tap(button(q, 'Yes')));
		assert.equal(r.sent.at(-1)!.text, STEP_ANSWERED);
		assert.equal(r.calls(), 0);
	}));
