<script lang="ts">
	import FlyerLayer from '#lib/components/FlyerLayer.svelte';
	import { FlyerUi, provideFlyer } from '#lib/inbox/flyer-ui.svelte.js';
	// The WhatsApp week review: each act's and venue's week, settled from their
	// replies on one screen. Every write is a click; nothing is sent.
	import HomeLogo from '#lib/components/HomeLogo.svelte';
	import GlobalSearch from '#lib/components/GlobalSearch.svelte';
	import WeekPanel, { type CollectorItem } from '#lib/components/WeekPanel.svelte';
	import MediaView from '#lib/components/MediaView.svelte';
	import { addDays, shortDate } from '#lib/build/week.js';
	import { chip, morningLine, tallyLine, type SuggestionView } from '#lib/inbox/suggest.js';
	import { viewOf } from '#lib/inbox/media.js';
	import { goto, invalidateAll } from '$app/navigation';
	import { page } from '$app/state';
	import { showOf, type Show } from '#lib/inbox/attention.js';
	import type { PageProps } from './$types';
	import { enhance } from '$app/forms';
	import { PUBLIC_GOOGLE_MAPS_EMBED_KEY } from '$app/env/public';
	import { embedLink, mapsLink } from '#lib/pin.js';
	import { pinOutcome, zoneWords } from '#lib/inbox/locations.js';

	let { data, form }: PageProps = $props();

	// What's shown — Needs you · Ready · All, and the search — lives in the URL (?show=, ?q=), so a
	// link opens a view and Back steps through them. Changed in place: nothing reloads.
	const viewUrl = $derived(page.shallow?.url ?? page.url);
	const show = $derived(showOf(viewUrl.searchParams.get('show')));
	let q = $state('');
	$effect.pre(() => {
		q = viewUrl.searchParams.get('q') ?? ''; // on load, and on Back / Forward
	});
	let typing: ReturnType<typeof setTimeout> | undefined;
	function setView(v: { show: Show; q: string }, push: boolean) {
		const u = new URL(viewUrl.href);
		u.searchParams.set('show', v.show);
		if (v.q.trim()) u.searchParams.set('q', v.q);
		else u.searchParams.delete('q');
		clearTimeout(typing);
		const go = () => goto(u, { shallow: true, replace: !push, reset: false });
		if (push) {
			q = v.q;
			go();
		} else {
			q = v.q; // the blocks filter as you type; the URL catches up after a pause
			typing = setTimeout(go, 300);
		}
	}
	const view = $derived({ show, q });
	const collectors: CollectorItem[] = $derived(
		data.collectorBlocks.map((c) => ({
			phone: c.phone,
			name: c.name,
			// The search finds a collector by the nights its flyers suggest, too.
			words: (data.suggestions[c.phone] ?? []).flatMap((s) => [s.payload.night?.venueName, s.payload.night?.name, ...(s.payload.night?.acts ?? [])].filter((w): w is string => !!w))
		}))
	);

	// "Lead from this flyer": every MediaView on the page reads this.
	const flyer = new FlyerUi(() => data.flyer);
	provideFlyer(flyer);

	// "Read replies" (stage 2): Claude reads each sender due a read, one request each, and the page
	// shows how each went. A pre-fill only — nothing reaches the register without Apply.
	type Progress = { phone: string; name: string; state: 'waiting' | 'reading' | 'done' | 'failed'; line: string };
	let progress = $state<Progress[]>([]);
	let status = $state<Record<string, string>>({});
	let readingAll = $state(false);
	let readError = $state<string | null>(null);

	async function readOne(phone: string, reread = false): Promise<{ ok: boolean; line: string }> {
		status[phone] = 'reading';
		try {
			const res = await fetch('/inbox/week/read', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ week: data.week, phone, reread }) });
			const r = await res.json();
			status[phone] = r.ok ? 'done' : 'failed';
			return r.ok
				? { ok: true, line: `${r.suggestions} suggestion${r.suggestions === 1 ? '' : 's'}${r.notes ? `, ${r.notes} note${r.notes === 1 ? '' : 's'}` : ''} · about $${Number(r.costUsd).toFixed(3)}` }
				: { ok: false, line: `couldn’t read — ${r.error ?? 'failed'}` };
		} catch {
			status[phone] = 'failed';
			return { ok: false, line: 'couldn’t read — no connection' };
		}
	}
	async function readAll() {
		readingAll = true;
		readError = null;
		try {
			const res = await fetch(`/inbox/week/read?week=${data.week}`);
			const { due } = (await res.json()) as { due: { phone: string; name: string }[] };
			progress = due.map((d) => ({ ...d, state: 'waiting', line: '' }));
			if (!due.length) readError = 'Nothing new to read — every sender’s been read since their last message.';
			// One after another: one sender failing never stops the rest.
			for (const p of progress) {
				p.state = 'reading';
				const r = await readOne(p.phone);
				p.state = r.ok ? 'done' : 'failed';
				p.line = r.line;
				await invalidateAll(); // their suggestions appear as each finishes
			}
		} catch {
			readError = 'No connection — nothing was read.';
		} finally {
			readingAll = false;
		}
	}
	const reader = $derived(
		data.reading
			? {
					status,
					reread: async (phone: string) => {
						await readOne(phone, true);
						await invalidateAll();
					}
				}
			: null
	);
	const senderName = (phone: string) =>
		data.blocks.find((b) => b.sender.phone === phone)?.sender.name ?? data.collectorBlocks.find((c) => c.phone === phone)?.name ?? 'a sender';
	const reads = $derived(data.reads.map((r) => morningLine(r, senderName)));
	const flyerSuggestions = (phone: string, messageId: string): SuggestionView[] =>
		(data.suggestions[phone] ?? []).filter((s) => s.action === 'FLYER_LEAD' && s.payload.flyerMessageId === messageId);
	function openPrefilled(phone: string, m: (typeof data.collectorBlocks)[number]['flyers'][number], s: SuggestionView) {
		const n = s.payload.night!;
		flyer.open = {
			mediaId: m.media!.id,
			phone,
			view: viewOf(m.media!.mimeType),
			caption: m.caption,
			prefill: {
				suggestionId: s.id,
				venueId: n.venueId,
				venueName: n.venueName,
				repeat: n.repeat,
				date: n.date,
				startTime: s.payload.startTime ?? null,
				price: s.payload.price ?? null,
				acts: n.acts,
				name: n.name,
				category: n.category,
				offer: s.payload.offer ?? null
			}
		};
	}
	let flyerDismiss = $state<string | null>(null);
	let flyerDismissWhy = $state('');
	async function dismissFlyer(id: string) {
		const body = new FormData();
		body.set('id', id);
		body.set('reason', flyerDismissWhy);
		await fetch('?/dismiss', { method: 'POST', body, headers: { 'x-sveltekit-action': 'true' } });
		flyerDismiss = null;
		flyerDismissWhy = '';
		await invalidateAll();
	}
	const time = (iso: string) => new Date(iso).toLocaleString('en-GB', { weekday: 'short', hour: '2-digit', minute: '2-digit', timeZone: 'Africa/Kampala' });
</script>

<svelte:head><title>Week review · {shortDate(data.week)}</title></svelte:head>

<div class="min-h-screen bg-ink text-fg">
	<header class="flex flex-wrap items-end justify-between gap-4 border-b border-line px-4 py-6 sm:px-6">
		<div class="flex items-center gap-5">
			<HomeLogo week={data.currentWeek} />
			<div>
				<a href="/inbox" class="font-mono text-[11px] tracking-[0.2em] text-chill uppercase">← Inbox</a>
				<h1 class="mt-1 text-2xl font-semibold tracking-tight">Week review · {shortDate(data.week)} – {shortDate(addDays(data.week, 6))}</h1>
			</div>
		</div>
		<nav class="flex flex-wrap gap-2 text-sm">
			<a href="/inbox/week?week={addDays(data.week, -7)}" class="btn">← Previous week</a>
			<a href="/inbox/week?week={addDays(data.week, 7)}" class="btn">Next week →</a>
			<GlobalSearch />
		</nav>
	</header>

	<main class="mx-auto max-w-6xl space-y-4 px-4 py-5">
		{#if form && 'error' in form && form.error}<p class="text-sm text-energy" role="alert">{form.error}</p>{/if}
		<p class="text-xs text-dim">
			Replies from the Sunday before to the end of this Sunday. An act’s word settles only nights that bill it; a venue’s, its own nights — from a number
			attached by hand with a person on it. Anything added is a lead. Leave, and silence, write nothing.
		</p>
		{#if data.unknown}
			<p class="text-sm"><a href="/inbox?filter=unknown" class="text-social underline">{data.unknown} unknown sender{data.unknown === 1 ? '' : 's'} this week</a> — say who they are on the thread to bring them here.</p>
		{/if}
		{#if data.reading}
			<div class="panel space-y-2">
				<div class="flex flex-wrap items-center gap-3">
					<button type="button" class="btn-primary h-11 text-sm" disabled={readingAll} onclick={readAll}>{readingAll ? 'Reading…' : 'Read replies'}</button>
					<p class="text-xs text-dim">
						Claude reads each sender with messages newer than their last read, and fills the rows below. A pre-fill only — nothing reaches the register until you Apply. Only an
						exact plain Confirm arrives ticked.
					</p>
				</div>
				{#if readError}<p class="text-xs text-social">{readError}</p>{/if}
				{#if progress.length}
					<ul class="space-y-0.5 text-xs">
						{#each progress as p (p.phone)}
							<li>
								<span class={p.state === 'failed' ? 'text-energy' : p.state === 'done' ? 'text-vetted' : p.state === 'reading' ? 'text-chill' : 'text-dim'}>
									{p.state === 'waiting' ? '·' : p.state === 'reading' ? '…' : p.state === 'done' ? '✓' : '✗'}
								</span>
								{p.name}{p.line ? ` — ${p.line}` : p.state === 'reading' ? ' — reading' : ''}
							</li>
						{/each}
					</ul>
				{/if}
			</div>
		{/if}
		{#if form && 'done' in form && form.done && typeof form.done === 'object' && 'pin' in form.done}<p class="text-sm text-vetted" role="status">✓ {form.done.pin}</p>{/if}
		{#if data.locations.length}
			<!-- Locations shared with us: a venue's pin only when you say so (pinSource WHATSAPP, the pin rules as on the venue page). -->
			<div class="panel space-y-3">
				<p class="font-semibold">Locations shared <span class="text-xs font-normal text-dim">— a pin only when you say so; the zone rules are the venue page’s</span></p>
				{#each data.locations as o (o.id)}
					{@const embed = embedLink(o.lat, o.lng, PUBLIC_GOOGLE_MAPS_EMBED_KEY)}
					<form method="POST" action="?/pin" use:enhance class="space-y-1.5 rounded border border-line p-2 text-sm">
						<input type="hidden" name="messageId" value={o.id} />
						<p><strong>{o.who}</strong> <span class="font-mono text-[10px] text-dim">{time(o.sentAt)}</span>{#if o.place}<span class="text-dim"> · {o.place}</span>{/if}</p>
						<p class="text-xs">
							→ <span class="font-mono">{zoneWords(o.at)}</span> ·
							<a class="text-chill underline" href={mapsLink(o.lat, o.lng)} target="_blank" rel="noopener noreferrer">{o.lat}, {o.lng} · open in Google Maps ↗</a>
						</p>
						{#if o.preview}
							<input type="hidden" name="venueId" value={o.venues[0].id} />
							<p>Set as pin for <strong>{o.preview.venueName}</strong>?</p>
							{#each pinOutcome(o.preview) as line, i (i)}<p class="text-xs text-social">{line}</p>{/each}
						{:else}
							<p class="text-xs text-dim">{o.venues.length ? `This number is on ${o.venues.length} venues — which one is it?` : 'This number isn’t on any venue — which one is it?'}</p>
							<select name="venueId" class="input h-9 text-xs" required aria-label="Venue">
								<option value="">Pick the venue…</option>
								{#if o.venues.length}
									<optgroup label="On this number">{#each o.venues as v (v.id)}<option value={v.id}>{v.name}</option>{/each}</optgroup>
								{/if}
								<optgroup label="Every venue">{#each data.venues as v (v.id)}<option value={v.id}>{v.name}{v.zoneName ? ` · ${v.zoneName}` : ''}</option>{/each}</optgroup>
							</select>
						{/if}
						{#if embed}<iframe title="Google map of the shared location" src={embed} class="h-40 w-full max-w-md rounded border border-line" loading="lazy" referrerpolicy="strict-origin-when-cross-origin"></iframe>{/if}
						<p class="flex gap-2">
							<button name="answer" value="SET" class="btn-primary h-9 text-xs">Set as pin</button>
							<button name="answer" value="NO" class="btn h-9 text-xs" formnovalidate>No</button>
						</p>
					</form>
				{/each}
			</div>
		{/if}
		{#if !data.blocks.length}<p class="panel text-sm text-dim">No act or venue has replied this week yet.</p>{/if}
		<WeekPanel blocks={data.blocks} week={data.week} venues={data.venues} nights={data.nights} suggestions={data.suggestions} runs={data.runs} {reader} {view} onview={setView} {collectors} collector={collectorBlock} />

		{#snippet collectorBlock(item: CollectorItem)}
			{@const c = data.collectorBlocks.find((x) => x.phone === item.phone)!}
			{@const run = data.runs[c.phone]}
			<!-- A collector's flyers: leads, never confirmations. -->
			<div class="space-y-2">
				<div class="flex flex-wrap items-baseline justify-between gap-2">
					<p class="text-lg font-semibold">{c.name} <span class="font-mono text-[10px] tracking-wider text-dim">COLLECTOR · FLYERS ARE LEADS</span></p>
					{#if reader}
						{#if status[c.phone] === 'reading'}<span class="text-xs text-chill">Reading…</span>
						{:else}<button type="button" class="text-xs text-chill underline" onclick={() => reader.reread(c.phone)}>{run ? 'Re-read' : 'Read'}</button>{/if}
					{/if}
				</div>
				{#if run?.error}<p class="text-xs text-energy" role="alert">Couldn’t read — retry <span class="text-dim">({run.error})</span></p>{/if}
				{#if run && !run.error && run.notes.length}
					<div class="rounded border border-social/40 bg-social/5 px-2 py-1 text-xs">
						<p class="font-semibold">For YSM</p>
						<ul class="list-disc pl-4">{#each run.notes as n, i (i)}<li>{n}</li>{/each}</ul>
					</div>
				{/if}
				<div class="grid gap-3 sm:grid-cols-2">
					{#each c.flyers as m (m.id)}
						<div class="space-y-1 rounded border border-line p-2 text-xs">
							<p class="font-mono text-[10px] text-dim">{time(m.sentAt)}</p>
							<MediaView messageId={m.id} kind={m.kind} caption={m.caption} media={m.media} phone={c.phone} compact />
							{#each flyerSuggestions(c.phone, m.id) as s (s.id)}
								<div class="space-y-0.5 rounded border px-2 py-1 {s.status === 'STALE' ? 'border-line opacity-60' : 'border-chill/40 bg-chill/5'}">
									<p class="font-semibold text-chill">✦ {chip(s)} <span class="font-mono text-[10px] uppercase text-dim">{s.confidence.toLowerCase()}</span></p>
									<p class="text-dim">{s.reason}</p>
									<p class="flex flex-wrap items-center gap-3">
										{#if m.media}<button type="button" class="text-chill underline" onclick={() => openPrefilled(c.phone, m, s)}>Open “Lead from this flyer”, filled in</button>{/if}
										{#if flyerDismiss === s.id}
											<input bind:value={flyerDismissWhy} class="input h-8 min-w-40 flex-1 text-xs" placeholder="Why — optional" aria-label="Why dismiss" />
											<button type="button" class="btn h-8 text-xs" onclick={() => dismissFlyer(s.id)}>Dismiss</button>
										{:else}
											<button type="button" class="text-dim underline" onclick={() => ((flyerDismiss = s.id), (flyerDismissWhy = ''))}>Dismiss</button>
										{/if}
									</p>
								</div>
							{/each}
						</div>
					{/each}
				</div>
			</div>
		{/snippet}

		{#if reads.length}
			<!-- The last reads, a line each: the 06:00 cron, its catch-up, the latest WhatsApp review — suggestions only, like the button. -->
			<div class="flex flex-col gap-1 border-t border-line pt-3 font-mono text-[11px]">
				{#each reads as r, i (i)}
					<p class={r.failed ? 'text-energy' : 'text-dim'}>{r.line}{#if r.partial}<span class="text-social"> · {r.partial}</span>{/if}</p>
				{/each}
				{#if data.reading && reads.some((r) => r.partial)}<button type="button" class="btn h-8 self-start text-xs" disabled={readingAll} onclick={readAll}>{readingAll ? 'Reading…' : 'Read replies'}</button>{/if}
			</div>
		{/if}
		{#if data.tally.runs}<p class="border-t border-line pt-3 font-mono text-[11px] text-dim">{tallyLine(data.tally)}</p>{/if}
	</main>
</div>

<FlyerLayer ui={flyer} />
