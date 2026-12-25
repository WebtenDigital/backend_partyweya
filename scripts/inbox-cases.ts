// The stage-2 test cases (built from the real replies of the week of 21 Dec
// 2026), as inbox data: the senders attached to the register's acts and
// venues, their messages, a couple of stored flyers — and the nights the
// cases need billed, added only where the register doesn't already have them.
// Used by scripts/seed-inbox-dev.ts (dev only) and by the mocked tests
// (tests/suggest.db.test.ts, inside a rolled-back transaction).
//
// Every row it makes is marked: phones +9992000000NN (no country), message
// event ids "seed-s2-…", nights and venues "seed-s2-…" — so clearCases()
// takes exactly these away and nothing else.

import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import type { Tx } from '../src/lib/server/db.ts';
import { parsePrices } from '../src/lib/build/import.ts';

export const WEEK = '2026-12-21';
const day = (i: number) => {
	const d = new Date(`${WEEK}T00:00:00Z`);
	d.setUTCDate(d.getUTCDate() + i);
	return d.toISOString().slice(0, 10);
};
/** A Kampala time in the week's window: day -1 is the Sunday before. */
const at = (i: number, hhmm: string) => new Date(`${day(i)}T${hhmm}:00+03:00`);

export const PHONE = {
	vipi: '+999200000001',
	zawee: '+999200000002',
	quintet: '+999200000003',
	maestroz: '+999200000004',
	pearl: '+999200000005',
	lysha: '+999200000006',
	gang: '+999200000007',
	badabing: '+999200000008',
	collector: '+999200000009',
	// The fixes from the first production run (21 Dec): tiered prices, a table price, one new venue spelled two ways, a town.
	tiers: '+999200000010',
	tables: '+999200000011',
	jayden: '+999200000012',
	jaiden: '+999200000013',
	arrows: '+999200000014',
	// A confirm carries its details (22 Dec): tiers with a confirm, an off night with a price, an act's price where one is on file.
	festive: '+999200000015',
	offprice: '+999200000016',
	venueprice: '+999200000017'
} as const;
export const SEED_PHONES = Object.values(PHONE);

const FIXTURES = new URL('./fixtures/inbox/', import.meta.url);
export const flyerFile = (name: string) => readFileSync(new URL(`${name}.jpg`, FIXTURES));

type Msg =
	| { from: 'us' | 'them'; at: Date; text: string; edit?: { at: Date; text: string } }
	| { from: 'them'; at: Date; kind: 'VOICE' }
	| { from: 'them'; at: Date; flyer: string; caption?: string };

interface Case {
	key: keyof typeof PHONE;
	contact: { act?: string; venue?: string; collector?: boolean; person: string | null; role: string | null; label?: string };
	messages: Msg[];
	/** Nights the case needs the register to bill: [act, venue, ISO day 1–7, start, price on file]. Made as one-offs only if missing. */
	billed?: [string, string, number, string | null, string?][];
	/** Venues the case needs in the register: [name, zone]. Made (marked seed-s2-) only if no venue has that exact name. */
	venues?: [string, string][];
}

const ASK = 'Hi, it’s PartyWeya 👋 What’s your programme this week?';

export const CASES: Case[] = [
	{
		key: 'vipi',
		contact: { act: 'Vipi Band', person: 'Vipi', role: 'BAND_LEADER' },
		messages: [
			{ from: 'us', at: at(-1, '17:00'), text: ASK },
			{
				from: 'them',
				at: at(0, '09:12'),
				text: 'Wednesday – The Villa, Bukoto 9:30pm\nThursday – Georgia Hotel 9pm\nFriday – Moritz Lounge 9pm\nSaturday – Xanda Lounge 9:30pm\nSunday – Afro Club Kasangati 8:30pm',
				// Edited a minute later: Sunday is 8pm. Only the latest text counts.
				edit: { at: at(0, '09:13'), text: 'Wednesday – The Villa, Bukoto 9:30pm\nThursday – Georgia Hotel 9pm\nFriday – Moritz Lounge 9pm\nSaturday – Xanda Lounge 9:30pm\nSunday – Afro Club Kasangati 8pm' }
			}
		],
		billed: [
			['Vipi Band', 'Isabella', 2, '21:30'],
			['Vipi Band', 'Georgia Hotel', 4, '21:00'],
			['Vipi Band', 'Moritz Lounge', 5, '21:00'],
			['Vipi Band', 'Xanda Lounge', 6, '21:30'],
			['Vipi Band', 'Afro Club Kasangati', 7, '20:30']
		]
	},
	{
		key: 'zawee',
		contact: { act: 'Zawee Band', person: 'Zawee', role: 'BAND_LEADER' },
		messages: [
			{ from: 'us', at: at(-1, '17:01'), text: ASK },
			{
				from: 'them',
				at: at(0, '10:40'),
				text: 'Tuesday – Fyesta Seeta\nWednesday – Souvenir Kira\nThursday – Xmas Eve Kurax Kyanja\nFriday – Xmas (Pending) confirmation\nSaturday – Great Habib Buwate\nSunday – Happy Boys Kawempe'
			},
			{ from: 'them', at: at(0, '10:42'), kind: 'VOICE' }
		],
		billed: [
			['Zawee Band', 'Fyesta Lounge', 2, '22:00'],
			['Zawee Band', 'Souvenir Lounge', 3, '22:00'],
			['Zawee Band', 'Kurax Lounge', 4, '22:00'],
			['Zawee Band', 'Hamikaz Lounge', 5, '22:00'],
			['Zawee Band', 'Swings Bar & Grill', 6, '22:00'],
			['Zawee Band', 'Happy Boys - Kawempe', 7, '22:00']
		]
	},
	{
		key: 'quintet',
		contact: { act: 'Quintet Band', person: 'Joe', role: 'BAND_LEADER' },
		messages: [
			{ from: 'us', at: at(-1, '17:02'), text: ASK },
			{ from: 'them', at: at(1, '08:05'), text: 'Friday Xmas brunch at hotel 360 Ndejje 3pm–6pm\nFriday night Afro Club Kasangati 10pm' }
		]
	},
	{
		key: 'maestroz',
		contact: { act: 'D Maestroz Band', person: 'Denis', role: 'BAND_LEADER' },
		messages: [
			{ from: 'us', at: at(-1, '17:03'), text: ASK },
			{ from: 'them', at: at(0, '12:30'), text: 'Friday – Christmas at the Villa – Kenneth Mugabi' }
		],
		billed: [['D Maestroz Band', 'The Villa', 5, null]]
	},
	{
		key: 'pearl',
		contact: { act: 'Pearl Music Band', person: 'Pearl', role: 'BAND_LEADER' },
		messages: [
			{ from: 'us', at: at(-1, '17:04'), text: ASK },
			{ from: 'them', at: at(0, '14:15'), text: 'We have Mesach Semakula on Tuesday of 29th at Nomad Kampala' }
		],
		billed: [['Pearl Music Band', 'Nomad Kampala', 2, '22:00']]
	},
	{
		key: 'lysha',
		contact: { act: 'Lysha N Band', person: 'Lysha', role: 'BAND_LEADER' },
		messages: [
			{ from: 'us', at: at(-1, '17:05'), text: ASK },
			{ from: 'them', at: at(0, '11:00'), flyer: 'lysha-1' },
			{ from: 'them', at: at(0, '11:00'), flyer: 'lysha-2' },
			{ from: 'them', at: at(0, '11:01'), flyer: 'lysha-3' },
			{ from: 'them', at: at(0, '11:01'), flyer: 'lysha-4' },
			{ from: 'them', at: at(0, '11:02'), flyer: 'lysha-5' },
			{ from: 'them', at: at(0, '11:02'), flyer: 'lysha-6' },
			{ from: 'them', at: at(0, '11:04'), text: 'Tuesday Sheraton kla Equator bar 8–11pm' },
			{ from: 'them', at: at(0, '11:05'), text: '31st Méditerranéo kololo 7–10pm' }
		],
		billed: [['Lysha N Band', 'Sheraton Equator Bar', 2, '19:30']]
	},
	{
		key: 'gang',
		contact: { act: 'The Gang Band', person: 'Ronnie', role: 'BAND_LEADER' },
		messages: [
			{ from: 'us', at: at(-1, '17:06'), text: ASK },
			{ from: 'them', at: at(-1, '22:50'), text: 'By morning.' }
		]
	},
	{
		key: 'badabing',
		// Attached to the venue, but nobody named on the number: its word can only add leads.
		contact: { venue: 'Bada Bing', person: null, role: null },
		messages: [
			{ from: 'us', at: at(-1, '17:07'), text: 'I need the program for this week please 🙏' },
			{ from: 'them', at: at(0, '16:20'), text: 'Friday Christmas party with DJ Shiru from 8pm, Saturday karaoke night. Free entry both days' }
		]
	},
	{
		key: 'collector',
		contact: { collector: true, person: null, role: null, label: 'YSM (seed)' },
		messages: [{ from: 'them', at: at(0, '19:30'), flyer: 'collector-1', caption: 'Saw this on Instagram' }]
	},
	{
		// A venue attached with a person, pricing its own night in tiers: one row per tier, the adults' the headline.
		key: 'tiers',
		contact: { venue: 'Kirabo Family Gardens', person: 'Grace', role: 'MANAGER' },
		messages: [
			{ from: 'us', at: at(-1, '17:08'), text: ASK },
			{ from: 'them', at: at(1, '09:30'), text: 'Saturday Boxing Day family fun from 2pm. Adults 125K; Kids (4-10yrs) 75K' }
		],
		venues: [['Kirabo Family Gardens', 'MUNYONYO']],
		billed: [['Ekyalo Band', 'Kirabo Family Gardens', 6, '14:00']]
	},
	{
		// The table's price is a table's, never the entry.
		key: 'tables',
		contact: { act: 'Nkuba Band', person: 'Moses', role: 'BAND_LEADER' },
		messages: [
			{ from: 'us', at: at(-1, '17:09'), text: ASK },
			{ from: 'them', at: at(1, '10:15'), text: 'Friday – Club Silk 10pm. Entry 20k, table of 8 300k' }
		]
	},
	{
		// Two senders, one new venue, two spellings: one venue.
		key: 'jayden',
		contact: { act: 'Ssese Band', person: 'Brian', role: 'BAND_LEADER' },
		messages: [
			{ from: 'us', at: at(-1, '17:10'), text: ASK },
			{ from: 'them', at: at(1, '11:00'), text: 'Sunday – Jayden Leisure Gardens 4pm' }
		]
	},
	{
		key: 'jaiden',
		contact: { act: 'Kabaka Strings', person: 'Sarah', role: 'BAND_LEADER' },
		messages: [
			{ from: 'us', at: at(-1, '17:11'), text: ASK },
			{ from: 'them', at: at(1, '11:20'), text: 'Saturday Jaiden Leisure Garden 8pm' }
		]
	},
	{
		// A town beside the name outranks a near match: Arrow's Bar is in Kampala, "Arrows bar Hoima" isn't.
		key: 'arrows',
		contact: { act: 'Ndere Groove', person: 'Paul', role: 'BAND_LEADER' },
		messages: [
			{ from: 'us', at: at(-1, '17:12'), text: ASK },
			{ from: 'them', at: at(1, '12:00'), text: 'Friday – Arrow’s bar 9pm\nSaturday – Arrows bar Hoima 9pm' }
		],
		venues: [["Arrow's Bar", 'KOLOLO']]
	},
	{
		// An act confirms a night and gives its price in tiers, in one message: one suggestion, Confirm with both tiers.
		key: 'festive',
		contact: { act: 'Nsimbi Band', person: 'Rebecca', role: 'BAND_LEADER' },
		messages: [
			{ from: 'us', at: at(-1, '17:13'), text: ASK },
			{ from: 'them', at: at(1, '13:00'), text: 'Sunday – Festive Sunday Dinner at Protea Skyz from 6pm. Adults 125K; Kids (4-10yrs) 75K' }
		],
		billed: [['Nsimbi Band', 'Protea Skyz', 7, '18:00']]
	},
	{
		// Off this week, with a price in the same message: Off only; the price is a note.
		key: 'offprice',
		contact: { act: 'Sabasaba Band', person: 'Ivan', role: 'BAND_LEADER' },
		messages: [
			{ from: 'us', at: at(-1, '17:14'), text: ASK },
			{ from: 'them', at: at(1, '14:00'), text: 'Sorry, Saturday at Kiwa Lounge is off this week. Entry was going to be 20K' }
		],
		billed: [['Sabasaba Band', 'Kiwa Lounge', 6, '21:00']]
	},
	{
		// An act's price where the venue's is already on file for that date: the venue's stands, and Wednesday calls.
		key: 'venueprice',
		contact: { act: 'Kigozi Band', person: 'Joel', role: 'BAND_LEADER' },
		messages: [
			{ from: 'us', at: at(-1, '17:15'), text: ASK },
			{ from: 'them', at: at(1, '15:00'), text: 'Friday – Mama Mia Lounge 9pm, entry 20k' }
		],
		billed: [['Kigozi Band', 'Mama Mia Lounge', 5, '21:00', 'Entry 30K']]
	}
];

const findVenue = (db: Tx, name: string) => db.venue.findFirst({ where: { name: { equals: name, mode: 'insensitive' } }, select: { id: true, name: true } });
const findAct = (db: Tx, name: string) => db.act.findFirst({ where: { name: { equals: name, mode: 'insensitive' } }, select: { id: true, name: true } });

/** A night billing `act` at `venue` that ISO weekday this week: the register's, or a one-off made here. */
async function ensureBilled(db: Tx, act: string, venueName: string, isoDay: number, start: string | null, made: string[], price?: string) {
	const venue = (await findVenue(db, venueName)) ?? (await db.venue.create({ data: { id: `seed-s2-${slug(venueName)}`, name: venueName }, select: { id: true, name: true } }));
	const date = day(isoDay - 1);
	const standing = await db.residency.findFirst({ where: { venueId: venue.id, active: true, dayOfWeek: isoDay, lineup: { has: act } }, select: { id: true } });
	const dated = await db.occurrence.findFirst({ where: { venueId: venue.id, date: new Date(`${date}T00:00:00Z`), lineup: { has: act }, status: { not: 'CANCELLED' } }, select: { id: true } });
	if (standing || dated) return;
	const id = `seed-s2-${slug(act)}-${slug(venueName)}`;
	await db.occurrence.create({
		data: { id, venueId: venue.id, date: new Date(`${date}T00:00:00Z`), eventName: `${act} at ${venue.name}`, category: 'LIVE_BAND', register: 'SOCIAL', startTime: start, lineup: [act] }
	});
	// A price already on file for the date (the venue's word, say).
	for (const [sortOrder, p] of (price ? parsePrices(price).prices : []).entries())
		await db.price.create({ data: { occurrenceId: id, label: p.label, amount: p.amount, timing: p.timing, perTable: p.perTable, seats: p.seats, sortOrder } });
	made.push(`${act} at ${venue.name}, ${date}${price ? ` (${price} on file)` : ''}`);
}
const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

export interface Seeded {
	messages: number;
	flyers: { messageId: string; storagePath: string; bytes: Uint8Array }[];
	nightsMade: string[];
}

/**
 * Seeds every case. Acts and venues are the register's (made only if
 * missing); each case's billed nights are ensured. Flyers get InboxMedia rows
 * (STORED) pointing at their sha256 path; the caller uploads the bytes.
 */
export async function seedCases(db: Tx): Promise<Seeded> {
	const out: Seeded = { messages: 0, flyers: [], nightsMade: [] };
	let n = 0;
	for (const c of CASES) {
		const phone = PHONE[c.key];
		const act = c.contact.act ? ((await findAct(db, c.contact.act)) ?? (await db.act.create({ data: { id: `seed-s2-${slug(c.contact.act)}`, name: c.contact.act }, select: { id: true, name: true } }))) : null;
		const venue = c.contact.venue ? ((await findVenue(db, c.contact.venue)) ?? (await db.venue.create({ data: { id: `seed-s2-${slug(c.contact.venue)}`, name: c.contact.venue }, select: { id: true, name: true } }))) : null;
		for (const [name, zone] of c.venues ?? [])
			if (!(await findVenue(db, name))) await db.venue.create({ data: { id: `seed-s2-${slug(name)}`, name, zoneName: zone, areas: [] } });
		await db.inboxContact.create({
			data: {
				phone,
				actId: act?.id ?? null,
				venueId: venue?.id ?? null,
				collector: !!c.contact.collector,
				person: c.contact.person,
				personRole: c.contact.role as never,
				label: c.contact.label ?? null
			}
		});
		for (const [a, v, d, start, price] of c.billed ?? []) await ensureBilled(db, a, v, d, start, out.nightsMade, price);
		for (const m of c.messages) {
			const id = `seed-s2-${++n}`;
			const base = { telnyxEventId: id, contactPhone: phone, sentAt: m.at, receivedAt: m.at, raw: { seed: true } };
			if ('text' in m) {
				const made = await db.inboxMessage.create({
					data: { ...base, direction: m.from === 'us' ? 'OUT_ECHO' : 'IN', eventType: m.from === 'us' ? 'message.echo' : 'message.received', kind: 'TEXT', text: m.text }
				});
				if (m.edit)
					await db.inboxMessage.create({
						data: { ...base, telnyxEventId: `${id}-edit`, sentAt: m.edit.at, receivedAt: m.edit.at, direction: 'IN', eventType: 'message.received', kind: 'EDIT', text: m.edit.text, editsMessageId: made.id }
					});
			} else if ('kind' in m) {
				await db.inboxMessage.create({ data: { ...base, direction: 'IN', eventType: 'message.received', kind: 'VOICE' } });
			} else {
				const bytes = new Uint8Array(flyerFile(m.flyer));
				const sha256 = createHash('sha256').update(bytes).digest('hex');
				const storagePath = `sha256/${sha256}.jpg`;
				const made = await db.inboxMessage.create({
					data: { ...base, direction: 'IN', eventType: 'message.received', kind: 'IMAGE', caption: m.caption ?? null, mediaMeta: { seed: m.flyer } }
				});
				await db.inboxMedia.create({
					data: { messageId: made.id, storagePath, mimeType: 'image/jpeg', bytes: bytes.length, sha256, width: 540, height: 720, status: 'STORED', storedAt: m.at, expiresAt: new Date(+m.at + 90 * 864e5), attempts: 1 }
				});
				out.flyers.push({ messageId: made.id, storagePath, bytes });
			}
			out.messages++;
		}
	}
	return out;
}

/**
 * For the tests only, inside their rolled-back transaction: clears the dated
 * rows already on the dates the cases bill (the register's, not the seed's),
 * so each case starts from its standing night as the seed describes it. A
 * leftover from trying things by hand on dev (an Apply that confirmed a time,
 * say) would otherwise change what the read is expected to suggest. Never
 * call it outside a transaction that's rolled back: it deletes register rows.
 */
export async function resetBilledDates(db: Tx) {
	const ids: string[] = [];
	for (const c of CASES)
		for (const [, venueName, isoDay] of c.billed ?? []) {
			const venue = await findVenue(db, venueName);
			if (!venue) continue;
			const rows = await db.occurrence.findMany({ where: { venueId: venue.id, date: new Date(`${day(isoDay - 1)}T00:00:00Z`), id: { not: { startsWith: 'seed-s2-' } } }, select: { id: true } });
			ids.push(...rows.map((r) => r.id));
		}
	if (!ids.length) return [];
	// What points at them without cascading goes first; prices, perks, visits and reminders cascade.
	await db.inboxSuggestion.deleteMany({ where: { occurrenceId: { in: ids } } });
	await db.inboxSettlement.deleteMany({ where: { occurrenceId: { in: ids } } });
	await db.dateOff.deleteMany({ where: { occurrenceId: { in: ids } } });
	await db.publication.deleteMany({ where: { occurrenceId: { in: ids } } });
	await db.occurrence.deleteMany({ where: { id: { in: ids } } });
	return ids;
}

/** Takes away everything seedCases made (and what the cases' reads and applies left), nothing else. */
export async function clearCases(db: Tx) {
	const phones = [...SEED_PHONES];
	await db.inboxSuggestion.deleteMany({ where: { contactPhone: { in: phones } } });
	await db.inboxSuggestionRun.deleteMany({ where: { contactPhone: { in: phones } } });
	await db.inboxSettlement.deleteMany({ where: { senderPhone: { in: phones } } });
	await db.inboxMessage.updateMany({ where: { telnyxEventId: { startsWith: 'seed-s2-' } }, data: { editsMessageId: null } });
	await db.inboxMessage.deleteMany({ where: { telnyxEventId: { startsWith: 'seed-s2-' } } }); // media goes with them
	await db.inboxContact.deleteMany({ where: { phone: { in: phones } } });
	await db.occurrence.deleteMany({ where: { OR: [{ id: { startsWith: 'seed-s2-' } }, { venueId: { startsWith: 'seed-s2-' } }] } });
	await db.residency.deleteMany({ where: { venueId: { startsWith: 'seed-s2-' } } });
	await db.venue.deleteMany({ where: { id: { startsWith: 'seed-s2-' } } });
}
