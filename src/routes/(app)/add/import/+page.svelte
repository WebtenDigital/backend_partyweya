<script lang="ts">
	import { enhance } from '$app/forms';
	import HomeLogo from '#lib/components/HomeLogo.svelte';
	import ThisWeek from '#lib/components/ThisWeek.svelte';
	import { dayHeading, shillings } from '#lib/build/week.js';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();

	const plan = $derived(form && 'plan' in form ? form.plan : null);
	const csv = $derived(form && 'csv' in form ? (form.csv as string) : '');
	const result = $derived(form && 'result' in form ? form.result : null);

	const REGISTER: Record<string, { label: string; tone: string }> = {
		CHILL: { label: 'Chill', tone: 'text-chill' },
		SOCIAL: { label: 'Social', tone: 'text-social' },
		HIGH_ENERGY: { label: 'High-Energy', tone: 'text-energy' }
	};
	const label = (s: string | null) => (s ? s.replaceAll('_', ' ').toLowerCase() : '');

	const rows = $derived(plan?.rows ?? []);
	const importable = $derived(rows.filter((r) => !r.errors.length && !r.exists));
	const counts = $derived({
		refused: rows.filter((r) => r.errors.length).length,
		onFile: rows.filter((r) => !r.errors.length && r.exists).length,
		newVenues: new Set(importable.filter((r) => r.plan.kind === 'new' && !r.plan.near.length).map((r) => r.venue.toLowerCase())).size,
		questions: importable.filter((r) => r.plan.kind === 'new' && r.plan.near.length).length
	});

	// The near-match answers, kept across a failed save.
	let answers = $state<Record<number, string>>({});
	const unanswered = $derived(importable.filter((r) => r.plan.kind === 'new' && r.plan.near.length && !answers[r.line]).length);

	let busy = $state(false);
	const submit = () => {
		busy = true;
		return async ({ update }: { update: (o?: { reset?: boolean }) => Promise<void> }) => {
			await update({ reset: false });
			busy = false;
		};
	};

	const prices = (ps: { label: string; amount: number; perTable: boolean }[]) =>
		ps.length ? ps.map((p) => `${p.label} ${shillings(p.amount)}${p.perTable ? ' per table' : ''}`).join(' · ') : 'no price';
</script>

<svelte:head><title>Import nights</title></svelte:head>

<div class="min-h-screen bg-ink text-fg">
	<header class="flex flex-wrap items-end justify-between gap-4 border-b border-line px-4 py-6 sm:px-6">
		<div class="flex items-center gap-5">
			<HomeLogo week={data.currentWeek} />
			<div>
				<p class="font-mono text-[11px] tracking-[0.2em] text-dim uppercase">Add to the register</p>
				<h1 class="mt-1 text-2xl font-semibold tracking-tight">Import one-off nights</h1>
				<p class="max-w-2xl text-sm text-dim">
					From the Upcoming Events sheet: copy a month tab, header row included, and paste it — or download it as CSV. With a Status column only
					rows marked <span class="text-fg">Ready</span> are read; without one, every row. The claim and whether a night is confirmed come from
					its source, as on <a href="/add" class="text-chill underline">Add</a>: a ticket platform confirms, a post or a listing site leaves a
					lead, and anything in NEEDS A CALL leaves a lead whatever its source.
				</p>
			</div>
		</div>
		<nav class="flex flex-wrap gap-2 text-sm">
			<a href="/add" class="btn">Add one by hand</a>
			<ThisWeek />
		</nav>
	</header>

	<main class="max-w-4xl space-y-5 px-4 py-5 sm:px-6">
		{#if form?.error}
			<p class="rounded-md border border-energy/50 bg-energy/10 px-3 py-2 text-sm text-energy" role="alert">{form.error}</p>
		{/if}

		{#if result}
			<!-- Done -->
			<section class="panel space-y-3">
				<h2 class="panel-title text-vetted">Imported</h2>
				<p class="text-sm">
					{result.created.length} night{result.created.length === 1 ? '' : 's'} added{#if result.venuesCreated.length}, and {result.venuesCreated.length} new
						venue{result.venuesCreated.length === 1 ? '' : 's'}{/if}.
					{#if result.alreadyOnFile}{result.alreadyOnFile} already on file, left alone.{/if}
					{#if result.refused}{result.refused} refused.{/if}
				</p>
				{#if result.created.length}
					<ul class="space-y-1 text-sm">
						{#each result.created as c (c.id)}
							<li>
								<span class="font-mono text-[11px] text-dim">{dayHeading(c.date)}</span>
								<a href="/occurrences/{c.id}" class="hover:underline">{c.eventName}</a>
								<span class="text-dim">· {c.venue}</span>
							</li>
						{/each}
					</ul>
				{/if}
				{#if result.venuesCreated.length}
					<p class="text-xs text-dim">
						New venues:
						{#each result.venuesCreated as v, i (v.id)}{i ? ', ' : ''}<a href="/venues/{v.id}" class="text-fg hover:underline">{v.name}</a>{v.eventHost
								? ' (event host)'
								: ''}{/each}. Their unconfirmed nights put them on this week’s call round.
					</p>
				{/if}
				{#if result.venuesCreated.some((v) => v.zoneNeeded)}
					<p class="rounded-md border border-social/50 bg-social/5 px-3 py-2 text-xs">
						<span class="text-social">Zone needed:</span>
						{#each result.venuesCreated.filter((v) => v.zoneNeeded) as v, i (v.id)}{i ? ', ' : ''}<a href="/venues/{v.id}" class="underline">{v.name}</a>{/each}
						— added with no zone. Place {result.venuesCreated.filter((v) => v.zoneNeeded).length === 1 ? 'it' : 'them'} on the venue page.
					</p>
				{/if}
				<!-- Line by line, to read straight off into the sheet's IMPORTED column. -->
				<table class="w-full font-mono text-xs">
					<thead><tr class="border-b border-line text-left text-dim"><th class="py-1 pr-3 font-normal">Line</th><th class="py-1 pr-3 font-normal">Outcome</th><th class="py-1 font-normal">Night</th></tr></thead>
					<tbody>
						{#each result.lines as l (l.line)}
							<tr class="border-b border-line/50 align-top">
								<td class="py-1 pr-3">{l.line}</td>
								<td class="py-1 pr-3 whitespace-nowrap {l.outcome === 'created' ? (l.status === 'CONFIRMED' ? 'text-vetted' : 'text-fg') : l.outcome === 'refused' ? 'text-energy' : 'text-dim'}">
									{l.outcome === 'created' ? `created · ${l.status === 'CONFIRMED' ? 'confirmed' : 'lead'}` : l.outcome === 'refused' ? 'refused' : 'already on file'}
								</td>
								<td class="py-1 font-sans">{l.eventName || '—'}{l.date ? ` · ${dayHeading(l.date)}` : ''}{#if l.reason}<span class="block text-energy">{l.reason}</span>{/if}</td>
							</tr>
						{/each}
					</tbody>
				</table>
				<p class="text-xs text-dim">In the sheet, write today’s date in IMPORTED for the lines created or already on file, so they aren’t pasted again.</p>
				<div class="flex flex-wrap gap-2 text-sm">
					<a href="/build?week={form?.week}" class="btn-primary">See the week</a>
					<a href="/add/import" class="btn">Import another file</a>
				</div>
			</section>
		{:else}
			<!-- 1 · the file -->
			<form method="POST" action="?/preview" enctype="multipart/form-data" class="panel space-y-3" use:enhance={submit}>
				<h2 class="step"><span>1</span> The file</h2>
				<label class="field">
					CSV from the sheet’s Events tab
					<input type="file" name="file" accept=".csv,text/csv" class="input file:mr-3 file:border-0 file:bg-transparent file:text-fg" />
				</label>
				<!-- Usually pasted: copy the month tab's rows, header included. -->
				<details class="text-xs text-dim" open>
					<summary class="cursor-pointer">or paste it</summary>
					<textarea name="csv" rows="6" class="input mt-2 font-mono text-xs" placeholder="EVENT,DATE,START TIME,VENUE AS ANNOUNCED,ACT(S),ADVERTISED PRICE,…"></textarea>
				</details>
				<button class="btn-primary text-sm" disabled={busy}>{busy && !plan ? 'Reading…' : 'Preview'}</button>
				<p class="text-xs text-dim">Preview only reads: nothing is written until you press Import.</p>
			</form>

			{#if plan}
				<!-- 2 · what it would do -->
				<form method="POST" action="?/save" class="space-y-3" use:enhance={submit}>
					<input type="hidden" name="csv" value={csv} />
					<div class="flex flex-wrap items-baseline justify-between gap-3">
						<h2 class="step"><span>2</span> What it would do</h2>
						<p class="font-mono text-[11px] text-dim">
							{rows.length} read · <span class="text-vetted">{importable.length} to import</span>
							{#if counts.newVenues}· {counts.newVenues} new venue{counts.newVenues === 1 ? '' : 's'}{/if}
							{#if counts.onFile}· {counts.onFile} already on file{/if}
							{#if counts.refused}· <span class="text-energy">{counts.refused} refused</span>{/if}
							{#if plan.skipped}· {plan.skipped} not marked Ready{/if}
						</p>
					</div>
					{#if plan.ignoredColumns.length}
						<p class="text-xs text-dim">
							Not read: {plan.ignoredColumns.join(', ')}. The claim and the status are worked out from each row’s source; the sweep’s own columns stay in the sheet.
						</p>
					{/if}
					{#if !rows.length}
						<p class="panel text-sm text-dim">No rows to read. With a Status column, set Status to Ready for the nights you want in; otherwise paste the rows under the header.</p>
					{/if}

					<ol class="space-y-2">
						{#each rows as r (r.line)}
							{@const reg = r.register ? REGISTER[r.register] : null}
							<li
								class="rounded-md border bg-panel px-3 py-2.5 text-sm {r.errors.length ? 'border-energy/50' : r.exists ? 'border-line opacity-60' : 'border-line'}"
							>
								<div class="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
									<p class="min-w-0">
										<span class="font-mono text-[10px] text-dim">LINE {r.line}</span>
										<span class="ml-1 font-mono text-[11px] text-dim">{r.date ? dayHeading(r.date) : '—'}</span>
										<span class="ml-1 font-medium">{r.eventName || '—'}</span>
									</p>
									<p class="font-mono text-[10px] tracking-wider uppercase">
										{#if r.errors.length}<span class="text-energy">refused</span>
										{:else if r.exists}<a href="/occurrences/{r.exists.id}" class="text-dim hover:underline">already on file</a>
										{:else if r.status === 'CONFIRMED'}<span class="text-vetted">confirmed</span>
										{:else}<span class="text-dim">lead</span>{/if}
									</p>
								</div>
								<p class="mt-0.5 text-xs text-dim">
									{#if r.plan.kind === 'existing'}
										<a href="/venues/{r.plan.venue.id}" class="text-fg/90 hover:underline">{r.plan.venue.name}</a>
										{#if r.plan.venue.zone}· {r.plan.venue.zone}{/if}
									{:else}
										<span class="text-fg/90">{r.venue || '—'}</span>
										<span class="text-dated">{r.plan.near.length ? 'not an exact match' : 'new venue'}</span>
										{#if r.zone}· {r.zone}{/if}
										{#if r.venueType}· {r.venueType === 'EVENT_HOST' ? 'event host' : 'nightlife'}{/if}
									{/if}
									· {r.startTime ?? 'no start'}{r.endTime ? `–${r.endTime}` : ''}
									{#if reg}· <span class={reg.tone}>{reg.label}</span>{:else}· <span class="text-social">register not set</span>{/if}
									{#if r.category}· {label(r.category)}{/if}
									· {r.prices.length ? prices(r.prices) : r.priceNote ? `as advertised: ${r.priceNote}` : 'no price'}
									{#if r.source}· from {label(r.source)}{/if}
									{#if r.lineup.length}· {r.lineup.join(', ')}{/if}
								</p>

								{#if !r.errors.length && !r.exists && r.plan.kind === 'new' && r.plan.near.length}
									<fieldset class="mt-2 rounded-md border border-dated/40 px-3 py-2 text-xs">
										<legend class="px-1 text-dated">Is “{r.venue}” one of these?</legend>
										<div class="flex flex-wrap gap-x-4 gap-y-1">
											{#each r.plan.near as v (v.id)}
												<label class="flex items-center gap-1.5">
													<input type="radio" name="venue_{r.line}" value={v.id} bind:group={answers[r.line]} />
													Yes, {v.name}{v.zone ? ` (${v.zone})` : ''}
												</label>
											{/each}
											<label class="flex items-center gap-1.5">
												<input type="radio" name="venue_{r.line}" value="new" bind:group={answers[r.line]} />
												No, a new venue
											</label>
										</div>
										{#if answers[r.line] === 'new' && r.newVenueNeeds.length}
											<p class="mt-1 text-energy">{r.newVenueNeeds.join(' ')}</p>
										{/if}
									</fieldset>
								{/if}

								{#if r.errors.length}
									<ul class="mt-1.5 space-y-0.5 text-xs text-energy">
										{#each r.errors as e}<li>{e}</li>{/each}
									</ul>
								{/if}
								{#if r.warnings.length && !r.exists}
									<ul class="mt-1.5 space-y-0.5 text-xs text-social/90">
										{#each r.warnings as w}<li>{w}</li>{/each}
									</ul>
								{/if}
							</li>
						{/each}
					</ol>

					{#if importable.length}
						<div class="sticky bottom-0 flex flex-wrap items-center gap-3 border-t border-line bg-ink py-3">
							<button class="btn-primary text-sm" disabled={busy || unanswered > 0}>
								{busy ? 'Importing…' : `Import ${importable.length} night${importable.length === 1 ? '' : 's'}`}
							</button>
							<p class="text-xs text-dim">
								{#if unanswered}Answer {unanswered} venue question{unanswered === 1 ? '' : 's'} first.
								{:else}All of it lands or none does. Refused rows are left out; fix them in the sheet and import again.{/if}
							</p>
						</div>
					{/if}
				</form>
			{/if}
		{/if}
	</main>
</div>
