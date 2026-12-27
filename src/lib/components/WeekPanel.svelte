<script lang="ts" module>
	import type { Marker, NightRow, Sender, Status, Why } from '#lib/inbox/weekreview.js';
	import type { MediaRow } from '#lib/inbox/media.js';
	export type PanelRow = NightRow & { marker: Marker; why: Why | null };
	export type PanelMessage = {
		row: { id: string; kind: string; direction: string; text: string | null; caption: string | null; sentAt: string; media?: MediaRow | null };
		text: string | null;
		edited: boolean;
		deleted: boolean;
		orphan: boolean;
	};
	export type PanelBlock = {
		sender: Sender;
		rows: PanelRow[];
		messages: PanelMessage[];
		lastAt: string;
		settled: boolean;
		whatsapp?: { n: number; at: string } | null;
		appliedAt?: string | null; // the latest Apply on this sender's week, here or from WhatsApp
	};
	/** A collector's flyers, drawn by the page (a snippet) but sorted, filtered and searched with everyone. */
	export type CollectorItem = { phone: string; name: string; words: string[] };
</script>

<script lang="ts">
	import MediaView from '#lib/components/MediaView.svelte';
	import { OFFER_KINDS } from '#lib/build/fact.js';
	// One or more senders' weeks, each beside the nights it speaks for: choose a
	// status per night — with Confirm, its time, price, lineup and offer — tick it, apply. Every write is a click, checked again on the
	// server (the claim rules), and nothing is sent. Shared by /inbox/week and a
	// thread's own page.
	import { enhance, deserialize } from '$app/forms';
	import type { ActionResult } from '$app/forms';
	import { tick, type Snippet } from 'svelte';
	import { attentionLine, attentionOf, byAttention, counts, matchesSearch, unattached, SHOWS, type Attention, type Show } from '#lib/inbox/attention.js';
	import { choiceFrom, chip, fillsRow, type RunView, type SuggestionView } from '#lib/inbox/suggest.js';
	import {
		statusesFor,
		detailsFor,
		noChoice,
		actionLabel,
		inRotation,
		asksScope,
		bills,
		clashLine,
		clashes,
		joinLabel,
		type Choice,
		type VenueNight,
		type Wanted
	} from '#lib/inbox/weekreview.js';
	import { DAYS, isoDay, standingRule } from '#lib/build/add.js';
	import { ORDINALS } from '#lib/build/recurrence.js';
	import { whoLabel } from '#lib/inbox/who.js';
	import { nearVenues } from '#lib/build/import.js';
	import { CATEGORIES, categoryLabel } from '#lib/build/categories.js';
	import { dayHeading, needsText, shortDate } from '#lib/build/week.js';
	import { turnOn } from '#lib/build/actsOn.js';
	import { firstRun } from '#lib/build/add.js';
	import { defaultNightName, joinDate, ROW_FIELDS } from '#lib/inbox/weekreview.js';

	let {
		blocks,
		week,
		venues,
		nights,
		suggestions = {},
		runs = {},
		reader = null,
		view = null,
		onview = () => {},
		collectors = [],
		collector
	}: {
		blocks: PanelBlock[];
		week: string;
		venues: { id: string; name: string; zoneName: string | null }[];
		nights: VenueNight[];
		// Stage 2: Claude's reading of each sender's week, by phone — a pre-fill, never a write.
		suggestions?: Record<string, SuggestionView[]>;
		runs?: Record<string, RunView>;
		reader?: { status: Record<string, string>; reread: (phone: string) => void } | null;
		// /inbox/week: Needs you · Ready · All and the search (the page keeps them in the URL). Null on a thread page: every block, as it comes.
		view?: { show: Show; q: string } | null;
		onview?: (v: { show: Show; q: string }, push: boolean) => void;
		collectors?: CollectorItem[];
		collector?: Snippet<[CollectorItem]>;
	} = $props();

	// After an Apply, the applied senders' blocks as the server now has them, swapped in where they
	// sit — until the page's own data is newer (a re-read, a save that reloads the week).
	type Fresh = { base: PanelBlock[]; blocks: Record<string, PanelBlock>; suggestions: Record<string, SuggestionView[]>; runs: Record<string, RunView> };
	let fresh = $state.raw<Fresh | null>(null); // raw: `base` must stay the very array the page passed
	const current = $derived(fresh?.base === blocks ? fresh : null);
	const sugs = $derived(current ? { ...suggestions, ...current.suggestions } : suggestions);
	const reads = $derived(current ? { ...runs, ...current.runs } : runs);
	// The blocks stay in the order they were first shown this week: a block applied (settled) keeps
	// its place rather than dropping to the bottom under you.
	let seen = $state<{ week: string; phones: string[] }>({ week: '', phones: [] });
	type Item = { phone: string; name: string; kind: 'act' | 'venue' | 'collector'; block: PanelBlock | null; collector: CollectorItem | null };
	const items = $derived.by((): Item[] => {
		const own = new Set(blocks.map((b) => b.sender.phone));
		return [
			...blocks.map((b) => {
				const cur = current?.blocks[b.sender.phone] ?? b;
				return { phone: b.sender.phone, name: cur.sender.name, kind: cur.sender.kind, block: cur, collector: null };
			}),
			...collectors.filter((c) => !own.has(c.phone)).map((c) => ({ phone: c.phone, name: c.name, kind: 'collector' as const, block: null, collector: c }))
		];
	});
	const blockId = (phone: string) => `block-${phone.replace(/[^0-9a-z]/gi, '')}`;

	// The choices, per night per sender — filled from an open suggestion when there is one (stage 2).
	const id = (b: PanelBlock, r: PanelRow) => `${b.sender.phone}|${r.key}`;
	let gone = $state<string[]>([]); // suggestions dismissed here: gone at once, no reload
	const mine = (b: PanelBlock) => (sugs[b.sender.phone] ?? []).filter((s) => !gone.includes(s.id));
	// A night's suggestions: one now (its status and details); several from before 22 Dec (a time, a price, an offer apart).
	const rowSuggestions = (b: PanelBlock, r: PanelRow) => mine(b).filter((s) => s.key === r.key && fillsRow(s));
	const newNights = (b: PanelBlock) => mine(b).filter((s) => s.action === 'ADD');
	let choices = $state<Record<string, Choice>>({});
	let filledFrom: Record<string, string> = {}; // the open suggestions each row was last filled from
	/** A row's parts filled from suggestion `sid`, emptied; the status too if it came from it. */
	function unfill(c: Choice, sid: string): Choice {
		const n = noChoice(c.key);
		const next: Choice = { ...c, time: c.time.suggestionId === sid ? n.time : c.time, price: c.price.suggestionId === sid ? n.price : c.price, lineup: c.lineup.suggestionId === sid ? n.lineup : c.lineup, offer: c.offer.suggestionId === sid ? n.offer : c.offer };
		return c.suggestionId === sid ? { ...next, status: null, ticked: false, suggestionId: null } : next;
	}

	// "from: Mon 09:12" — the message a suggestion came from, lit up on the left.
	let lit = $state<string | null>(null);
	function show(messageId: string) {
		lit = messageId;
		document.getElementById(`msg-${messageId}`)?.scrollIntoView({ block: 'center', behavior: 'smooth' });
	}
	// Dismiss, with an optional reason: a fetch, since the rows sit inside the apply form.
	let dismissing = $state<string | null>(null);
	let dismissWhy = $state('');
	let dismissError = $state<string | null>(null);
	async function dismiss(sid: string) {
		const body = new FormData();
		body.set('id', sid);
		body.set('reason', dismissWhy);
		busy = true;
		try {
			const res = await fetch('?/dismiss', { method: 'POST', body, headers: { 'x-sveltekit-action': 'true' } });
			const result = deserialize(await res.text());
			if (result.type === 'failure') dismissError = String(result.data?.error ?? 'Couldn’t dismiss it.');
			else {
				dismissing = null;
				dismissWhy = '';
				dismissError = null;
				// Gone from the page where it was: a row it filled goes back to unchosen. Nothing else changed.
				gone = [...gone, sid];
				for (const k of Object.keys(choices)) choices[k] = unfill(choices[k], sid);
			}
		} catch {
			dismissError = 'No connection — nothing changed.';
		} finally {
			busy = false;
		}
	}
	const CONF: Record<string, string> = { EXACT: 'text-vetted', LIKELY: 'text-chill', UNSURE: 'text-social' };
	function choose(b: PanelBlock, r: PanelRow, status: Status) {
		if (status === 'REMOVE' && !confirm(`Take ${b.sender.name} off ${r.eventName} for good — every week, not just this one?`)) return;
		const c = choices[id(b, r)];
		c.status = status;
		c.ticked = true;
		// A swap starts from the act whose turn it isn't. The details stay as typed: they go only with a Confirm.
		c.value = status === 'SWAP' || status === 'REANCHOR' ? (r.rotation.find((a) => a !== r.turn) ?? '') : '';
	}
	const ticks = $derived(Object.entries(choices).filter(([, c]) => c.ticked && c.status).map(([k]) => k.slice(0, k.indexOf('|'))));
	const chosen = $derived(ticks.length);
	// Ticks in blocks not drawn (another view, the search, a folded line) are never applied unseen: "Apply all chosen" leaves them unless you say so.
	const hiddenTicks = $derived(view ? ticks.filter((p) => !open_.has(p)).length : 0);
	let withHidden = $state(false);
	let busy = $state(false);
	type Update = (o?: { reset?: boolean; navigate?: boolean }) => Promise<void>;
	// What the last Apply wrote on each block ("Applied 4 · 21:12"); an applied block's nights fold
	// away until opened again. Kept by phone, so a reload of the week doesn't lose them.
	let applied = $state<Record<string, { n: number; at: string; via?: string }>>({});
	// An Apply from WhatsApp ([Apply plain confirms]) reads like one made here — until an Apply here, or the sender writes again.
	const appliedOf = (b: PanelBlock) => applied[b.sender.phone] ?? (b.whatsapp && b.whatsapp.at > b.lastAt ? { ...b.whatsapp, via: 'WhatsApp' } : undefined);
	let expanded = $state<Record<string, boolean>>({});
	let applyError = $state<{ phone: string | null; text: string } | null>(null);
	// Nights that couldn't be written on the last Apply, by row id: the row keeps its choice and says why.
	let rowErrors = $state<Record<string, string>>({});
	const folded = (b: PanelBlock) => (appliedOf(b)?.n ?? 0) > 0 && !expanded[b.sender.phone];

	// ─── Who needs me: the same rule as the WhatsApp summary's "N need you" (lib/inbox/attention.ts) ───
	const latestApplied = (it: Item) => [applied[it.phone]?.at, it.block?.appliedAt, it.block?.whatsapp?.at].filter((t): t is string => !!t).sort().at(-1) ?? null;
	const states = $derived(
		Object.fromEntries(
			items.map((it) => [
				it.phone,
				attentionOf(
					it.block
						? { rows: it.block.rows, suggestions: mine(it.block), run: reads[it.phone], appliedAt: latestApplied(it), unattached: unattached(it.block.sender) }
						: { rows: [], suggestions: (sugs[it.phone] ?? []).filter((s) => !gone.includes(s.id)), run: reads[it.phone], appliedAt: null }
				)
			])
		)
	);
	const stateOf = (it: Item): Attention => states[it.phone]?.state ?? 'done';
	// The order is set when the week is first shown — Needs you, Ready, Done, by name — and then kept:
	// a block whose state changes after an Apply stays where it is rather than moving under you.
	const ordered = $derived.by(() => {
		const byPhone = new Map(items.map((it) => [it.phone, it]));
		const known = seen.week === week ? seen.phones.filter((p) => byPhone.has(p)) : [];
		const added = items.filter((it) => !known.includes(it.phone));
		if (view) added.sort((a, b) => byAttention({ state: stateOf(a), name: a.name }, { state: stateOf(b), name: b.name }));
		return [...known, ...added.map((it) => it.phone)].map((p) => byPhone.get(p)!);
	});
	const shown = $derived(ordered.flatMap((it) => (it.block ? [it.block] : [])));
	// Applied while in view, then out of its group: kept as one line ("moved to Done") until the next load.
	let moved = $state<Record<string, true>>({});
	const wordsOf = (it: Item) =>
		it.block ? [it.name, ...it.block.sender.names, ...it.block.rows.flatMap((r) => [r.eventName, r.venueName, r.billing, ...r.lineup])] : [it.name, ...(it.collector?.words ?? [])];
	const inView = (it: Item) => !view || ((view.show === 'all' || stateOf(it) === view.show || !!moved[it.phone]) && matchesSearch(view.q, wordsOf(it)));
	/** One line, opened on a click: a Done block in All, or a block an Apply moved out of the view. */
	const oneLine = (it: Item) => !!view && !expanded[it.phone] && ((view.show === 'all' && stateOf(it) === 'done') || (!!moved[it.phone] && view.show !== 'all' && stateOf(it) !== view.show));
	const visible = $derived(ordered.filter(inView));
	const open_ = $derived(new Set(visible.filter((it) => !oneLine(it)).map((it) => it.phone))); // the blocks drawn in full
	const tally = $derived(counts(ordered.map(stateOf)));
	const SHOW_LABEL: Record<Show, string> = { needs: 'Needs you', ready: 'Ready', all: 'All' };
	const TONE: Record<Attention, string> = { needs: 'text-social', ready: 'text-chill', done: 'text-dim' };
	const STATE_LABEL: Record<Attention, string> = { needs: 'needs you', ready: 'ready', done: 'done' };
	const MOVED_TO: Record<Attention, string> = { needs: 'Needs you', ready: 'Ready', done: 'Done' };
	const appliedInfo = (it: Item) => (it.block ? appliedOf(it.block) : undefined) ?? null;
	let searchEl = $state<HTMLInputElement | null>(null);
	function onKey(e: KeyboardEvent) {
		if (!view || e.key !== '/' || e.metaKey || e.ctrlKey || e.altKey) return;
		const t = e.target as HTMLElement | null;
		if (t && (t.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(t.tagName))) return;
		e.preventDefault();
		searchEl?.focus();
	}

	// Each row's choice, filled from its open suggestion (after `shown`, which it walks).
	$effect.pre(() => {
		for (const b of shown)
			for (const r of b.rows) {
				const k = id(b, r);
				const list = rowSuggestions(b, r);
				const open = list
					.filter((s) => s.status === 'OPEN')
					.map((s) => s.id)
					.join(',');
				const c = choices[k];
				// A fresh read refills a row nobody has chosen on, or one still holding an older suggestion.
				if (!c || ((filledFrom[k] ?? '') !== open && (!c.status || filledFrom[k]))) {
					choices[k] = choiceFrom(r.key, list);
					filledFrom[k] = open;
				}
			}
	});
	// Below the state it resets: a $effect.pre's first run is during setup.
	$effect.pre(() => {
		const phones = ordered.map((it) => it.phone);
		if (seen.week !== week) {
			// Another week: what was applied or dismissed on this one says nothing about it.
			applied = {};
			expanded = {};
			gone = [];
			moved = {};
		}
		if (seen.week !== week || phones.length !== seen.phones.length || phones.some((p, i) => p !== seen.phones[i])) seen = { week, phones };
	});
	const hhmm = (iso: string) => new Date(iso).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', timeZone: 'Africa/Kampala' });
	// Applied rows are written: clear their choices so they read their new state — all but the rows that failed.
	const clearTicked = (phones: string[] | null) => {
		for (const k of Object.keys(choices))
			if (choices[k].ticked && !rowErrors[k] && (!phones || phones.includes(k.slice(0, k.indexOf('|'))))) {
				choices[k] = noChoice(choices[k].key);
				filledFrom[k] = '';
			}
	};
	const drawn = (el: Element | null | undefined): el is Element => !!el && el.isConnected && el.getClientRects().length > 0;
	/** Keep the place where it is on screen across a change to the page (rows folding away above it). `after`: where that place is once changed — a block folded to one line has its own. */
	async function holdPlace(el: Element | null | undefined, change: () => void, after?: () => Element | null) {
		const before = el?.getBoundingClientRect().top;
		change();
		await tick();
		const now = drawn(el) ? el : after?.();
		if (drawn(now) && before !== undefined) window.scrollBy(0, now.getBoundingClientRect().top - before);
	}
	type Applied = {
		written: Record<string, number>;
		errors: Record<string, Record<string, string>>;
		at: string;
		phones: string[];
		blocks: PanelBlock[];
		suggestions: Record<string, SuggestionView[]>;
		runs: Record<string, RunView>;
	};
	/**
	 * Send only the rows being applied: the ticked ones (of one block, for its own Apply). The form
	 * holds every row of every sender — ~1,850 fields on a full week, which production refused
	 * outright (24 Dec) — and the server skips unticked rows anyway. Each row posts one of each field.
	 */
	function onlyTicked(fd: FormData, only: string | null, phones: Set<string> | null) {
		const cols = ROW_FIELDS.map((k) => fd.getAll(k));
		const n = cols[1].length;
		if (cols.some((c) => c.length !== n)) return; // not the shape this expects: send it as it is
		const keep = [...Array(n).keys()].filter((i) => cols[4][i] === '1' && (only ? cols[0][i] === only : !phones || phones.has(String(cols[0][i]))));
		for (const k of ROW_FIELDS) fd.delete(k);
		for (const i of keep) ROW_FIELDS.forEach((k, j) => fd.append(k, cols[j][i]));
	}
	const submit = ({ formData, submitter }: { formData: FormData; submitter: HTMLElement | null }) => {
		busy = true;
		applyError = null;
		const only = submitter?.getAttribute('name') === 'only' ? submitter.getAttribute('value') : null;
		for (const k of Object.keys(rowErrors)) if (!only || k.startsWith(`${only}|`)) delete rowErrors[k];
		onlyTicked(formData, only, view && !withHidden ? open_ : null);
		return async ({ result, update }: { result: ActionResult; update: Update }) => {
			busy = false;
			if (result.type === 'failure') {
				applyError = { phone: only, text: String(result.data?.error ?? 'The save failed. Nothing was written.') };
				return;
			}
			// Anything else that isn't a success (a refused request, a server error, the network):
			// said on the page, which stays as it is — never SvelteKit's bare error page.
			if (result.type === 'error') {
				const status = (result as { status?: number }).status;
				applyError = { phone: only, text: `The Apply didn’t reach the register${status ? ` (${status})` : ''} — nothing was written. Your choices are still here; try again.` };
				return;
			}
			const done = result.type === 'success' ? (result.data?.done as Applied | number | undefined) : undefined;
			if (!done || typeof done !== 'object' || !('blocks' in done)) {
				// A page that doesn't send its blocks back (the thread page): reload it, in place —
				// SvelteKit would otherwise land on the action's URL and scroll to the top.
				await update({ reset: false, navigate: false });
				clearTicked(null);
				return;
			}
			// The block applied stays put on screen: its foot (or, for Apply all, the first block in view).
			const anchor = only
				? document.getElementById(`${blockId(only)}-foot`)
				: [...document.querySelectorAll('[data-block]')].find((el) => el.getBoundingClientRect().bottom > 80);
			const wasOpen = new Set(open_);
			await holdPlace(anchor, () => {
				const was = current ?? { base: blocks, blocks: {}, suggestions: {}, runs: {} };
				const next: Fresh = { base: blocks, blocks: { ...was.blocks }, suggestions: { ...was.suggestions }, runs: { ...was.runs } };
				for (const b of done.blocks) next.blocks[b.sender.phone] = b;
				for (const p of done.phones) {
					next.suggestions[p] = done.suggestions[p] ?? [];
					if (done.runs[p]) next.runs[p] = done.runs[p];
				}
				fresh = next;
				for (const [p, errs] of Object.entries(done.errors ?? {})) for (const [key, text] of Object.entries(errs)) rowErrors[`${p}|${key}`] = text;
				for (const [p, n] of Object.entries(done.written)) {
					applied[p] = { n, at: done.at };
					expanded[p] = !!done.errors?.[p]; // a night that failed stays in view, with its reason
					if (wasOpen.has(p)) moved[p] = true; // if it leaves the view now, it stays as one line
				}
				clearTicked(Object.keys(done.written));
				withHidden = false;
			}, () => document.getElementById(`${blockId(only ?? '')}-line`));
		};
	};
	// "Next sender ↓": the block just below, by sender (not by object, which a swapped-in block isn't).
	// In view only: the next block drawn in full after this one.
	const nextAfter = (phone: string) => {
		const list = view ? visible.filter((it) => !oneLine(it)) : ordered;
		const i = list.findIndex((x) => x.phone === phone);
		return i < 0 ? null : (list[i + 1] ?? null);
	};
	const anySuggestions = $derived(Object.values(sugs).some((l) => l.length));
	async function jump(e: MouseEvent, phone: string) {
		e.preventDefault();
		const it = ordered.find((x) => x.phone === phone);
		if (it && oneLine(it)) {
			expanded[phone] = true; // a folded line opens
			await tick();
		}
		document.getElementById(blockId(phone))?.scrollIntoView({ behavior: 'smooth', block: 'start' });
	}

	const STATE: Record<string, string> = { lead: 'text-dim', confirmed: 'text-vetted', off: 'text-energy' };
	const MARK: Record<string, string> = { confirmed: 'text-vetted', silent: 'text-dim', disagrees: 'text-energy', 'ask the act': 'text-social' };
	const label = (s: Sender) => whoLabel(s.kind === 'act' ? 'Act' : 'Venue', s.person, s.personRole);
	const time = (iso: string) => new Date(iso).toLocaleString('en-GB', { weekday: 'short', hour: '2-digit', minute: '2-digit', timeZone: 'Africa/Kampala' });
	const MEDIA: Record<string, string> = { IMAGE: 'image', VIDEO: 'video', DOCUMENT: 'document', STICKER: 'sticker' };

	// Add a night: the venue by near-match, or a new one; the patterns /add offers.
	let addFor = $state<string | null>(null);
	let venueQuery = $state('');
	let venueId = $state('');
	let repeat = $state<'once' | 'weekly' | 'fortnightly' | 'monthly'>('once');
	let addDay = $state('');
	let addDate = $state('');
	let anchorDate = $state('');
	let ordinal = $state('LAST');
	let addName = $state('');
	let addCategory = $state('OTHER');
	let separate = $state(false); // "Create a new night anyway", past the duplicate guard
	let joinScope = $state<'date' | 'standing'>('date'); // joining a standing night: this week only, unless "every week"
	let addStart = $state('');
	let asLead = $state(false); //                 a suggested night saved as a lead even from an act (outside the week)
	let addSuggestion = $state<string | null>(null); // the suggestion the form was filled from
	let added = $state<Record<string, string>>({}); // the last save's confirmation, per sender
	const REPEAT_WORDS = [
		['once', 'this date only'],
		['weekly', 'weekly'],
		['fortnightly', 'every other week'],
		['monthly', 'monthly']
	] as const;
	let addError = $state<string | null>(null); // the last save's refusal, shown by its Save button
	function resetAdd() {
		addError = null;
		venueQuery = venueId = addDay = addDate = anchorDate = addName = addStart = '';
		asLead = false;
		addSuggestion = null;
		repeat = 'once';
		addCategory = 'OTHER';
		ordinal = 'LAST';
		separate = false;
		joinScope = 'date';
	}
	function toggleAdd(phone: string) {
		const opening = addFor !== phone;
		resetAdd();
		addFor = opening ? phone : null;
		if (opening) delete added[phone];
	}
	/** "Fill Add a night" from a suggested new night: every field stays editable. */
	function fillAdd(b: PanelBlock, s: SuggestionView) {
		const n = s.payload.night;
		if (!n) return;
		resetAdd();
		addFor = b.sender.phone;
		delete added[b.sender.phone];
		if (b.sender.kind === 'act') {
			venueQuery = n.venueName;
			venueId = n.venueId ?? '';
		}
		repeat = n.repeat;
		if (n.repeat === 'once') addDate = n.date;
		else addDay = String(n.day);
		addStart = s.payload.startTime ?? '';
		addName = n.name ?? '';
		addCategory = n.category ?? 'OTHER';
		asLead = n.lead;
		addSuggestion = s.id;
	}
	// The duplicate guard, live: the chosen venue's nights on that weekday or date.
	const open = $derived(shown.find((b) => b.sender.phone === addFor));
	const addVenueId = $derived(open?.sender.kind === 'venue' ? open.sender.id : venueId);
	// A blank Name saves as "[act] at [venue]" ("[Category] at [venue]" with nobody billed) — shown as its placeholder.
	const addVenueName = $derived(
		open?.sender.kind === 'venue' ? open.sender.name : (venues.find((v) => v.id === venueId)?.name ?? venueQuery.trim())
	);
	const defaultName = $derived(
		open && addVenueName ? defaultNightName({ lineup: open.sender.kind === 'act' ? [open.sender.name] : [], venueName: addVenueName, category: addCategory }) : ''
	);
	const want = $derived.by((): Wanted | null => {
		const name = addName.trim() || defaultName;
		if (repeat === 'once') return /^\d{4}-\d{2}-\d{2}$/.test(addDate) ? { date: addDate, name } : null;
		const r = standingRule(repeat, { day: Number(addDay) || null, anchorDate, monthlyOrdinal: ordinal });
		return 'error' in r ? null : { rule: r, name };
	});
	const clash = $derived(addVenueId && want ? clashes(nights, addVenueId, want) : []);
	const clashVenue = $derived(venues.find((v) => v.id === addVenueId)?.name ?? open?.sender.name ?? '');
	// After a save: close the form, say what was made; the reload puts it in the block's rows.
	const submitAdd = (phone: string) => () => {
		busy = true;
		addError = null;
		return async ({ result, update }: { result: ActionResult; update: Update }) => {
			// A refusal shows by the Save button, where you are — not at the top of the page.
			if (result.type === 'failure') {
				busy = false;
				addError = String(result.data?.error ?? 'The save failed. Nothing was written.');
				return;
			}
			// In place: SvelteKit would otherwise land on the action's URL (the week dropped) and scroll to the top.
			await update({ reset: false, navigate: false });
			busy = false;
			const done = result.type === 'success' ? (result.data?.done as { message?: string } | undefined) : undefined;
			if (done?.message) {
				added[phone] = done.message;
				resetAdd();
				addFor = null;
			}
		};
	};
	const matches = $derived(
		venueQuery.trim().length < 2
			? []
			: [...new Map([...nearVenues(venueQuery, venues), ...venues.filter((v) => v.name.toLowerCase().includes(venueQuery.trim().toLowerCase()))].map((v) => [v.id, v])).values()].slice(0, 6)
	);
</script>

{#snippet sourced(s: SuggestionView)}
	<!-- Where it came from, and Dismiss (with an optional reason). -->
	<p class="flex flex-wrap items-center gap-x-2 gap-y-1">
		{#each s.evidence as e (e.id)}<button type="button" class="text-chill underline" onclick={() => show(e.id)}>from: {time(e.at)}</button>{/each}
		{#if dismissing === s.id}
			<input bind:value={dismissWhy} class="input h-8 min-w-40 flex-1 text-xs" placeholder="Why — optional" aria-label="Why dismiss" />
			<button type="button" class="btn h-8 text-xs" disabled={busy} onclick={() => dismiss(s.id)}>Dismiss</button>
			<button type="button" class="text-dim underline" onclick={() => ((dismissing = null), (dismissError = null))}>cancel</button>
			{#if dismissError}<span class="text-energy">{dismissError}</span>{/if}
		{:else}
			<button type="button" class="text-dim underline" onclick={() => ((dismissing = s.id), (dismissWhy = ''), (dismissError = null))}>Dismiss</button>
		{/if}
	</p>
{/snippet}

{#snippet suggested(s: SuggestionView)}
	<p>
		<span class="font-semibold {s.status === 'STALE' ? 'text-dim' : 'text-chill'}">✦ {chip(s)}</span>
		<span class="font-mono text-[10px] uppercase {CONF[s.confidence]}">{s.confidence.toLowerCase()}</span>
		{#if s.status === 'STALE'}<span class="text-dim">· new messages — re-read</span>{/if}
	</p>
	<p class="text-dim">{s.reason}</p>
{/snippet}

<!-- Capture: ahead of the header's search, which also wants "/" and steps aside when this takes it. -->
<svelte:window onkeydowncapture={onKey} />

<form method="POST" action="?/apply" use:enhance={submit} class="space-y-4">
	<input type="hidden" name="week" value={week} />
	{#if view}
		<!-- What needs me, without scrolling: the three groups, the search, and everyone in view. -->
		<div class="space-y-2">
			<div class="flex flex-wrap items-center gap-2">
				<div class="flex gap-1" role="group" aria-label="Show">
					{#each SHOWS as k (k)}
						<button
							type="button"
							class="h-9 rounded border px-3 text-sm {view.show === k ? 'border-chill bg-chill/15' : 'border-line text-dim hover:text-fg'}"
							aria-pressed={view.show === k}
							onclick={() => onview({ show: k, q: view.q }, true)}>{SHOW_LABEL[k]} <span class="font-mono text-xs">{tally[k]}</span></button
						>
					{/each}
				</div>
				<input
					bind:this={searchEl}
					type="search"
					value={view.q}
					oninput={(e) => onview({ show: view.show, q: e.currentTarget.value }, false)}
					onkeydown={(e) => {
						if (e.key === 'Escape') {
							e.preventDefault();
							onview({ show: view.show, q: '' }, false);
						}
					}}
					class="input h-9 min-w-0 flex-1 sm:max-w-72"
					placeholder="Search senders, acts, venues  ( / )"
					aria-label="Search senders, acts and venues"
				/>
			</div>
			<ul class="grid gap-x-6 gap-y-1 text-sm sm:grid-cols-2 lg:grid-cols-3" aria-label="Senders in view">
				{#each visible as it (it.phone)}
					<li class="flex min-w-0 items-baseline gap-2">
						<a href="#{blockId(it.phone)}" class="truncate text-chill underline" onclick={(e) => jump(e, it.phone)}>{it.name}</a>
						<span class="shrink-0 font-mono text-[10px] tracking-wider text-dim uppercase">{it.kind}</span>
						<span class="ml-auto shrink-0 text-xs {TONE[stateOf(it)]}">{attentionLine(states[it.phone], appliedInfo(it))}</span>
						{#if reader && states[it.phone]?.read}
							<!-- Not read yet, new messages since, or a failed read: read them from here. -->
							{#if reader.status[it.phone] === 'reading'}<span class="shrink-0 text-xs text-chill">Reading…</span>
							{:else}<button type="button" class="shrink-0 text-xs text-chill underline" disabled={busy} onclick={() => reader.reread(it.phone)}>{states[it.phone].read === 'unread' ? 'Read' : states[it.phone].read === 'failed' ? 'Retry' : 'Re-read'}</button>{/if}
						{/if}
					</li>
				{:else}
					<li class="text-dim">
						{#if view.q.trim()}Nothing matches “{view.q.trim()}” in {SHOW_LABEL[view.show]}{view.show !== 'all' ? '' : '.'}{#if view.show !== 'all'} — <button type="button" class="text-chill underline" onclick={() => onview({ show: 'all', q: view.q }, true)}>search All</button>{/if}
						{:else if view.show === 'needs'}Nothing needs you this week.{tally.ready ? ` ${tally.ready} ready to apply.` : ''}
						{:else}Nothing here.{/if}
					</li>
				{/each}
			</ul>
		</div>
	{/if}
	{#if ordered.length > 1}
		<div class="sticky top-0 z-10 flex flex-wrap items-center justify-between gap-2 border-b border-line bg-ink/95 py-2">
			<p class="text-xs text-dim">
				{chosen} chosen{hiddenTicks ? `, ${hiddenTicks} in a hidden block` : ` across ${view ? open_.size : ordered.length} senders`}
				{#if hiddenTicks}
					<label class="ml-2 inline-flex items-center gap-1 text-fg"><input type="checkbox" bind:checked={withHidden} /> apply {hiddenTicks === 1 ? 'it' : 'them'} too</label>
				{/if}
			</p>
			<button class="btn-primary h-11 text-sm" disabled={busy || !(withHidden ? chosen : chosen - hiddenTicks)}>Apply all chosen</button>
		</div>
	{/if}

	{#if applyError && !applyError.phone}<p class="text-sm text-energy" role="alert">{applyError.text}</p>{/if}

	{#each ordered as it (it.phone)}
		{@const shownHere = inView(it)}
		{@const line = shownHere && oneLine(it)}
		{#if line}
			<!-- Done (in All), or moved out of this view by an Apply: one line, opened on a click. -->
			<button
				type="button"
				id="{blockId(it.phone)}-line"
				class="panel flex w-full flex-wrap items-baseline gap-x-3 gap-y-1 py-2 text-left text-sm"
				onclick={() => (expanded[it.phone] = true)}
			>
				<span class="font-semibold">{it.name}</span>
				<span class="font-mono text-[10px] tracking-wider text-dim uppercase">{it.kind} · {STATE_LABEL[stateOf(it)]}</span>
				<span class="text-xs text-dim">
					{#if appliedInfo(it)?.n}✓ Applied {appliedInfo(it)!.n} · {hhmm(appliedInfo(it)!.at)}{appliedInfo(it)!.via ? ` · via ${appliedInfo(it)!.via}` : ''}{:else}{attentionLine(states[it.phone], appliedInfo(it))}{/if}
					{#if moved[it.phone] && view && stateOf(it) !== view.show}<span class="text-chill"> · moved to {MOVED_TO[stateOf(it)]}</span>{/if}
				</span>
				<span class="ml-auto text-xs text-chill underline">show</span>
			</button>
		{/if}
		{#if it.collector}
			<section id={blockId(it.phone)} data-block hidden={!shownHere || line} class="panel scroll-mt-20">
				{@render collector?.(it.collector)}
				{#if nextAfter(it.phone)}
					{@const nx = nextAfter(it.phone)!}
					<p class="pt-2 text-right"><a href="#{blockId(nx.phone)}" class="text-sm text-chill underline" onclick={(e) => jump(e, nx.phone)}>Next sender ↓ <span class="text-dim">{nx.name}</span></a></p>
				{/if}
			</section>
		{:else if it.block}
		{@const b = it.block}
		{@const leadOnly = unattached(b.sender)}
		{@const run = reads[b.sender.phone]}
		{@const done = appliedOf(b)}
		{@const next = nextAfter(b.sender.phone)}
		<section id={blockId(b.sender.phone)} data-block hidden={!shownHere || line} class="panel grid scroll-mt-20 gap-4 lg:grid-cols-[minmax(0,2fr)_minmax(0,3fr)] {b.settled ? 'opacity-70' : ''}">
			<!-- What they said -->
			<div class="min-w-0 space-y-2">
				<p class="text-lg font-semibold">{b.sender.name}</p>
				<p class="font-mono text-[10px] tracking-wider text-dim">{label(b.sender)}{b.settled ? ' · settled' : ''}</p>
				<ol class="space-y-1.5 text-sm">
					{#each b.messages as m (m.row.id)}
						{@const ours = m.row.direction === 'OUT_ECHO'}
						<li id="msg-{m.row.id}" class="rounded border px-2 py-1 {ours ? 'ml-6 border-chill/40 bg-chill/10' : 'border-line bg-ink/40'} {lit === m.row.id ? 'ring-2 ring-chill' : ''}">
							<p class="font-mono text-[10px] text-dim">{ours ? 'you, from phone · ' : ''}{time(m.row.sentAt)}{m.edited ? ' · edited' : ''}</p>
							{#if m.deleted}<p class="text-dim italic">deleted by sender</p>
							{:else if m.row.kind === 'TEXT' || m.orphan}<p class="whitespace-pre-wrap">{m.text}</p>
							{:else if m.row.kind === 'VOICE' || m.row.kind === 'AUDIO'}<p>🎙 voice note — listen on the phone</p>
							{:else if MEDIA[m.row.kind]}<MediaView messageId={m.row.id} kind={m.row.kind} caption={m.row.caption} media={m.row.media} phone={b.sender.phone} compact />
							{:else}<p class="text-dim">{m.row.kind.toLowerCase()}</p>{/if}
						</li>
					{/each}
				</ol>
				<a href="/inbox/{encodeURIComponent(b.sender.phone)}" class="text-xs text-chill underline">full thread →</a>
			</div>

			<!-- The nights they speak for -->
			<div class="min-w-0 space-y-2">
				{#if reader || run}
					<div class="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
						{#if reader?.status[b.sender.phone] === 'reading'}<span class="text-chill">Reading…</span>
						{:else if reader}<button type="button" class="text-chill underline" disabled={busy} onclick={() => reader.reread(b.sender.phone)}>{run ? 'Re-read' : 'Read'}</button>{/if}
						{#if run && !run.error}<span class="text-dim">read {time(run.at)}{run.stale ? ' · new messages since — re-read' : ''}</span>{/if}
					</div>
				{/if}
				{#if run?.error}
					<p class="rounded border border-energy/50 bg-energy/5 px-2 py-1 text-xs" role="alert">
						Couldn’t read — {#if reader}<button type="button" class="text-chill underline" onclick={() => reader.reread(b.sender.phone)}>retry</button>{:else}retry{/if}
						<span class="text-dim">({run.error})</span>
					</p>
				{/if}
				{#if run && !run.error && run.notes.length}
					<div class="rounded border border-social/40 bg-social/5 px-2 py-1 text-xs">
						<p class="font-semibold">For YSM</p>
						<ul class="list-disc pl-4">{#each run.notes as n, i (i)}<li>{n}</li>{/each}</ul>
					</div>
				{/if}
				{#if leadOnly}
					<p class="rounded border border-social/50 bg-social/5 px-2 py-1 text-xs">
						Not attached by hand with a person — this number’s word can’t settle {b.sender.name}’s nights. Attach it on the thread, or add leads.
					</p>
				{/if}
				{#if !b.rows.length}<p class="text-sm text-dim">No nights on file this week{b.sender.kind === 'act' ? ' billing this act' : ''}.</p>{/if}
				{#if done && done.n > 0}
					<p class="flex flex-wrap items-center gap-x-3 rounded border border-vetted/50 bg-vetted/5 px-2 py-1 text-xs" role="status">
						<span>✓ Applied {done.n} · {hhmm(done.at)}{done.via ? ` · via ${done.via}` : ''}</span>
						{#if b.rows.length}
							<button type="button" class="text-chill underline" onclick={() => (expanded[b.sender.phone] = !expanded[b.sender.phone])}>
								{expanded[b.sender.phone] ? 'hide the nights' : `show the nights (${b.rows.length})`}
							</button>
						{/if}
					</p>
				{:else if done}
					<p class="text-xs text-dim" role="status">Nothing ticked — nothing written · {hhmm(done.at)}</p>
				{/if}
				{#each folded(b) ? [] : b.rows as r (r.key)}
					{@const k = id(b, r)}
					{@const c = choices[k]}
					{@const sugs = rowSuggestions(b, r)}
					{@const details = detailsFor(b.sender.kind)}
					{@const withConfirm = c?.status === 'CONFIRM' && !leadOnly}
					<div class="space-y-1 rounded border border-line px-2 py-1.5 text-sm {c?.ticked ? 'border-chill/60 bg-chill/5' : ''} {rowErrors[k] ? 'border-energy/70' : ''}">
						<input type="hidden" name="c_phone" value={b.sender.phone} />
						<input type="hidden" name="c_key" value={r.key} />
						<input type="hidden" name="c_status" value={c?.status ?? ''} />
						<input type="hidden" name="c_value" value={c?.value ?? ''} />
						<input type="hidden" name="c_tick" value={c?.ticked ? '1' : ''} />
						<input type="hidden" name="c_sugg" value={c?.suggestionId ?? ''} />
						<input type="hidden" name="c_start" value={c?.time.start ?? ''} />
						<input type="hidden" name="c_end" value={c?.time.end ?? ''} />
						<input type="hidden" name="c_scope" value={c?.time.scope ?? 'date'} />
						<input type="hidden" name="c_tsugg" value={c?.time.suggestionId ?? ''} />
						<input type="hidden" name="c_price" value={c?.price.value ?? ''} />
						<input type="hidden" name="c_psugg" value={c?.price.suggestionId ?? ''} />
						<input type="hidden" name="c_lineup" value={c?.lineup.value ?? ''} />
						<input type="hidden" name="c_lsugg" value={c?.lineup.suggestionId ?? ''} />
						<input type="hidden" name="c_okind" value={c?.offer.kind ?? ''} />
						<input type="hidden" name="c_olabel" value={c?.offer.label ?? ''} />
						<input type="hidden" name="c_ocond" value={c?.offer.condition ?? ''} />
						<input type="hidden" name="c_ountil" value={c?.offer.until ?? ''} />
						<input type="hidden" name="c_oscope" value={c?.offer.scope ?? 'date'} />
						<input type="hidden" name="c_osugg" value={c?.offer.suggestionId ?? ''} />
						<div class="flex flex-wrap items-baseline justify-between gap-x-3">
							<p class="min-w-0">
								<span class="font-mono text-[11px] text-dim">{dayHeading(r.date).slice(0, 3)} {shortDate(r.date)}</span>
								<span class="font-semibold">{r.eventName}</span>
								<span class="text-dim">· {r.venueName} · {r.startTime ?? 'no time'}</span>
							</p>
							<p class="font-mono text-[10px] tracking-wider uppercase {STATE[r.state]}">
								{r.state}{r.missing.length ? ` · ${needsText(r.missing)}` : ''}{#if r.why}<span class="ml-1 text-social">· {r.why}</span>{/if}
							</p>
						</div>
						{#if r.billing}<p class="text-xs text-dim">{r.billing}</p>{/if}
						{#if r.rotation.length >= 2 && r.residencyId}<p class="text-xs text-dim">Acts take turns ({r.rotation.join(' → ')}) — by the order it’s {r.turn ?? '—'}’s turn{r.lineup[0] && r.turn && r.lineup[0] !== r.turn ? `; billed ${r.lineup[0]} this week` : ''}.</p>{/if}
						{#each r.clashes ?? [] as line (line)}<p class="text-xs text-energy">⚠ {line}</p>{/each}
						{#if r.marker}<p class="font-mono text-[10px] {MARK[r.marker.status]}">{r.marker.who}: {r.marker.status}{r.marker.detail ? ` — ${r.marker.detail}` : ''}</p>{/if}
						{#each sugs as sug (sug.id)}
							<div class="space-y-0.5 rounded border px-2 py-1 text-xs {sug.status === 'STALE' ? 'border-line opacity-60' : 'border-chill/40 bg-chill/5'}">
								{@render suggested(sug)}
								{@render sourced(sug)}
							</div>
						{/each}
						{#if c}
							<div class="flex flex-wrap items-center gap-1">
								<label class="mr-1 inline-flex h-9 items-center gap-1 text-xs"><input type="checkbox" bind:checked={c.ticked} disabled={!c.status} /> tick</label>
								{#each statusesFor(b.sender.kind, r) as a (a)}
									<button
										type="button"
										class="h-9 rounded border px-2 text-xs {c.status === a ? 'border-chill bg-chill/15' : 'border-line text-dim hover:text-fg'}"
										disabled={leadOnly && a !== 'LEAVE'}
										onclick={() => choose(b, r, a)}>{actionLabel(a, r, b.sender)}</button
									>
								{/each}
							</div>
							{#if c.status === 'SWAP' || c.status === 'REANCHOR'}
								<div class="flex flex-wrap items-center gap-2 text-xs">
									<select bind:value={c.value} class="input h-9" aria-label="Whose turn">{#each r.rotation as a (a)}<option value={a}>{a}</option>{/each}</select>
									<span class="text-dim">{c.status === 'SWAP' ? 'plays this date only — the order stays' : 'plays this date, and the turns follow from here'}{c.value && r.turn && c.value !== r.turn ? ` · by the order it’s ${r.turn}: noted for Wednesday’s call` : ''}</span>
								</div>
							{/if}
							<!-- The details: only with Confirm. Off, No longer plays here and a swap can't carry them — greyed out, never written. -->
							<fieldset disabled={!withConfirm} class="grid gap-1 text-xs {withConfirm ? '' : 'opacity-40'}" aria-label="With the confirm">
								<div class="flex flex-wrap items-center gap-2">
									<span class="w-12 text-dim">time</span>
									<input bind:value={c.time.start} class="input h-9 w-20 font-mono" placeholder={r.startTime ?? '21:00'} aria-label="Start time" />
									<span class="text-dim">to</span>
									<input bind:value={c.time.end} class="input h-9 w-20 font-mono" placeholder="end" aria-label="End time" />
									{#if r.residencyId && (c.time.start || c.time.end)}
										<label class="inline-flex items-center gap-1"><input type="radio" bind:group={c.time.scope} value="date" /> this week only</label>
										<label class="inline-flex items-center gap-1"><input type="radio" bind:group={c.time.scope} value="standing" /> every week</label>
									{/if}
								</div>
								<div class="flex items-center gap-2">
									<span class="w-12 shrink-0 text-dim">price</span>
									<input bind:value={c.price.value} class="input h-9 w-full" placeholder="Entry 20K · Adults 125K; Kids 4–10 75K · Free" aria-label="Price this date" />
								</div>
								<div class="flex items-center gap-2">
									<span class="w-12 shrink-0 text-dim">lineup</span>
									<input bind:value={c.lineup.value} class="input h-9 w-full" placeholder={r.lineup.length ? `as billed: ${r.lineup.join(', ')}` : 'who’s on this week, comma-separated'} aria-label="This week’s lineup" />
								</div>
								{#if details.includes('OFFER')}
									<div class="flex flex-wrap items-center gap-2">
										<span class="w-12 text-dim">offer</span>
										<select bind:value={c.offer.kind} class="input h-9" aria-label="Kind of offer">{#each OFFER_KINDS as kk (kk)}<option value={kk}>{kk}</option>{/each}</select>
										<input bind:value={c.offer.label} class="input h-9 min-w-48 flex-1" placeholder={c.offer.kind === 'THEME' ? '80s night' : 'Half-price cocktails'} aria-label="Offer" />
										{#if c.offer.label}
											<input bind:value={c.offer.condition} class="input h-9 w-36" placeholder="before 9pm" aria-label="Condition" />
											<label class="inline-flex items-center gap-1">until <input type="date" bind:value={c.offer.until} class="input h-9" aria-label="Last day" /></label>
											{#if r.residencyId}
												<label class="inline-flex items-center gap-1"><input type="radio" bind:group={c.offer.scope} value="date" /> this date</label>
												<label class="inline-flex items-center gap-1"><input type="radio" bind:group={c.offer.scope} value="weekly" /> every week</label>
											{/if}
										{/if}
									</div>
								{/if}
								<p class="text-dim">Blank is “as on file”. {b.sender.kind === 'act' ? 'A price already on file for the date stands; a different one goes to Wednesday’s call.' : ''}</p>
							</fieldset>
						{/if}
						{#if rowErrors[k]}<p class="text-xs text-energy" role="alert">Not written: {rowErrors[k]}</p>{/if}
					</div>
				{/each}
				{#each newNights(b) as s (s.id)}
					<div class="space-y-0.5 rounded border border-dashed px-2 py-1 text-xs {s.status === 'STALE' ? 'border-line opacity-60' : 'border-chill/50'}">
						{@render suggested(s)}
						<button type="button" class="text-chill underline" onclick={() => fillAdd(b, s)}>Fill “Add a night”</button>
						{@render sourced(s)}
					</div>
				{/each}
				<div id="{blockId(b.sender.phone)}-foot" class="flex flex-wrap items-center gap-x-3 gap-y-2 pt-1">
					<button name="only" value={b.sender.phone} class="btn h-11 text-sm" disabled={busy}>Apply chosen</button>
					<button type="button" class="h-11 text-sm text-chill underline" onclick={() => toggleAdd(b.sender.phone)}>Add a night</button>
					{#if next}
						<a href="#{blockId(next.phone)}" class="ml-auto content-center text-sm text-chill underline" onclick={(e) => jump(e, next.phone)}>Next sender ↓ <span class="text-dim">{next.name}</span></a>
					{:else if anySuggestions && shown.length > 1}
						<span class="ml-auto text-xs text-dim">No open suggestions below</span>
					{/if}
				</div>
				{#if applyError && applyError.phone === b.sender.phone}<p class="text-xs text-energy" role="alert">{applyError.text}</p>{/if}
				{#if added[b.sender.phone]}<p class="rounded border border-vetted/50 bg-vetted/5 px-2 py-1 text-xs" role="status">✓ {added[b.sender.phone]}</p>{/if}
				{#if addFor === b.sender.phone}
					<!-- Posted by its own form (below): a lead, whoever's word it is. -->
					{@const f = `add-${b.sender.phone}`}
					<div class="space-y-2 rounded border border-dashed border-line p-2 text-xs">
						<input type="hidden" form={f} name="week" value={week} />
						<input type="hidden" form={f} name="phone" value={b.sender.phone} />
						{#if addSuggestion}<input type="hidden" form={f} name="suggestionId" value={addSuggestion} /><p class="text-chill">Filled from a suggestion — check it, then save.</p>{/if}
						{#if asLead}<input type="hidden" form={f} name="asLead" value="1" />{/if}
						{#if b.sender.kind === 'venue'}
							<input type="hidden" form={f} name="venueId" value={b.sender.id} />
							<p>At {b.sender.name}</p>
						{:else}
							<input bind:value={venueQuery} oninput={() => (venueId = '')} class="input h-9 w-full" placeholder="Venue — search, or type a new one" aria-label="Venue" />
							{#each matches as v (v.id)}
								<label class="mr-2 inline-flex items-center gap-1"><input type="radio" form={f} name="venueId" value={v.id} bind:group={venueId} /> {v.name}{v.zoneName ? ` (${v.zoneName})` : ''}</label>
							{/each}
							{#if venueQuery.trim() && !venueId}<input type="hidden" form={f} name="newVenue" value={venueQuery.trim()} /><p class="text-dim">None chosen: “{venueQuery.trim()}” is added as a new venue (an event host, zone to place later).</p>{/if}
						{/if}
						<div class="flex flex-wrap gap-2">
							{#each REPEAT_WORDS as [k, word] (k)}
								<label class="inline-flex items-center gap-1"><input type="radio" form={f} name="repeat" value={k} bind:group={repeat} /> {word}</label>
							{/each}
						</div>
						<div class="flex flex-wrap items-center gap-2">
							{#if repeat === 'once'}
								<input form={f} name="date" type="date" class="input h-9" min={week} bind:value={addDate} aria-label="Date" />
							{:else if repeat === 'fortnightly'}
								<label class="inline-flex items-center gap-1">starts <input form={f} name="anchorDate" type="date" class="input h-9" bind:value={anchorDate} aria-label="Start date" /></label>
								<span class="text-dim">{anchorDate ? `every other ${DAYS[isoDay(anchorDate)]} from then` : 'its first night — or any night it ran — sets which weeks'}</span>
							{:else}
								<select form={f} name="day" class="input h-9" bind:value={addDay} aria-label="Day"><option value="">day…</option>{#each DAYS as d, i (i)}{#if i}<option value={String(i)}>{d}</option>{/if}{/each}</select>
								{#if repeat === 'monthly'}
									<select form={f} name="monthlyOrdinal" class="input h-9" bind:value={ordinal} aria-label="Which one of the month">{#each ORDINALS as o (o)}<option value={o}>the {o.toLowerCase()}</option>{/each}</select>
									<span class="text-dim">of the month</span>
								{/if}
							{/if}
						</div>
						<div class="flex flex-wrap gap-2">
							<input form={f} name="start" bind:value={addStart} class="input h-9 w-20 font-mono" placeholder="21:00" aria-label="Start time (optional)" />
							<input form={f} name="name" class="input h-9 min-w-56" placeholder={defaultName || 'Name — blank: “[act] at [venue]”'} aria-label="Name" bind:value={addName} />
							<select form={f} name="category" class="input h-9" aria-label="Category" bind:value={addCategory}>{#each CATEGORIES as k (k)}<option value={k}>{categoryLabel(k)}</option>{/each}</select>
							<select form={f} name="register" class="input h-9" aria-label="Register" required>
								<option value="">register…</option><option value="CHILL">Chill</option><option value="SOCIAL">Social</option><option value="HIGH_ENERGY">High-Energy</option>
							</select>
						</div>
						{#if clash.length && !separate}
							<!-- The venue already has a night then: add the act to it, or (one more click) a new one anyway. -->
							<div class="space-y-1.5 rounded border border-social/50 bg-social/5 p-2" role="alert">
								{#each clash as n (n.id)}
									<p>{clashLine(n, clashVenue)}</p>
									{#if b.sender.kind === 'act'}
										{@const mine = n.kind === 'residency' ? inRotation(n, b.sender.names) : null}
										{@const turnDate = mine && want ? joinDate(n, want, week, firstRun) : null}
										{@const turn = turnDate ? turnOn(n, turnDate) : null}
										{#if mine}
											{#if !turn}<p class="text-dim">It doesn’t run that date.</p>
											{:else if turn === mine}<p class="text-dim">By the order it’s already {mine}’s turn on {shortDate(turnDate!)}.</p>
											{:else}
												<p>By the order it’s {turn}’s turn on {shortDate(turnDate!)}, not {mine}. A cancelled week still uses a turn.</p>
												<div class="flex flex-wrap gap-2">
													<button form={f} name="join" value="{n.kind}:{n.id}|swap" formnovalidate class="btn h-9 text-xs" disabled={busy}>Swap this week only</button>
													<button form={f} name="join" value="{n.kind}:{n.id}|reanchor" formnovalidate class="btn h-9 text-xs" disabled={busy}>The order has moved</button>
												</div>
											{/if}
										{:else if bills(n, b.sender.names)}<p class="text-dim">{b.sender.name} is already billed on it.</p>
										{:else}
											{#if asksScope(n)}
												<div class="flex flex-wrap gap-3">
													<label class="inline-flex items-center gap-1"><input type="radio" form={f} name="joinScope" value="date" bind:group={joinScope} /> This week only</label>
													<label class="inline-flex items-center gap-1"><input type="radio" form={f} name="joinScope" value="standing" bind:group={joinScope} /> Every week</label>
												</div>
											{/if}
											<button form={f} name="join" value="{n.kind}:{n.id}" formnovalidate class="btn h-9 text-xs" disabled={busy}>{joinLabel(n, b.sender.name)}</button>
										{/if}
									{/if}
								{/each}
								<button type="button" class="h-9 text-xs text-chill underline" onclick={() => (separate = true)}>Create a new night anyway</button>
							</div>
						{:else}
							{#if separate && clash.length}<input type="hidden" form={f} name="duplicate" value="separate" /><p class="text-dim">A new night alongside {clash.map((n) => n.eventName).join(', ')}.</p>{/if}
							<button form={f} class="btn h-9 text-xs" disabled={busy}>{b.sender.kind === 'act' && addVenueId && !asLead ? 'Save — confirmed' : 'Save as a lead'}</button>
							{#if addError}<p class="text-energy" role="alert">{addError}</p>{/if}
						{/if}
						{#if b.sender.kind === 'act'}
							<p class="text-dim">
								{addVenueId && !asLead ? `Billed with ${b.sender.name}. Confirmed — the act told you.` : addVenueId ? `Billed with ${b.sender.name}. A lead — outside this week, so a call confirms it.` : 'New venue — a lead until a call confirms it.'}
							</p>
						{/if}
					</div>
				{/if}
			</div>
		</section>
		{/if}
	{/each}
</form>
{#each shown as b (b.sender.phone)}<form id="add-{b.sender.phone}" method="POST" action="?/add" use:enhance={submitAdd(b.sender.phone)}></form>{/each}
