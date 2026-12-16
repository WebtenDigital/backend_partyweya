<script lang="ts">
	import HomeLogo from '#lib/components/HomeLogo.svelte';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();
</script>

<svelte:head><title>Organisers</title></svelte:head>

<div class="min-h-screen bg-ink text-fg">
	<header class="flex flex-wrap items-end justify-between gap-4 border-b border-line px-4 py-6 sm:px-6">
		<div class="flex items-center gap-5">
			<HomeLogo week={data.currentWeek} />
			<div>
				<p class="font-mono text-[11px] tracking-[0.2em] text-dim uppercase">The register</p>
				<h1 class="mt-1 text-2xl font-semibold tracking-tight">Organisers — {data.organisers.length}</h1>
				<p class="text-sm text-dim">Promoters, agents and hosts who run nights, not the venue.</p>
			</div>
		</div>
	</header>
	<main class="mx-auto max-w-3xl px-4 py-5">
		{#if data.organisers.length}
			<ul class="divide-y divide-line">
				{#each data.organisers as o (o.id)}
					<li>
						<a href="/organisers/{o.id}" class="flex min-h-11 flex-wrap items-center justify-between gap-2 py-2 hover:text-chill">
							<span>{o.name}</span>
							<span class="font-mono text-xs text-dim">
								{o.nights} night{o.nights === 1 ? '' : 's'} · {o.acts} act{o.acts === 1 ? '' : 's'}{#if o.paidNow.length} · <span class="text-dated">paying: {o.paidNow.join(', ')}</span>{/if}
							</span>
						</a>
					</li>
				{/each}
			</ul>
		{:else}
			<p class="text-sm text-dim">No organisers on file. One is added from a night’s page (“Organiser”).</p>
		{/if}
	</main>
</div>
