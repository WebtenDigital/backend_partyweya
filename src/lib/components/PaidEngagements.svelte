<script lang="ts">
	// A paying client's engagements — on the venue, act and organiser pages.
	// Add one (the end defaults to the start month's last day), edit one, end
	// one today. Internal: what the build pages read for "PAID · …" on a date.
	import { enhance } from '$app/forms';
	import type { ActionResult } from '$app/forms';
	import { endOfMonth } from '#lib/build/paid.js';
	import { shortDate } from '#lib/build/week.js';

	type Item = { id: string; product: string; startDate: string; endDate: string; state: 'active' | 'ended' | 'upcoming' };
	let { items, today }: { items: Item[]; today: string } = $props();

	let editing = $state<string | null>(null); // an id, or 'new'
	let error = $state<string | null>(null);
	let busy = $state(false);
	let start = $state('');
	let end = $state('');
	let endTouched = $state(false);

	const STATE = { active: 'paying now', upcoming: 'to come', ended: 'ended' } as const;
	const year = (d: string) => d.slice(0, 4);
	const span = (i: Item) => `${shortDate(i.startDate)}${year(i.startDate) !== year(i.endDate) ? ` ${year(i.startDate)}` : ''} – ${shortDate(i.endDate)} ${year(i.endDate)}`;

	const open = (i: Item | null) => {
		editing = i?.id ?? 'new';
		error = null;
		start = i?.startDate ?? '';
		end = i?.endDate ?? '';
		endTouched = !!i;
	};
	// Packages are monthly: the end follows the start until it's set by hand.
	const onStart = () => {
		if (!endTouched && start) end = endOfMonth(start);
	};

	const submit = () => {
		busy = true;
		error = null;
		return async ({ result, update }: { result: ActionResult; update: (o?: { reset?: boolean }) => Promise<void> }) => {
			busy = false;
			if (result.type === 'failure') {
				error = (result.data?.engagementError as string) ?? 'The save failed. Nothing was written.';
				return;
			}
			if (result.type === 'success') editing = null;
			await update({ reset: false });
		};
	};
</script>

<section class="panel space-y-3" aria-label="Paid engagements">
	<div class="flex items-center justify-between gap-2">
		<h2 class="panel-title">Paid engagements</h2>
		{#if editing !== 'new'}<button type="button" class="btn" onclick={() => open(null)}>+ Add</button>{/if}
	</div>
	<p class="text-xs text-dim">Internal. On these dates its nights show “PAID” on the build pages — information only, never a rank.</p>

	{#snippet form(i: Item | null)}
		<form method="POST" action="?/engagementSave" use:enhance={submit} class="space-y-2 rounded border border-line p-2">
			{#if i}<input type="hidden" name="engagementId" value={i.id} />{/if}
			<label class="block">
				<span class="text-xs font-medium text-fg">Product / tier</span>
				<input name="product" value={i?.product ?? ''} class="input h-11 w-full placeholder:text-dim" placeholder="Line 1 campaign · Band Night Promo — Pro" required maxlength="200" />
			</label>
			<div class="grid grid-cols-2 gap-2">
				<label class="block">
					<span class="text-xs font-medium text-fg">Starts</span>
					<input type="date" name="startDate" bind:value={start} oninput={onStart} class="input h-11 w-full" required />
				</label>
				<label class="block">
					<span class="text-xs font-medium text-fg">Ends (default: month end)</span>
					<input type="date" name="endDate" bind:value={end} oninput={() => (endTouched = true)} min={start || undefined} class="input h-11 w-full" required />
				</label>
			</div>
			{#if error}<p class="text-sm text-energy" role="alert">{error}</p>{/if}
			<div class="flex gap-2">
				<button class="btn-primary" disabled={busy}>{busy ? 'Saving…' : i ? 'Save' : 'Add engagement'}</button>
				<button type="button" class="btn" onclick={() => (editing = null)}>Cancel</button>
			</div>
		</form>
	{/snippet}

	{#if editing === 'new'}{@render form(null)}{/if}

	{#if items.length}
		<ul class="divide-y divide-line text-sm">
			{#each items as i (i.id)}
				<li class="space-y-2 py-2">
					{#if editing === i.id}
						{@render form(i)}
					{:else}
						<div class="flex flex-wrap items-center justify-between gap-2">
							<div class="min-w-0">
								<p class="font-medium">{i.product}</p>
								<p class="font-mono text-xs {i.state === 'active' ? 'text-dated' : 'text-dim'}">{span(i)} · {i.state === 'active' && i.endDate === today ? 'ends today' : STATE[i.state]}</p>
							</div>
							<div class="flex gap-2">
								<button type="button" class="btn" onclick={() => open(i)}>Edit</button>
								{#if i.state === 'upcoming' || (i.state === 'active' && i.endDate > today)}
									<form method="POST" action="?/engagementEnd" use:enhance={submit}>
										<input type="hidden" name="engagementId" value={i.id} />
										<button class="btn" disabled={busy}>{i.state === 'upcoming' ? 'Remove' : 'End today'}</button>
									</form>
								{/if}
							</div>
						</div>
					{/if}
				</li>
			{/each}
		</ul>
		{#if error && editing === null}<p class="text-sm text-energy" role="alert">{error}</p>{/if}
	{:else if editing !== 'new'}
		<p class="text-sm text-dim">None — not a paying client.</p>
	{/if}
</section>
