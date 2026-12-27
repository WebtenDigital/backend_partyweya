// node --test src/lib/server/wareview.test.ts — the WhatsApp review without a
// database or a network: which message is a command, what the replies say,
// what Telnyx is sent, and the webhook starting a command once, after storing.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, sign } from 'node:crypto';
import { parseEvent, type ParsedMessage } from '../inbox/parse.ts';
import type { InboxStore } from '../inbox/ingest.ts';
import { APPLY_TITLE, appliedText, applyButtonId, batchOfButton, commandOf, isReviewText, showsApply, summaryText } from '../inbox/wa-review.ts';
import { telnyxBody, telnyxSender } from './whatsapp.ts';
import { readingWeek } from '../build/week.ts';
import { handleTelnyx, type CommandIn } from './telnyx-webhook.ts';

const ME = '+256700000001';
const US = '+256704398395';
const NOW = new Date('2026-12-26T07:00:00Z');
const LINK = 'https://backend.partyweya.com/inbox/week?week=2026-12-21';

const received = (id: string, from: string, body: object) => ({
	data: { id, event_type: 'message.received', occurred_at: NOW.toISOString(), payload: { id: `msg-${id}`, from: { phone_number: from }, to: US, body: { foreign_id: `wamid.${id}`, ...body } } }
});
const text = (id: string, t: string, from = ME) => received(id, from, { type: 'text', text: { body: t } });
const tap = (id: string, buttonId: string, from = ME) => received(id, from, { type: 'interactive', interactive: { type: 'button_reply', button_reply: { id: buttonId, title: APPLY_TITLE } }, context: { from: US, id: 'wamid.summary' } });
const parsed = (json: unknown) => parseEvent(json, NOW) as ParsedMessage;

test('"review" is a command only as the whole text, any case or spacing, from the review number only', () => {
	for (const t of ['review', 'Review', ' review ', 'REVIEW\n']) assert.equal(commandOf(parsed(text('a', t)), ME), 'review', t);
	for (const t of ['review please', 'reviewing', 're view', 'please review']) assert.equal(commandOf(parsed(text('b', t)), ME), null, t);
	assert.equal(commandOf(parsed(text('c', 'review', '+256772123456')), ME), null, 'another number');
	assert.equal(commandOf(parsed(text('d', 'review')), null), null, 'no review number set: no commands');
	// Our own number's echo (sent from the phone app) is never a command, whatever it says.
	const echo = parseEvent({ data: { id: 'e', event_type: 'message.echo', payload: { id: 'msg-e', from: { phone_number: US }, to: ME, body: { type: 'text', text: { body: 'review' } } } } }, NOW) as ParsedMessage;
	assert.equal(echo.direction, 'OUT_ECHO');
	assert.equal(commandOf(echo, ME), null);
	assert.ok(isReviewText(' Review ') && !isReviewText('review it'));
});

test('a tap on [Apply plain confirms] arrives as a button reply: stored as text (its title), its id the batch; only mine applies', () => {
	const m = parsed(tap('t', applyButtonId('batch-1')));
	assert.deepEqual([m.kind, m.text, m.buttonId], ['TEXT', APPLY_TITLE, 'apply:batch-1']);
	assert.equal(commandOf(m, ME), 'apply');
	assert.equal(batchOfButton(m.buttonId), 'batch-1');
	assert.equal(commandOf(parsed(tap('u', applyButtonId('batch-1'), '+256772123456')), ME), null, 'a tap from anyone else is nothing');
	// A template's quick reply (Meta's other button shape) is read the same way.
	const q = parsed(received('q', ME, { type: 'button', button: { payload: 'apply:batch-2', text: 'Apply plain confirms' } }));
	assert.equal(commandOf(q, ME), 'apply');
	assert.equal(batchOfButton('something:else'), null);
	assert.ok(APPLY_TITLE.length <= 20, 'WhatsApp’s button title limit');
});

test('the summary: counts, who needs you, the link; the button only with plain confirms to apply', () => {
	const w = { plain: 11, needYou: ['Lysha N Band', 'Quintet Band', 'Zaabu'] };
	const done = { kind: 'done' as const, read: 4, failed: [], costUsd: 0.0612, left: 0, stoppedBy: null };
	assert.equal(summaryText(done, w, LINK), `Read 4 senders · $0.06.\n11 plain confirms ready.\n3 need you (Lysha N Band, Quintet Band, Zaabu).\n\nReview: ${LINK}`);
	assert.ok(showsApply(done, w));
	assert.equal(summaryText({ kind: 'nothing-new' }, w, LINK), `Nothing new since the last read.\n11 plain confirms still waiting.\n3 need you (Lysha N Band, Quintet Band, Zaabu).\n\nReview: ${LINK}`);
	assert.equal(summaryText({ kind: 'nothing-new' }, { plain: 0, needYou: [] }, LINK), `Nothing new since the last read.\nNothing waiting for you this week.\n\nReview: ${LINK}`);
	assert.ok(!showsApply({ kind: 'nothing-new' }, { plain: 0, needYou: ['Zaabu'] }), 'no plain confirms: no button');
	const partial = { kind: 'partial' as const, read: 2, failed: ['Zawee Band'], costUsd: 0.03, left: 3, stoppedBy: 'time' as const };
	assert.equal(summaryText(partial, { plain: 1, needYou: [] }, LINK).split('\n').slice(0, 4).join('\n'), 'Read 2 senders · $0.03.\nCouldn’t read Zawee Band.\n3 senders still unread — out of time; Read replies on the page reads them.\n1 plain confirm ready.');
	const failed = { kind: 'failed' as const, error: 'couldn’t read Vipi Band' };
	assert.equal(summaryText(failed, w, LINK), `The read failed — couldn’t read Vipi Band. Open the review to retry.\n\nReview: ${LINK}`);
	assert.ok(!showsApply(failed, w), 'a failed read offers nothing to apply');
});

test('the Apply reply: counts, each failed night named, the link for what’s left', () => {
	assert.equal(appliedText({ written: 11, failed: [], needYou: 3 }, LINK), `Applied 11 · 0 failed.\nOpen review for the 3 that need you: ${LINK}`);
	assert.equal(
		appliedText({ written: 2, failed: [{ name: 'Golden Oldies Night, Tue 22 Dec', error: 'The save failed — nothing was written for this night.' }], needYou: 1 }, LINK),
		`Applied 2 · 1 failed.\nNot written: Golden Oldies Night, Tue 22 Dec — The save failed — nothing was written for this night.\nOpen review for the 1 that needs you: ${LINK}`
	);
	assert.equal(appliedText({ written: 0, failed: [], needYou: 0 }, LINK), `Applied 0 · 0 failed.\nReview: ${LINK}`);
});

test('what Telnyx is sent: text, up to three reply buttons (titles cut to 20), or a list (rows cut to 24, ten at most); the profile id only when set', () => {
	assert.deepEqual(telnyxBody({ from: US, to: ME }, { text: 'Reading replies…' }), { from: US, to: ME, whatsapp_message: { type: 'text', text: { body: 'Reading replies…', preview_url: false } } });
	const b = telnyxBody({ from: US, to: ME, profileId: 'prof-1' }, { text: 'Read 4', buttons: [{ id: 'apply:b1', title: 'Apply plain confirms, please' }, { id: 'go:b1', title: 'Go through them' }] });
	assert.equal(b.messaging_profile_id, 'prof-1');
	assert.deepEqual(b.whatsapp_message, {
		type: 'interactive',
		interactive: {
			type: 'button',
			body: { text: 'Read 4' },
			action: {
				buttons: [
					{ type: 'reply', reply: { id: 'apply:b1', title: 'Apply plain confirms' } },
					{ type: 'reply', reply: { id: 'go:b1', title: 'Go through them' } }
				]
			}
		}
	});
	const four = telnyxBody({ from: US, to: ME }, { text: 'q', buttons: ['a', 'b', 'c', 'd'].map((id) => ({ id, title: id })) }).whatsapp_message as { interactive: { action: { buttons: unknown[] } } };
	assert.equal(four.interactive.action.buttons.length, 3, 'never more than three buttons');
	assert.equal((telnyxBody({ from: US, to: ME }, { text: 'x'.repeat(2000), buttons: [{ id: 'a', title: 'b' }] }).whatsapp_message as { interactive: { body: { text: string } } }).interactive.body.text.length, 1024);
	const list = telnyxBody({ from: US, to: ME }, { text: 'Which?', list: { button: 'Choose', rows: Array.from({ length: 12 }, (_, i) => ({ id: `r${i}`, title: `${i}. A venue with a long name indeed` })) } }).whatsapp_message as {
		interactive: { type: string; action: { button: string; sections: { rows: { id: string; title: string }[] }[] } };
	};
	assert.equal(list.interactive.type, 'list');
	assert.equal(list.interactive.action.button, 'Choose');
	assert.equal(list.interactive.action.sections[0].rows.length, 10, 'ten rows at most');
	assert.ok(list.interactive.action.sections[0].rows.every((r) => r.title.length <= 24));
});

test('the sender: the key in the header only, the message id back; a refusal says why, without the key', async () => {
	const seen: { url: string; init: RequestInit }[] = [];
	const ok = telnyxSender({ apiKey: 'KEY_test', from: US, fetch: (async (url: string, init: RequestInit) => (seen.push({ url, init }), Response.json({ data: { id: 'tx-1' } }))) as typeof fetch });
	assert.deepEqual(await ok.send(ME, { text: 'hi' }), { id: 'tx-1' });
	assert.equal(seen[0].url, 'https://api.telnyx.com/v2/messages/whatsapp');
	assert.equal((seen[0].init.headers as Record<string, string>).authorization, 'Bearer KEY_test');
	assert.ok(!String(seen[0].init.body).includes('KEY_test'), 'the key is never in the body');
	const refused = telnyxSender({ apiKey: 'KEY_test', from: US, fetch: (async () => Response.json({ errors: [{ code: '10004', title: 'Invalid source number' }] }, { status: 400 })) as typeof fetch });
	await assert.rejects(refused.send(ME, { text: 'hi' }), (e: Error) => /400 10004: Invalid source number/.test(e.message) && !e.message.includes('KEY_test'));
});

// ── the webhook: a command starts once, after it's stored ────────────────

const { publicKey, privateKey } = generateKeyPairSync('ed25519');
const key = (publicKey.export({ format: 'der', type: 'spki' }) as Buffer).toString('base64');
const ts = String(Math.floor(+NOW / 1000));
function memoryStore() {
	const rows: (ParsedMessage & { id: string; command?: string | null })[] = [];
	const store: InboxStore = {
		hasEvent: async (e) => rows.some((r) => r.eventId === e),
		findByRef: async (ref) => rows.find((r) => r.messageId === ref || r.wamid === ref) ?? null,
		insertMessage: async (m) => {
			const row = { ...m, id: `row-${rows.length + 1}` };
			rows.push(row);
			return row;
		},
		linkWaiting: async () => {},
		insertAccountEvent: async () => {}
	};
	return { store, rows };
}
const deliver = (store: InboxStore, json: unknown, started: CommandIn[], reviewPhone: string | null = ME) => {
	const raw = JSON.stringify(json);
	return handleTelnyx({ rawBody: raw, signature: sign(null, Buffer.from(`${ts}|${raw}`), privateKey).toString('base64'), timestamp: ts, publicKey: key, store, now: NOW, reviewPhone, onCommand: (c) => void started.push(c) });
};

test('the webhook: "review" is stored marked as a command and started once — a second delivery, or the same message under another event id, starts nothing', async () => {
	const { store, rows } = memoryStore();
	const started: CommandIn[] = [];
	assert.equal((await deliver(store, text('r1', 'Review '), started)).status, 200);
	assert.deepEqual(started, [{ command: 'review', messageId: 'row-1', buttonId: null }]);
	assert.equal(rows[0].command, 'review');
	assert.deepEqual((await deliver(store, text('r1', 'Review '), started)).body, { ok: true, outcome: 'duplicate_event' });
	const again = text('r1-b', 'Review ');
	again.data.payload.id = 'msg-r1'; // the WABA webhook's copy of the same message
	assert.deepEqual((await deliver(store, again, started)).body, { ok: true, outcome: 'duplicate_message' });
	assert.equal(started.length, 1, 'one message, one review');
	// An ordinary message from the same number: stored as today, no command.
	await deliver(store, text('r2', 'review please'), started);
	assert.equal(rows[1].command, null);
	// A tap: started with its button id.
	await deliver(store, tap('r3', 'apply:b9'), started);
	assert.deepEqual(started.at(-1), { command: 'apply', messageId: 'row-3', buttonId: 'apply:b9' });
	// No review number configured: nothing is a command.
	const quiet: CommandIn[] = [];
	await deliver(memoryStore().store, text('r4', 'review'), quiet, null);
	assert.equal(quiet.length, 0);
});

test('the webhook: a command that fails to start is logged; the reply is still a 200 (the message is stored)', async () => {
	const { store } = memoryStore();
	const lines: unknown[][] = [];
	const raw = JSON.stringify(text('f1', 'review'));
	const reply = await handleTelnyx({
		rawBody: raw, signature: sign(null, Buffer.from(`${ts}|${raw}`), privateKey).toString('base64'), timestamp: ts, publicKey: key, store, now: NOW, reviewPhone: ME,
		log: { error: (...a: unknown[]) => void lines.push(a), warn: () => {} },
		onCommand: () => {
			throw new Error('boom');
		}
	});
	assert.equal(reply.status, 200);
	assert.match(String(lines[0][0]), /command not started/);
});

test('the week a read is for: the one containing today; on a Sunday from 12:00 Kampala, the coming one', () => {
	const at = (iso: string) => readingWeek(new Date(iso));
	assert.equal(at('2026-12-21T00:00:00+03:00'), '2026-12-21'); // Monday, first minute
	assert.equal(at('2026-12-26T23:59:00+03:00'), '2026-12-21'); // Saturday night
	assert.equal(at('2026-12-27T06:30:00+03:00'), '2026-12-21'); // Sunday's morning job
	assert.equal(at('2026-12-27T11:59:59+03:00'), '2026-12-21');
	assert.equal(at('2026-12-27T12:00:00+03:00'), '2026-12-28'); // Sunday from noon: the coming week
	assert.equal(at('2026-12-27T23:59:00+03:00'), '2026-12-28');
	assert.equal(at('2026-12-27T09:30:00Z'), '2026-12-28'); // 12:30 in Kampala, given in UTC
	assert.equal(at('2027-01-03T13:00:00+03:00'), '2027-01-04'); // across the year
});
