// node --test src/lib/server/telnyx.test.ts — signed with a key made here, never the real one.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, sign } from 'node:crypto';
import { verifyTelnyx } from './telnyx.ts';
import { handleTelnyx } from './telnyx-webhook.ts';
import type { InboxStore } from '../inbox/ingest.ts';

const { publicKey, privateKey } = generateKeyPairSync('ed25519');
const der = publicKey.export({ format: 'der', type: 'spki' }) as Buffer;
const raw32 = der.subarray(der.length - 32); // the bare 32-byte key, as Telnyx's Go and C# samples hold it
const now = new Date('2026-12-13T10:00:00Z');
const ts = String(Math.floor(+now / 1000));
const body = '{"data":{"id":"evt-1","event_type":"message.received"}}';
const signed = (b = body, t = ts) => sign(null, Buffer.from(`${t}|${b}`), privateKey).toString('base64');

test('a correct signature verifies — with the key as raw 32 bytes, as DER, or as PEM', () => {
	for (const key of [raw32.toString('base64'), der.toString('base64'), publicKey.export({ format: 'pem', type: 'spki' }) as string])
		assert.deepEqual(verifyTelnyx({ rawBody: body, signature: signed(), timestamp: ts, publicKey: key, now }), { ok: true });
});

test('any change to the body, the timestamp or the key is refused', () => {
	const key = raw32.toString('base64');
	assert.equal(verifyTelnyx({ rawBody: body.replace('evt-1', 'evt-2'), signature: signed(), timestamp: ts, publicKey: key, now }).ok, false);
	// Re-serialised JSON is a different string — why the raw bytes are verified.
	assert.equal(verifyTelnyx({ rawBody: JSON.stringify(JSON.parse(body), null, 1), signature: signed(), timestamp: ts, publicKey: key, now }).ok, false);
	assert.equal(verifyTelnyx({ rawBody: body, signature: signed(body, String(+ts - 1)), timestamp: ts, publicKey: key, now }).ok, false);
	const other = generateKeyPairSync('ed25519').publicKey.export({ format: 'der', type: 'spki' }) as Buffer;
	assert.equal(verifyTelnyx({ rawBody: body, signature: signed(), timestamp: ts, publicKey: other.toString('base64'), now }).ok, false);
});

test('a timestamp more than five minutes off is refused, even correctly signed; missing headers too', () => {
	const key = raw32.toString('base64');
	const old = String(+ts - 301);
	assert.match((verifyTelnyx({ rawBody: body, signature: signed(body, old), timestamp: old, publicKey: key, now }) as { reason: string }).reason, /timestamp/);
	const fresh = String(+ts - 299);
	assert.equal(verifyTelnyx({ rawBody: body, signature: signed(body, fresh), timestamp: fresh, publicKey: key, now }).ok, true);
	assert.equal(verifyTelnyx({ rawBody: body, signature: null, timestamp: ts, publicKey: key, now }).ok, false);
	assert.equal(verifyTelnyx({ rawBody: body, signature: signed(), timestamp: null, publicKey: key, now }).ok, false);
});

// ── the webhook's handling ────────────────────────────────────────────────

const event = JSON.stringify({
	data: { id: 'evt-lost', event_type: 'message.received', payload: { id: 'msg-lost', from: { phone_number: '+256772123456' }, body: { type: 'text', text: { body: 'Gig moved to Saturday' } } } }
});
const recorder = () => {
	const lines: { level: string; args: unknown[] }[] = [];
	return { lines, log: { error: (...args: unknown[]) => void lines.push({ level: 'error', args }), warn: (...args: unknown[]) => void lines.push({ level: 'warn', args }) } };
};
const failing: InboxStore = {
	hasEvent: async () => false,
	findByRef: async () => null,
	insertMessage: async () => {
		throw new Error('connection reset');
	},
	linkWaiting: async () => {},
	insertAccountEvent: async () => {}
};
const handle = (store: InboxStore, log = recorder().log) =>
	handleTelnyx({ rawBody: event, signature: signed(event), timestamp: ts, publicKey: raw32.toString('base64'), store, log, now });

test('a storage failure logs the event id, type and full raw body, then answers 500 so Telnyx retries', async () => {
	const { lines, log } = recorder();
	const reply = await handle(failing, log);
	assert.equal(reply.status, 500);
	const err = lines.find((l) => l.level === 'error')!;
	const detail = err.args[1] as { eventId: string; eventType: string; rawBody: string };
	assert.deepEqual([detail.eventId, detail.eventType, detail.rawBody], ['evt-lost', 'message.received', event]); // recoverable from the logs
});

test('a duplicate racing onto a unique key is a 200, not a failure; a stored event is a 200', async () => {
	const racing: InboxStore = { ...failing, insertMessage: async () => Promise.reject(Object.assign(new Error('unique'), { code: 'P2002' })) };
	assert.deepEqual(await handle(racing), { status: 200, body: { ok: true, outcome: 'duplicate_event' } });
	const ok: InboxStore = { ...failing, insertMessage: async () => ({ id: 'row-1' }) };
	assert.deepEqual(await handle(ok), { status: 200, body: { ok: true, outcome: 'stored' } });
});

test('the webhook refuses a bad signature with 401, and answers 503 with no key configured', async () => {
	const reply = await handleTelnyx({ rawBody: event, signature: signed('tampered'), timestamp: ts, publicKey: raw32.toString('base64'), store: failing, log: recorder().log, now });
	assert.equal(reply.status, 401);
	assert.equal((await handleTelnyx({ rawBody: event, signature: signed(event), timestamp: ts, publicKey: '', store: failing, log: recorder().log, now })).status, 503);
});

test('media after the message: a media failure is logged and still a 200 — the message is already stored', async () => {
	const stored: string[] = [];
	const store: InboxStore = { ...failing, insertMessage: async () => (stored.push('m'), { id: 'msg-1' }) };
	const flyer = JSON.stringify({
		data: { id: 'evt-img', event_type: 'message.received', payload: { id: 'msg-img', from: { phone_number: '+256772123456' }, body: { type: 'image', image: { url: 'https://x.example/f.jpg', mime_type: 'image/jpeg' } } } }
	});
	const { lines, log } = recorder();
	const asked: string[] = [];
	const reply = await handleTelnyx({
		rawBody: flyer, signature: signed(flyer), timestamp: ts, publicKey: raw32.toString('base64'), now, store, log,
		wantsMedia: () => true,
		afterStore: async (id) => {
			asked.push(id);
			throw new Error('Storage is down');
		}
	});
	assert.deepEqual([reply.status, stored.length, asked], [200, 1, ['msg-1']]);
	assert.match(String(lines[0]?.args[0]), /media not stored \(the message is\)/);
	// A text message: media isn't even looked for.
	asked.length = 0;
	const text = await handleTelnyx({ rawBody: event, signature: signed(event), timestamp: ts, publicKey: raw32.toString('base64'), now, store, log, wantsMedia: () => false, afterStore: async (id) => void asked.push(id) });
	assert.deepEqual([text.status, asked], [200, []]);
});
