<script lang="ts">
	// "Lead from this flyer": the flyer full size on the left, the form beside it.
	// Always a lead, on the call list. If the venue has the night on file
	// already, the server says so and nothing is saved until you pick: attach
	// the flyer to it as evidence, or save a new night anyway.
	import { enhance } from '$app/forms';
	import type { ActionResult } from '$app/forms';
	import LineupInput from '#lib/components/LineupInput.svelte';
	import { CATEGORIES, categoryLabel } from '#lib/build/categories.js';
	import { ORDINALS } from '#lib/build/recurrence.js';
	import { DAYS, isoDay } from '#lib/build/add.js';
	import { defaultNightName } from '#lib/inbox/weekreview.js';
	import { FLYER_SOURCES, defaultSource } from '#lib/inbox/flyer.js';
	import { fold } from '#lib/build/search.js';
	import { OFFER_KINDS } from '#lib/build/fact.js';
	import type { FlyerUi, OpenFlyer } from '#lib/inbox/flyer-ui.svelte.js';

	let { ui, flyer }: { ui: FlyerUi; flyer: OpenFlyer } = $props();
	const data = $derived(ui.data());

	const SOURCE_WORD: Record<string, string> = {
		SOCIAL_MEDIA: 'Social media',
		FLYER: 'Flyer (sent to us)',
		PROMOTER: 'Promoter',
		TICKETING: 'Ticketing',
		PRESS: 'Press',
		AUDIENCE: 'Audience'
	};

	// svelte-ignore state_referenced_locally — the overlay is re-keyed per flyer
	let source = $state(defaultSource(data.own.includes(flyer.phone)));
	// A collector-flyer suggestion fills the form; every field stays editable. The overlay is re-keyed per flyer.
	// svelte-ignore state_referenced_locally
	const pre = flyer.prefill;
	let venueQuery = $state('');
	let venueId = $state<string | null>(pre?.venueId ?? null);
	let adding = $state(!!pre && !pre.venueId);
	let newVenue = $state(pre && !pre.venueId ? pre.venueName : '');
	let newZone = $state('');
	let repeat = $state<'once' | 'weekly' | 'fortnightly' | 'monthly'>(pre?.repeat ?? 'once');
	let date = $state(pre?.date ?? '');
	let category = $state(pre?.category ?? '');
	let names = $state<string[]>(pre?.acts ?? []);
	let offerKind = $state(pre?.offer?.kind ?? 'DRINK');
	let error = $state<string | null>(null);
	type Dupe = { key: string; line: string; name: string; href: string; addLabel: string | null; differs: string[] };
	let duplicates = $state<Dupe[]>([]);
	// The line with the night's name cut out, so the name can be its link.
	const around = (d: Dupe) => {
		const at = d.line.indexOf(d.name);
		return at < 0 ? null : [d.line.slice(0, at), d.line.slice(at + d.name.length)];
	};
	let busy = $state(false);
	let form: HTMLFormElement | undefined = $state();

	const venue = $derived(data.venues.find((v) => v.id === venueId) ?? null);
	const matches = $derived(
		venueQuery.trim().length < 2 || venue ? [] : data.venues.filter((v) => fold(v.name).includes(fold(venueQuery))).slice(0, 8)
	);
	const venueName = $derived(venue?.name ?? (adding ? newVenue.trim() : ''));
	const namePlaceholder = $derived(venueName ? defaultNightName({ lineup: names, venueName, category: category || null }) : '[act] at [venue]');
	const day = $derived(date ? DAYS[isoDay(date)] : null);
	const src = $derived(`/api/inbox/media/${flyer.mediaId}`);

	const close = () => (ui.open = null);
	const pick = (id: string) => {
		venueId = id;
		adding = false;
		duplicates = [];
	};

	// The answer to a duplicate goes with the next submit.
	let attachTo = $state('');
	let addToNight = $state('');
	let separate = $state('');
	const answer = (a: { attachTo?: string; add?: boolean; separate?: boolean }) => {
		attachTo = a.attachTo ?? '';
		addToNight = a.add ? '1' : '';
		separate = a.separate ? '1' : '';
		queueMicrotask(() => form?.requestSubmit());
	};

	const submit = () => {
		busy = true;
		error = null;
		return async ({ result, update }: { result: ActionResult; update: (o?: { reset?: boolean; navigate?: boolean }) => Promise<void> }) => {
			busy = false;
			attachTo = '';
			addToNight = '';
			separate = '';
			if (result.type === 'failure') {
				error = (result.data?.error as string) ?? 'The save failed. Nothing was written.';
				return;
			}
			if (result.type === 'success') {
				const done = result.data?.done as { duplicates?: Dupe[]; message?: string; href?: string } | undefined;
				if (done?.duplicates) {
					duplicates = done.duplicates;
					return;
				}
				if (done?.message) ui.notice = { message: done.message, href: done.href ?? '' };
				// In place: SvelteKit would otherwise land on the action's URL (its query dropped) and scroll to the top.
				await update({ reset: false, navigate: false });
				close();
				return;
			}
			await update({ navigate: false });
		};
	};
</script>

<svelte:window onkeydown={(e) => e.key === 'Escape' && close()} />

<div class="fixed inset-0 z-50 flex bg-ink text-fg" role="dialog" aria-modal="true" aria-label="Lead from this flyer">
	<div class="grid h-full w-full grid-cols-1 gap-4 overflow-auto p-4 lg:grid-cols-[minmax(0,1fr)_28rem] lg:overflow-hidden">
		<!-- The flyer, full size: it stays in view while the form is filled. -->
		<section class="min-h-0 overflow-auto rounded border border-line bg-ink text-fg">
			{#if flyer.view === 'image'}
				<img src={src} alt={flyer.caption ?? 'flyer'} class="mx-auto block h-auto max-w-full" />
			{:else if flyer.view === 'pdf'}
				<iframe src={src} title="flyer" class="h-[85vh] w-full"></iframe>
			{:else}
				<p class="p-4 text-sm"><a href="{src}?download" class="text-chill underline">Download the file</a> — it can’t be shown here.</p>
			{/if}
			{#if flyer.caption}<p class="p-3 text-sm whitespace-pre-wrap">{flyer.caption}</p>{/if}
		</section>

		<form bind:this={form} method="POST" action="?/flyer" use:enhance={submit} class="panel min-h-0 space-y-3 overflow-auto bg-panel text-sm text-fg">
			<div class="flex items-center justify-between">
				<h2 class="text-lg font-semibold">Lead from this flyer</h2>
				<button type="button" class="btn" onclick={close}>Close</button>
			</div>
			<p class="text-xs text-dim">Saved as a lead and put on the call list.</p>
			{#if pre}<p class="rounded border border-chill/40 bg-chill/5 px-2 py-1 text-xs">Filled from Claude’s reading of the flyer — check it against the flyer before saving.</p>
				<input type="hidden" name="suggestionId" value={pre.suggestionId} />{/if}
			<input type="hidden" name="mediaId" value={flyer.mediaId} />
			<input type="hidden" name="attachTo" value={attachTo} />
			<input type="hidden" name="addToNight" value={addToNight} />
			<input type="hidden" name="separate" value={separate} />

			<!-- Venue: predictive search, or a new one with its zone. -->
			<fieldset class="space-y-1">
				<legend class="text-xs font-medium text-fg">Venue</legend>
				{#if venue}
					<input type="hidden" name="venueId" value={venue.id} />
					<p>
						<strong>{venue.name}</strong>{venue.zoneName ? ` · ${venue.zoneName}` : ''}
						<button type="button" class="ml-2 text-xs text-chill underline" onclick={() => ((venueId = null), (duplicates = []))}>change</button>
					</p>
				{:else if adding}
					<input name="newVenue" bind:value={newVenue} class="input placeholder:text-dim h-11 w-full" placeholder="New venue’s name" required aria-label="New venue’s name" />
					<select name="newVenueZone" bind:value={newZone} class="input placeholder:text-dim h-11 w-full" aria-label="Area / zone">
						<option value="">Area / zone — not sure</option>
						{#each data.zones as z (z)}<option value={z}>{z}</option>{/each}
					</select>
					<button type="button" class="text-xs text-chill underline" onclick={() => (adding = false)}>← pick a venue on file</button>
				{:else}
					<input bind:value={venueQuery} class="input placeholder:text-dim h-11 w-full" placeholder="Search venues" aria-label="Search venues" autocomplete="off" />
					{#if matches.length}
						<ul class="rounded border border-line">
							{#each matches as v (v.id)}
								<li><button type="button" class="w-full px-2 py-1 text-left hover:bg-line/40" onclick={() => pick(v.id)}>{v.name}<span class="text-dim">{v.zoneName ? ` · ${v.zoneName}` : ''}</span></button></li>
							{/each}
						</ul>
					{/if}
					<button type="button" class="text-xs text-social underline" onclick={() => ((adding = true), (newVenue = venueQuery.trim()))}>+ new venue</button>
				{/if}
			</fieldset>

			<!-- When: one date, or a standing night from a start date. -->
			<fieldset class="space-y-1">
				<legend class="text-xs font-medium text-fg">When</legend>
				<div class="flex flex-wrap gap-3">
					{#each [['once', 'One date'], ['weekly', 'Weekly'], ['fortnightly', 'Every other week'], ['monthly', 'Monthly']] as [k, label] (k)}
						<label class="flex items-center gap-1"><input type="radio" name="repeat" value={k} bind:group={repeat} />{label}</label>
					{/each}
				</div>
				<label class="block">
					<span class="text-xs font-medium text-fg">{repeat === 'once' ? 'Date' : 'Starts (its weekday sets the night)'}</span>
					<input type="date" name="date" bind:value={date} class="input placeholder:text-dim h-11 w-full" required />
				</label>
				{#if repeat !== 'once' && day}<p class="text-xs text-dim">{repeat === 'weekly' ? `Every ${day}` : repeat === 'fortnightly' ? `Every other ${day}, from that date` : `One ${day} a month`}</p>{/if}
				{#if repeat === 'monthly'}
					<select name="monthlyOrdinal" class="input placeholder:text-dim h-11 w-full" required aria-label="Which one of the month">
						<option value="">Which {day ?? 'one'} of the month?</option>
						{#each ORDINALS as o (o)}<option value={o}>{o.toLowerCase()}</option>{/each}
					</select>
				{/if}
			</fieldset>

			<div class="grid grid-cols-2 gap-2">
				<label class="block">
					<span class="text-xs font-medium text-fg">Category</span>
					<select name="category" bind:value={category} class="input placeholder:text-dim h-11 w-full" required>
						<option value="">Pick one</option>
						{#each CATEGORIES as c (c)}<option value={c}>{categoryLabel(c)}</option>{/each}
					</select>
				</label>
				<label class="block">
					<span class="text-xs font-medium text-fg">Start time</span>
					<input type="time" name="start" value={pre?.startTime ?? ''} class="input placeholder:text-dim h-11 w-full" />
				</label>
				<label class="block">
					<span class="text-xs font-medium text-fg">Register</span>
					<select name="register" class="input placeholder:text-dim h-11 w-full">
						<option value="SOCIAL">Social</option>
						<option value="CHILL">Chill</option>
						<option value="HIGH_ENERGY">High energy</option>
					</select>
				</label>
				<label class="block">
					<span class="text-xs font-medium text-fg">Price, as the flyer says it</span>
					<input name="price" value={pre?.price ?? ''} class="input placeholder:text-dim h-11 w-full" placeholder="Entry 20K; VIP 50K" />
				</label>
			</div>

			<div>
				<span class="text-xs font-medium text-fg">Acts</span>
				<LineupInput bind:names suggestions={data.suggestions} />
			</div>
			<!-- An offer the flyer shows — optional. With a new night it goes on it; with "Attach + add", only if the night lacks it. -->
			<fieldset class="space-y-1">
				<legend class="text-xs font-medium text-fg">Offer on the flyer — optional</legend>
				<div class="grid grid-cols-[7rem_minmax(0,1fr)] gap-2">
					<select name="o_kind" bind:value={offerKind} class="input h-11 w-full" aria-label="Kind of offer">
						{#each OFFER_KINDS as k (k)}<option value={k}>{k}</option>{/each}
					</select>
					<input name="o_label" value={pre?.offer?.label ?? ''} class="input h-11 w-full placeholder:text-dim" placeholder={offerKind === 'THEME' ? '80s night' : 'Half-price cocktails'} aria-label="Offer" />
				</div>
				<div class="grid grid-cols-2 gap-2">
					<input name="o_condition" value={pre?.offer?.condition ?? ''} class="input h-11 w-full placeholder:text-dim" placeholder="before 9pm" aria-label="Condition" />
					<label class="flex items-center gap-2 text-xs">until <input type="date" name="o_until" value={pre?.offer?.until ?? ''} class="input h-11 w-full" aria-label="Last day" /></label>
				</div>
			</fieldset>
			<label class="block">
				<span class="text-xs font-medium text-fg">Event name — blank: {namePlaceholder}</span>
				<input name="name" value={pre?.name ?? ''} class="input placeholder:text-dim h-11 w-full" placeholder={namePlaceholder} />
			</label>
			<div class="grid grid-cols-2 gap-2">
				<label class="block">
					<span class="text-xs font-medium text-fg">Source</span>
					<select name="source" bind:value={source} class="input placeholder:text-dim h-11 w-full">
						{#each FLYER_SOURCES as s (s)}<option value={s}>{SOURCE_WORD[s]}</option>{/each}
					</select>
				</label>
				<label class="block">
					<span class="text-xs font-medium text-fg">Where seen</span>
					<input name="whereSeen" class="input placeholder:text-dim h-11 w-full" placeholder="Instagram, @venue’s story" />
				</label>
			</div>

			{#if duplicates.length}
				<div class="space-y-2 rounded border border-energy/50 p-2" role="alert">
					<p class="font-semibold">Already on file?</p>
					{#each duplicates as d (d.key)}
						{@const parts = around(d)}
						<div class="space-y-1">
							<!-- A new tab: the form stays as filled. -->
							{#if parts}
								<p>{parts[0]}<a href={d.href} target="_blank" rel="noopener" class="text-chill underline">{d.name}</a>{parts[1]}</p>
							{:else}
								<p>{d.line} — <a href={d.href} target="_blank" rel="noopener" class="text-chill underline">{d.name}</a></p>
							{/if}
							{#if d.addLabel}
								<button type="button" class="btn-primary w-full" disabled={busy} onclick={() => answer({ attachTo: d.key, add: true })}>{d.addLabel}</button>
								{#if d.differs.length}<p class="text-xs text-dim">To its call note, not over what’s on file: {d.differs.join('; ')}</p>{/if}
								<button type="button" class="btn" disabled={busy} onclick={() => answer({ attachTo: d.key })}>Attach only — change nothing on it</button>
							{:else}
								<button type="button" class="btn" disabled={busy} onclick={() => answer({ attachTo: d.key })}>Already in — attach flyer as evidence</button>
							{/if}
						</div>
					{/each}
					<button type="button" class="btn" disabled={busy} onclick={() => answer({ separate: true })}>It’s different — save anyway</button>
				</div>
			{/if}
			{#if error}<p class="text-energy" role="alert">{error}</p>{/if}
			{#if !duplicates.length}<button class="btn-primary w-full" disabled={busy}>{busy ? 'Saving…' : 'Save the lead'}</button>{/if}
		</form>
	</div>
</div>
