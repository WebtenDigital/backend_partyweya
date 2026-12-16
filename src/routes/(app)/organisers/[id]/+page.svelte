<script lang="ts">
	import HomeLogo from '#lib/components/HomeLogo.svelte';
	import PaidEngagements from '#lib/components/PaidEngagements.svelte';
	import { shortDate } from '#lib/build/week.js';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();
	const o = $derived(data.organiser);
</script>

<svelte:head><title>{o.name} · organiser</title></svelte:head>

<div class="min-h-screen bg-ink text-fg">
	<header class="flex flex-wrap items-end justify-between gap-4 border-b border-line px-4 py-6 sm:px-6">
		<div class="flex items-center gap-5">
			<HomeLogo week={data.currentWeek} />
			<div>
				<a href="/organisers" class="font-mono text-[11px] tracking-[0.2em] text-chill uppercase">← Organisers</a>
				<h1 class="mt-1 text-2xl font-semibold tracking-tight">{o.name}</h1>
				{#if o.contactName || o.phone}<p class="text-sm text-dim">{[o.contactName, o.phone].filter(Boolean).join(' · ')}</p>{/if}
			</div>
		</div>
	</header>
	<main class="mx-auto max-w-3xl space-y-4 px-4 py-5">
		<PaidEngagements items={data.engagements} today={data.today} />

		<section class="panel">
			<h2 class="panel-title mb-2">Nights they run</h2>
			{#if o.residencies.length || o.occurrences.length}
				<ul class="divide-y divide-line text-sm">
					{#each o.residencies as r (r.id)}
						<li><a href="/residencies/{r.id}" class="flex min-h-11 items-center justify-between hover:text-chill"><span>{r.eventName}</span><span class="font-mono text-xs text-dim">{r.venue.name} · standing</span></a></li>
					{/each}
					{#each o.occurrences as x (x.id)}
						<li><a href="/occurrences/{x.id}" class="flex min-h-11 items-center justify-between hover:text-chill"><span>{x.eventName}</span><span class="font-mono text-xs text-dim">{x.venue.name} · {shortDate(x.date)}</span></a></li>
					{/each}
				</ul>
			{:else}
				<p class="text-sm text-dim">None on file.</p>
			{/if}
		</section>

		{#if o.acts.length}
			<section class="panel">
				<h2 class="panel-title mb-2">Acts they represent</h2>
				<ul class="flex flex-wrap gap-2 text-sm">
					{#each o.acts as a (a.id)}<li><a href="/acts/{a.id}" class="text-chill underline">{a.name}</a></li>{/each}
				</ul>
			</section>
		{/if}
	</main>
</div>
