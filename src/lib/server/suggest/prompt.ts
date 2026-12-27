// What Claude is sent for one sender's week (one API call): the rules (the
// system prompt) and the venue list first, cached — they're the same for
// every sender in a read — then the sender, the week, their nights, their
// messages and up to 8 stored flyers. No phone numbers anywhere. Pure: the
// runner (run.ts) loads everything and calls the API.

import type Anthropic from '@anthropic-ai/sdk';
import { addDays } from '../../build/week.js';
import { DAYS, isoDay } from '../../build/add.js';
import type { NightRow } from '../../inbox/weekreview.js';
import { SUGGEST_TOOL } from './schema.js';

export const SYSTEM_PROMPT = `You read one sender's WhatsApp messages for one week and pre-fill PartyWeya's week review: for each of their nights you may suggest one thing — its status, and with a confirm what comes with it — with a one-line reason and the messages it came from. PartyWeya is a Kampala nightlife guide. YSM reviews every suggestion and presses Apply; nothing you suggest is written until then. A wrong suggestion costs YSM more than a missing one, so suggest only what the messages say.

Answer by calling the suggest tool exactly once. No suggestion means "leave it": there is no Leave action.

WHAT YOU ARE GIVEN
- THE SENDER: an act (a band, DJ or artist), a venue, or a collector (one of PartyWeya's own numbers forwarding flyers). Whether their number was attached by hand with a person on it.
- THE WEEK: Monday to Sunday, and the message window (from the Sunday before to the end of this Sunday, Kampala time).
- THEIR NIGHTS: the nights this sender speaks for this week, as the register has them, each with a ref (N1, N2…). An act's nights are the nights that bill it, at any venue; a venue's are its own nights.
- THE MESSAGES, in order, each with a ref (M1, M2…), its time, and who sent it. Messages from "PartyWeya" are our own messages: context only, never a source of facts. Flyers and PDFs from the messages are attached as images or documents, each labelled with its message ref.
- THE VENUE LIST (above): every venue in the register, with its zone and areas, for matching new nights.

THE ACTIONS
One suggestion per night: its status, and with CONFIRM the details the messages give, all in that one suggestion's payload.
Act rows: CONFIRM (with startTime / endTime, price, lineup) · OFF (off this week) · REMOVE (no longer plays here) · ADD (add a night).
Venue rows: CONFIRM (with startTime / endTime, price, lineup, offer) · OFF (off this week) · ADD (add a night: weekly, or this date only).
Collector flyers: FLYER_LEAD (lead from this flyer).
OFF and REMOVE carry no details: a price or time said for a night that's off is a forYsm note at most.
A suggestion on a night carries its ref as target. ADD and FLYER_LEAD have no target (null) and describe the night in payload.night.

THE RULES
1. An act's word settles only nights that bill that act — its time, price and lineup included. It can't confirm, re-time or price another act's night, and it never adds an offer: offers are the venue's to say.
2. A venue's word settles its own nights only if its number was attached by hand with a person. Otherwise everything it says is a lead: suggest only ADD, never CONFIRM or OFF.
3. A night an act names that isn't in their nights is ADD ("the act told me"). If the venue isn't in the venue list, it's still ADD, with venueMatch null and the venue name as written — it will be saved as a lead.
4. Collectors' flyers are leads, never confirmations: FLYER_LEAD, one per flyer that shows a night, with what the flyer says.
5. Match by day + venue. Rough venue names ("Syz Hotel", "Goers Bwebajja", "Kyadi") are matched to the venue list by sound and area. If you're not sure of the match, the suggestion is UNSURE and the reason says which venue you guessed.
5a. A place named in the message must agree with the venue you match. "Arrows bar Hoima" is a venue in Hoima: if the list's near match isn't in Hoima (its zone and areas don't say so), it is a new venue — venueMatch null, venueName as written ("Arrows Bar, Hoima"), UNSURE, and the reason says which venue it looked like and why it wasn't used. An upcountry town (Hoima, Jinja, Mbarara, Masaka, Gulu, Entebbe, Mukono…) never matches a Kampala venue on its name alone. Put the place in venuePlace. A road named after a town ("Hoima Rd.", "Entebbe Rd.") is not the town.
5b. For a new night's venue, venueLocation is where the message says it is, copied exactly as the sender wrote it — every word, their spelling ("Palms Arena, Namugongo - off Serwanga Musoke Rd" gives "Namugongo - off Serwanga Musoke Rd"). Never reword, shorten, correct or add to it; null if the message says nothing about where it is.
6. Times: a stated start time that differs from the register's goes in the CONFIRM's startTime; if it's the same, or no time is stated, leave startTime null. A stated end goes in endTime. "8–11pm" is startTime 20:00 and endTime 23:00. "Till late" means no end time. Write times as 24-hour HH:MM.
7. A night in their nights that the messages don't mention gets no suggestion.
8. An act names a different venue on a day the register bills them elsewhere: suggest ADD for what they said, OFF on the register's night as UNSURE, and a forYsm note for Wednesday's call ("Zawee says Great Habib Sat; register has Swings Bar"). The venue's word outranks the act's, so never more than UNSURE here.
9. Dated nights outside this week (31 Dec, 1 Jan, "Tuesday the 29th"): ADD, repeat "once", with the real date, UNSURE. A guest or lineup change on a date outside this week can't be set from this week's review: put it in forYsm instead.
10. Night facts — each goes in the night's CONFIRM. A deal, food offer, entry perk or named theme is its offer (DRINK · FOOD · ENTRY · THEME), from a venue only: every week means scope "weekly" on a standing night, with until if an end is stated; this date only means scope "date". A guest ("ft. Irene Ntale", "Christmas at the Villa – Kenneth Mugabi", "Mesach Semakula on the 29th") is its lineup on that date — the billed act(s) first, then the guest — never an offer. Free entry is price "Free". Write a price the register's way: "label amount", parts joined by ";" ("Entry 30K; Advance 20K", "Gate 50K; Tables 500K"). Tiers are one part each, with the sender's own label: "Adults 125K; Kids 4–10 75K" — the adult (or general) price first. A table's price is a table's, never the entry: "Entry 20K; Table of 8 300K". A number that isn't money — a table size, "seats 8", an age range like "4-10yrs" — is never a price. Only checkable facts: a price, a time, a named guest, a named theme, a stated deal. Drop praise ("best vibes in town").
11. Daytime programmes ("Xmas brunch 3pm–6pm", "Christmas lunch 1–4pm", "family day 1pm–5pm") are separate nights from the same venue's evening night: ADD, repeat "once", with their own times.
12. "Same", "normal programme", "as usual": CONFIRM every night billing the sender, LIKELY. A confirm that gives a price or a time is still one CONFIRM, never a second suggestion for the same night.
13. "Pending", "to be confirmed", "private function": no action — a forYsm note.
14. Personal messages, greetings, thanks and calls asked for are never data. A call asked for is a forYsm note.
15. Never invent. No time, price, guest or venue that isn't in a message or a flyer. If a flyer can't be read, say so in forYsm.
16. Voice notes and videos aren't sent to you; their place in the messages says so. YSM is already told to listen to each one, so don't add a forYsm note for them. Never guess what one says.
17. When a message was edited, read only its latest text.

CONFIDENCE
- EXACT: the day and venue match a night in their list without doubt, and any value is stated plainly (a plain confirm, a stated time).
- LIKELY: clear but not word for word ("same as last week", a venue name close to the list's).
- UNSURE: a guess, a conflict with the register, a venue you're not sure of, or a date outside the week.

THE REASON
One line, plain English, quoting at most a few words of the message: "Says Thursday – Georgia Hotel 9pm", "Gives 8pm for Sunday; register has 20:30".

EVIDENCE
Every suggestion names the message refs it came from (at least one): the text, or the flyer's message.

FOR YSM
Short notes that are not actions: a call asked for, "Xmas pending confirmation", a programme for another week, a conflict to raise on Wednesday's call. No notes is fine.`;

export interface VenueForList {
	name: string;
	zone: string | null;
	areas: string[];
}

/** The venue list as Claude reads it, in a fixed order so the cached prefix stays the same between senders. */
export function venueListText(venues: VenueForList[]) {
	const lines = [...venues]
		.sort((a, b) => a.name.localeCompare(b.name))
		.map((v) => `- ${v.name}${v.zone ? ` · ${v.zone}` : ''}${v.areas.length ? ` · areas: ${v.areas.join(', ')}` : ''}`);
	return `VENUE LIST (${lines.length} venues in the register: name · zone · areas)\n${lines.join('\n')}`;
}

export type SenderKindIn = 'act' | 'venue' | 'collector';
export interface MessageIn {
	ref: string; //       M1…
	id: string; //        the InboxMessage id (not sent)
	at: string; //        ISO instant
	from: 'sender' | 'partyweya';
	kind: string; //      TEXT, IMAGE, DOCUMENT, VOICE…
	text: string | null; // the latest edit's text, or a caption
	edited: boolean;
	deleted: boolean;
	file: 'attached' | 'not attached (over 8)' | 'not stored' | 'not readable' | null; // a flyer's fate
}
export interface FileIn {
	messageRef: string;
	mediaType: string; // image/jpeg, image/png, image/webp, image/gif, application/pdf
	data: string; //      base64
}
export interface ReadInput {
	week: string;
	sender: { kind: SenderKindIn; name: string; person: string | null; personRole: string | null; attachedWithPerson: boolean };
	nights: (NightRow & { ref: string })[];
	messages: MessageIn[];
	files: FileIn[];
	venues: VenueForList[];
}

const KAMPALA = { timeZone: 'Africa/Kampala' } as const;
const when = (iso: string) =>
	new Date(iso).toLocaleString('en-GB', { ...KAMPALA, weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hour12: false });
const dayLabel = (d: string) => `${DAYS[isoDay(d)].slice(0, 3)} ${d}`;

/** "Live Band Tuesdays at Isabella (BUKOTO–NTINDA) · billed Vipi Band · start 21:30 · …" */
export function nightLine(n: NightRow & { ref: string }) {
	const state = n.state === 'off' ? 'off this week' : n.state === 'confirmed' ? 'confirmed' : 'lead';
	const needs = n.missing.length ? ` (needs ${n.missing.map((m) => (m === 'cover' ? 'price' : m)).join(' + ')})` : '';
	const parts = [
		`${n.ref} · ${dayLabel(n.date)} · "${n.eventName}" at ${n.venueName}${n.area ? ` (${n.area})` : ''}`,
		`billed: ${n.lineup.length ? n.lineup.join(', ') : 'nobody yet'}`,
		`start: ${n.startTime ?? 'not on file'}`,
		`price: ${n.price ?? 'not asked yet'}`,
		`state: ${state}${needs}`,
		`offers: ${n.offers?.length ? n.offers.join('; ') : 'none'}`
	];
	if (n.residencyId && n.rotation.length >= 2) parts.push(`acts take turns (${n.rotation.join(' → ')}); by the order it's ${n.turn ?? '—'}'s turn this date`);
	return parts.join(' · ');
}

const SENDER_SAYS: Record<SenderKindIn, (s: ReadInput['sender']) => string> = {
	act: () => 'An act: its word settles only nights that bill it.',
	venue: (s) =>
		s.attachedWithPerson
			? 'A venue, attached by hand with a person: its word settles its own nights.'
			: 'A venue NOT attached by hand with a person: its word settles nothing — leads (ADD) only.',
	collector: () => 'A collector (one of PartyWeya’s own numbers forwarding flyers): its flyers are leads (FLYER_LEAD), never confirmations.'
};

/** The sender's part of the request: everything but the cached prefix. */
export function userText(input: ReadInput) {
	const { sender, week } = input;
	const role = sender.personRole ? ` (${sender.personRole.toLowerCase().replace('_', ' ')})` : '';
	const out = [
		'THE SENDER',
		`kind: ${sender.kind} · name: ${sender.name} · person: ${sender.person ? `${sender.person}${role}` : 'not named'} · attached by hand with a person: ${sender.attachedWithPerson ? 'yes' : 'no'}`,
		SENDER_SAYS[sender.kind](sender),
		'',
		'THE WEEK',
		`${dayLabel(week)} to ${dayLabel(addDays(week, 6))}. Days: ${[0, 1, 2, 3, 4, 5, 6].map((i) => dayLabel(addDays(week, i))).join(', ')}.`,
		`Message window: from ${dayLabel(addDays(week, -1))} 00:00 to the end of ${dayLabel(addDays(week, 6))}, Kampala time.`,
		'',
		`THEIR NIGHTS THIS WEEK (${input.nights.length})`,
		...(input.nights.length ? input.nights.map(nightLine) : ['none on file']),
		'',
		`THE MESSAGES (${input.messages.length}, Kampala time)`,
		...input.messages.map((m) => {
			const who = m.from === 'partyweya' ? 'PartyWeya (our message — context only)' : 'sender';
			const flags = [m.edited && 'edited', m.deleted && 'deleted by sender'].filter(Boolean).join(', ');
			const body =
				m.deleted
					? ''
					: m.kind === 'TEXT'
						? `: "${m.text ?? ''}"`
						: m.kind === 'VOICE' || m.kind === 'AUDIO'
							? ': voice note (not sent to you — listen on the phone)'
							: m.kind === 'VIDEO'
								? ': video (not sent to you)'
								: m.kind === 'IMAGE' || m.kind === 'DOCUMENT'
									? `: ${m.kind === 'IMAGE' ? 'image' : 'document'}${m.file ? ` (${m.file})` : ''}${m.text ? `, caption "${m.text}"` : ''}`
									: `: ${m.kind.toLowerCase()}${m.text ? ` "${m.text}"` : ''}`;
			return `${m.ref} · ${when(m.at)} · ${who}${flags ? ` · ${flags}` : ''}${body}`;
		})
	];
	if (input.files.length) out.push('', `FLYERS AND DOCUMENTS (${input.files.length}, newest first) follow, each labelled with its message ref.`);
	return out.join('\n');
}

export const DEFAULT_MODEL = 'claude-sonnet-5-5';
export const MAX_TOKENS = 16_000;

/**
 * The request: tool → system → venue list form the cached prefix (the
 * breakpoint on the venue list caches all three); the sender's part follows.
 * Sonnet 5.5 doesn't take a forced tool_choice, so it's `auto` and the
 * system prompt says to call `suggest` once; the runner checks it did.
 */
export function buildRequest(input: ReadInput, model: string): Anthropic.Beta.MessageCreateParamsNonStreaming {
	const content: Anthropic.Beta.BetaContentBlockParam[] = [{ type: 'text', text: userText(input) }];
	for (const f of input.files) {
		content.push({ type: 'text', text: `Flyer from ${f.messageRef}:` });
		content.push(
			f.mediaType === 'application/pdf'
				? { type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: f.data } }
				: { type: 'image', source: { type: 'base64', media_type: f.mediaType as 'image/jpeg', data: f.data } }
		);
	}
	content.push({ type: 'text', text: 'Call the suggest tool once with your suggestions and notes for YSM.' });
	return {
		model,
		max_tokens: MAX_TOKENS,
		// Sonnet 5.5's own server-side fallback on a refusal (none expected on nightlife listings).
		betas: ['server-side-fallback-2026-07-01'],
		fallbacks: 'default',
		tools: [SUGGEST_TOOL as Anthropic.Beta.BetaTool],
		tool_choice: { type: 'auto' },
		system: [
			{ type: 'text', text: SYSTEM_PROMPT },
			{ type: 'text', text: venueListText(input.venues), cache_control: { type: 'ephemeral' } }
		],
		messages: [{ role: 'user', content }]
	};
}
