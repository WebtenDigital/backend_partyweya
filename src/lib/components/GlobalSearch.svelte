<script lang="ts">
	// The nav's search, on every page: nights, venues and acts as you type
	// (from 2 characters, 250 ms after the last key), read from /api/search —
	// the page stays where it is until a result is clicked. "/" focuses it,
	// ↑/↓ move, Enter opens, Esc closes. All text goes in as text, never HTML.
	import { goto } from '$app/navigation';
	import type { ActHit, Group, NightHit, SearchResult, VenueHit } from '#lib/server/search.js';
	import { panelShift } from '#lib/build/search.js';

	let q = $state('');
	let result = $state<SearchResult | null>(null);
	let open = $state(false);
	let loading = $state(false);
	let failed = $state(false);
	let active = $state(-1);
	let input = $state<HTMLInputElement>();
	let box = $state<HTMLDivElement>();
	let typing: ReturnType<typeof setTimeout> | undefined;
	let inflight: AbortController | undefined;

	const STATE_TONE: Record<string, string> = {
		confirmed: 'text-chill',
		lead: 'text-dim',
		changed: 'text-social',
		held: 'text-energy',
		off: 'text-dim line-through'
	};
	const STATUS_LABEL: Record<NightHit['status'], string | null> = { active: null, past: 'past', stopped: 'stopped', cancelled: 'cancelled' };

	// Every result's main link, in the order shown: what ↑/↓ and Enter move through.
	const links = $derived(
		result ? [...result.nights.items.map((n) => n.href), ...result.venues.items.map((v) => v.href), ...result.acts.items.map((a) => a.href)] : []
	);

	async function fetchResults(text: string, all: Group | null = null) {
		inflight?.abort();
		const ctl = (inflight = new AbortController());
		loading = true;
		failed = false;
		try {
			const res = await fetch(`/api/search?q=${encodeURIComponent(text)}${all ? `&all=${all}` : ''}`, { signal: ctl.signal, headers: { accept: 'application/json' } });
			if (!res.ok || !res.headers.get('content-type')?.includes('json')) throw new Error(String(res.status));
			const found = (await res.json()) as SearchResult;
			if (ctl.signal.aborted) return;
			if (all && result && result.q === found.q) result = { ...result, [all]: found[all] };
			else {
				result = found;
				active = -1;
			}
		} catch (e) {
			if ((e as Error).name !== 'AbortError') failed = true;
		} finally {
			if (inflight === ctl) loading = false;
		}
	}

	function oninput() {
		open = true;
		clearTimeout(typing);
		const text = q.trim();
		if (text.length < 2) {
			inflight?.abort();
			result = null;
			loading = false;
			return;
		}
		typing = setTimeout(() => fetchResults(text), 250);
	}

	function close() {
		open = false;
		active = -1;
	}

	function go(href: string) {
		close();
		input?.blur();
		goto(href);
	}

	function onkeydown(e: KeyboardEvent) {
		if (e.key === 'Escape') {
			close();
			input?.blur();
		} else if (e.key === 'ArrowDown' && links.length) {
			e.preventDefault();
			open = true;
			active = (active + 1) % links.length;
		} else if (e.key === 'ArrowUp' && links.length) {
			e.preventDefault();
			active = active <= 0 ? links.length - 1 : active - 1;
		} else if (e.key === 'Enter') {
			e.preventDefault();
			const href = links[active >= 0 ? active : 0];
			if (href) go(href);
		}
	}

	// The panel hangs from the input's left edge, then shifts left only as far as it
	// must to stay 1rem inside the viewport (panelShift). Re-measured on open and resize.
	let panel = $state<HTMLDivElement>();
	let shift = $state(0);
	function place() {
		if (!box || !panel) return;
		shift = panelShift(box.getBoundingClientRect().left, panel.offsetWidth, document.documentElement.clientWidth);
	}
	$effect(() => {
		if (panel) place();
	});

	$effect(() => {
		if (active >= 0) box?.querySelector(`[data-i="${active}"]`)?.scrollIntoView({ block: 'nearest' });
	});

	// "/" anywhere outside a text field focuses the search — unless the page has its own and took it (/inbox/week).
	function onWindowKey(e: KeyboardEvent) {
		if (e.defaultPrevented || e.key !== '/' || e.metaKey || e.ctrlKey || e.altKey) return;
		const t = e.target as HTMLElement | null;
		if (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))) return;
		e.preventDefault();
		input?.focus();
		input?.select();
		open = true;
	}

	function onWindowClick(e: MouseEvent) {
		if (open && box && !box.contains(e.target as Node)) close();
	}

	const where = (venue: string, zone: string | null) => [venue, zone].filter(Boolean).join(' · ');
</script>

<svelte:window onkeydown={onWindowKey} onclick={onWindowClick} onresize={place} />

<div class="relative inline-block align-middle" bind:this={box}>
	<input
		bind:this={input}
		bind:value={q}
		{oninput}
		{onkeydown}
		onfocus={() => (open = true)}
		type="search"
		autocomplete="off"
		spellcheck="false"
		class="input h-10 w-44 sm:w-56"
		placeholder="Search  /"
		aria-label="Search nights, venues and acts"
		role="combobox"
		aria-expanded={open && !!result}
		aria-controls="global-search-results"
	/>

	{#if open && q.trim().length >= 2}
		<div
			bind:this={panel}
			id="global-search-results"
			style:left="{shift}px"
			class="absolute top-full z-50 mt-1 max-h-[75vh] w-[calc(100vw-2rem)] overflow-y-auto sm:w-[min(36rem,calc(100vw-2rem))] rounded-md border border-line bg-ink p-2 text-left text-sm shadow-xl"
			role="listbox"
		>
			{#if failed}
				<p class="px-2 py-1 text-xs text-energy">Search didn’t answer — try again.</p>
			{:else if !result}
				<p class="px-2 py-1 text-xs text-dim">Searching…</p>
			{:else if !result.nights.total && !result.venues.total && !result.acts.total}
				<p class="px-2 py-1 text-xs text-dim">Nothing matches “{result.q}”.</p>
			{:else}
				{#snippet heading(title: string, group: Group, shown: number, total: number)}
					<div class="mt-2 flex items-center gap-2 px-2 font-mono text-[10px] tracking-wider text-dim uppercase first:mt-0">
						<span>{title}</span>
						<span class="h-px flex-1 bg-line"></span>
						{#if total > shown}
							<button type="button" class="normal-case text-chill underline" onclick={() => fetchResults(result!.q, group)}>show all {total}</button>
						{/if}
					</div>
				{/snippet}

				{#if result.nights.total}
					{@render heading('Nights', 'nights', result.nights.items.length, result.nights.total)}
					{#each result.nights.items as n, i (n.key)}
						{@render night(n, i)}
					{/each}
				{/if}
				{#if result.venues.total}
					{@render heading('Venues', 'venues', result.venues.items.length, result.venues.total)}
					{#each result.venues.items as v, i (v.id)}
						{@render venue(v, result.nights.items.length + i)}
					{/each}
				{/if}
				{#if result.acts.total}
					{@render heading('Acts', 'acts', result.acts.items.length, result.acts.total)}
					{#each result.acts.items as a, i (a.key)}
						{@render act(a, result.nights.items.length + result.venues.items.length + i)}
					{/each}
				{/if}
				{#if loading}<p class="px-2 pt-1 text-[10px] text-dim">Updating…</p>{/if}
			{/if}
		</div>
	{/if}
</div>

{#snippet night(n: NightHit, i: number)}
	<div data-i={i} class="rounded px-2 py-1.5 {active === i ? 'bg-chill/15' : ''} {n.status === 'active' ? '' : 'opacity-70'}" role="option" aria-selected={active === i}>
		<div class="flex flex-wrap items-baseline gap-x-2">
			<a href={n.href} onclick={close} class="font-semibold hover:underline">{n.eventName}</a>
			<span class="text-xs text-dim">{where(n.venue, n.zone)}</span>
			{#if STATUS_LABEL[n.status]}<span class="rounded border border-line px-1 font-mono text-[10px] text-dim uppercase">{STATUS_LABEL[n.status]}</span>{/if}
		</div>
		{#if n.pattern || n.note || n.held}
			<p class="font-mono text-[11px] text-dim">
				{[n.pattern, n.note].filter(Boolean).join(' · ')}{#if n.held}<span class="text-energy"> · held — {n.held}</span>{/if}
			</p>
		{/if}
		{#each n.dates as d (d.date)}
			<a href={d.href} onclick={close} class="flex flex-wrap gap-x-2 font-mono text-[11px] hover:underline">
				<span>{d.label}</span>
				<span class="text-dim">{d.rel}</span>
				<span class={STATE_TONE[d.state]}>{d.state}</span>
				{#if d.acts.length && d.state !== 'off'}<span class="font-sans text-dim">{d.acts.join(', ')}</span>{/if}
			</a>
		{/each}
	</div>
{/snippet}

{#snippet venue(v: VenueHit, i: number)}
	<a href={v.href} onclick={close} data-i={i} class="block rounded px-2 py-1.5 hover:underline {active === i ? 'bg-chill/15' : ''}" role="option" aria-selected={active === i}>
		<span class="font-semibold">{v.name}</span>
		<span class="text-xs text-dim">{v.zone ?? 'no zone'}</span>
	</a>
{/snippet}

{#snippet act(a: ActHit, i: number)}
	<div data-i={i} class="rounded px-2 py-1.5 {active === i ? 'bg-chill/15' : ''}" role="option" aria-selected={active === i}>
		<a href={a.href} onclick={close} class="font-semibold hover:underline">{a.name}</a>
		<span class="text-xs text-dim">{a.role}</span>
		{#each a.dates as d (d.href + d.night)}
			<a href={d.href} onclick={close} class="flex flex-wrap gap-x-2 font-mono text-[11px] hover:underline">
				<span>{d.label}</span>
				<span class="text-dim">{d.rel}</span>
				<span class={STATE_TONE[d.state]}>{d.state}</span>
				<span class="font-sans text-dim">{d.night} · {d.venue}</span>
			</a>
		{:else}
			<p class="font-mono text-[11px] text-dim">nothing billed ahead</p>
		{/each}
	</div>
{/snippet}
