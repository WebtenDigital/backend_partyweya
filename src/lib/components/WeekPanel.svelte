<script lang="ts" module>
	import type { Action, Marker, NightRow, Sender, Suggestion, Why } from '#lib/inbox/weekreview.js';
	export type PanelRow = NightRow & { marker: Marker; why: Why | null; suggestion?: Suggestion | null };
	export type PanelMessage = {
		row: { id: string; kind: string; direction: string; text: string | null; caption: string | null; sentAt: string };
		text: string | null;
		edited: boolean;
		deleted: boolean;
		orphan: boolean;
	};
	export type PanelBlock = { sender: Sender; rows: PanelRow[]; messages: PanelMessage[]; lastAt: string; settled: boolean };
</script>

<script lang="ts">
	// One or more senders' weeks, each beside the nights it speaks for: choose an
	// action per night, tick it, apply. Every write is a click, checked again on the
	// server (the claim rules), and nothing is sent. Shared by /inbox/week and a
	// thread's own page.
	import { enhance } from '$app/forms';
	import { ACT_ACTIONS, VENUE_ACTIONS, actionWord, initialChoice, suggestionLine, type Choice } from '#lib/inbox/weekreview.js';
	import { whoLabel } from '#lib/inbox/who.js';
	import { nearVenues } from '#lib/build/import.js';
	import { CATEGORIES, categoryLabel } from '#lib/build/categories.js';
	import { dayHeading, shortDate } from '#lib/build/week.js';

	let {
		blocks,
		week,
		venues
	}: { blocks: PanelBlock[]; week: string; venues: { id: string; name: string; zoneName: string | null }[] } = $props();

	// The choices, per night per sender — seeded from a suggestion when there is one (stage 2).
	const id = (b: PanelBlock, r: PanelRow) => `${b.sender.phone}|${r.key}`;
	let choices = $state<Record<string, Choice>>({});
	$effect.pre(() => {
		for (const b of blocks) for (const r of b.rows) if (!choices[id(b, r)]) choices[id(b, r)] = initialChoice(r, r.suggestion);
	});
	function choose(b: PanelBlock, r: PanelRow, action: Action) {
		if (action === 'REMOVE' && !confirm(`Take ${b.sender.name} off ${r.eventName} for good — every week, not just this one?`)) return;
		const c = choices[id(b, r)];
		c.action = action;
		c.ticked = true;
		// The inline field starts from the row as it stands.
		c.value = action === 'TIME' ? (r.startTime ?? '') : action === 'LINEUP' ? r.lineup.join(', ') : '';
	}
	const chosen = $derived(Object.values(choices).filter((c) => c.ticked && c.action).length);
	let busy = $state(false);
	const submit = () => {
		busy = true;
		return async ({ update }: { update: (o?: { reset?: boolean }) => Promise<void> }) => {
			await update({ reset: false });
			busy = false;
			// Applied rows are written: clear their choices so they read their new state.
			for (const k of Object.keys(choices)) if (choices[k].ticked) choices[k] = { ...choices[k], action: null, ticked: false, value: '' };
		};
	};

	const STATE: Record<string, string> = { lead: 'text-dim', confirmed: 'text-vetted', off: 'text-energy' };
	const MARK: Record<string, string> = { confirmed: 'text-vetted', silent: 'text-dim', disagrees: 'text-energy', 'ask the act': 'text-social' };
	const label = (s: Sender) => whoLabel(s.kind === 'act' ? 'Act' : 'Venue', s.person, s.personRole);
	const time = (iso: string) => new Date(iso).toLocaleString('en-GB', { weekday: 'short', hour: '2-digit', minute: '2-digit', timeZone: 'Africa/Kampala' });
	const MEDIA: Record<string, string> = { IMAGE: 'image', VIDEO: 'video', DOCUMENT: 'document', STICKER: 'sticker' };

	// Add a night: the venue by near-match, or a new one.
	let addFor = $state<string | null>(null);
	let venueQuery = $state('');
	let venueId = $state('');
	let repeat = $state<'weekly' | 'date'>('date');
	const matches = $derived(
		venueQuery.trim().length < 2
			? []
			: [...new Map([...nearVenues(venueQuery, venues), ...venues.filter((v) => v.name.toLowerCase().includes(venueQuery.trim().toLowerCase()))].map((v) => [v.id, v])).values()].slice(0, 6)
	);
</script>

<form method="POST" action="?/apply" use:enhance={submit} class="space-y-4">
	<input type="hidden" name="week" value={week} />
	{#if blocks.length > 1}
		<div class="sticky top-0 z-10 flex items-center justify-between gap-2 border-b border-line bg-ink/95 py-2">
			<p class="text-xs text-dim">{chosen} chosen across {blocks.length} senders</p>
			<button class="btn-primary h-11 text-sm" disabled={busy || !chosen}>Apply all chosen</button>
		</div>
	{/if}

	{#each blocks as b (b.sender.phone)}
		{@const actions = b.sender.kind === 'act' ? ACT_ACTIONS : VENUE_ACTIONS}
		{@const leadOnly = b.sender.kind === 'venue' && (b.sender.via !== 'contact' || !b.sender.person)}
		<section class="panel grid gap-4 lg:grid-cols-[minmax(0,2fr)_minmax(0,3fr)] {b.settled ? 'opacity-70' : ''}">
			<!-- What they said -->
			<div class="min-w-0 space-y-2">
				<p class="text-lg font-semibold">{b.sender.name}</p>
				<p class="font-mono text-[10px] tracking-wider text-dim">{label(b.sender)}{b.settled ? ' · settled' : ''}</p>
				<ol class="space-y-1.5 text-sm">
					{#each b.messages as m (m.row.id)}
						{@const ours = m.row.direction === 'OUT_ECHO'}
						<li class="rounded border px-2 py-1 {ours ? 'ml-6 border-chill/40 bg-chill/10' : 'border-line bg-ink/40'}">
							<p class="font-mono text-[10px] text-dim">{ours ? 'you, from phone · ' : ''}{time(m.row.sentAt)}{m.edited ? ' · edited' : ''}</p>
							{#if m.deleted}<p class="text-dim italic">deleted by sender</p>
							{:else if m.row.kind === 'TEXT' || m.orphan}<p class="whitespace-pre-wrap">{m.text}</p>
							{:else if m.row.kind === 'VOICE' || m.row.kind === 'AUDIO'}<p>🎙 voice note — listen on the phone</p>
							{:else if MEDIA[m.row.kind]}<p>{MEDIA[m.row.kind]}{m.row.caption ? `: ${m.row.caption}` : ''} <span class="text-dim">— media not stored yet</span></p>
							{:else}<p class="text-dim">{m.row.kind.toLowerCase()}</p>{/if}
						</li>
					{/each}
				</ol>
				<a href="/inbox/{encodeURIComponent(b.sender.phone)}" class="text-xs text-chill underline">full thread →</a>
			</div>

			<!-- The nights they speak for -->
			<div class="min-w-0 space-y-2">
				{#if leadOnly}
					<p class="rounded border border-social/50 bg-social/5 px-2 py-1 text-xs">
						Not attached by hand with a person — this number’s word can’t settle {b.sender.name}’s nights. Attach it on the thread, or add leads.
					</p>
				{/if}
				{#if !b.rows.length}<p class="text-sm text-dim">No nights on file this week{b.sender.kind === 'act' ? ' billing this act' : ''}.</p>{/if}
				{#each b.rows as r (r.key)}
					{@const c = choices[id(b, r)]}
					<div class="space-y-1 rounded border border-line px-2 py-1.5 text-sm {c?.ticked ? 'border-chill/60 bg-chill/5' : ''}">
						<input type="hidden" name="c_phone" value={b.sender.phone} />
						<input type="hidden" name="c_key" value={r.key} />
						<input type="hidden" name="c_action" value={c?.action ?? ''} />
						<input type="hidden" name="c_value" value={c?.value ?? ''} />
						<input type="hidden" name="c_scope" value={c?.scope ?? 'date'} />
						<input type="hidden" name="c_tick" value={c?.ticked ? '1' : ''} />
						<div class="flex flex-wrap items-baseline justify-between gap-x-3">
							<p class="min-w-0">
								<span class="font-mono text-[11px] text-dim">{dayHeading(r.date).slice(0, 3)} {shortDate(r.date)}</span>
								<span class="font-semibold">{r.eventName}</span>
								<span class="text-dim">· {r.venueName} · {r.startTime ?? 'no time'}</span>
							</p>
							<p class="font-mono text-[10px] tracking-wider uppercase {STATE[r.state]}">
								{r.state}{r.missing.length ? ` · needs ${r.missing.join(' + ')}` : ''}{#if r.why}<span class="ml-1 text-social">· {r.why}</span>{/if}
							</p>
						</div>
						{#if r.billing}<p class="text-xs text-dim">{r.billing}</p>{/if}
						{#if r.marker}<p class="font-mono text-[10px] {MARK[r.marker.status]}">{r.marker.who}: {r.marker.status}{r.marker.detail ? ` — ${r.marker.detail}` : ''}</p>{/if}
						{#if r.suggestion}<p class="text-xs text-chill">{suggestionLine(r.suggestion)}</p>{/if}
						{#if c}
							<div class="flex flex-wrap items-center gap-1">
								<label class="mr-1 inline-flex h-9 items-center gap-1 text-xs"><input type="checkbox" bind:checked={c.ticked} disabled={!c.action} /> tick</label>
								{#each actions as a (a)}
									<button
										type="button"
										class="h-9 rounded border px-2 text-xs {c.action === a ? 'border-chill bg-chill/15' : 'border-line text-dim hover:text-fg'}"
										disabled={leadOnly && a !== 'LEAVE'}
										onclick={() => choose(b, r, a)}>{actionWord(a)}</button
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
							{/if}
						{/if}
					</div>
				{/each}
				<div class="flex flex-wrap items-center gap-2 pt-1">
					<button name="only" value={b.sender.phone} class="btn h-11 text-sm" disabled={busy}>Apply chosen</button>
					<button type="button" class="h-11 text-sm text-chill underline" onclick={() => (addFor = addFor === b.sender.phone ? null : b.sender.phone)}>Add a night</button>
				</div>
				{#if addFor === b.sender.phone}
					<!-- Posted by its own form (below): a lead, whoever's word it is. -->
					{@const f = `add-${b.sender.phone}`}
					<div class="space-y-2 rounded border border-dashed border-line p-2 text-xs">
						<input type="hidden" form={f} name="week" value={week} />
						<input type="hidden" form={f} name="phone" value={b.sender.phone} />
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
							<label class="inline-flex items-center gap-1"><input type="radio" form={f} name="repeat" value="date" bind:group={repeat} /> this date only</label>
							<label class="inline-flex items-center gap-1"><input type="radio" form={f} name="repeat" value="weekly" bind:group={repeat} /> weekly</label>
							{#if repeat === 'weekly'}
								<select form={f} name="day" class="input h-9" aria-label="Day">{#each ['', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'] as d, i (i)}{#if i}<option value={i}>{d}</option>{/if}{/each}</select>
							{:else}
								<input form={f} name="date" type="date" class="input h-9" min={week} aria-label="Date" />
							{/if}
							<input form={f} name="start" class="input h-9 w-20 font-mono" placeholder="21:00" aria-label="Start time (optional)" />
							<input form={f} name="name" class="input h-9" placeholder="Name (optional)" aria-label="Name" />
							<select form={f} name="category" class="input h-9" aria-label="Category">{#each CATEGORIES as k (k)}<option value={k} selected={k === 'OTHER'}>{categoryLabel(k)}</option>{/each}</select>
							<select form={f} name="register" class="input h-9" aria-label="Register" required>
								<option value="">register…</option><option value="CHILL">Chill</option><option value="SOCIAL">Social</option><option value="HIGH_ENERGY">High-Energy</option>
							</select>
						</div>
						<button form={f} class="btn h-9 text-xs">Save as a lead</button>
						{#if b.sender.kind === 'act'}<p class="text-dim">Billed with {b.sender.name}. A lead until the venue or a call confirms it.</p>{/if}
					</div>
				{/if}
			</div>
		</section>
	{/each}
</form>
{#each blocks as b (b.sender.phone)}<form id="add-{b.sender.phone}" method="POST" action="?/add" use:enhance={submit}></form>{/each}
