<script lang="ts">
	import { WARN_BYTES, sizeLabel } from '#lib/inbox/media.js';
	// The WhatsApp inbox: one thread per number, newest activity first. Receive-only —
	// read here, apply any change by hand on the venue's or act's own page.
	import HomeLogo from '#lib/components/HomeLogo.svelte';
	import ThisWeek from '#lib/components/ThisWeek.svelte';
	import { shortDate } from '#lib/build/week.js';
	import { whoLabel } from '#lib/inbox/who.js';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();
	const FILTERS = [
		['unreviewed', 'Unreviewed'],
		['unknown', 'Unknown senders'],
		['ignored', 'Ignored'],
		['all', 'All']
	] as const;
	const who = (m: (typeof data.threads)[number]['match']) =>
		m.status === 'matched'
			? // "ACT · MOSES, MANAGER"; a booking line keeps its own label
				{ name: m.candidate.name, type: m.candidate.type === 'booking' ? m.candidate.label : whoLabel(m.candidate.label, m.person, m.personRole) }
			: m.status === 'ambiguous'
				? { name: m.candidates.map((c) => c.name).join(' or '), type: 'ambiguous' }
				: m.status === 'ignored'
					? { name: m.label ?? 'Ignored', type: 'ignored' }
					: m.status === 'collector'
					? { name: m.label ?? m.person ?? 'Collector', type: 'COLLECTOR' }
					: { name: m.label ?? 'Unknown', type: 'Unknown' };
	const time = (iso: string) => `${shortDate(iso.slice(0, 10))} ${new Date(iso).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', timeZone: 'Africa/Kampala' })}`;
</script>

<svelte:head><title>Inbox</title></svelte:head>

<div class="min-h-screen bg-ink text-fg">
	<header class="flex flex-wrap items-end justify-between gap-4 border-b border-line px-4 py-6 sm:px-6">
		<div class="flex items-center gap-5">
			<HomeLogo week={data.currentWeek} />
			<div>
				<p class="font-mono text-[11px] tracking-[0.2em] text-dim uppercase">WhatsApp · +256 704 398395</p>
				<h1 class="mt-1 text-2xl font-semibold tracking-tight">Inbox</h1>
			</div>
		</div>
		<nav class="flex flex-wrap gap-2 text-sm"><a href="/inbox/week" class="btn">Week review</a><ThisWeek /></nav>
	</header>

	<main class="mx-auto max-w-3xl space-y-4 px-4 py-5">
		{#if data.disconnected}
			<p class="rounded-md border border-energy/60 bg-energy/15 px-4 py-3 text-sm" role="alert">
				<strong class="text-energy">WhatsApp is disconnected</strong> — {data.disconnected.event.replaceAll('_', ' ').toLowerCase()} on {time(data.disconnected.at)}.
				New messages are not reaching this inbox. Reconnect the number in Telnyx.
			</p>
		{/if}
		<p class="text-xs text-dim">Receive-only: nothing here sends a message or changes the register. Apply what a message says by hand, on the venue’s or act’s page.</p>
		<p class="font-mono text-[10px] {data.mediaBytes > WARN_BYTES ? 'text-energy' : 'text-dim'}">Images and documents stored: {sizeLabel(data.mediaBytes)} of 1 GB · kept 90 days</p>

		<nav class="flex flex-wrap gap-2 text-sm" aria-label="Filter">
			{#each FILTERS as [key, label] (key)}
				<a href="/inbox?filter={key}" class="inline-flex h-11 items-center rounded-md border px-3 {data.filter === key ? 'border-chill bg-chill/10' : 'border-line hover:border-dim'}" aria-current={data.filter === key ? 'page' : undefined}>{label}</a>
			{/each}
		</nav>

		{#if !data.threads.length}
			<p class="panel text-sm text-dim">{data.filter === 'unreviewed' ? 'Nothing waiting — every message has been reviewed.' : 'No threads here.'}</p>
		{/if}
		<ul class="space-y-2">
			{#each data.threads as t (t.phone)}
				{@const w = who(t.match)}
				<li>
					<a href="/inbox/{encodeURIComponent(t.phone)}" class="block rounded-md border border-line bg-panel px-3 py-2.5 hover:border-dim">
						<div class="flex flex-wrap items-baseline justify-between gap-x-3">
							<p class="min-w-0 font-semibold">
								{w.name}
								<span class="ml-1 font-mono text-[10px] font-normal tracking-wider uppercase {w.type === 'Unknown' || w.type === 'ambiguous' ? 'text-social' : 'text-dim'}">{w.type}</span>
							</p>
							<p class="font-mono text-[11px] text-dim">
								{time(t.lastAt)}
								{#if t.unreviewed}<span class="ml-2 rounded-full bg-social px-1.5 py-0.5 text-[11px] font-semibold text-ink">{t.unreviewed}</span>{/if}
								{#if data.flyers[t.phone]}<span class="ml-2 rounded-full border border-chill px-1.5 py-0.5 text-[11px] text-chill" title="Flyers not yet made a lead or attached">{data.flyers[t.phone]} flyer{data.flyers[t.phone] === 1 ? '' : 's'} to log</span>{/if}
							</p>
						</div>
						<p class="font-mono text-[11px] text-dim">{t.phone}</p>
						<p class="mt-0.5 truncate text-sm text-fg/80">{t.preview || '—'}</p>
					</a>
				</li>
			{/each}
		</ul>
	</main>
</div>
