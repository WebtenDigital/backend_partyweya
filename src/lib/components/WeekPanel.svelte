<script lang="ts" module>
	import type { Action, Marker, NightRow, Sender, Why } from '#lib/inbox/weekreview.js';
	import type { MediaRow } from '#lib/inbox/media.js';
	export type PanelRow = NightRow & { marker: Marker; why: Why | null };
	export type PanelMessage = {
		row: { id: string; kind: string; direction: string; text: string | null; caption: string | null; sentAt: string; media?: MediaRow | null };
		text: string | null;
		edited: boolean;
		deleted: boolean;
		orphan: boolean;
	};
	export type PanelBlock = { sender: Sender; rows: PanelRow[]; messages: PanelMessage[]; lastAt: string; settled: boolean };
</script>

<script lang="ts">
	import MediaView from '#lib/components/MediaView.svelte';
	import { OFFER_KINDS } from '#lib/build/fact.js';
	// One or more senders' weeks, each beside the nights it speaks for: choose an
	// action per night, tick it, apply. Every write is a click, checked again on the
	// server (the claim rules), and nothing is sent. Shared by /inbox/week and a
	// thread's own page.
	import { enhance, deserialize } from '$app/forms';
	import type { ActionResult } from '$app/forms';
	import { invalidateAll } from '$app/navigation';
	import { choiceFrom, chip, fillsRow, type RunView, type SuggestionView } from '#lib/inbox/suggest.js';
	import {
		actionsFor,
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
	import { defaultNightName, joinDate } from '#lib/inbox/weekreview.js';

	let {
		blocks,
		week,
		venues,
		nights,
		suggestions = {},
		runs = {},
		reader = null
	}: {
		blocks: PanelBlock[];
		week: string;
		venues: { id: string; name: string; zoneName: string | null }[];
		nights: VenueNight[];
		// Stage 2: Claude's reading of each sender's week, by phone — a pre-fill, never a write.
		suggestions?: Record<string, SuggestionView[]>;
		runs?: Record<string, RunView>;
		reader?: { status: Record<string, string>; reread: (phone: string) => void } | null;
	} = $props();

	// The choices, per night per sender — filled from an open suggestion when there is one (stage 2).
	const id = (b: PanelBlock, r: PanelRow) => `${b.sender.phone}|${r.key}`;
	const mine = (b: PanelBlock) => suggestions[b.sender.phone] ?? [];
	const rowSuggestion = (b: PanelBlock, r: PanelRow) => mine(b).find((s) => s.key === r.key && fillsRow(s)) ?? null;
	const rowOffers = (b: PanelBlock, r: PanelRow) => mine(b).filter((s) => s.key === r.key && s.action === 'OFFER');
	const newNights = (b: PanelBlock) => mine(b).filter((s) => s.action === 'ADD');
	let choices = $state<Record<string, Choice>>({});
	$effect.pre(() => {
		for (const b of blocks)
			for (const r of b.rows) {
				const k = id(b, r);
				const s = rowSuggestion(b, r);
				const open = s?.status === 'OPEN' ? s.id : null;
				const c = choices[k];
				// A fresh read refills a row nobody has chosen on, or one still holding an older suggestion.
				if (!c || ((c.suggestionId ?? null) !== open && (!c.action || c.suggestionId))) choices[k] = choiceFrom(r.key, s);
			}
	});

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
				await invalidateAll();
			}
		} catch {
			dismissError = 'No connection — nothing changed.';
		} finally {
			busy = false;
		}
	}
	const CONF: Record<string, string> = { EXACT: 'text-vetted', LIKELY: 'text-chill', UNSURE: 'text-social' };
	function choose(b: PanelBlock, r: PanelRow, action: Action) {
		if (action === 'REMOVE' && !confirm(`Take ${b.sender.name} off ${r.eventName} for good — every week, not just this one?`)) return;
		const c = choices[id(b, r)];
		c.action = action;
		c.ticked = true;
		// The inline field starts from the row as it stands.
		c.value =
			action === 'TIME'
				? (r.startTime ?? '')
				: action === 'LINEUP'
					? r.lineup.join(', ')
					: action === 'SWAP' || action === 'REANCHOR'
						? (r.rotation.find((a) => a !== r.turn) ?? '')
						: '';
	}
	const chosen = $derived(Object.values(choices).filter((c) => c.ticked && c.action).length);
	let busy = $state(false);
	const submit = () => {
		busy = true;
		return async ({ update }: { update: (o?: { reset?: boolean }) => Promise<void> }) => {
			await update({ reset: false });
			busy = false;
			// Applied rows are written: clear their choices so they read their new state.
			for (const k of Object.keys(choices)) if (choices[k].ticked) choices[k] = { ...choices[k], action: null, ticked: false, value: '', suggestionId: null };
		};
	};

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
	function resetAdd() {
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
	const open = $derived(blocks.find((b) => b.sender.phone === addFor));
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
		return async ({ result, update }: { result: ActionResult; update: (o?: { reset?: boolean }) => Promise<void> }) => {
			await update({ reset: false });
			busy = false;
			const done = result.type === 'success' ? (result.data?.done as { message?: string } | undefined) : undefined;
			if (done?.message) {
				added[phone] = done.message;
				resetAdd();
				addFor = null;
			}
		};
	};
	// "Add offer" on a venue's night: one open at a time, posted by its own form (below the panel).
	let offerAt = $state<{ phone: string; key: string; standing: boolean } | null>(null);
	let offerKind = $state('DRINK');
	let offerScope = $state<'date' | 'weekly'>('date');
	let offerNote = $state<Record<string, { text: string; ok: boolean }>>({}); // by row id: the last save's line
	let offerLabel = $state('');
	let offerCondition = $state('');
	let offerUntil = $state('');
	let offerSuggestion = $state<string | null>(null);
	const toggleOffer = (b: PanelBlock, r: PanelRow) => {
		const k = id(b, r);
		offerAt = offerAt && id(b, r) === `${offerAt.phone}|${offerAt.key}` ? null : { phone: b.sender.phone, key: r.key, standing: !!r.residencyId };
		offerKind = 'DRINK';
		offerScope = 'date';
		offerLabel = offerCondition = offerUntil = '';
		offerSuggestion = null;
		delete offerNote[k];
	};
	/** "Fill offer" from a suggestion: the offer form opened on that night, filled in. */
	const fillOffer = (b: PanelBlock, r: PanelRow, s: SuggestionView) => {
		const o = s.payload.offer;
		if (!o) return;
		offerAt = { phone: b.sender.phone, key: r.key, standing: !!r.residencyId };
		offerKind = o.kind;
		offerScope = o.scope === 'weekly' && r.residencyId ? 'weekly' : 'date';
		offerLabel = o.label;
		offerCondition = o.condition ?? '';
		offerUntil = o.until ?? '';
		offerSuggestion = s.id;
		delete offerNote[id(b, r)];
	};
	const submitOffer = () => {
		busy = true;
		const at = offerAt;
		return async ({ result, update }: { result: ActionResult; update: (o?: { reset?: boolean }) => Promise<void> }) => {
			busy = false;
			if (!at) return;
			const k = `${at.phone}|${at.key}`;
			if (result.type === 'failure') {
				offerNote[k] = { text: String(result.data?.error ?? 'The save failed. Nothing was written.'), ok: false };
				return;
			}
			await update({ reset: false });
			const done = result.type === 'success' ? (result.data?.done as { message?: string } | undefined) : undefined;
			if (done?.message) {
				offerNote[k] = { text: done.message, ok: true };
				offerAt = null;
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

<form method="POST" action="?/apply" use:enhance={submit} class="space-y-4">
	<input type="hidden" name="week" value={week} />
	{#if blocks.length > 1}
		<div class="sticky top-0 z-10 flex items-center justify-between gap-2 border-b border-line bg-ink/95 py-2">
			<p class="text-xs text-dim">{chosen} chosen across {blocks.length} senders</p>
			<button class="btn-primary h-11 text-sm" disabled={busy || !chosen}>Apply all chosen</button>
		</div>
	{/if}

	{#each blocks as b (b.sender.phone)}
		{@const leadOnly = b.sender.kind === 'venue' && (b.sender.via !== 'contact' || !b.sender.person)}
		{@const run = runs[b.sender.phone]}
		<section class="panel grid gap-4 lg:grid-cols-[minmax(0,2fr)_minmax(0,3fr)] {b.settled ? 'opacity-70' : ''}">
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
				{#each b.rows as r (r.key)}
					{@const c = choices[id(b, r)]}
					{@const sug = rowSuggestion(b, r)}
					<div class="space-y-1 rounded border border-line px-2 py-1.5 text-sm {c?.ticked ? 'border-chill/60 bg-chill/5' : ''}">
						<input type="hidden" name="c_phone" value={b.sender.phone} />
						<input type="hidden" name="c_key" value={r.key} />
						<input type="hidden" name="c_action" value={c?.action ?? ''} />
						<input type="hidden" name="c_value" value={c?.value ?? ''} />
						<input type="hidden" name="c_scope" value={c?.scope ?? 'date'} />
						<input type="hidden" name="c_tick" value={c?.ticked ? '1' : ''} />
						<input type="hidden" name="c_sugg" value={c?.suggestionId ?? ''} />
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
						{#if sug}
							<div class="space-y-0.5 rounded border px-2 py-1 text-xs {sug.status === 'STALE' ? 'border-line opacity-60' : 'border-chill/40 bg-chill/5'}">
								{@render suggested(sug)}
								{@render sourced(sug)}
							</div>
						{/if}
						{#each rowOffers(b, r) as o (o.id)}
							<div class="space-y-0.5 rounded border px-2 py-1 text-xs {o.status === 'STALE' ? 'border-line opacity-60' : 'border-chill/40 bg-chill/5'}">
								{@render suggested(o)}
								{#if !leadOnly}<button type="button" class="text-chill underline" onclick={() => fillOffer(b, r, o)}>Fill “Add offer”</button>{/if}
								{@render sourced(o)}
							</div>
						{/each}
						{#if c}
							<div class="flex flex-wrap items-center gap-1">
								<label class="mr-1 inline-flex h-9 items-center gap-1 text-xs"><input type="checkbox" bind:checked={c.ticked} disabled={!c.action} /> tick</label>
								{#each actionsFor(b.sender.kind, r) as a (a)}
									<button
										type="button"
										class="h-9 rounded border px-2 text-xs {c.action === a ? 'border-chill bg-chill/15' : 'border-line text-dim hover:text-fg'}"
										disabled={leadOnly && a !== 'LEAVE'}
										onclick={() => choose(b, r, a)}>{actionLabel(a, r, b.sender)}</button
									>
								{/each}
							</div>
							{#if c.action === 'TIME'}
								<div class="flex flex-wrap items-center gap-2 text-xs">
									<input bind:value={c.value} class="input h-9 w-24 font-mono" placeholder="21:00" aria-label="Start time" />
									{#if r.residencyId}
										<label class="inline-flex items-center gap-1"><input type="radio" bind:group={c.scope} value="date" /> this week only</label>
										<label class="inline-flex items-center gap-1"><input type="radio" bind:group={c.scope} value="standing" /> every week</label>
									{/if}
								</div>
							{:else if c.action === 'PRICE'}
								<input bind:value={c.value} class="input h-9 w-full text-xs" placeholder="Entry 20K · VIP 50K · Free" aria-label="Price this week" />
							{:else if c.action === 'LINEUP'}
								<input bind:value={c.value} class="input h-9 w-full text-xs" placeholder="Who’s on this week, comma-separated" aria-label="This week’s lineup" />
							{:else if c.action === 'SWAP' || c.action === 'REANCHOR'}
								<div class="flex flex-wrap items-center gap-2 text-xs">
									<select bind:value={c.value} class="input h-9" aria-label="Whose turn">{#each r.rotation as a (a)}<option value={a}>{a}</option>{/each}</select>
									<span class="text-dim">{c.action === 'SWAP' ? 'plays this date only — the order stays' : 'plays this date, and the turns follow from here'}{c.value && r.turn && c.value !== r.turn ? ` · by the order it’s ${r.turn}: noted for Wednesday’s call` : ''}</span>
								</div>
							{/if}
						{/if}
						{#if b.sender.kind === 'venue' && !leadOnly}
							{@const k = id(b, r)}
							{#if offerNote[k]}<p class="text-xs {offerNote[k].ok ? 'text-vetted' : 'text-energy'}" role="status">{offerNote[k].ok ? '✓ ' : ''}{offerNote[k].text}</p>{/if}
							{#if offerAt && `${offerAt.phone}|${offerAt.key}` === k}
								<!-- Posted by the offer form below the panel: forms don't nest. -->
								<div class="flex flex-wrap items-center gap-2 rounded border border-dashed border-line p-2 text-xs">
									<select form="offer-form" name="o_kind" bind:value={offerKind} class="input h-9" aria-label="Kind of offer">{#each OFFER_KINDS as kk (kk)}<option value={kk}>{kk}</option>{/each}</select>
									<input form="offer-form" name="o_label" bind:value={offerLabel} class="input h-9 min-w-48 flex-1" placeholder={offerKind === 'THEME' ? '80s night' : 'Half-price cocktails'} aria-label="Offer" required />
									<input form="offer-form" name="o_condition" bind:value={offerCondition} class="input h-9 w-36" placeholder="before 9pm" aria-label="Condition" />
									<label class="inline-flex items-center gap-1">until <input form="offer-form" type="date" name="o_until" bind:value={offerUntil} class="input h-9" aria-label="Last day" /></label>
									{#if r.residencyId}
										<label class="inline-flex items-center gap-1"><input form="offer-form" type="radio" name="o_scope" value="date" bind:group={offerScope} /> this date</label>
										<label class="inline-flex items-center gap-1"><input form="offer-form" type="radio" name="o_scope" value="weekly" bind:group={offerScope} /> every week</label>
									{/if}
									<button form="offer-form" class="btn h-9 text-xs" disabled={busy}>Save offer</button>
								</div>
							{:else}
								<button type="button" class="text-xs text-chill underline" onclick={() => toggleOffer(b, r)}>Add offer</button>
							{/if}
						{/if}
					</div>
				{/each}
				{#each newNights(b) as s (s.id)}
					<div class="space-y-0.5 rounded border border-dashed px-2 py-1 text-xs {s.status === 'STALE' ? 'border-line opacity-60' : 'border-chill/50'}">
						{@render suggested(s)}
						<button type="button" class="text-chill underline" onclick={() => fillAdd(b, s)}>Fill “Add a night”</button>
						{@render sourced(s)}
					</div>
				{/each}
				<div class="flex flex-wrap items-center gap-2 pt-1">
					<button name="only" value={b.sender.phone} class="btn h-11 text-sm" disabled={busy}>Apply chosen</button>
					<button type="button" class="h-11 text-sm text-chill underline" onclick={() => toggleAdd(b.sender.phone)}>Add a night</button>
				</div>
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
	{/each}
</form>
{#each blocks as b (b.sender.phone)}<form id="add-{b.sender.phone}" method="POST" action="?/add" use:enhance={submitAdd(b.sender.phone)}></form>{/each}
{#if offerAt}
	<form id="offer-form" method="POST" action="?/offer" use:enhance={submitOffer}>
		<input type="hidden" name="week" value={week} />
		<input type="hidden" name="phone" value={offerAt.phone} />
		<input type="hidden" name="key" value={offerAt.key} />
		{#if offerSuggestion}<input type="hidden" name="suggestionId" value={offerSuggestion} />{/if}
	</form>
{/if}
