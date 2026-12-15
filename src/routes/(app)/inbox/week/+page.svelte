<script lang="ts">
	import FlyerLayer from '#lib/components/FlyerLayer.svelte';
	import { FlyerUi, provideFlyer } from '#lib/inbox/flyer-ui.svelte.js';
	// The WhatsApp week review: each act's and venue's week, settled from their
	// replies on one screen. Every write is a click; nothing is sent.
	import HomeLogo from '#lib/components/HomeLogo.svelte';
	import GlobalSearch from '#lib/components/GlobalSearch.svelte';
	import WeekPanel from '#lib/components/WeekPanel.svelte';
	import { addDays, shortDate } from '#lib/build/week.js';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();

	// "Lead from this flyer": every MediaView on the page reads this.
	const flyer = new FlyerUi(() => data.flyer);
	provideFlyer(flyer);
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
		{#if !data.blocks.length}<p class="panel text-sm text-dim">No act or venue has replied this week yet.</p>{/if}
		<WeekPanel blocks={data.blocks} week={data.week} venues={data.venues} nights={data.nights} />
	</main>
</div>

<FlyerLayer ui={flyer} />
