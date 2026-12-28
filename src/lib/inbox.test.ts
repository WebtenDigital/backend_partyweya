// node --test src/lib/inbox.test.ts — the WhatsApp inbox's logic, in memory.
// No database: the store is a Map standing in for InboxMessage.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseEvent, type ParsedMessage } from './inbox/parse.ts';
import { ingestAccount, ingestMessage, type InboxStore } from './inbox/ingest.ts';
import { indexRegister, matchSender, ownNumberLink, type Register } from './inbox/match.ts';
import { threadOf, type Row } from './inbox/thread.ts';
import { actFill, asContactRole, organiserFill, PERSON_ROLES, roleWord, venueFill, venueWithNumber, whoLabel } from './inbox/who.ts';

const NOW = new Date('2026-12-13T10:00:00Z');
const US = '+256704398395';

// Fixtures in the shapes the coexistence docs show.
const received = (id: string, o: { msgId?: string; wamid?: string; from?: string; body?: object; ts?: string } = {}) => ({
	data: {
		id,
		event_type: 'message.received',
		occurred_at: '2026-12-13T09:00:00.000Z',
		payload: {
			id: o.msgId ?? `msg-${id}`,
			direction: 'inbound',
			from: { phone_number: o.from ?? '+256772123456' },
			to: US,
			received_at: '2026-12-13T09:00:01.000Z',
			body: { foreign_id: o.wamid ?? `wamid.${id}`, timestamp: o.ts ?? '1797152400', ...(o.body ?? { type: 'text', text: { body: 'Are you still listing us?' } }) }
		}
	}
});
const echo = (id: string, to: unknown = '+256772123456') => ({
	data: {
		id,
		event_type: 'message.echo',
		occurred_at: '2026-12-13T09:05:00.000Z',
		payload: { id: `msg-${id}`, direction: 'outbound', origin: 'whatsapp_business_app', from: { phone_number: US }, to, body: { foreign_id: `wamid.${id}`, timestamp: '1797152700', type: 'text', text: { body: 'Yes — what changed?' } } }
	}
});
const msg = (json: unknown) => parseEvent(json, NOW) as ParsedMessage;

/** InboxStore over memory, behaving as the database store does. */
function memoryStore() {
	const rows: (ParsedMessage & { id: string; editsMessageId: string | null; revokesMessageId: string | null })[] = [];
	const accounts: string[] = [];
	const store: InboxStore = {
		hasEvent: async (e) => rows.some((r) => r.eventId === e) || accounts.includes(e),
		findByRef: async (ref) => rows.find((r) => r.messageId === ref || r.wamid === ref) ?? null,
		insertMessage: async (m) => {
			const row = { ...m, id: `row-${rows.length + 1}` };
			rows.push(row);
			return row;
		},
		linkWaiting: async (id, refs) => {
			for (const r of rows) {
				if (r.kind === 'EDIT' && !r.editsMessageId && r.refersTo && refs.includes(r.refersTo)) r.editsMessageId = id;
				if (r.kind === 'REVOKE' && !r.revokesMessageId && r.refersTo && refs.includes(r.refersTo)) r.revokesMessageId = id;
			}
		},
		insertAccountEvent: async (a) => void accounts.push(a.eventId)
	};
	return { store, rows, accounts };
}

test('a received text: the contact is the sender; its own timestamp orders it', () => {
	const m = msg(received('e1', { from: '0772 123 456' }));
	assert.equal(m.type, 'message');
	assert.deepEqual([m.direction, m.contactPhone, m.kind, m.text], ['IN', '+256772123456', 'TEXT', 'Are you still listing us?']);
	assert.deepEqual([m.messageId, m.wamid], ['msg-e1', 'wamid.e1']);
	assert.equal(m.sentAt.toISOString(), '2026-12-13T09:00:00.000Z'); // body.timestamp, not arrival
});

test('an echo: the contact is the recipient, in whichever shape `to` comes', () => {
	for (const to of ['+256772123456', { phone_number: '+256772123456' }, [{ phone_number: '+256772123456', status: 'sent' }]]) {
		const m = msg(echo('e2', to));
		assert.deepEqual([m.direction, m.contactPhone], ['OUT_ECHO', '+256772123456']);
	}
});

test('media, voice notes and the general messaging shape are read; nothing is downloaded', () => {
	const img = msg(received('e3', { body: { type: 'image', image: { id: 'media-1', mime_type: 'image/jpeg', caption: 'New flyer' } } }));
	assert.deepEqual([img.kind, img.caption, img.mediaMeta], ['IMAGE', 'New flyer', { id: 'media-1', mime_type: 'image/jpeg', caption: 'New flyer' }]);
	assert.equal(msg(received('e4', { body: { type: 'audio', audio: { id: 'a', voice: true } } })).kind, 'VOICE');
	const mms = msg({ data: { id: 'e5', event_type: 'message.received', payload: { id: 'm5', from: { phone_number: '+256772123456' }, text: 'see pic', media: [{ url: 'https://x', content_type: 'image/png' }] } } });
	assert.deepEqual([mms.kind, mms.caption], ['IMAGE', 'see pic']);
});

test('a shared location: its coordinates (numbers or decimal strings, in range), and the place when one was shared', () => {
	// A place shared from the map: Meta's location object, passed through.
	const place = msg(received('loc1', { body: { type: 'location', location: { latitude: 0.335979, longitude: 32.5788914, name: 'Arrow’s Bar', address: 'Kira Rd, Kampala', url: 'https://x' } } }));
	assert.equal(place.kind, 'LOCATION');
	assert.equal(place.text, 'Arrow’s Bar, Kira Rd, Kampala');
	assert.deepEqual(place.location, { lat: 0.335979, lng: 32.5788914, name: 'Arrow’s Bar', address: 'Kira Rd, Kampala' });
	// A dropped pin ("send your current location"): coordinates only.
	const pin = msg(received('loc2', { body: { type: 'location', location: { latitude: '0.3476', longitude: '32.5825' } } }));
	assert.deepEqual([pin.kind, pin.text, pin.location], ['LOCATION', null, { lat: 0.3476, lng: 32.5825, name: null, address: null }]);
	// Unreadable or out of range: still a LOCATION, kept, but no coordinates — never offered as a pin.
	for (const location of [{ latitude: 'near Kira', longitude: 32.58 }, { latitude: 91, longitude: 32.58 }, { latitude: 0.33, longitude: -181 }, { latitude: 0.33 }, {}])
		assert.deepEqual([msg(received('loc3', { body: { type: 'location', location } })).kind, msg(received('loc3', { body: { type: 'location', location } })).location], ['LOCATION', null]);
	// No body.type, just body.location (the general messaging shape).
	assert.deepEqual(msg(received('loc4', { body: { location: { latitude: 0.33, longitude: 32.58 } } })).location, { lat: 0.33, lng: 32.58, name: null, address: null });
	// Anything else carries none.
	assert.equal(msg(received('loc5')).location, null);
});

test('what can’t be read is kept as UNPARSED — never dropped; other events are ignored, not stored', () => {
	assert.equal(msg(received('e6', { body: { type: 'interactive', interactive: { foo: 1 } } })).kind, 'UNPARSED');
	assert.equal(msg(received('e7', { from: 'not a number' })).kind, 'UNPARSED');
	assert.deepEqual(parseEvent({ data: { id: 'e8', event_type: 'message.delivered', payload: {} } }, NOW), { type: 'ignore', eventId: 'e8', eventType: 'message.delivered' });
	assert.equal(parseEvent({ data: { id: 'e8b', event_type: 'whatsapp.messages', payload: {} } }, NOW).type, 'ignore'); // the WABA webhook's copy
	assert.equal(parseEvent({ nope: true }, NOW).type, 'invalid');
	const acct = parseEvent({ data: { id: 'e9', event_type: 'whatsapp.account.update', occurred_at: '2026-12-13T08:00:00Z', payload: { waba_id: '1065', event: 'PARTNER_REMOVED' } } }, NOW);
	assert.deepEqual(acct.type === 'account' && [acct.wabaId, acct.event], ['1065', 'PARTNER_REMOVED']);
});

test('dedupe: the same event twice, and the same message under two event ids, store once', async () => {
	const { store, rows } = memoryStore();
	const first = received('evt-A', { msgId: 'msg-1', wamid: 'wamid.1' });
	assert.equal(await ingestMessage(store, msg(first), first), 'stored');
	assert.equal(await ingestMessage(store, msg(first), first), 'duplicate_event'); // Telnyx retried
	const again = received('evt-B', { msgId: 'msg-1', wamid: 'wamid.1' });
	assert.equal(await ingestMessage(store, msg(again), again), 'duplicate_message'); // the second webhook's copy
	const wamidOnly = received('evt-C', { msgId: 'msg-other', wamid: 'wamid.1' });
	assert.equal(await ingestMessage(store, msg(wamidOnly), wamidOnly), 'duplicate_message');
	assert.equal(rows.length, 1);
	const { store: s2, accounts } = memoryStore();
	const acct = { data: { id: 'acc-1', event_type: 'whatsapp.account.update', payload: { event: 'ACCOUNT_RECONNECTED' } } };
	const parsed = parseEvent(acct, NOW);
	assert.ok(parsed.type === 'account');
	assert.equal(await ingestAccount(s2, parsed, acct), 'stored');
	assert.equal(await ingestAccount(s2, parsed, acct), 'duplicate_event');
	assert.equal(accounts.length, 1);
});

test('an edit and a revoke link to their original — by Telnyx id or wamid — and in either order', async () => {
	const { store, rows } = memoryStore();
	const original = received('o', { msgId: 'msg-orig', wamid: 'wamid.orig' });
	await ingestMessage(store, msg(original), original);
	const edit = received('ed', { body: { type: 'edit', edit: { original_message_id: 'msg-orig', message: { type: 'text', text: { body: 'Actually 9pm, not 8' } } } } });
	await ingestMessage(store, msg(edit), edit);
	const e = rows.find((r) => r.eventId === 'ed')!;
	assert.deepEqual([e.kind, e.text, e.editsMessageId], ['EDIT', 'Actually 9pm, not 8', rows[0].id]);

	// A revoke naming the wamid, arriving BEFORE its original.
	const { store: s2, rows: r2 } = memoryStore();
	const revoke = received('rv', { body: { type: 'revoke', revoke: { original_message_id: 'wamid.late' } } });
	await ingestMessage(s2, msg(revoke), revoke);
	assert.equal(r2[0].revokesMessageId, null); // waiting
	const late = received('lt', { msgId: 'msg-late', wamid: 'wamid.late' });
	await ingestMessage(s2, msg(late), late);
	assert.equal(r2[0].revokesMessageId, r2[1].id); // linked when the original landed
});

test('the thread reads in message time: an edit replaces the text, a revoke reads as deleted, neither is a fresh message', () => {
	const row = (o: Partial<Row> & { id: string; sentAt: string }): Row => ({ kind: 'TEXT', direction: 'IN', text: null, caption: null, editsMessageId: null, revokesMessageId: null, reviewedAt: null, reviewNote: null, ...o });
	const shown = threadOf([
		row({ id: 'edit', kind: 'EDIT', text: 'Actually 9pm', editsMessageId: 'a', sentAt: '2026-12-13T09:02:00Z' }),
		row({ id: 'b', text: 'second', sentAt: '2026-12-13T09:01:00Z' }),
		row({ id: 'a', text: 'Starts 8pm', sentAt: '2026-12-13T09:00:00Z' }),
		row({ id: 'gone', kind: 'REVOKE', revokesMessageId: 'b', sentAt: '2026-12-13T09:03:00Z' }),
		row({ id: 'lonely', kind: 'REVOKE', sentAt: '2026-12-13T09:04:00Z' })
	]);
	assert.deepEqual(shown.map((s) => s.row.id), ['a', 'b', 'lonely']);
	assert.deepEqual([shown[0].text, shown[0].edited, shown[0].originalText], ['Actually 9pm', true, 'Starts 8pm']);
	assert.equal(shown[1].deleted, true);
	assert.equal(shown[2].orphan, true); // its original never came: still shown, as itself
});

test('matching: explicit contact wins; register numbers in any format; two matches are ambiguous; ignored hides', () => {
	const register: Register = {
		contacts: [
			{ phone: '+256700000001', label: null, person: 'Moses', personRole: 'BAND_LEADER', ignored: false, act: { id: 'clan', name: 'The Clan Band' }, venue: null, organiser: null },
			{ phone: '+256700000009', label: 'Mum', ignored: true, act: null, venue: null, organiser: null }
		],
		acts: [{ id: 'azawi', name: 'Azawi', phone: '0772 111 222' }],
		venues: [
			{ id: 'villa', name: 'The Villa', phones: ['0700 000 001', '256 772 333 444'], verifiedPhone: null },
			{ id: 'nex', name: 'Nexperie', phones: ['0772-555-666'], verifiedPhone: '0772555666' }
		],
		organisers: [{ id: 'yp', name: 'Yeffe Party', phone: '+256772333444' }],
		bookingLines: [{ phone: '0788 999 000', venueId: 'silo', venueName: 'Silo 15' }]
	};
	const ix = indexRegister(register);
	const m = (p: string) => matchSender(p, ix);
	const r1 = m('+256700000001'); // on The Villa too, but the explicit contact wins
	assert.deepEqual(r1.status === 'matched' && [r1.via, r1.candidate.name], ['contact', 'The Clan Band']);
	assert.deepEqual([r1.person, r1.personRole], ['Moses', 'BAND_LEADER']); // display only — the match is the same without it
	const r2 = m('+256772111222');
	assert.deepEqual(r2.status === 'matched' && [r2.candidate.type, r2.candidate.name], ['act', 'Azawi']);
	const r3 = m('+256772555666'); // verified and listed: one venue, once
	assert.deepEqual(r3.status === 'matched' && r3.candidate.name, 'Nexperie');
	const r4 = m('+256772333444');
	assert.deepEqual(r4.status === 'ambiguous' && r4.candidates.map((c) => c.name).sort(), ['The Villa', 'Yeffe Party']);
	const r5 = m('+256788999000');
	assert.deepEqual(r5.status === 'matched' && r5.candidate.label, 'booking line for Silo 15');
	assert.deepEqual(m('+256700000009'), { status: 'ignored', label: 'Mum', person: null, personRole: null });
	assert.deepEqual(m('+256799999999'), { status: 'unknown', label: null, person: null, personRole: null });
	// Read-time: a phone added to an act later re-labels old messages.
	const later = indexRegister({ ...register, acts: [...register.acts, { id: 'new', name: 'New Act', phone: '0799 999 999' }] });
	assert.equal((matchSender('+256799999999', later) as { candidate: { name: string } }).candidate.name, 'New Act');
});

test('"edit who" attaches a match on a record’s own number — never a booking line, an explicit link, an ambiguous or unknown number', () => {
	const register: Register = {
		contacts: [{ phone: '+256700000001', label: null, ignored: false, act: { id: 'clan', name: 'The Clan Band' }, venue: null, organiser: null }],
		acts: [{ id: 'azawi', name: 'Azawi', phone: '0772 111 222' }],
		venues: [{ id: 'villa', name: 'The Villa', phones: ['0700 000 002', '256 772 333 444'], verifiedPhone: null }],
		organisers: [{ id: 'yp', name: 'Yeffe Party', phone: '0700 000 003' }, { id: 'two', name: 'Two', phone: '+256772333444' }],
		bookingLines: [{ phone: '0788 999 000', venueId: 'silo', venueName: 'Silo 15' }]
	};
	const ix = indexRegister(register);
	const link = (p: string) => ownNumberLink(matchSender(p, ix));
	assert.deepEqual(link('+256772111222'), { venueId: null, actId: 'azawi', organiserId: null });
	assert.deepEqual(link('+256700000002'), { venueId: 'villa', actId: null, organiserId: null });
	assert.deepEqual(link('+256700000003'), { venueId: null, actId: null, organiserId: 'yp' });
	assert.equal(link('+256788999000'), null); // a booking line: still "This is them"
	assert.equal(link('+256700000001'), null); // already attached by hand
	assert.equal(link('+256772333444'), null); // ambiguous: the venue and an organiser
	assert.equal(link('+256799999999'), null); // unknown
});

// ─── Who on the number ─────────────────────────────────────────────────────

test('the label: TYPE · PERSON, ROLE — or less, as much as we know', () => {
	assert.equal(whoLabel('Act', 'Moses', 'MANAGER'), 'ACT · MOSES, MANAGER');
	assert.equal(whoLabel('Venue', 'Sarah', 'OWNER'), 'VENUE · SARAH, OWNER');
	assert.equal(whoLabel('Act', 'Peter', null), 'ACT · PETER');
	assert.equal(whoLabel('Act', null, null), 'ACT'); //  unchanged from before
	assert.equal(whoLabel('Act', '  ', null), 'ACT');
	assert.equal(whoLabel('Act', 'Moses', 'BAND_LEADER'), 'ACT · MOSES, BAND LEADER');
	assert.deepEqual(PERSON_ROLES.map(roleWord), ['manager', 'owner', 'marketing', 'promoter', 'host', 'band leader', 'member', 'agent']);
});

test('saving onto an act copies the person only where the act’s contact is empty', () => {
	const moses = { person: 'Moses', personRole: 'BAND_LEADER' };
	assert.deepEqual(actFill({ contactName: null }, moses), { contactName: 'Moses' });
	assert.deepEqual(actFill({ contactName: '' }, moses), { contactName: 'Moses' });
	assert.deepEqual(actFill({ contactName: 'Jude' }, moses), {}); // never over a filled field
	assert.deepEqual(actFill({ contactName: null }, { person: null, personRole: 'MANAGER' }), {});
});

test('onto a venue or organiser: name and role each only if empty — and only a role the record can hold', () => {
	const sarah = { person: 'Sarah', personRole: 'OWNER' };
	assert.deepEqual(venueFill({ contactName: null, contactRole: null }, sarah), { contactName: 'Sarah', contactRole: 'OWNER' });
	assert.deepEqual(venueFill({ contactName: 'Ann', contactRole: null }, sarah), { contactRole: 'OWNER' });
	assert.deepEqual(venueFill({ contactName: null, contactRole: 'MANAGER' }, sarah), { contactName: 'Sarah' });
	assert.deepEqual(venueFill({ contactName: 'Ann', contactRole: 'MANAGER' }, sarah), {});
	// A band leader, member or agent is never written into a venue's (or organiser's) contactRole.
	for (const role of ['BAND_LEADER', 'MEMBER', 'AGENT']) {
		assert.equal(asContactRole(role), null);
		assert.deepEqual(venueFill({ contactName: null, contactRole: null }, { person: 'Moses', personRole: role }), { contactName: 'Moses' });
		assert.deepEqual(organiserFill({ contactName: null, role: null }, { person: 'Moses', personRole: role }), { contactName: 'Moses' });
	}
	assert.deepEqual(organiserFill({ contactName: null, role: null }, { person: 'Eve', personRole: 'PROMOTER' }), { contactName: 'Eve', role: 'PROMOTER' });
	assert.deepEqual(organiserFill({ contactName: 'Eve', role: 'HOST' }, { person: 'Zed', personRole: 'PROMOTER' }), {});
});

test('a venue gains the number only if it isn’t listed; whatsapp only when it had none', () => {
	assert.deepEqual(venueWithNumber({ phones: [] }, '+256772123456'), { phones: ['+256772123456'], whatsapp: true });
	assert.deepEqual(venueWithNumber({ phones: ['0700 111 222'] }, '+256772123456'), { phones: ['0700 111 222', '+256772123456'] });
	assert.equal(venueWithNumber({ phones: ['0772 123 456'] }, '+256772123456'), null); // already there, in another format
});

