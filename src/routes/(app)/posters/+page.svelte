<script lang="ts">
	import { enhance } from '$app/forms';
	import HomeLogo from '#lib/components/HomeLogo.svelte';
	import ThisWeek from '#lib/components/ThisWeek.svelte';
	import { shortDate } from '#lib/build/week.js';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();
	const DAY = ['', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
	let busy = $state(false);
	const revoked = $derived(!!data.grant.email && !data.grant.connected);
</script>

<svelte:head><title>Posters</title></svelte:head>

<header class="flex flex-wrap items-end justify-between gap-4 border-b border-line bg-ink px-4 py-6 text-fg sm:px-6">
	<div class="flex items-center gap-5">
		<HomeLogo week={data.currentWeek} />
		<div>
			<p class="font-mono text-[11px] tracking-[0.2em] text-dim uppercase">Posters · the carousel’s flyers</p>
			<h1 class="mt-1 text-2xl font-semibold tracking-tight">Posters</h1>
		</div>
	</div>
	<nav class="text-sm"><ThisWeek /></nav>
</header>

<main class="min-h-screen space-y-4 bg-ink px-4 py-5 text-fg sm:px-6">
	{#if data.notice}<p class="panel text-sm" data-drive-notice>{data.notice}</p>{/if}

	<section class="panel space-y-2" data-drive>
		<h2 class="panel-title">Google Drive</h2>
		{#if !data.configured}
			<p class="text-sm text-energy">Not configured — set GOOGLE_OAUTH_CLIENT_ID, GOOGLE_OAUTH_CLIENT_SECRET, POSTER_TOKEN_KEY and DRIVE_OWNER_EMAIL. Posters are still saved; their Drive copies wait.</p>
		{:else if revoked}
			<p class="text-sm text-energy" data-revoked>Drive access was revoked or has expired — new posters are saved, but not copied to Drive.</p>
			<a href="/posters/drive/connect" class="btn-primary inline-block h-10 leading-6" data-reconnect>Reconnect Google Drive</a>
		{:else if data.grant.connected}
			<p class="text-sm">Connected as {data.grant.email} · folder “{data.grant.folderName ?? data.folderName}” (drive.file — only files this app made).</p>
			<a href="/posters/drive/connect" class="text-xs text-dim underline">connect again</a>
		{:else}
			<p class="text-sm">Not connected. Posters will be copied to “{data.folderName}” in the owner’s Drive.</p>
			<a href="/posters/drive/connect" class="btn-primary inline-block h-10 leading-6" data-connect>Connect Google Drive</a>
		{/if}
	</section>

	{#if data.failed.length}
		<section class="panel space-y-2" data-failed>
			<div class="flex items-center justify-between gap-3">
				<h2 class="panel-title">Drive copies that failed ({data.failed.length})</h2>
				<form method="POST" action="?/retry" use:enhance={() => ((busy = true), async ({ update }) => ((busy = false), update()))}>
					<button class="btn h-9 text-sm" disabled={busy}>{busy ? 'Retrying…' : 'Retry now'}</button>
				</form>
			</div>
			{#if form?.retried}<p class="text-sm text-vetted">{form.retried}</p>{/if}
			<ul class="divide-y divide-line text-sm">
				{#each data.failed as p (p.id)}
					<li class="flex flex-wrap items-baseline justify-between gap-2 py-2">
						<a href="{p.href}#poster" class="underline">{p.venue} — {p.eventName}{p.date ? ` · ${shortDate(p.date)}` : ''}</a>
						<span class="text-xs text-energy">{p.error ?? 'failed'} · {p.attempts}/{data.maxAttempts} tries</span>
					</li>
				{/each}
			</ul>
		</section>
	{/if}

	<section class="panel space-y-2" data-missing>
		<h2 class="panel-title">Standing nights with no poster ({data.missing.length})</h2>
		<p class="text-xs text-dim">By venue. Each opens the night’s poster form.</p>
		<ul class="divide-y divide-line text-sm">
			{#each data.missing as n (n.id)}
				<li class="py-2"><a href="/residencies/{n.id}#poster" class="underline">{n.venue} — {n.eventName}</a> <span class="text-xs text-dim">· {DAY[n.dayOfWeek] ?? ''}</span></li>
			{:else}
				<li class="py-2 text-dim">Every standing night has a poster.</li>
			{/each}
		</ul>
	</section>
</main>
