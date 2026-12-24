// The WhatsApp week review: each act's and venue's week, settled from their
// replies on one screen. Pure — the server loads the register and the inbox,
// and writes through settle.ts; this decides what each sender sees, what they
// may settle, and how each night reads. Nothing here is automatic: every
// write is a click.

import { addDays, shortDate } from '../build/week.js';
import { DAYS, isoDay, mondayOf, patternLine, type StandingRule } from '../build/add.js';
import { placeOn } from '../build/recurrence.js';
import { categoryLabel } from '../build/categories.js';

// ─── The week ────────────────────────────────────────────────────────────

/** The page's default week: the Monday of the week holding today (Kampala). */
export const defaultWeek = (today: string) => mondayOf(today);

/**
 * The replies that speak for a week: from the Sunday before it (00:00, when
 * the Sunday message goes out) to the end of its own Sunday, Kampala time.
 * As instants: [from, to).
 */
export function weekWindow(week: string) {
	return { from: new Date(`${addDays(week, -1)}T00:00:00+03:00`), to: new Date(`${addDays(week, 7)}T00:00:00+03:00`) };
}

// ─── Who, and which nights ──────────────────────────────────────────────

export type SenderKind = 'act' | 'venue';
export interface Sender {
	phone: string;
	kind: SenderKind;
	id: string; //               the act's or venue's id
	name: string;
	names: string[]; //          an act's billing names: its name and aliases, as lineups write them
	person: string | null;
	personRole: string | null;
	via: 'contact' | 'register'; // attached by hand, or matched from the register's numbers
}

export type NightState = 'lead' | 'confirmed' | 'off';
export interface NightRow {
	key: string; //              the night: "residencyId|date" for a standing night's date, else the occurrence id
	residencyId: string | null;
	occurrenceId: string | null; // the dated row, when there is one (a one-off, or this date's override)
	date: string;
	venueId: string;
	venueName: string;
	eventName: string;
	startTime: string | null;
	lineup: string[];
	billing: string | null;
	state: NightState;
	missing: string[]; //        as the Build screen shows it: time, cover, register
	rotation: string[]; //       acts that take turns on its standing night (empty: none)
	turn: string | null; //      whose turn the date is by the order — the billing may differ (a swap)
	clashes?: string[]; //       "Fauti Band is also on at Jolly Court Hotel this date"
	area?: string | null; //     the venue's zone
	category?: string;
	price?: string | null; //    as published that date: "20K", "Free"; null — not asked yet
	offers?: string[]; //        running offers and themes: "DRINK: Half-price cocktails, before 9pm"
}

/** The night a settlement or a write is about. */
export const nightKey = (n: { residencyId: string | null; occurrenceId: string | null; date: string }) =>
	n.residencyId ? `${n.residencyId}|${n.date}` : n.occurrenceId!;

const norm = (s: string) => s.trim().toLowerCase();
export const bills = (row: { lineup: string[] }, names: string[]) => {
	const want = new Set(names.map(norm));
	return row.lineup.some((n) => want.has(norm(n)));
};

/** An act speaks for every night billing it, at any venue; a venue for every night of its own, whoever's billed. */
export function rowsFor(sender: Pick<Sender, 'kind' | 'id' | 'names'>, rows: NightRow[]): NightRow[] {
	const mine = rows.filter((r) => (sender.kind === 'act' ? bills(r, sender.names) : r.venueId === sender.id));
	return mine.sort((a, b) => a.date.localeCompare(b.date) || (a.startTime ?? '99').localeCompare(b.startTime ?? '99') || a.venueName.localeCompare(b.venueName));
}

// ─── What a sender may settle ───────────────────────────────────────────

/**
 * A night's row holds one status — Confirm, Off this week, No longer plays
 * here, Swap / The order has moved (a night whose acts take turns), or Leave —
 * and, only with Confirm, any number of details: its time, its price, this
 * week's lineup, an offer. Each part is written through settle.ts and recorded
 * as its own settlement (Action).
 */
export type Status = 'CONFIRM' | 'OFF' | 'REMOVE' | 'SWAP' | 'REANCHOR' | 'LEAVE';
export type Detail = 'TIME' | 'PRICE' | 'LINEUP' | 'OFFER';
/** A settled part, as InboxSettlement records it. TIME, PRICE and LINEUP are details applied with a Confirm. */
export type Action = Status | Exclude<Detail, 'OFFER'>;
export const ACT_STATUSES: Status[] = ['CONFIRM', 'OFF', 'REMOVE', 'SWAP', 'REANCHOR', 'LEAVE'];
export const VENUE_STATUSES: Status[] = ['CONFIRM', 'OFF', 'SWAP', 'REANCHOR', 'LEAVE'];
/** Swap and re-anchor: only where acts take turns. */
export const TURN_ACTIONS: Status[] = ['SWAP', 'REANCHOR'];
export const takesTurns = (row: Pick<NightRow, 'residencyId' | 'rotation'>) => !!row.residencyId && row.rotation.length >= 2;
/** The statuses a row offers: swap and re-anchor only on a night whose acts take turns. */
export const statusesFor = (kind: SenderKind, row: Pick<NightRow, 'residencyId' | 'rotation'>) =>
	(kind === 'act' ? ACT_STATUSES : VENUE_STATUSES).filter((a) => !TURN_ACTIONS.includes(a) || takesTurns(row));
/** The details a sender may give with a Confirm: an offer is the venue's to say. */
export const detailsFor = (kind: SenderKind): Detail[] => (kind === 'act' ? ['TIME', 'PRICE', 'LINEUP'] : ['TIME', 'PRICE', 'LINEUP', 'OFFER']);

/** The source a sender's word is stored as: the act's own, or the venue's — its owner, else its management. */
export const sourceOf = (s: Pick<Sender, 'kind' | 'personRole'>) => (s.kind === 'act' ? 'ACT' : s.personRole === 'OWNER' ? 'OWNER' : 'MANAGER');

/**
 * Whether `sender` may settle `part` of `row` — null if so, else why not.
 * Enforced on the server, not only in the page.
 *  - An act's word settles only nights that bill that act — its price too.
 *  - A venue's word settles only its own nights, and only from a number
 *    attached by hand with a person on it: a booking line nobody has named
 *    can only add leads.
 *  - An offer is the venue's to say.
 *  - Leave writes nothing, so anyone may choose it.
 */
export function refusal(sender: Sender, row: NightRow, part: Status | Detail): string | null {
	if (part === 'LEAVE') return null;
	if (part === 'OFFER' && sender.kind !== 'venue') return 'Offers are the venue’s to say — add one from a venue’s reply.';
	const statuses = sender.kind === 'act' ? ACT_STATUSES : VENUE_STATUSES;
	if (!statuses.includes(part as Status) && !detailsFor(sender.kind).includes(part as Detail))
		return `${sender.kind === 'act' ? 'An act' : 'A venue'} can’t ${part.toLowerCase()} a night.`;
	if (sender.kind === 'act') {
		if (!bills(row, sender.names)) return `${sender.name} isn’t billed on ${row.eventName} — an act’s word settles only its own nights.`;
		if (part === 'REMOVE' && !row.residencyId) return 'Only a standing night has a lineup to come off.';
		if (TURN_ACTIONS.includes(part as Status) && !takesTurns(row)) return 'Only a night whose acts take turns has an order to swap or move.';
		return null;
	}
	if (TURN_ACTIONS.includes(part as Status) && !takesTurns(row)) return 'Only a night whose acts take turns has an order to swap or move.';
	if (row.venueId !== sender.id) return `${row.eventName} isn’t at ${sender.name}.`;
	if (sender.via !== 'contact' || !sender.person)
		return `${sender.name}’s word settles a night only from a number attached by hand with a person on it — this one can only add leads.`;
	return null;
}

// ─── What the other side says ───────────────────────────────────────────

export interface Settlement {
	senderPhone: string;
	senderKind: SenderKind;
	key: string;
	action: Action | 'ADD';
	/** The night as this sender left it (a Confirm, a time, a lineup); `absent`: an act off on another act's turn; a price part: what was said, and whether it was written. */
	value: { startTime?: string | null; endTime?: string | null; lineup?: string[]; absent?: string; turn?: string; price?: string; written?: boolean } | null;
}

export type Marker = { who: 'act says' | 'venue says'; status: 'confirmed' | 'silent' | 'disagrees' | 'ask the act'; detail?: string } | null;

/**
 * Two sides' account of a night differ: both give a time and they're not the
 * same, or the venue's lineup leaves the act off. Null when they agree.
 */
export function differs(act: Settlement['value'], venue: Settlement['value'], actNames: string[]) {
	if (act?.startTime && venue?.startTime && act.startTime !== venue.startTime) return `act says ${act.startTime}, venue says ${venue.startTime}`;
	if (venue?.lineup?.length && !bills({ lineup: venue.lineup }, actNames)) return `venue bills ${venue.lineup.join(', ')}`;
	return null;
}
const SETTLES = new Set(['CONFIRM', 'TIME', 'LINEUP', 'PRICE']);

export interface MarkerContext {
	settlements: Settlement[];
	/** Every number we have for an act (attached, or its own phone), by act id. */
	actPhones: Map<string, string[]>;
	/** Billed name → act id, through names and aliases. */
	actByName: Map<string, string>;
	actNames: Map<string, string[]>;
	/** The phones that replied this week, for each venue. */
	venueReplied: Map<string, string[]>;
}

/**
 * The cross-check on a row, read-only. On a venue's row with an act billed:
 * what that act said about this night this week. On an act's row, once its
 * venue has replied: what the venue said.
 */
export function marker(viewer: Pick<Sender, 'kind' | 'phone'>, row: NightRow, ctx: MarkerContext): Marker {
	const on = (phones: string[]) => ctx.settlements.find((s) => s.key === row.key && phones.includes(s.senderPhone) && SETTLES.has(s.action));
	if (viewer.kind === 'venue') {
		const mine = on([viewer.phone]);
		if (!row.lineup.length) return mine ? { who: 'act says', status: 'ask the act' } : null;
		const actId = row.lineup.map((n) => ctx.actByName.get(norm(n))).find(Boolean);
		if (!actId) return { who: 'act says', status: 'silent', detail: 'not an act on file' };
		const theirs = on(ctx.actPhones.get(actId) ?? []);
		if (!theirs) return { who: 'act says', status: 'silent', detail: ctx.actPhones.get(actId)?.length ? 'no reply this week' : 'no number on file' };
		const d = differs(theirs.value, mine?.value ?? { startTime: row.startTime, lineup: row.lineup }, ctx.actNames.get(actId) ?? []);
		return d ? { who: 'act says', status: 'disagrees', detail: d } : { who: 'act says', status: 'confirmed' };
	}
	const venuePhones = ctx.venueReplied.get(row.venueId) ?? [];
	if (!venuePhones.length) return null; // only once the venue has replied
	const theirs = on(venuePhones);
	if (!theirs) return { who: 'venue says', status: 'silent', detail: 'replied, didn’t settle this night' };
	const mine = on([viewer.phone]);
	const actId = row.lineup.map((n) => ctx.actByName.get(norm(n))).find(Boolean);
	const d = mine ? differs(mine.value, theirs.value, ctx.actNames.get(actId ?? '') ?? []) : null;
	return d ? { who: 'venue says', status: 'disagrees', detail: d } : { who: 'venue says', status: 'confirmed' };
}

// ─── Why a night is still a lead ────────────────────────────────────────

export type Why = 'left' | 'left out' | 'no reply';

/**
 * For a night still a lead: "left" (Leave was chosen for it), "left out"
 * (a sender who speaks for it replied, their block has been applied, and this
 * night wasn't touched), or "no reply" (we messaged one of them this week and
 * nothing came back). Otherwise no label — it's just a lead: nobody on it was
 * messaged, or a reply is still to review. `senders` are the phones that speak
 * for the night (its billed acts, its venue's numbers); `replied` and
 * `messaged` the phones with an IN / an outgoing message in the week's window;
 * `settlements` the week's.
 */
export function whyUnconfirmed(
	row: Pick<NightRow, 'key' | 'state'>,
	senders: string[],
	replied: Set<string>,
	messaged: Set<string>,
	settlements: Settlement[]
): Why | null {
	if (row.state !== 'lead') return null;
	const here = settlements.filter((s) => s.key === row.key && senders.includes(s.senderPhone));
	if (here.some((s) => s.action === 'LEAVE')) return 'left';
	// An Apply on the sender's block leaves settlements; Add (a night they named) isn't one.
	const applied = (p: string) => settlements.some((s) => s.senderPhone === p && s.action !== 'ADD');
	if (senders.some((p) => replied.has(p) && applied(p) && !here.some((s) => s.senderPhone === p))) return 'left out';
	if (senders.some((p) => messaged.has(p) && !replied.has(p))) return 'no reply';
	return null;
}

/** The strongest of several nights' reasons, for one call-list entry: left, then left out, then no reply. */
export const strongestWhy = (whys: (Why | null)[]): Why | null =>
	whys.includes('left') ? 'left' : whys.includes('left out') ? 'left out' : whys.includes('no reply') ? 'no reply' : null;

// ─── Choices, suggestions, applying ─────────────────────────────────────

export interface OfferChoice {
	kind: string;
	label: string;
	condition: string;
	until: string;
	scope: 'date' | 'weekly'; // this date, or every week (a standing night)
}
type From = { suggestionId?: string | null }; // the suggestion a part was filled from (stage 2), recorded on its settlement
/**
 * A row's choice: one status and, with Confirm only, its details. A detail
 * left empty is no detail. Each part keeps the suggestion it was filled from.
 */
export interface Choice {
	key: string;
	status: Status | null;
	value: string; //   Swap / The order has moved: which act
	ticked: boolean;
	suggestionId?: string | null; // the status's suggestion
	time: { start: string; end: string; scope: 'date' | 'standing' } & From;
	price: { value: string } & From; //  "Adults 125K; Kids 4–10 75K", "Free"
	lineup: { value: string } & From; // "A, B"
	offer: OfferChoice & From;
}
export const noChoice = (key: string): Choice => ({
	key,
	status: null,
	value: '',
	ticked: false,
	suggestionId: null,
	time: { start: '', end: '', scope: 'date', suggestionId: null },
	price: { value: '', suggestionId: null },
	lineup: { value: '', suggestionId: null },
	offer: { kind: 'DRINK', label: '', condition: '', until: '', scope: 'date', suggestionId: null }
});

const ACTION_WORD: Record<Status, string> = {
	CONFIRM: 'confirm',
	OFF: 'off this week',
	REMOVE: 'no longer plays here',
	SWAP: 'swap this week only',
	REANCHOR: 'the order has moved',
	LEAVE: 'leave'
};
export const actionWord = (a: Status) => ACTION_WORD[a];

/** A row's label for a status: Off, said by an act on another act's turn, records only its absence (absentOffTurn). */
export function actionLabel(a: Status, row: Pick<NightRow, 'residencyId' | 'rotation' | 'turn'>, sender: Pick<Sender, 'kind' | 'names'>): string {
	const turn = a === 'OFF' && sender.kind === 'act' ? absentOffTurn(row, sender.names) : null;
	return turn ? `not their turn — night stays on (${turn}’s turn)` : actionWord(a);
}

/** What "Apply" writes for one night: its status and, with a Confirm, the details given. */
export interface Planned {
	key: string;
	status: Status;
	value: string;
	suggestionId?: string | null;
	time?: { start: string | null; end: string | null; scope: 'date' | 'standing' } & From;
	price?: { value: string } & From;
	lineup?: { names: string[] } & From;
	offer?: OfferChoice & From;
}
const sid = (f: From) => (f.suggestionId ? { suggestionId: f.suggestionId } : {});
/**
 * Every ticked row with a status — and only those. Details go only with a
 * Confirm: on Off, No longer plays here, a swap or Leave they're never
 * written, whatever the fields still hold.
 */
export function planApply(choices: Choice[]): Planned[] {
	return choices
		.filter((c) => c.ticked && c.status)
		.map((c) => {
			const p: Planned = { key: c.key, status: c.status!, value: c.value.trim(), ...sid(c) };
			if (c.status !== 'CONFIRM') return p;
			const start = c.time.start.trim() || null;
			const end = c.time.end.trim() || null;
			if (start || end) p.time = { start, end, scope: c.time.scope, ...sid(c.time) };
			if (c.price.value.trim()) p.price = { value: c.price.value.trim(), ...sid(c.price) };
			const names = c.lineup.value.split(',').map((n) => n.trim()).filter(Boolean);
			if (names.length) p.lineup = { names, ...sid(c.lineup) };
			if (c.offer.label.trim())
				p.offer = { kind: c.offer.kind, label: c.offer.label.trim(), condition: c.offer.condition.trim(), until: c.offer.until.trim(), scope: c.offer.scope, ...sid(c.offer) };
			return p;
		});
}

/** A block is settled when every night in it has been settled — or deliberately left — by this sender this week. */
export const blockSettled = (rows: NightRow[], phone: string, settlements: Settlement[]) =>
	rows.length > 0 && rows.every((r) => settlements.some((s) => s.key === r.key && s.senderPhone === phone));

// ─── Writing: which settle.ts function each part calls ──────────────────
// Pure dispatch over the write functions, passed in — so the mapping is tested
// without a database, and the server passes the real ones (settle.ts).

export type NightRef = { occurrenceId: string } | { residencyId: string; date: string };
export type ParsedPrice = { label: string; amount: number; timing: 'GATE' | 'ADVANCE' | null; perTable: boolean; seats: number | null };
export interface Writes<T> {
	confirmNight(tx: T, ref: NightRef): Promise<unknown>;
	setTime(tx: T, ref: NightRef, startTime: string | null, endTime: string | null, scope: 'date' | 'standing'): Promise<unknown>;
	setDatePrices(tx: T, ref: NightRef, prices: ParsedPrice[]): Promise<unknown>;
	setDateLineup(tx: T, ref: NightRef, lineup: string[]): Promise<unknown>;
	addOffer(tx: T, row: NightRow, offer: OfferChoice): Promise<{ added: boolean }>;
	cancelDate(tx: T, ref: NightRef): Promise<unknown>;
	removeFromStandingLineup(tx: T, residencyId: string, names: string[]): Promise<unknown>;
	swapTurn(tx: T, night: { residencyId: string; date: string }, act: string): Promise<unknown>;
	reanchor(tx: T, night: { residencyId: string; date: string }, act: string): Promise<unknown>;
}

export const refOf = (row: Pick<NightRow, 'residencyId' | 'occurrenceId' | 'date'>): NightRef =>
	row.residencyId ? { residencyId: row.residencyId, date: row.date } : { occurrenceId: row.occurrenceId! };

/** One part of a night as written, for its settlement: TIME, PRICE, LINEUP and OFFER only ever with a CONFIRM. */
export type Part = { action: Action | 'OFFER'; value: Record<string, unknown> | null; suggestionId: string | null };

/**
 * Write one night — its status, and with a Confirm its details — and return
 * each part as written. The details go first (a standing night's date gets
 * its own row for them), then the confirm, which confirms that row too; an
 * offer last, on the night as it now stands. Prices arrive already read;
 * `prices: null` is a price said but not written (an act's, where a price is
 * already on file). Leave writes nothing.
 */
export async function writeNight<T>(
	tx: T,
	w: Writes<T>,
	row: NightRow,
	p: Planned & { prices?: ParsedPrice[] | null },
	sender: Pick<Sender, 'kind' | 'names'>
): Promise<Part[]> {
	const ref = refOf(row);
	const one = (value: Part['value']): Part[] => [{ action: p.status, value, suggestionId: p.suggestionId ?? null }];
	const swapped = () => ({ startTime: row.startTime, lineup: [p.value, ...row.lineup.filter((n) => !row.rotation.some((a) => norm(a) === norm(n)))] });
	switch (p.status) {
		case 'CONFIRM': {
			const parts: Part[] = [];
			if (p.time) await w.setTime(tx, ref, p.time.start, p.time.end, row.residencyId && p.time.scope === 'standing' ? 'standing' : 'date');
			if (p.lineup) await w.setDateLineup(tx, ref, p.lineup.names);
			if (p.price && p.prices) await w.setDatePrices(tx, ref, p.prices);
			await w.confirmNight(tx, ref);
			const night = { startTime: p.time?.start ?? row.startTime, lineup: p.lineup?.names ?? row.lineup };
			parts.push({ action: 'CONFIRM', value: night, suggestionId: p.suggestionId ?? null });
			if (p.time) parts.push({ action: 'TIME', value: { ...night, endTime: p.time.end, scope: p.time.scope }, suggestionId: p.time.suggestionId ?? null });
			if (p.price) parts.push({ action: 'PRICE', value: { price: p.price.value, written: !!p.prices }, suggestionId: p.price.suggestionId ?? null });
			if (p.lineup) parts.push({ action: 'LINEUP', value: night, suggestionId: p.lineup.suggestionId ?? null });
			if (p.offer) {
				const { suggestionId, ...offer } = p.offer;
				const { added } = await w.addOffer(tx, row, offer);
				parts.push({ action: 'OFFER', value: { offer, everyWeek: !!row.residencyId && offer.scope === 'weekly', added }, suggestionId: suggestionId ?? null });
			}
			return parts;
		}
		case 'OFF': {
			// An act of a night whose acts take turns, off on another act's turn: its own absence, not the night's.
			const turn = sender.kind === 'act' ? absentOffTurn(row, sender.names) : null;
			if (turn) return one({ absent: sender.names[0], turn });
			await w.cancelDate(tx, ref);
			return one(null);
		}
		case 'REMOVE':
			await w.removeFromStandingLineup(tx, row.residencyId!, sender.names);
			return one(null);
		case 'SWAP': // another of its acts, this date only — the order untouched
			await w.swapTurn(tx, { residencyId: row.residencyId!, date: row.date }, p.value);
			return one(swapped());
		case 'REANCHOR': // the order has moved: this date is that act's turn, and every later week follows
			await w.reanchor(tx, { residencyId: row.residencyId!, date: row.date }, p.value);
			return one(swapped());
		case 'LEAVE': // nothing to the register — only that it was chosen
			return one(null);
	}
}

/**
 * An act says it's off on a night whose acts take turns, on a date the order
 * gives another act: that act's absence only — it isn't billed that date, so the
 * night stays on. Returns whose turn it is; null when it's the act's own turn,
 * or the night doesn't take turns (then off is the night's off).
 */
export function absentOffTurn(row: Pick<NightRow, 'residencyId' | 'rotation' | 'turn'>, names: string[]): string | null {
	if (!takesTurns(row) || !row.turn) return null;
	return names.some((n) => norm(n) === norm(row.turn!)) ? null : row.turn;
}

/**
 * A night whose acts take turns, named for someone whose turn it isn't: the
 * act (of the rotation) a lineup puts first, when the order says another.
 * "Week review: venue names Vipi Band — by the order it's Quintet Band's turn".
 * Null when it agrees, or the night doesn't take turns.
 */
export function offTurn(row: Pick<NightRow, 'residencyId' | 'rotation' | 'turn'>, lineup: string[] | null | undefined): string | null {
	if (!takesTurns(row) || !row.turn || !lineup?.length) return null;
	const named = lineup.find((n) => row.rotation.some((a) => norm(a) === norm(n)));
	return named && norm(named) !== norm(row.turn) ? named : null;
}
export const offTurnNote = (who: SenderKind, named: string, turn: string) => `Week review: ${who} names ${named} — by the order it’s ${turn}’s turn`;

/**
 * A night named in a reply that the register doesn't have, stored with the
 * sender's source (claim FACTUAL). An act's own word confirms it — as /add's
 * "The act told me" — billed with the act; a missing time only makes it
 * "needs time". A lead instead when the venue is new in this same step (an
 * event host nobody has placed), and always from a venue's reply. `rule` for a
 * standing night (weekly, fortnightly from its start date, monthly by
 * ordinal), else `date`.
 */
/**
 * A night saved with its Name left blank: "[first billed act] at [venue]" —
 * "The Gang Band at Naguru Gardens"; with nobody billed, "[Category] at
 * [venue]" — "Live band at A&S Health Club" ("Night at …" for Other). The form
 * shows it as the Name's placeholder, so what's saved is what was seen.
 */
export function defaultNightName(o: { lineup: string[]; venueName: string; category: string | null }): string {
	const act = o.lineup.map((n) => n.trim()).find(Boolean);
	const what = act ?? (o.category && o.category !== 'OTHER' ? categoryLabel(o.category).replace(/^Dj\b/, 'DJ') : 'Night');
	return `${what} at ${o.venueName.trim()}`;
}

export const confirmsAdded = (sender: Pick<Sender, 'kind'>, newVenue: boolean) => sender.kind === 'act' && !newVenue;
export function addedNight(
	sender: Pick<Sender, 'kind' | 'name' | 'personRole'>,
	input: { rule: StandingRule | null; date: string | null; startTime: string | null; eventName: string | null; venueName: string; category: string | null },
	opts: { newVenue: boolean; now: Date; by: string | null }
) {
	const { rule } = input;
	const lineup = sender.kind === 'act' ? [sender.name] : [];
	return {
		eventName: input.eventName?.trim() || defaultNightName({ lineup, venueName: input.venueName, category: input.category }),
		recurrence: rule ? rule.recurrence : ('ONE_OFF' as const),
		dayOfWeek: rule ? rule.dayOfWeek : null,
		anchorDate: rule?.anchorDate ?? null,
		monthlyOrdinal: rule?.monthlyOrdinal ?? null,
		date: rule ? null : input.date,
		startTime: input.startTime || null,
		lineup,
		how: { source: sourceOf(sender), confirmed: confirmsAdded(sender, opts.newVenue) ? { at: opts.now, by: opts.by } : null }
	};
}

// ─── Adding a night: the venue already has one then ──────────────────────

/** A venue's night on file, as the Add form's duplicate guard reads it: an active standing night, or a dated one-off. */
export interface VenueNight {
	kind: 'residency' | 'occurrence';
	id: string;
	venueId: string;
	eventName: string;
	dayOfWeek: number; //           a one-off's: its date's
	date: string | null; //         a one-off's date
	startTime: string | null;
	lineup: string[];
	rotatingAct: boolean; //        a different act each week: an act joins that date, not the rule
	recurrence: string; //          a one-off: ONE_OFF
	anchorDate: string | null;
	monthlyOrdinal: string | null;
	rotation?: string[]; //         acts that take turns (a standing night)
	rotationAnchor?: string | null;
}

/** Which of a night's turn-taking acts the sender is (by any of their names), or null. */
export const inRotation = (n: Pick<VenueNight, 'rotation'>, names: string[]) =>
	(n.rotation ?? []).find((a) => names.some((x) => norm(x) === norm(a))) ?? null;

/** What the Add form would write: a standing rule, or one date — and the name, if one was given. */
export type Wanted = ({ rule: StandingRule } | { date: string }) & { name?: string | null };

/**
 * The venue's nights a new one would duplicate. A standing night: any standing
 * night of theirs on that weekday (whatever its pattern). One date: a standing
 * night that runs that date (a fortnightly one's off week doesn't count), or a
 * one-off on it.
 */
export function clashes(nights: VenueNight[], venueId: string, want: Wanted): VenueNight[] {
	return nights.filter((n) => {
		if (n.venueId !== venueId) return false;
		// The same name as a standing night of theirs, whatever day was picked: "Live Band Sundays" is that night.
		if (want.name?.trim() && n.kind === 'residency' && norm(n.eventName) === norm(want.name)) return true;
		if ('rule' in want) return n.kind === 'residency' && n.dayOfWeek === want.rule.dayOfWeek;
		if (n.kind === 'occurrence') return n.date === want.date;
		if (n.dayOfWeek !== isoDay(want.date)) return false;
		const p = placeOn(n, want.date);
		return !('on' in p) || p.on;
	});
}

/** "Afro Club Kasangati already has Live Band Sundays, Sun 20:30, billed Vipi Band" */
export function clashLine(n: VenueNight, venueName: string) {
	const when =
		n.kind === 'occurrence'
			? `${DAYS[n.dayOfWeek].slice(0, 3)} ${shortDate(n.date!)}`
			: n.recurrence === 'WEEKLY'
				? DAYS[n.dayOfWeek].slice(0, 3)
				: patternLine({ recurrence: n.recurrence as StandingRule['recurrence'], dayOfWeek: n.dayOfWeek, anchorDate: n.anchorDate, monthlyOrdinal: n.monthlyOrdinal as StandingRule['monthlyOrdinal'] });
	const billed = n.lineup.length ? `billed ${n.lineup.join(', ')}` : 'nobody billed';
	const turns = (n.rotation?.length ?? 0) >= 2 ? ` + acts take turns: ${n.rotation!.join(', ')}` : '';
	return `${venueName} already has ${n.eventName}, ${when}${n.startTime ? ` ${n.startTime}` : ''}, ${billed}${n.rotatingAct ? ' + a different act each week' : ''}${turns}`;
}

/** The join button: an act goes into the night's lineup — or, on a rotating night, onto that date as its act. */
export const joinLabel = (n: VenueNight, actName: string) => `Add ${actName} to this night${n.rotatingAct ? ' (as that date’s act)' : ''}`;

/** "This week only" (the default) or "Every week" — asked only of a standing night that doesn't rotate. */
export type JoinScope = 'date' | 'standing';
export const asksScope = (n: VenueNight) => n.kind === 'residency' && !n.rotatingAct && !(n.rotation?.length);

/**
 * Where a joining act goes: a one-off's own lineup; a standing night's lineup
 * every week, only when "Every week" was chosen; otherwise one date's row —
 * this week only, as a rotating night's act always is.
 */
export const joinTarget = (n: VenueNight, scope: JoinScope): 'one-off' | 'standing' | 'date' =>
	n.kind === 'occurrence' ? 'one-off' : asksScope(n) && scope === 'standing' ? 'standing' : 'date';

/** The date a joining act goes on, for one date's row: the chosen date, else the night's first run from the review week. */
export const joinDate = (n: VenueNight, want: Wanted, from: string, firstRunOf: (r: StandingRule, from: string) => string) => {
	const rule = { recurrence: n.recurrence as StandingRule['recurrence'], dayOfWeek: n.dayOfWeek, anchorDate: n.anchorDate, monthlyOrdinal: n.monthlyOrdinal as StandingRule['monthlyOrdinal'] };
	if (!('date' in want)) return firstRunOf(rule, from);
	// A date the night runs; else (matched by name, another day picked) its first date that week.
	const p = n.kind === 'residency' ? placeOn(n, want.date) : { on: true };
	return n.kind === 'occurrence' || (isoDay(want.date) === n.dayOfWeek && (!('on' in p) || p.on)) ? want.date : firstRunOf(rule, mondayOf(want.date));
};

/** The confirmation after a save. */
export function addedLine(
	o:
		| { kind: 'created'; eventName: string; venueName: string; rule: StandingRule | null; start: string; inWeek: boolean; confirmed: boolean }
		| { kind: 'joined'; actName: string; eventName: string; venueName: string; date: string | null; inWeek: boolean }
) {
	const day = (d: string) => `${DAYS[isoDay(d)].slice(0, 3)} ${shortDate(d)}`;
	const tail = o.inWeek ? '' : ' Not in this week, so not in the rows below.';
	if (o.kind === 'joined') return `Added ${o.actName} to ${o.eventName} at ${o.venueName}${o.date ? ` for ${day(o.date)}` : ', every week it runs'}.${tail}`;
	// A name that already says where (the default, "[act] at [venue]") isn't followed by the venue again.
	const where = norm(o.eventName).endsWith(` at ${norm(o.venueName)}`) ? o.eventName : `${o.eventName} at ${o.venueName}`;
	return `Saved ${where} — ${o.rule ? `${patternLine(o.rule)}, starting ${day(o.start)}` : patternLine(null, o.start)}. ${o.confirmed ? 'Confirmed — the act told you.' : 'A lead until a call confirms it.'}${tail}`;
}

/** The fields each night row posts on Apply, one of each per row, in this order (index 0 the sender, 4 the tick). */
export const ROW_FIELDS = ['c_phone', 'c_key', 'c_status', 'c_value', 'c_tick', 'c_sugg', 'c_start', 'c_end', 'c_scope', 'c_tsugg', 'c_price', 'c_psugg', 'c_lineup', 'c_lsugg', 'c_okind', 'c_olabel', 'c_ocond', 'c_ountil', 'c_oscope', 'c_osugg'] as const;
