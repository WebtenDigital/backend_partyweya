// The step-2 test cases (the WhatsApp review's [Go through them]), built from
// the list of tonight's open suggestions for the week of 28 Dec 2026 — not read
// from production. Nine senders: their messages and flyers, and the nights
// the list needs that the dev register doesn't have (made as one-offs, only
// if missing). For the mocked tests only (tests/waflow.db.test.ts), inside a
// rolled-back transaction.
//
// What the fake model is to return for each sender is in the test; together
// they make the list's 22 open suggestions:
//   Revamp Band          "Same"                     5 confirms (the "same" rule: EXACT, no call)
//   Vanessa and the Band "Same apart from 30th Dec"  3 confirms (LIKELY) + Off Wed 30 Dec Pearl Liquors (EXACT)
//   Lysha N Band         31 Dec Mediterraneo, 1 Jan Protea Skyz: 2 confirms (LIKELY); "Tonight" on 27 Dec, a note
//   D Maestroz Band      Sun 3 Jan Happy Boys - Nakulabye: 1 add (LIKELY); two NYE flyers, two prices: a note
//   The Gang Band        Thu 31 Dec Palms Arena, Namugongo - off Serwanga Musoke Rd (not in the register) — register has Naguru Gardens: add + its UNSURE off
//   Yeffe Band           Thu 31 Dec Kebab House 18:00 — register has Arrow's Bar that night, billing Abeeka Band: 1 add
//   Zawee Band           "Let me share", nothing sent: a note
//   ROMANNI (collector)  4 flyers waiting for Lead / Skip; "Thee Unnamed Band no longer plays at Infinity Hotel": a note
//   Flyers (collector)   3 flyers waiting for Lead / Skip
// The list doesn't say whose the 7 flyer leads were: they're the collectors' here.
//
// Every row it makes is marked: phones +9992000001NN, message event ids and
// nights "seed-s2b-…" — so clearCases28() takes exactly these away.

import { createHash } from 'node:crypto';
import type { Tx } from '../src/lib/server/db.ts';
import { flyerFile } from './inbox-cases.ts';

export const WEEK28 = '2026-12-28';
const day = (i: number) => {
	const d = new Date(`${WEEK28}T00:00:00Z`);
	d.setUTCDate(d.getUTCDate() + i);
	return d.toISOString().slice(0, 10);
};
/** A Kampala time in the week's window: day -1 is Sunday 27 Dec, when the week's message goes out. */
export const at28 = (i: number, hhmm: string) => new Date(`${day(i)}T${hhmm}:00+03:00`);

export const PHONE28 = {
	revamp: '+999200000101',
	vanessa: '+999200000102',
	lysha: '+999200000103',
	maestroz: '+999200000104',
	gang: '+999200000105',
	yeffe: '+999200000106',
	zawee: '+999200000107',
	romanni: '+999200000108',
	flyers: '+999200000109'
} as const;
export const SEED_PHONES28 = Object.values(PHONE28);

type Msg = { from: 'us' | 'them'; at: Date; text: string } | { from: 'them'; at: Date; flyer: string; caption?: string };
interface Case {
	key: keyof typeof PHONE28;
	contact: { act?: string; collector?: boolean; person: string | null; role: string | null; label?: string };
	messages: Msg[];
	/** [act, venue, date, start]: a one-off billing the act, made only if no night bills it there that date. */
	billed?: [string, string, string, string | null][];
}

export const ASK28 = 'Hi, it’s PartyWeya 👋 What’s your programme this week (28 Dec – 3 Jan)?';
const ask = (m: string): Msg => ({ from: 'us', at: at28(-1, m), text: ASK28 });

export const CASES28: Case[] = [
	{ key: 'revamp', contact: { act: 'Revamp Band', person: 'Ronnie', role: 'BAND_LEADER' }, messages: [ask('17:00'), { from: 'them', at: at28(-1, '19:10'), text: 'Same 👍' }] },
	{
		key: 'vanessa',
		contact: { act: 'Vanessa and the Band', person: 'Vanessa', role: 'BAND_LEADER' },
		messages: [ask('17:01'), { from: 'them', at: at28(0, '10:00'), text: 'Same apart from 30th Dec' }, { from: 'them', at: at28(0, '10:01'), text: 'We’re off on the 30th, Pearl Liquors has a private party' }]
	},
	{
		key: 'lysha',
		contact: { act: 'Lysha N Band', person: 'Lysha', role: 'BAND_LEADER' },
		messages: [{ from: 'them', at: at28(-1, '09:00'), text: 'Tonight ONOMO from 8pm' }, ask('17:02'), { from: 'them', at: at28(0, '12:00'), text: '31st Mediterraneo\n1st Jan Protea Skyz' }],
		billed: [
			['Lysha N Band', 'Mediterraneo', day(3), '21:00'],
			['Lysha N Band', 'Protea Skyz Hotel', day(4), '21:00']
		]
	},
	{
		key: 'maestroz',
		contact: { act: 'D Maestroz Band', person: 'Moses', role: 'BAND_LEADER' },
		messages: [
			ask('17:03'),
			{ from: 'them', at: at28(0, '13:00'), text: 'Sunday 3rd we are at Happy Boys Nakulabye' },
			{ from: 'them', at: at28(0, '13:01'), flyer: 'lysha-5', caption: 'NYE Protea Skyz 50K' },
			{ from: 'them', at: at28(0, '13:02'), flyer: 'lysha-6', caption: 'NYE Protea Skyz 80K' }
		]
	},
	{
		key: 'gang',
		contact: { act: 'The Gang Band', person: 'Gerald', role: 'BAND_LEADER' },
		messages: [ask('17:04'), { from: 'them', at: at28(0, '14:00'), text: 'Thursday 31st Palms Arena, Namugongo - off Serwanga Musoke Rd 9pm' }],
		billed: [['The Gang Band', 'Naguru Gardens', day(3), '21:00']]
	},
	{ key: 'yeffe', contact: { act: 'Yeffe Band', person: 'Yeffe', role: 'BAND_LEADER' }, messages: [ask('17:05'), { from: 'them', at: at28(0, '15:00'), text: 'Thursday 31st Kebab House 6pm' }] },
	{ key: 'zawee', contact: { act: 'Zawee Band', person: 'Zawee', role: 'BAND_LEADER' }, messages: [ask('17:06'), { from: 'them', at: at28(0, '16:00'), text: 'Let me share' }] },
	{
		key: 'romanni',
		contact: { collector: true, person: 'ROMANNI', role: null, label: 'ROMANNI' },
		messages: [
			{ from: 'them', at: at28(0, '18:00'), flyer: 'lysha-1' },
			{ from: 'them', at: at28(0, '18:01'), flyer: 'lysha-2' },
			{ from: 'them', at: at28(0, '18:02'), flyer: 'lysha-3' },
			{ from: 'them', at: at28(0, '18:03'), flyer: 'lysha-4' },
			{ from: 'them', at: at28(0, '18:05'), text: 'Thee Unnamed Band no longer plays at Infinity Hotel' }
		]
	},
	{
		key: 'flyers',
		contact: { collector: true, person: null, role: null, label: 'Flyers' },
		messages: [
			{ from: 'them', at: at28(1, '09:00'), flyer: 'collector-1', caption: 'Saw this on Instagram' },
			{ from: 'them', at: at28(1, '09:01'), flyer: 'lysha-5' },
			{ from: 'them', at: at28(1, '09:02'), flyer: 'lysha-6' }
		]
	}
];

const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
const findVenue = (db: Tx, name: string) => db.venue.findFirst({ where: { name: { equals: name, mode: 'insensitive' } }, select: { id: true, name: true } });
const findAct = (db: Tx, name: string) => db.act.findFirst({ where: { name: { equals: name, mode: 'insensitive' } }, select: { id: true, name: true } });
const asDate = (d: string) => new Date(`${d}T00:00:00Z`);

export interface Seeded28 {
	flyers: { messageId: string; storagePath: string; bytes: Uint8Array }[];
	nightsMade: string[];
}

export async function seedCases28(db: Tx): Promise<Seeded28> {
	const out: Seeded28 = { flyers: [], nightsMade: [] };
	let n = 0;
	for (const c of CASES28) {
		const phone = PHONE28[c.key];
		const act = c.contact.act ? ((await findAct(db, c.contact.act)) ?? (await db.act.create({ data: { id: `seed-s2b-${slug(c.contact.act)}`, name: c.contact.act }, select: { id: true } }))) : null;
		await db.inboxContact.create({
			data: { phone, actId: act?.id ?? null, collector: !!c.contact.collector, person: c.contact.person, personRole: c.contact.role as never, label: c.contact.label ?? null }
		});
		for (const [a, v, date, start] of c.billed ?? []) {
			const venue = (await findVenue(db, v)) ?? (await db.venue.create({ data: { id: `seed-s2b-${slug(v)}`, name: v }, select: { id: true, name: true } }));
			const on = await db.occurrence.findFirst({ where: { venueId: venue.id, date: asDate(date), lineup: { has: a }, status: { not: 'CANCELLED' } }, select: { id: true } });
			if (on) continue;
			await db.occurrence.create({
				data: { id: `seed-s2b-${slug(a)}-${slug(v)}`, venueId: venue.id, date: asDate(date), eventName: `${a} at ${venue.name}`, category: 'LIVE_BAND', register: 'SOCIAL', startTime: start, lineup: [a] }
			});
			out.nightsMade.push(`${a} at ${venue.name}, ${date}`);
		}
		for (const m of c.messages) {
			const base = { telnyxEventId: `seed-s2b-${++n}`, contactPhone: phone, sentAt: m.at, receivedAt: m.at, raw: { seed: true } };
			if ('text' in m) {
				await db.inboxMessage.create({
					data: { ...base, direction: m.from === 'us' ? 'OUT_ECHO' : 'IN', eventType: m.from === 'us' ? 'message.echo' : 'message.received', kind: 'TEXT', text: m.text }
				});
				continue;
			}
			const bytes = new Uint8Array(flyerFile(m.flyer));
			const sha256 = createHash('sha256').update(bytes).digest('hex');
			const storagePath = `sha256/${sha256}.jpg`;
			const made = await db.inboxMessage.create({ data: { ...base, direction: 'IN', eventType: 'message.received', kind: 'IMAGE', caption: m.caption ?? null, mediaMeta: { seed: m.flyer } } });
			await db.inboxMedia.create({
				data: { messageId: made.id, storagePath, mimeType: 'image/jpeg', bytes: bytes.length, sha256, width: 540, height: 720, status: 'STORED', storedAt: m.at, expiresAt: new Date(+m.at + 90 * 864e5), attempts: 1 }
			});
			out.flyers.push({ messageId: made.id, storagePath, bytes });
		}
	}
	return out;
}

/**
 * For the tests only, inside their rolled-back transaction: the week as the
 * list describes it, where the dev register differs. Arrow's Bar's Thursday
 * night is Yeffe's and Abeeka's in turn, and Thu 31 Dec is Abeeka's turn; no
 * dated rows left over on the case acts' nights that week (an Apply tried by
 * hand on dev would change what's open). Never outside a rolled-back
 * transaction: it changes register rows.
 */
export async function stageWeek28(db: Tx) {
	const arrows = await db.residency.findFirst({ where: { active: true, dayOfWeek: 4, lineup: { has: 'Yeffe Band' }, venue: { name: { startsWith: 'Arrow' } } }, select: { id: true } });
	const id =
		arrows?.id ??
		(
			await db.residency.create({
				data: {
					id: 'seed-s2b-arrows-thursday',
					venue: { create: { id: 'seed-s2b-arrows-bar', name: 'Arrow’s Bar (seed)' } },
					eventName: 'Yeffe at Arrow’s Bar',
					dayOfWeek: 4,
					startTime: '21:00',
					category: 'LIVE_BAND',
					register: 'SOCIAL',
					lineup: ['Yeffe Band']
				},
				select: { id: true }
			})
		).id;
	await db.residency.update({ where: { id }, data: { rotation: ['Abeeka Band', 'Yeffe Band'], rotationAnchor: asDate(day(3)), lineup: [] } }); // the turn bills alone: Abeeka on Thu 31 Dec, Yeffe the week after
	const acts = CASES28.flatMap((c) => (c.contact.act ? [c.contact.act] : [])).concat(['Abeeka Band']);
	const dated = await db.occurrence.findMany({
		where: { date: { gte: asDate(day(0)), lte: asDate(day(6)) }, id: { not: { startsWith: 'seed-s2b-' } }, OR: [{ lineup: { hasSome: acts } }, { residencyId: id }] },
		select: { id: true }
	});
	const ids = dated.map((r) => r.id);
	if (ids.length) {
		await db.inboxSuggestion.deleteMany({ where: { occurrenceId: { in: ids } } });
		await db.inboxSettlement.deleteMany({ where: { occurrenceId: { in: ids } } });
		await db.dateOff.deleteMany({ where: { occurrenceId: { in: ids } } });
		await db.publication.deleteMany({ where: { occurrenceId: { in: ids } } });
		await db.occurrence.deleteMany({ where: { id: { in: ids } } });
	}
	return { arrowsId: id, cleared: ids.length };
}

export async function clearCases28(db: Tx) {
	const phones = [...SEED_PHONES28];
	await db.inboxSuggestion.deleteMany({ where: { contactPhone: { in: phones } } });
	await db.inboxSuggestionRun.deleteMany({ where: { contactPhone: { in: phones } } });
	await db.inboxSettlement.deleteMany({ where: { senderPhone: { in: phones } } });
	await db.inboxMessage.deleteMany({ where: { telnyxEventId: { startsWith: 'seed-s2b-' } } });
	await db.inboxContact.deleteMany({ where: { phone: { in: phones } } });
	await db.occurrence.deleteMany({ where: { OR: [{ id: { startsWith: 'seed-s2b-' } }, { venueId: { startsWith: 'seed-s2b-' } }] } });
	await db.residency.deleteMany({ where: { venueId: { startsWith: 'seed-s2b-' } } });
	await db.venue.deleteMany({ where: { id: { startsWith: 'seed-s2b-' } } });
}
