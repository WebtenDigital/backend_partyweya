<script lang="ts">
	import HomeLogo from '#lib/components/HomeLogo.svelte';
	import ThisWeek from '#lib/components/ThisWeek.svelte';
	import { enhance } from '$app/forms';
	import { goto } from '$app/navigation';
	import { DAYS, PROVENANCE, REPEATS, STANDING_REPEATS, isoDay, nextOn, type Provenance, type Repeat } from '#lib/build/add.js';
	import { ORDINALS } from '#lib/build/recurrence.js';
	import { dayHeading, shillings } from '#lib/build/week.js';
	import PerksEditor, { type PerkRow } from '#lib/components/PerksEditor.svelte';
	import LineupInput from '#lib/components/LineupInput.svelte';
	import RotationEditor from '#lib/components/RotationEditor.svelte';
	import PricesEditor from '#lib/components/PricesEditor.svelte';
	import { claimFor } from '#lib/provenance.js';
	import type { Source } from '#lib/server/prisma.js';
	import OrganiserPicker from '#lib/components/OrganiserPicker.svelte';
	import { OFF_REASON_MAX, OFF_SAID_BY, OFF_SOURCE_OF, type OffSaidBy } from '#lib/build/off.js';
	import PinField from '#lib/components/PinField.svelte';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();

	const CATEGORIES = ['LIVE_BAND', 'DJ', 'KARAOKE', 'QUIZ', 'ACOUSTIC', 'POETRY', 'COMEDY', 'BRUNCH', 'PAGEANT', 'CONCERT', 'SPORTS_SCREENING', 'THEMED_NIGHT', 'MOVIE_NIGHT', 'OTHER'];
	const REGISTER_TONE: Record<string, string> = { CHILL: 'text-chill', SOCIAL: 'text-social', HIGH_ENERGY: 'text-energy' };
	const label = (s: string) => s.replaceAll('_', ' ');
	const slug = (s: string) => s.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

	// 1 · where
	// svelte-ignore state_referenced_locally — seeds the form once.
	let venueId = $state(data.venueId ?? '');
	let query = $state('');
	let adding = $state(false);
	let newName = $state('');
	let newPin = $state(''); // the new venue's pin: its zone comes from this
	// 2 · what
	let eventName = $state('');
	let category = $state('');
	let duplicate = $state<'existing' | 'separate'>('existing');
	// 3 · repeat
	let repeat = $state<Repeat | ''>('');
	let day = $state('');
	let date = $state('');
	let residencyId = $state('');
	// Off that date: why, and who said it (it decides the source the Off records).
	let offReason = $state('');
	let offSaidBy = $state<OffSaidBy>('VENUE');
	let runningSince = $state('');
	// The rule's period, for a night that isn't every week: a date it ran, or which one of the month.
	let anchorDate = $state('');
	let ordinal = $state('');
	// 4 · when and cost
	let start = $state('');
	let end = $state('');
	let register = $state('');
	// The act and the night's offers — optional, so a flyer goes in once, in one pass.
	let lineup = $state<string[]>([]);
	let lineupEl = $state<LineupInput>();
	let actMode = $state<'' | 'rotating' | 'turns'>(''); // the act's shape on a standing night; '' = one act (or unsaid on a merge)
	let rotationEl = $state<RotationEditor>();
	let offers = $state<PerkRow[]>([]);
	const offerCount = $derived(offers.filter((p) => p.label.trim()).length);
	// 5 · provenance — no default, on purpose
	let provenance = $state<Provenance | ''>('');
	let source = $state('');

	let saving = $state(false);
	let formEl: HTMLFormElement;

	const venue = $derived(data.venues.find((v) => v.id === venueId));
	const matches = $derived(
		query.trim().length < 2
			? []
			: data.venues.filter((v) => v.name.toLowerCase().includes(query.trim().toLowerCase())).slice(0, 8)
	);
	const nights = $derived(data.residencies.filter((r) => r.venueId === venueId));
	const existing = $derived(
		eventName.trim() ? nights.find((r) => r.eventName.toLowerCase() === eventName.trim().toLowerCase()) : undefined
	);
	const replaces = $derived(nights.find((r) => r.id === residencyId));
	const prov = $derived(PROVENANCE.find((p) => p.key === provenance));
	// Any standing night — weekly, fortnightly or monthly — writes a rule, not a dated row.
	const weekly = $derived(!!repeat && STANDING_REPEATS.includes(repeat));
	// What a rule that isn't every week still needs before it can be placed — the save bar says so.
	const ruleMissing = $derived(
		repeat === 'fortnightly' && !anchorDate
			? 'a date it actually ran'
			: repeat === 'fortnightly' && day && isoDay(anchorDate) !== Number(day)
				? `a ${DAYS[Number(day)]} it actually ran`
				: repeat === 'monthly' && !ordinal
					? 'which one of the month'
					: repeat === 'cancelled' && !offReason.trim()
						? 'why it’s off'
						: null
	);
	const updating = $derived(weekly && existing && duplicate === 'existing');

	// The day the options talk about: the rule's own, or the one being replaced.
	const dayNumber = $derived(weekly ? Number(day) || 0 : (replaces?.dayOfWeek ?? existing?.dayOfWeek ?? 0));
	const dayName = $derived(DAYS[dayNumber] || (weekly ? 'week' : 'night'));

	// Pick the source sub-option and the night being replaced sensibly as answers change.
	$effect(() => {
		if (prov && !prov.sources.some((s) => s.key === source)) source = prov.sources[0].key;
	});
	$effect(() => {
		if ((repeat === 'override' || repeat === 'cancelled') && !nights.some((r) => r.id === residencyId)) {
			residencyId = existing?.id ?? nights[0]?.id ?? '';
		}
	});

	function useExisting() {
		if (!existing) return;
		duplicate = 'existing';
		category = existing.category;
		day = String(existing.dayOfWeek);
		start = existing.startTime ?? start;
		end = existing.endTime ?? end;
		register = existing.register;
		runningSince = existing.runningSince ?? runningSince;
	}
	// Matching an existing night pre-fills from it once, so an update starts from what's on file.
	let filledFrom = '';
	$effect(() => {
		if (existing && existing.id !== filledFrom) {
			filledFrom = existing.id;
			if (!category) useExisting();
		}
	});

	// What lands where, for the preview.
	const landsOn = $derived(weekly ? (dayNumber ? nextOn(data.today, dayNumber) : '') : date);
	const outcome = $derived.by(() => {
		if (repeat === 'cancelled') return { text: 'cancelled — the standing night drops out that week', tone: 'text-dim' };
		if (ruleMissing) return { text: `can’t save — needs ${ruleMissing}`, tone: 'text-energy' };
		if (!prov) return { text: 'source not given', tone: 'text-dim' };
		if (!prov.confirms) return { text: 'lead — needs a call', tone: 'text-dim' };
		if (!start || !register) return { text: `needs ${!start ? 'a time' : 'a register'}`, tone: 'text-social' };
		return { text: 'publishable', tone: 'text-vetted' };
	});
	// The same claimFor() the save runs; the server re-derives it from the act records on save.
	const billsTransferring = $derived(
		(lineup.length ? lineup : (replaces?.lineup ?? [])).some(
			(n) => data.suggestions.find((x) => x.name.toLowerCase() === n.trim().toLowerCase())?.transfers === true
		)
	);
	const claim = $derived(prov ? claimFor(source as Source, billsTransferring) : null);

	const preview = $derived.by((): { op: string; rows: [string, string, string?][] } => {
		const v = venueId || (newName ? slug(newName) : '—');
		const c = (x: string | null | undefined, tone = '') => [x || 'null', x ? tone : 'text-social'] as const;
		if (weekly) {
			return {
				op: `${updating ? 'UPDATE' : 'INSERT'} Residency`,
				rows: [
					['id', updating ? existing!.id : `${v}-${slug(eventName) || '…'}`],
					['venueId', v],
					['dayOfWeek', day || '—'],
					['recurrence', ({ weekly: 'WEEKLY', fortnightly: 'FORTNIGHTLY', monthly: 'MONTHLY' } as Record<string, string>)[repeat] ?? 'WEEKLY'],
					...(repeat === 'fortnightly' ? [['anchorDate', ...c(anchorDate)] as [string, string, string]] : []),
					...(repeat === 'monthly' ? [['monthlyOrdinal', ...c(ordinal)] as [string, string, string]] : []),
					['startTime', ...c(start, 'text-vetted')],
					['prices', 'as entered — none keeps the night’s'],
					['register', ...c(register, REGISTER_TONE[register])],
					['lineup', ...c(lineup.length ? JSON.stringify(lineup) : updating && existing?.lineup.length ? JSON.stringify(existing.lineup) : null)],
					['runningSince', ...c(runningSince)],
					['lastConfirmed', prov?.confirms ? 'now()' : 'null', prov?.confirms ? 'text-vetted' : 'text-social'],
					['claimType', ...c(claim)],
					['source', ...c(prov ? source : null)],
					['active', 'true']
				]
			};
		}
		if (repeat === 'cancelled') {
			return {
				op: 'Occurrence → CANCELLED · INSERT DateOff',
				rows: [
					['residencyId', residencyId || '—'],
					['date', date || '—'],
					['status', 'CANCELLED', 'text-energy'],
					['confirmedOn', 'unchanged — never stamped'],
					['reason', ...c(offReason.trim() || null)],
					['saidBy', offSaidBy],
					['source', ...c(OFF_SOURCE_OF[offSaidBy])],
					['via', 'add']
				]
			};
		}
		return {
			op: 'INSERT Occurrence',
			rows: [
				['id', `${slug(eventName || replaces?.eventName || '') || '…'}-${date || '…'}`],
				['venueId', v],
				...(repeat === 'override' ? [['residencyId', residencyId || '—'] as [string, string]] : []),
				['date', date || '—'],
				['startTime', ...c(start, 'text-vetted')],
				['prices', 'as entered'],
				['register', ...c(register, REGISTER_TONE[register])],
				['lineup', ...c(lineup.length ? JSON.stringify(lineup) : null)],
				['status', prov?.confirms ? 'CONFIRMED' : 'LEAD', prov?.confirms ? 'text-vetted' : 'text-social'],
				['claimType', ...c(claim)],
				['source', ...c(prov ? source : null)]
			]
		};
	});

	const summary = $derived(
		repeat === 'cancelled'
			? `a cancellation, said by ${OFF_SAID_BY.find((o) => o.key === offSaidBy)?.label ?? '—'}`
			: [
			{ weekly: 'a standing night', fortnightly: 'a fortnightly night', monthly: 'a monthly night', once: 'a one-off', override: 'an override', cancelled: 'a cancellation', '': 'an entry' }[repeat],
			claim ?? 'no claim',
					prov ? (prov.confirms ? `confirmed by ${data.caller}` : 'stays a lead') : 'source not given'
				].join(', ')
	);

	function onKey(e: KeyboardEvent) {
		if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
			e.preventDefault();
			formEl.requestSubmit();
		} else if (e.key === 'Escape') {
			goto('/build');
		}
	}
</script>

<svelte:window onkeydown={onKey} />
<svelte:head><title>Add to the register</title></svelte:head>

<form
	method="POST"
	action="?/save"
	bind:this={formEl}
	use:enhance={({ cancel }) => {
		// The lineup box isn't there for an Off: only a box on screen can hold the save.
		if ((lineupEl && !lineupEl.confirm()) || (actMode === 'turns' && rotationEl && !rotationEl.confirm())) return cancel();
		saving = true;
		return async ({ update }) => {
			await update({ reset: false });
			saving = false;
		};
	}}
	class="min-h-screen bg-ink pb-28 text-fg"
>
	<header class="flex flex-wrap items-center justify-between gap-4 border-b border-line px-4 py-5 sm:px-6">
		<div class="flex items-center gap-3">
			<span class="mr-2"><HomeLogo week={data.currentWeek} /></span>
			<span class="grid size-9 place-items-center rounded-md bg-fg text-xl font-bold text-ink">+</span>
			<div>
				<h1 class="text-xl font-semibold">Add to the register</h1>
				<p class="text-sm text-dim">Answer what you know. Which table it lands in is worked out from that.</p>
			</div>
		</div>
		<div class="flex items-center gap-4">
			<a href="/add/import" class="btn text-sm" title="One-off nights from the Upcoming Events sheet">Import from the sheet</a>
			<ThisWeek />
			<p class="text-right font-mono text-xs text-dim">esc to cancel<br />⌘↵ to save</p>
		</div>
	</header>

	<div class="grid gap-6 px-4 py-5 sm:px-6 lg:grid-cols-[minmax(0,1fr)_320px]">
		<main class="min-w-0 space-y-4">
			<!-- 1 · Where is it? -->
			<section class="panel space-y-3">
				<h2 class="step"><span>1</span>Where is it?</h2>
				{#if venue}
					<input type="hidden" name="venueId" value={venue.id} />
					<div class="flex items-start justify-between rounded-md border border-chill/40 bg-chill/5 px-4 py-3">
						<div>
							<p class="font-semibold">{venue.name}</p>
							<p class="font-mono text-[11px] text-dim">
								{[venue.zone ?? 'NO ZONE', venue.division, venue.location].filter(Boolean).join(' · ')}
							</p>
						</div>
						<button type="button" class="text-xs text-chill" onclick={() => ((venueId = ''), (query = ''))}>change</button>
					</div>
				{:else if adding}
					<div class="grid gap-3 sm:grid-cols-2">
						<label class="field sm:col-span-2"><span>Venue name, as it brands itself</span><input name="new_name" class="input" bind:value={newName} /></label>
						<label class="field"><span>Location — directions a punter would give</span><input name="new_location" class="input" /></label>
						<label class="field"><span>Zone {#if newPin.trim()}<span class="font-normal normal-case text-dim">— leave it: the pin sets it. A zone picked here is kept against the pin.</span>{/if}</span>
							<select name="new_zone" class="input">
								<option value="">{newPin.trim() ? 'from the pin' : 'not placed yet'}</option>
								{#each data.zones as z (z.name)}<option value={z.name}>{z.name} · {z.division}</option>{/each}
							</select>
						</label>
						<div class="sm:col-span-2"><PinField name="new_pin" bind:value={newPin} /></div>
					</div>
					<button type="button" class="text-xs text-chill" onclick={() => ((adding = false), (newName = ''), (newPin = ''))}>search the register instead</button>
				{:else}
					<input class="input" placeholder="Search {data.venues.length} venues" bind:value={query} />
					{#if matches.length}
						<ul class="divide-y divide-line rounded-md border border-line">
							{#each matches as m (m.id)}
								<li>
									<button type="button" class="w-full px-3 py-2 text-left text-sm hover:bg-line/40" onclick={() => (venueId = m.id)}>
										{m.name} <span class="font-mono text-[10px] text-dim">{m.zone ?? 'NO ZONE'}</span>
									</button>
								</li>
							{/each}
						</ul>
					{/if}
					<p class="text-xs text-dim">
						Not in the register yet? <button type="button" class="text-chill" onclick={() => (adding = true)}>Add the venue here</button>
						— nothing can be saved without one.
					</p>
				{/if}
			</section>

			<!-- 2 · What is it? -->
			<section class="panel space-y-3">
				<h2 class="step"><span>2</span>What is it?</h2>
				<div class="grid gap-3 sm:grid-cols-[minmax(0,1fr)_220px]">
					<label class="field"><span>Event name, as they brand it</span><input name="eventName" class="input" bind:value={eventName} placeholder={replaces?.eventName ?? ''} /></label>
					<label class="field"><span>Category</span>
						<select name="category" class="input" bind:value={category}>
							<option value="">—</option>
							{#each CATEGORIES as c (c)}<option value={c}>{label(c)}</option>{/each}
						</select>
					</label>
				</div>
				{#if existing && (repeat === '' || weekly)}
					<input type="hidden" name="duplicate" value={duplicate} />
					<p class="rounded-md border border-social/40 bg-social/10 px-3 py-2 text-xs">
						<span class="mr-1 text-social">!</span>
						<strong>{venue?.name} already has {existing.eventName} on {DAYS[existing.dayOfWeek]}s.</strong>
						{duplicate === 'existing'
							? 'Saving will update that rule rather than create a second one.'
							: 'Saving will add a second, separate standing night.'}
						<button type="button" class="text-social underline" onclick={useExisting}>Use the existing night</button> ·
						<button type="button" class="text-social underline" onclick={() => (duplicate = 'separate')}>Make a separate entry</button>
					</p>
				{/if}
			</section>

			<!-- 3 · Does it repeat? -->
			<section class="panel space-y-3">
				<h2 class="step"><span>3</span>Does it repeat?</h2>
				<p class="text-xs text-dim">
					Question 4 on the call script. The answer decides whether this is a rule or a dated row — you never pick the table.
				</p>
				<input type="hidden" name="repeat" value={repeat} />
				<div class="space-y-2">
					{#each REPEATS as r (r.key)}
						{@const needsNight = r.key === 'override' || r.key === 'cancelled'}
						<button
							type="button"
							disabled={needsNight && !nights.length}
							class="flex w-full items-center justify-between rounded-md border px-4 py-3 text-left text-sm disabled:opacity-40
								{repeat === r.key ? 'border-chill bg-chill/10' : 'border-line hover:border-dim'}"
							onclick={() => (repeat = r.key)}
						>
							<span>{r.label(STANDING_REPEATS.includes(r.key) ? DAYS[Number(day)] || (r.key === 'weekly' ? 'week' : 'Friday') : DAYS[replaces?.dayOfWeek ?? existing?.dayOfWeek ?? 0] || 'night', ordinal)}</span>
							<span class="font-mono text-[10px] tracking-wider {repeat === r.key ? 'text-chill' : 'text-dim'}">{r.writes}</span>
						</button>
					{/each}
				</div>

				{#if weekly}
					<div class="grid gap-3 sm:grid-cols-2">
						<label class="field"><span>Which night</span>
							<select name="day" class="input" bind:value={day}>
								<option value="">—</option>
								{#each DAYS.slice(1) as d, i (d)}<option value={String(i + 1)}>{d}</option>{/each}
							</select>
						</label>
						<label class="field"><span>How long has it been running?</span>
							<input name="runningSince" type="month" class="input" bind:value={runningSince} max={data.today.slice(0, 7)} />
						</label>
					</div>
					{#if repeat === 'fortnightly'}
						<!-- Every other week from WHEN: without a real date the rule is a coin flip that looks normal on the weeks it's wrong. -->
						<label class="field"><span>A date it actually ran <span class="text-energy">*</span></span>
							<input name="anchorDate" type="date" class="input w-48" bind:value={anchorDate} max={data.today} />
							{#if anchorDate && day && isoDay(anchorDate) !== Number(day)}<span class="text-energy">That’s a {DAYS[isoDay(anchorDate)]} — it runs on {DAYS[Number(day)]}s.</span>{/if}
						</label>
					{:else if repeat === 'monthly'}
						<input type="hidden" name="monthlyOrdinal" value={ordinal} />
						<div class="field">
							<span>Which one of the month <span class="text-energy">*</span></span>
							<div class="flex flex-wrap gap-2">
								{#each ORDINALS as o (o)}
									<button type="button" class="h-11 rounded-md border px-3 text-sm {ordinal === o ? 'border-chill bg-chill/10' : 'border-line hover:border-dim'}" aria-pressed={ordinal === o} onclick={() => (ordinal = o)}>{o.toLowerCase()}</button>
								{/each}
							</div>
							<span class="text-dim">
								If it moves around the month rather than landing on the same {DAYS[Number(day)] || 'Friday'}, it is not a rule. Use “Just this once” and add each date as it comes.
							</span>
						</div>
					{/if}
				{:else if repeat}
					<div class="grid gap-3 sm:grid-cols-2">
						{#if repeat === 'override' || repeat === 'cancelled'}
							<label class="field"><span>Which standing night</span>
								<select name="residencyId" class="input" bind:value={residencyId}>
									{#each nights as n (n.id)}<option value={n.id}>{DAYS[n.dayOfWeek]} · {n.eventName}</option>{/each}
								</select>
							</label>
						{/if}
						<label class="field"><span>Date</span>
							<input name="date" type="date" class="input" bind:value={date} />
							{#if replaces && date && isoDay(date) !== replaces.dayOfWeek}
								<span class="text-energy">{replaces.eventName} is on {DAYS[replaces.dayOfWeek]}s — that date is a {DAYS[isoDay(date)]}.</span>
							{/if}
							{#if repeat === 'cancelled' && date && date < data.today}<span class="text-energy">This date has passed — it will be marked off to correct the record.</span>{/if}
						</label>
						{#if repeat === 'cancelled'}
							<label class="field sm:col-span-2"><span>Why it’s off <span class="text-dim/70">— required; stays internal</span></span>
								<input name="offReason" class="input" required maxlength={OFF_REASON_MAX} placeholder="Called: closed for a private event" bind:value={offReason} />
							</label>
							<fieldset class="field sm:col-span-2">
								<span>Who said it</span>
								<div class="flex flex-wrap gap-x-4 gap-y-1">
									{#each OFF_SAID_BY as o (o.key)}<label class="inline-flex h-9 items-center gap-1.5 text-sm"><input type="radio" name="offSaidBy" value={o.key} bind:group={offSaidBy} />{o.label}</label>{/each}
								</div>
							</fieldset>
						{/if}
					</div>
				{/if}
			</section>

			<!-- 4 · When, and what it costs -->
			{#if repeat !== 'cancelled'}
				<section class="panel space-y-3">
					<h2 class="step"><span>4</span>When, what it costs, and what else is on</h2>
					<div class="grid grid-cols-2 gap-3">
						<label class="field"><span>Starts</span><input name="start" class="input" placeholder="19:00" bind:value={start} />
							{#if !start}<span class="text-social">Required to publish — a row without one cannot be forwarded.</span>{/if}
						</label>
						<label class="field"><span>Wraps</span><input name="end" class="input" placeholder="22:00" bind:value={end} /></label>
					</div>
					<!-- As the flyer prints them, in its words. A standing night isn't asked about advance prices. -->
					<div class="field"><span>Prices — “VIP 50K”, “Table for 8 · 1M”, an early bird with its deadline</span>
						<PricesEditor today={data.today} timing={!weekly} />
					</div>
					<div class="grid gap-3 sm:grid-cols-[200px_minmax(0,1fr)]">
						<label class="field"><span>Number on the flyer <span class="text-dim/70">— internal</span></span>
							<input name="bookingPhone" type="tel" class="input font-mono" placeholder="—" />
						</label>
						<label class="field"><span>What it’s for — we don’t know whose it is yet</span>
							<input name="bookingPhoneNote" class="input" placeholder="for reservations · VIP tables · advance only" />
						</label>
					</div>
					<label class="field"><span>Register</span>
						<select name="register" class="input" bind:value={register}>
							<option value="">—</option>
							<option value="CHILL">CHILL</option>
							<option value="SOCIAL">SOCIAL</option>
							<option value="HIGH_ENERGY">HIGH-ENERGY</option>
						</select>
					</label>
					{#if venue && !venue.tested}
						<p class="text-xs text-chill">
							{venue.name} has no conversation test on file, so this is your guess, not a finding. Ask question 6 next time you
							call and it becomes a fact.
						</p>
					{/if}

					<div class="space-y-3 border-t border-line pt-3">
						<label class="field">
							<span>The act <span class="text-dim/70">— optional</span></span>
							<LineupInput bind:this={lineupEl} bind:names={lineup} suggestions={data.suggestions} placeholder="A resident band or DJ" onresolved={() => formEl.requestSubmit()} />
							<span>
								{#if weekly || !repeat}On a standing night this is the <em>resident</em> act, so it fills every week. A one-week guest belongs on an override, not here. Different every week? Say so below — empty only means not known.
								{:else}This date’s act. {repeat === 'override' && replaces?.lineup.length ? `Leave it empty to show the usual: ${replaces.lineup.join(', ')}.` : ''}{/if}
								{#if updating}Left as it is if you leave this empty.{/if}
							</span>
						</label>
						{#if weekly}
							<!-- A recorded answer, not an empty field: rotating keeps the night in the weekly round and off TRANSFERRED;
								 turns bill whoever's turn it is. Unsaid on a merge: the night keeps what it had. -->
							<input type="hidden" name="actMode" value={actMode} />
							<div class="flex flex-wrap gap-2">
								{#each [['rotating', 'Different act every week'], ['turns', 'Acts take turns']] as [k, word] (k)}
									<button
										type="button"
										class="h-11 rounded-md border px-3 text-sm {actMode === k ? 'border-chill bg-chill/10 text-fg' : 'border-line text-dim hover:border-dim hover:text-fg'}"
										aria-pressed={actMode === k}
										onclick={() => (actMode = actMode === k ? '' : (k as 'rotating' | 'turns'))}>{actMode === k ? '✓ ' : ''}{word}</button
									>
								{/each}
							</div>
							{#if actMode === 'turns'}
								{#if lineup.length}<p class="text-xs text-dim">The act above bills every week alongside whoever’s turn it is.</p>{/if}
								{#key `${repeat}-${day}-${anchorDate}-${ordinal}`}
									<RotationEditor
										bind:this={rotationEl}
										rule={{
											lineup,
											dayOfWeek: Number(day) || undefined,
											recurrence: ({ weekly: 'WEEKLY', fortnightly: 'FORTNIGHTLY', monthly: 'MONTHLY' } as Record<string, string>)[repeat],
											anchorDate: repeat === 'fortnightly' ? anchorDate || null : null,
											monthlyOrdinal: repeat === 'monthly' ? ordinal || null : null
										}}
										today={data.today}
										suggestions={data.suggestions}
										onresolved={() => formEl.requestSubmit()}
									/>
								{/key}
							{/if}
						{/if}
						<div class="space-y-2">
							<p class="text-xs text-dim">Offers that night <span class="text-dim/70">— optional</span></p>
							<PerksEditor bind:rows={offers} today={data.today} />
							<p class="text-[11px] text-dim">
								Give anything seasonal an end date. A promo with none inherits the night’s last-confirmed date, and goes stale with it.
								{#if updating || existing}Offers here are added to the night’s existing ones — nothing you don’t retype is removed.{/if}
							</p>
						</div>
					</div>
				</section>
			{/if}

			{#if repeat !== 'cancelled'}
			<!-- 5 · Where did this come from? -->
			<section class="panel space-y-3 border-chill/40 bg-chill/5">
				<h2 class="step"><span>5</span>Where did this come from?</h2>
				<p class="text-xs text-chill">
					No default on purpose. The source sets what PartyWeya may claim and whether the row can publish at all — a quiet
					default here is how a register ends up saying everything came from Instagram.
				</p>
				<input type="hidden" name="provenance" value={provenance} />
				<div class="grid gap-2 sm:grid-cols-2">
					{#each PROVENANCE as p (p.key)}
						<button
							type="button"
							class="rounded-md border px-4 py-3 text-left text-sm {provenance === p.key ? 'border-vetted bg-ink' : 'border-line hover:border-dim'}"
							onclick={() => (provenance = p.key)}
						>
							<span class="block">{p.label}</span>
							<span class="font-mono text-[11px] {provenance === p.key ? 'text-vetted' : 'text-dim'}">{p.effect}</span>
						</button>
					{/each}
				</div>
				{#if prov && prov.sources.length > 1}
					<label class="field"><span>More exactly</span>
						<select name="source" class="input" bind:value={source}>
							{#each prov.sources as s (s.key)}<option value={s.key}>{s.label}</option>{/each}
						</select>
					</label>
				{:else if prov}
					<input type="hidden" name="source" value={source} />
				{/if}
				{#if source === 'PROMOTER' || source === 'AGENT'}
					<div class="field">
						<span>Who? <span class="text-dim/70">— optional. Link them only if it’s their night; a promoter sometimes passes on someone else’s.</span></span>
						<OrganiserPicker name="who" organisers={data.organisers} />
					</div>
				{/if}
			</section>
			{/if}
		</main>

		<aside class="space-y-4">
			<section class="panel">
				<h3 class="panel-title mb-3">What this will write</h3>
				<p class="mb-2 font-mono text-xs text-chill">{repeat ? preview.op : '—'}</p>
				{#if repeat}
					<dl class="space-y-1 font-mono text-[11px]">
						{#each preview.rows as [k, v, tone] (k)}
							<div class="flex justify-between gap-3"><dt class="text-dim">{k}</dt><dd class="truncate {tone ?? ''}">{v}</dd></div>
						{/each}
						{#if repeat !== 'cancelled'}
							<div class="flex justify-between gap-3 border-t border-line pt-1">
								<dt class="text-dim">+ Perk</dt>
								<dd class={offerCount ? 'text-chill' : 'text-dim'}>{offerCount} {offerCount === 1 ? 'row' : 'rows'}</dd>
							</div>
						{/if}
					</dl>
					<p class="mt-3 text-xs text-dim">
						{#if weekly}
							A rule, so it fills every {dayName === 'week' ? 'week' : dayName} from now on. No dated rows are written.
							{#if offerCount}Offers are saved as child rows on the night{updating ? ', added to the ones it already has' : ''}, and expire on their own dates.{/if}
						{:else if repeat === 'override'}
							Replaces the standing night for that date only.
						{:else if repeat === 'cancelled'}
							Takes the standing night out for that date only.
						{:else}
							One dated row. If one with the same name and date exists, it is updated instead.
							{#if offerCount}Offers are saved as child rows on it, added to any it already has.{/if}
						{/if}
					</p>
				{:else}
					<p class="text-xs text-dim">Answer question 3 to see the row.</p>
				{/if}
			</section>

			<section class="panel">
				<h3 class="panel-title mb-3">Then it lands on</h3>
				{#if landsOn}
					<div class="rounded-md border border-dashed border-line px-3 py-2">
						<p class="font-mono text-[10px] tracking-wider text-dim">{dayHeading(landsOn)}</p>
						<p class="text-sm">{eventName || replaces?.eventName || '…'} · {venue?.name ?? (newName || '…')}</p>
						<p class="font-mono text-[11px] {outcome.tone}">
							{[start, register.replace('_', '-'), outcome.text].filter(Boolean).join(' · ')}
						</p>
					</div>
					<p class="mt-2 text-xs text-dim">
						The week it belongs to, with this row highlighted — so if it still cannot publish, that is the first thing you
						see rather than a flat list.
					</p>
				{:else}
					<p class="text-xs text-dim">Pick the night or the date.</p>
				{/if}
			</section>

			<section class="panel">
				<h3 class="panel-title mb-2">Not offered here</h3>
				<p class="text-xs text-fg/80">
					<span class="text-vetted">VETTED</span> isn’t offered by any form. The claim follows the source: “I was there”
					records the attendance and that makes it VETTED; a billed act whose own record transfers makes it TRANSFERRED.
					Nobody picks either.
				</p>
			</section>
		</aside>
	</div>

	<footer class="fixed inset-x-0 bottom-0 border-t border-line bg-panel/95 px-4 py-3 backdrop-blur sm:px-6">
		{#if form?.error}<p class="mb-2 text-sm text-energy">{form.error}</p>{/if}
		<div class="flex flex-wrap items-center gap-3">
			<p class="text-sm text-dim">Saving as <strong class="text-fg">{summary}</strong></p>
			<a href="/build" class="btn ml-auto">Cancel</a>
			{#if ruleMissing}<span class="text-sm text-energy">Needs {ruleMissing}</span>{/if}
			<button class="btn-primary" disabled={saving || !!ruleMissing}>{saving ? 'Saving…' : 'Save and open the week'}</button>
		</div>
	</footer>
</form>
