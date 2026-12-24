<script lang="ts">
	// Off one date of a night, from its own page — and Undo. A date's page
	// (`date` given) offers that date; a standing night's page (`dates`) offers
	// the dates it runs, with whose turn each is. The write is settle.ts'
	// (?/off, ?/undo on the page). Internal: nothing here is ever public.
	import { enhance } from '$app/forms';
	import { OFF_REASON_MAX, OFF_SAID_BY, offBanner, offConfirm, offDay, saidByLabel, saidOn, type OffSaidBy, type OffView } from '#lib/build/off.js';

	let {
		night,
		today,
		date = null,
		off = false,
		dates = null,
		offs
	}: {
		night: string;
		today: string;
		date?: string | null; // a date's own page
		off?: boolean; //       …and it's off now
		dates?: { date: string; turn: string | null; off: boolean; passed: boolean }[] | null; // a standing night's page
		offs: OffView[];
	} = $props();

	let open = $state(false);
	let reason = $state('');
	let saidBy = $state<OffSaidBy>('VENUE');
	let pick = $state('');
	let busy = $state(false);
	let error = $state<string | null>(null);
	const choosable = $derived((dates ?? []).filter((d) => !d.off));
	const chosen = $derived(date ?? pick);
	const current = $derived(date ? (offs.find((o) => o.undoable) ?? null) : null);

	const submit =
		(confirmText: () => string | null) =>
		({ cancel }: { cancel: () => void }) => {
			const text = confirmText();
			if (text && !window.confirm(text)) return cancel();
			busy = true;
			error = null;
			return async ({ result, update }: { result: { type: string; data?: Record<string, unknown> }; update: (o?: { reset?: boolean }) => Promise<void> }) => {
				busy = false;
				if (result.type === 'failure') {
					error = String(result.data?.error ?? 'That didn’t save. Nothing was written.');
					return;
				}
				if (result.type === 'error') {
					error = 'That didn’t reach the register — nothing was written. Try again.';
					return;
				}
				open = false;
				reason = '';
				pick = '';
				await update({ reset: false });
			};
		};
</script>

<section class="space-y-2" aria-label="Off a date">
	{#if date && off}
		<div class="flex flex-wrap items-center justify-between gap-3 rounded border border-energy/50 bg-energy/5 px-3 py-2">
			<p class="text-sm font-semibold text-energy">
				{current ? offBanner(current) : `Off on ${offDay(date)} — no reason on file (taken off before reasons were kept)`}
			</p>
			{#if current}
				<form method="POST" action="?/undo" use:enhance={submit(() => `Put ${night} back on for ${offDay(date)}? It returns as it was before the Off.`)}>
					<input type="hidden" name="offId" value={current.id} />
					<button class="btn h-10 text-sm" disabled={busy}>Undo — put it back on</button>
				</form>
			{/if}
		</div>
	{/if}

	{#if dates && offs.length}
		<div class="rounded border border-line px-3 py-2">
			<p class="mb-1 text-xs text-dim">Offs on these dates</p>
			<ul class="space-y-1">
				{#each offs as o (o.id)}
					<li class="flex flex-wrap items-center justify-between gap-2 text-sm">
						<span><span class="text-energy">{offDay(o.date)}</span> — {o.reason} <span class="text-dim">({saidByLabel(o.saidBy)}, {saidOn(o.offAt)})</span></span>
						<form method="POST" action="?/undo" use:enhance={submit(() => `Put ${night} back on for ${offDay(o.date)}? It returns as it was before the Off.`)}>
							<input type="hidden" name="offId" value={o.id} />
							<button class="text-xs text-chill underline" disabled={busy}>Undo</button>
						</form>
					</li>
				{/each}
			</ul>
		</div>
	{/if}

	{#if !(date && off) && (date || choosable.length)}
		{#if !open}
			<button type="button" class="btn h-10 text-sm" onclick={() => (open = true)}>{date ? 'Off this date' : 'Off on a date…'}</button>
		{:else}
			<form method="POST" action="?/off" class="space-y-2 rounded border border-line px-3 py-2" use:enhance={submit(() => (chosen ? offConfirm(night, chosen, today) : null))}>
				{#if dates}
					<label class="field"><span>Which date</span>
						<select name="offDate" class="input h-10" bind:value={pick} required>
							<option value="" disabled>Pick a date</option>
							{#each choosable as d (d.date)}<option value={d.date}>{offDay(d.date)}{d.turn ? ` · ${d.turn}’s turn` : ''}{d.passed ? ' · passed' : ''}</option>{/each}
						</select>
					</label>
				{/if}
				{#if chosen && chosen < today}<p class="text-xs text-energy">This date has passed — it will be marked off to correct the record.</p>{/if}
				<label class="field"><span>Why it’s off <span class="text-dim/70">— required; stays internal</span></span>
					<input name="offReason" class="input h-10" required maxlength={OFF_REASON_MAX} placeholder="Called: closed for a private event" bind:value={reason} />
				</label>
				<fieldset class="field">
					<span>Who said it</span>
					<div class="flex flex-wrap gap-x-4 gap-y-1">
						{#each OFF_SAID_BY as o (o.key)}<label class="inline-flex h-9 items-center gap-1.5 text-sm"><input type="radio" name="offSaidBy" value={o.key} bind:group={saidBy} />{o.label}</label>{/each}
					</div>
				</fieldset>
				<div class="flex items-center gap-3">
					<button class="btn h-10 text-sm" disabled={busy || !reason.trim() || !chosen}>Take it off</button>
					<button type="button" class="text-sm text-dim underline" onclick={() => (open = false)}>Cancel</button>
				</div>
			</form>
		{/if}
	{/if}
	{#if error}<p class="text-sm text-energy" role="alert">{error}</p>{/if}

	{#if date && offs.length}
		<details class="text-xs text-dim">
			<summary>History of offs ({offs.length})</summary>
			<ul class="mt-1 space-y-0.5">
				{#each offs as o (o.id)}<li>{offDay(o.date)} — {o.reason} ({saidByLabel(o.saidBy)}, {saidOn(o.offAt)}, {o.offBy}){o.undoneAt ? ` · undone ${saidOn(o.undoneAt)} by ${o.undoneBy}` : ''}</li>{/each}
			</ul>
		</details>
	{/if}
</section>
