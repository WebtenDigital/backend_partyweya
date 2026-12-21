<script lang="ts">
	import HomeLogo from '#lib/components/HomeLogo.svelte';
	import ThisWeek from '#lib/components/ThisWeek.svelte';
	import { enhance } from '$app/forms';
	import PerksEditor from '#lib/components/PerksEditor.svelte';
	import LineupInput from '#lib/components/LineupInput.svelte';
	import Reminders from '#lib/components/Reminders.svelte';
	import OrganiserPicker from '#lib/components/OrganiserPicker.svelte';
	import NotAsked from '#lib/components/NotAsked.svelte';
	import PricesEditor from '#lib/components/PricesEditor.svelte';
	import { notAsked, originLabel, registerOrigin } from '#lib/build/asked.js';
	import { UNKNOWN_LABEL, whoToCall } from '#lib/build/who.js';
	import { claimFor } from '#lib/provenance.js';
	import type { Source } from '#lib/server/prisma.js';
	import { Q6 } from '#lib/build/calls.js';
	import { addDays, dayHeading, shortDate } from '#lib/build/week.js';
	import { showPhones } from '#lib/phones.js';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();

	const DOW = ['', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
	const CATEGORIES = ['LIVE_BAND', 'DJ', 'KARAOKE', 'QUIZ', 'ACOUSTIC', 'POETRY', 'COMEDY', 'BRUNCH', 'PAGEANT', 'CONCERT', 'SPORTS_SCREENING', 'THEMED_NIGHT', 'MOVIE_NIGHT', 'OTHER'];
	const ROLES = ['OWNER', 'MANAGER', 'MARKETING', 'PROMOTER', 'HOST'];
	const SOURCES = [
		{ key: 'OWNER', label: 'the owner' },
		{ key: 'MANAGER', label: 'a manager' },
		{ key: 'PROMOTER', label: 'the promoter' },
		{ key: 'AGENT', label: 'an agent' }
	];
	const REGISTER_TONE: Record<string, string> = { CHILL: 'text-chill', SOCIAL: 'text-social', HIGH_ENERGY: 'text-energy' };
	const REGISTER_RING: Record<string, string> = { CHILL: 'border-chill', SOCIAL: 'border-social', HIGH_ENERGY: 'border-energy' };
	const label = (s: string) => s.replaceAll('_', '-');

	// svelte-ignore state_referenced_locally — these seed the form once; the page reloads per venue.
	let mode = $state(data.mode as 'none' | 'standing' | 'dated');
	// svelte-ignore state_referenced_locally
	let residencyId = $state(data.residencyId ?? '');
	// svelte-ignore state_referenced_locally
	let occurrenceId = $state(data.occurrenceId);
	// svelte-ignore state_referenced_locally
	let q6 = $state(data.venue.conversationTest ?? '');
	let outcome = $state('');
	let lineup = $state<string[]>([]);
	let lineupEl = $state<LineupInput>();
	// A rotating night: the recorded answer "a different act every week", and this week's guest.
	let rotating = $state(false);
	let guest = $state<string[]>([]);
	let guestEl = $state<LineupInput>();
	// Acts that take turns: whose turn the venue says it is this week, and — if not the order's — what that means.
	let turnPick = $state('');
	let turnMove = $state<'' | 'swap' | 'reanchor'>('');
	function pick(m: typeof mode) {
		mode = m;
	}
	let saving = $state(false);
	let formEl: HTMLFormElement;

	const residency = $derived(data.residencies.find((r) => r.id === residencyId));
	const occurrence = $derived(data.occurrences.find((o) => o.id === occurrenceId));
	// A dated night's prices: its own, else — an override — the standing night's it inherits.
	const datedPrices = $derived(
		occurrence?.prices.length ? occurrence.prices : (data.residencies.find((r) => r.id === occurrence?.residencyId)?.prices ?? [])
	);
	// Who the rule says owns the night being logged — the same rule as the panel and the queue.
	const who = $derived(
		mode === 'standing'
			? whoToCall(null, residency)
			: mode === 'dated' && occurrence
				? whoToCall(occurrence, data.residencies.find((r) => r.id === occurrence.residencyId))
				: ({ kind: 'VENUE' } as const)
	);
	const organiser = $derived(
		who.kind !== 'ORGANISER'
			? null
			: who.from === 'occurrence'
				? occurrence?.organiser
				: (residency ?? data.residencies.find((r) => r.id === occurrence?.residencyId))?.organiser
	);
	// svelte-ignore state_referenced_locally — fixed by the link that opened this call.
	const dial = data.dial;

	// Which of the venue's numbers this call is on: the answered one, else the first.
	// No answer? Another number is offered here, inside the same call — not a week later.
	// svelte-ignore state_referenced_locally
	let dialled = $state(data.venue.phone);
	let tried = $state<string[]>([]);
	const others = $derived(data.venue.phones.filter((p) => p !== dialled));
	const untried = $derived(others.find((p) => !tried.includes(p)) ?? null);
	function tryNumber(n: string) {
		if (dialled && !tried.includes(dialled)) tried = [...tried, dialled];
		dialled = n;
		outcome = '';
	}
	let ident = $state('');
	// Question 6 and the venue's cadence belong to whoever answers for the room.
	const venueOnLine = $derived(dial === 'venue' || (dial === 'booking' && ident === 'venue'));
	// Question 8's picker edits the level being logged: the rule, or this date.
	const ownOrganiser = $derived(mode === 'standing' ? (residency?.organiserId ?? null) : mode === 'dated' ? (occurrence?.organiserId ?? null) : null);
	// The claim isn't chosen: claimFor() derives it on save from the source and the lineup. Shown here
	// so it's no surprise. Every source this screen offers derives the same way, so the default stands in.
	const billsTransferring = $derived(
		mode !== 'none' && !(mode === 'standing' && rotating) && lineup.some((n) => data.suggestions.find((s) => s.name.toLowerCase() === n.toLowerCase())?.transfers === true)
	);
	$effect(() => {
		lineup = mode === 'standing' ? [...(residency?.lineup ?? [])] : [...(occurrence?.lineup ?? [])];
		rotating = residency?.rotatingAct ?? false;
		turnPick = residency?.turn ?? '';
		turnMove = '';
	});
	const takesTurns = $derived((residency?.rotation.length ?? 0) >= 2);
	const offTurn = $derived(takesTurns && !!residency?.turn && !!turnPick && turnPick !== residency.turn);
	// The build week's date of this standing night, and who is billed on it so far.
	const thisWeek = $derived(residency ? addDays(data.week, residency.dayOfWeek - 1) : null);
	const thisWeeksAct = $derived(data.occurrences.find((o) => o.residencyId === residency?.id && o.date === thisWeek)?.lineup ?? []);

	// A confirmed row that still can't publish: say exactly what's missing.
	const stillBlocked = $derived(
		mode === 'dated' && occurrence?.status === 'CONFIRMED'
			? [!occurrence.startTime && 'start time', !datedPrices.length && 'price', !occurrence.register && 'register'].filter(
					(x): x is string => !!x
				)
			: []
	);

	const sameRegister = $derived(
		data.residencies.length > 1 && new Set(data.residencies.map((r) => r.register)).size === 1
	);
	const defaultSource = $derived(
		dial === 'organiser' || ident === 'promoter' ? 'PROMOTER' : ({ OWNER: 'OWNER', PROMOTER: 'PROMOTER', MANAGER: 'MANAGER', MARKETING: 'MANAGER', HOST: 'MANAGER' } as Record<string, string>)[
			data.venue.contactRole ?? ''
		] ?? 'OWNER'
	);
	const derivedClaim = $derived(mode === 'none' ? null : claimFor(defaultSource as Source, billsTransferring));
	const registerFromQ6 = $derived(Q6.find((q) => q.test === q6)?.register ?? data.venue.provisionalRegister ?? '');

	// Every call-owned field the register has no answer for, on the night being logged and the venue.
	const gaps = $derived(
		notAsked(
			mode === 'standing' && residency
				? { kind: 'standing', ...residency }
				: mode === 'dated'
					? { kind: 'dated', startTime: null, endTime: null, perks: [], lineup: [], ...occurrence, prices: datedPrices }
					: null,
			data.venue
		)
	);
	// Who picks up, by name, for the opening's second beat — only when we have one.
	const contactName = $derived(dial === 'organiser' ? (organiser?.contactName ?? null) : dial === 'venue' ? data.venue.contactName : null);
	const REGISTER_LABEL: Record<string, string> = { CHILL: 'CHILL', SOCIAL: 'SOCIAL', HIGH_ENERGY: 'HIGH-ENERGY' };

	function onKey(e: KeyboardEvent) {
		if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
			e.preventDefault();
			formEl.requestSubmit();
		}
	}
</script>

<svelte:window onkeydown={onKey} />
<svelte:head>
	<title>Call · {data.venue.name}</title>
</svelte:head>

<form
	method="POST"
	action="?/save"
	bind:this={formEl}
	use:enhance={({ cancel }) => {
		if (!lineupEl?.confirm() || (guestEl && !guestEl.confirm())) return cancel();
		saving = true;
		return async ({ update }) => {
			await update({ reset: false });
			saving = false;
		};
	}}
	class="min-h-screen bg-ink pb-28 text-fg"
>
	<input type="hidden" name="week" value={data.week} />
	<input type="hidden" name="mode" value={mode} />
	<input type="hidden" name="dial" value={dial} />

	<header class="flex flex-wrap items-end justify-between gap-4 border-b border-line px-4 py-6 sm:px-6">
		<div class="flex items-center gap-5">
			<HomeLogo week={data.currentWeek} />
			<div>
				<a href="/calls?week={data.week}" class="font-mono text-[11px] tracking-[0.2em] text-chill uppercase">← This week</a>
				<h1 class="mt-1 text-2xl font-semibold tracking-tight">{data.venue.name}</h1>
				<p class="font-mono text-xs text-dim">
					{[data.venue.zone ?? 'NO ZONE', data.venue.division, data.venue.location].filter(Boolean).join(' · ')}
				</p>
			</div>
		</div>
		<div class="flex items-center gap-4">
			<a href="/add?venue={data.venue.id}" class="btn text-sm" title="Something that doesn’t fit this call">+ Add to the register</a>
			<span class="text-sm"><ThisWeek href="/calls?week={data.week}" /></span>
			<p class="text-right font-mono text-xs text-dim">logging as {data.caller}<br />⌘↵ to save</p>
		</div>
	</header>

	<div class="grid gap-6 px-4 py-5 sm:px-6 lg:grid-cols-[minmax(0,1fr)_300px]">
		<main class="min-w-0 space-y-4">
			{#if dial === 'organiser' && !organiser}
				<p class="rounded-md border border-energy/50 bg-energy/10 px-4 py-3 text-sm">
					This call was opened to dial an organiser, but the night selected has none. Pick their night, or go back and call the venue.
				</p>
			{:else if dial === 'organiser' && organiser}
				<p class="rounded-md border border-dated/50 bg-dated/10 px-4 py-3 text-sm">
					<span class="font-mono text-[10px] tracking-wider text-dated">ORGANISER’S NIGHT</span><br />
					Call <strong>{organiser.contactName ?? organiser.name}</strong>{organiser.contactName ? ` (${organiser.name})` : ''}
					{organiser.phone ? `on ${organiser.phone}` : '— no number on file yet'}, not {data.venue.name}. Asking the venue
					about a promoter’s night gets “I think so?”, which would be logged as confirmation.
				</p>
			{/if}
			{#if dial === 'booking'}
				<section class="panel space-y-3 border-social/50">
					<h2 class="font-semibold"><span class="mr-2 font-mono text-xs text-dim">0</span>Whose number is this?</h2>
					{#if who.kind === 'UNKNOWN'}
						<p class="font-mono text-sm">
							{who.phone}{who.note ? ` · ${who.note}` : ''}
							<span class="ml-1 text-xs text-social">{UNKNOWN_LABEL}</span>
						</p>
						<blockquote class="border-l-4 border-l-line pl-3">
							“Hi — I got this number off the flyer for {mode === 'standing' ? residency?.eventName : occurrence?.eventName} at
							{data.venue.name}. Am I through to the right person about it? Who am I speaking to?”
						</blockquote>
						<div class="grid gap-2 sm:grid-cols-3">
							{#each [['promoter', 'A promoter', 'Add them, link the night, and the number moves to them.'], ['venue', data.venue.name, 'It becomes the venue’s first number to try, unverified.'], ['neither', 'Neither', 'A ticket seller, a hostess line — the number stays on the night, and that’s fine.']] as [key, title, effect] (key)}
								<label class="cursor-pointer rounded-md border p-3 text-sm {ident === key ? 'border-social bg-ink' : 'border-line hover:border-dim'}">
									<input type="radio" name="ident" value={key} bind:group={ident} class="sr-only" />
									<span class="block font-semibold">{title}</span>
									<span class="text-xs text-dim">{effect}</span>
								</label>
							{/each}
						</div>
						{#if ident === 'promoter'}
							<OrganiserPicker name="ident" organisers={data.organisers} numberFrom={who.phone} placeholder="Who did you get? Search, or type their name" />
						{:else if ident === 'venue' && data.venue.phones.length && !data.venue.phones.includes(who.phone)}
							<p class="text-xs text-social">Goes ahead of {showPhones(data.venue.phones)} — {data.venue.name} keeps those too.</p>
						{/if}
						<p class="text-xs text-dim">Only recorded if you reach someone. Nothing is attributed unless you pick it.</p>
					{:else}
						<p class="text-sm text-energy">The night selected has no flyer number. Pick the night whose number you rang.</p>
					{/if}
				</section>
			{/if}
			{#if dial === 'venue'}
				<section class="panel space-y-2">
					<input type="hidden" name="dialled" value={dialled ?? ''} />
					<p class="font-mono text-[10px] tracking-wider text-dim">DIALLING</p>
					{#if dialled}
						<p class="font-mono text-lg">
							{dialled}
							{#if dialled === data.venue.verifiedPhone}<span class="ml-2 rounded border border-vetted/50 px-1 align-middle text-[10px] text-vetted">answered before</span>{/if}
							{#if data.venue.whatsapp && dialled === data.venue.phone}<span class="ml-1 rounded border border-vetted/50 px-1 align-middle text-[10px] text-vetted" title="The WhatsApp flag is about this number">wa</span>{/if}
						</p>
					{:else}
						<p class="font-mono text-sm text-social">no number on file — add one below</p>
					{/if}
					{#if outcome === 'no-answer' && dialled && untried}
						<p class="flex flex-wrap items-center gap-2 rounded-md border border-social/60 bg-social/5 px-3 py-2 text-sm">
							No answer on <span class="font-mono">{dialled}</span> — try <span class="font-mono">{untried}</span>?
							<button type="button" class="btn h-9" onclick={() => tryNumber(untried!)}>Try {untried}</button>
						</p>
					{/if}
					{#each others as n (n)}
						<p class="flex items-center gap-3 font-mono text-sm text-dim">
							{n}{#if tried.includes(n)}<span class="text-[10px]">no answer</span>{/if}
							<button type="button" class="text-xs text-chill underline" onclick={() => tryNumber(n)}>try this one</button>
						</p>
					{/each}
				</section>
			{/if}
			<!-- A teleprompter: each line is a breath, each gap a pause. -->
			<blockquote class="panel space-y-3 border-l-4 border-l-line">
				<p>
					“Hello. My name is {data.caller} — I am calling from PartyWeya.<br />
					Is this {dial === 'organiser' ? (organiser?.name ?? '[name]') : data.venue.name}?”
				</p>
				<p class="font-mono text-[10px] tracking-wider text-dim">— wait for the yes —</p>
				{#if contactName}<p>“Could I speak to {contactName}?”</p>{/if}
				<p>
					“Great. So at PartyWeya, we post about events and nights happening around Kampala, <strong>free of charge</strong>.<br />
					And I am calling because — I am putting together what’s happening this week, and I want to get your details right.<br />
					You have 2 minutes?”
				</p>
			</blockquote>

			<section class="panel space-y-4">
				<h2 class="font-semibold"><span class="mr-2 font-mono text-xs text-dim">1–5</span>What’s on, when, the price and what comes with it, how long it’s run, what kind of night, who’s playing</h2>
				<div class="flex flex-wrap gap-2 text-sm">
					{#each [['none', 'Nothing to log'], ['standing', 'Fix a standing night'], ['dated', 'Log a dated night']] as [key, text] (key)}
						<button
							type="button"
							class="rounded-md border px-3 py-2 {mode === key ? 'border-chill bg-chill/10' : 'border-line hover:border-dim'}"
							onclick={() => pick(key as typeof mode)}
						>
							{text}
						</button>
					{/each}
				</div>

				{#if mode === 'standing'}
					<p class="text-xs text-dim">Fixes the standing night, so the gap closes every week rather than once.</p>
					{#if data.residencies.length === 0}
						<p class="text-sm text-social">No standing nights here. Log a dated night instead.</p>
					{:else}
						<label class="field">
							<span>Which standing night?</span>
							<select name="residencyId" bind:value={residencyId} class="input">
								{#each data.residencies as r (r.id)}
									<option value={r.id}>{DOW[r.dayOfWeek]} · {r.eventName} · {r.startTime ?? 'no time yet'}</option>
								{/each}
							</select>
						</label>
						{#key residencyId}
							<!-- Nothing here is required; anything the register lacks says so (NOT ASKED YET). -->
							<div class="grid grid-cols-2 gap-3">
								<label class="field"><span>Starts<NotAsked when={gaps.has('startTime')} /></span><input name="s_start" class="input" placeholder="21:00" value={residency?.startTime ?? ''} /></label>
								<label class="field"><span>Wraps<NotAsked when={gaps.has('endTime')} /></span><input name="s_end" class="input" placeholder="02:00" value={residency?.endTime ?? ''} /></label>
							</div>
							<!-- Question 3 stays open — "What's entry?" One number is one row; "20 ordinary, 50 VIP" is two. -->
							<div class="space-y-2">
								<p class="text-sm"><span class="mr-1 font-mono text-xs text-dim">3</span>“What’s entry?”<NotAsked when={gaps.has('prices')} /></p>
								<PricesEditor prices={residency?.prices ?? []} today={data.today} />
							</div>
							<div class="space-y-2">
								<p class="text-sm">
									<span class="mr-1 font-mono text-xs text-dim">3</span>“And is there anything that comes with it — drinks deals, food, free entry before a certain time?”
									<NotAsked when={gaps.has('perks')} />
								</p>
								<p class="text-xs text-dim">Then: “Is that every week, or just this one?”</p>
								<PerksEditor perks={residency?.perks ?? []} today={data.today} scope={{ start: 'weekly', once: 'just this week' }} confirm />
							</div>
							<!-- Question 4. Skippable — but an unanswered one stays visible, so the gap does too. -->
							<label class="field">
								<span><span class="mr-1 font-mono text-xs text-dim">4</span>“How long has it been running?”<NotAsked when={gaps.has('runningSince')} /></span>
								<input name="s_since" type="month" class="input w-48" max={data.today.slice(0, 7)} value={residency?.runningSince?.slice(0, 7) ?? ''} />
							</label>
							<!-- Question 5 — only while the category is an inference; once said, it's a standing fact. -->
							{#if gaps.has('category')}
								<label class="field">
									<span><span class="mr-1 font-mono text-xs text-dim">5</span>“What kind of night is it — live band, DJ, karaoke, quiz, something else?”<NotAsked when /></span>
									<select name="s_category" class="input w-60" value="">
										<option value="">not asked — guessed {label(residency?.category ?? '').toLowerCase()}</option>
										{#each CATEGORIES as c (c)}<option value={c}>{label(c)}</option>{/each}
									</select>
								</label>
							{/if}
							<!-- The act. Three shapes: a resident, a different act every week, or both — a house band plus a guest. -->
							<div class="space-y-2">
								<p class="text-sm">
									{#if takesTurns && thisWeek}
										“Is it {residency?.turn} this {dayHeading(thisWeek).split(' ')[0]}?”
									{:else if rotating && residency?.lineup.length}
										“Still {residency.lineup.join(', ')}? And who’s the guest this week?”
									{:else if rotating}
										“Who’s on this week?”
									{:else if residency?.lineup.length}
										“Still {residency.lineup.join(', ')}? Anyone joining them this week?”
									{:else}
										“Who plays — is there a resident act, or is it different every week?”
									{/if}
									<NotAsked when={gaps.has('lineup')} />
								</p>
								<input type="hidden" name="s_rotating" value={rotating ? '1' : ''} />
								{#if takesTurns && thisWeek}
									<!-- Acts take turns: this week's is the order's unless the venue says otherwise. -->
									<div class="space-y-2 rounded-md border border-line p-3">
										<label class="field">
											<span>This week’s act — {dayHeading(thisWeek)} · {residency?.rotation.join(' / ')} take turns</span>
											<select name="s_turn" bind:value={turnPick} class="input">
												{#each residency?.rotation ?? [] as a (a)}<option value={a}>{a}{a === residency?.turn ? ' — their turn by the order' : ''}</option>{/each}
											</select>
										</label>
										{#if offTurn}
											<input type="hidden" name="s_turnMove" value={turnMove} />
											<p class="text-xs text-social">By the order it’s {residency?.turn}’s turn. Which is it?</p>
											<div class="flex flex-wrap gap-2">
												<button type="button" class="h-11 rounded-md border px-3 text-sm {turnMove === 'swap' ? 'border-chill bg-chill/10' : 'border-line text-dim hover:text-fg'}" onclick={() => (turnMove = 'swap')}>Swap this week only</button>
												<button type="button" class="h-11 rounded-md border px-3 text-sm {turnMove === 'reanchor' ? 'border-chill bg-chill/10' : 'border-line text-dim hover:text-fg'}" onclick={() => (turnMove = 'reanchor')}>The order has moved</button>
											</div>
											<p class="text-xs text-dim">{turnMove === 'swap' ? `${turnPick} this week; the order carries on as before.` : turnMove === 'reanchor' ? `From this week the order follows ${turnPick}; dates already confirmed keep their act.` : ''}</p>
										{/if}
									</div>
								{/if}
								<div class="field"><span>{takesTurns ? 'Also billed every week — a resident DJ or host, beside whoever’s turn it is' : `The resident act — leave it as it is if it hasn’t changed${rotating ? '; empty if there’s no house act' : ''}`}</span>
									<LineupInput bind:this={lineupEl} name="s_lineup" value={residency?.lineup ?? []} bind:names={lineup} suggestions={data.suggestions} placeholder="The Clan Band" onresolved={() => formEl.requestSubmit()} />
								</div>
								{#if !takesTurns}
									<button
										type="button"
										class="h-11 rounded-md border px-3 text-sm {rotating ? 'border-chill bg-chill/10 text-fg' : 'border-line text-dim hover:border-dim hover:text-fg'}"
										aria-pressed={rotating}
										onclick={() => (rotating = !rotating)}>{rotating ? '✓ ' : ''}Different act every week</button
									>
								{/if}
								{#if !takesTurns && thisWeek}
									<!-- This week's act, or a guest beside the resident: on that date only, never the standing night — the rule must not collect names. -->
									<div class="field">
										<span>{rotating ? 'This week’s act' : 'A guest this week — on this date’s lineup only'} — {dayHeading(thisWeek)}{#if rotating}<NotAsked when={!thisWeeksAct.length} />{/if}</span>
										<LineupInput bind:this={guestEl} name="s_guest" value={[]} bind:names={guest} suggestions={data.suggestions} placeholder={thisWeeksAct.length ? `on file: ${thisWeeksAct.join(', ')}` : rotating ? 'Named — or it transfers nothing' : 'Nobody extra — leave it blank'} onresolved={() => formEl.requestSubmit()} />
									</div>
								{/if}
							</div>
						{/key}
					{/if}
				{:else if mode === 'dated'}
					<p class="text-xs text-dim">One night only, or this week different from the standing rule.</p>
					<label class="field">
						<span>Which night?</span>
						<select name="occurrenceId" bind:value={occurrenceId} class="input">
							<option value="new">A new dated night</option>
							{#each data.occurrences as o (o.id)}
								<option value={o.id}>{shortDate(o.date)} · {o.eventName} · {o.status.toLowerCase()}</option>
							{/each}
						</select>
					</label>
					{#if stillBlocked.length}
						<p class="rounded-md border border-social/50 bg-social/10 px-3 py-2 text-sm">
							<span class="mr-1 text-social">!</span>
							{#if stillBlocked.length === 1 && stillBlocked[0] === 'start time'}
								Already confirmed. <strong>The start time is the single field stopping it publishing</strong> — ask “what time does it start?”
							{:else}
								Already confirmed, but it can’t publish without: <strong>{stillBlocked.join(', ')}</strong>.
							{/if}
						</p>
					{/if}
					{#if occurrence?.callNote}
						<!-- Why this night is on the list: the sweep's own words. Cleared when this call confirms it. -->
						<p class="rounded-md border border-l-4 border-social/60 border-l-social bg-social/5 px-3 py-2 text-sm">
							<span class="font-mono text-[10px] tracking-wider text-social">NEEDS A CALL</span><br />{occurrence.callNote}
						</p>
					{/if}
					{#if occurrence?.priceNote && !occurrence.prices.length}
						<p class="text-xs text-dim">Price as advertised: <span class="font-mono text-fg">{occurrence.priceNote}</span> — ask, and enter it below.</p>
					{/if}
					{#key occurrenceId}
						<div class="grid grid-cols-2 gap-3 sm:grid-cols-4">
							<label class="field"><span>Date</span><input name="d_date" type="date" class="input" value={occurrence?.date ?? ''} min={data.today} /></label>
							<label class="field col-span-2 sm:col-span-3"><span>Name</span><input name="d_name" class="input" value={occurrence?.eventName ?? ''} /></label>
							<label class="field"><span>Starts<NotAsked when={gaps.has('startTime')} /></span><input name="d_start" class="input" placeholder="21:00" value={occurrence?.startTime ?? ''} /></label>
							<label class="field"><span>Wraps<NotAsked when={gaps.has('endTime')} /></span><input name="d_end" class="input" placeholder="02:00" value={occurrence?.endTime ?? ''} /></label>
							<div class="col-span-2 space-y-2 sm:col-span-4">
								<p class="text-sm">
									<span class="mr-1 font-mono text-xs text-dim">3</span>“What’s entry?” — then, a ticketed night: “Is it different in advance?”<NotAsked when={gaps.has('prices')} />
								</p>
								{#if occurrence?.residencyId && !occurrence.prices.length}
									<p class="text-xs text-dim">Blank keeps the standing night’s price for this date.</p>
								{/if}
								<PricesEditor prices={occurrence?.prices ?? []} today={data.today} timing />
							</div>
							<label class="field"><span><span class="mr-1 font-mono text-xs text-dim">5</span>Category</span>
								<select name="d_category" class="input" value={occurrence?.category ?? 'OTHER'}>
									{#each CATEGORIES as c (c)}<option value={c}>{label(c)}</option>{/each}
								</select>
							</label>
							<label class="field"><span>Register</span>
								<select name="d_register" class="input" value={occurrence?.register ?? registerFromQ6}>
									<option value="">not known</option>
									<option value="CHILL">Chill</option>
									<option value="SOCIAL">Social</option>
									<option value="HIGH_ENERGY">High-Energy</option>
								</select>
							</label>
							<div class="field col-span-2 sm:col-span-4"><span>Who’s playing — headliner first<NotAsked when={gaps.has('lineup')} /></span>
								<LineupInput bind:this={lineupEl} name="d_lineup" value={occurrence?.lineup ?? []} bind:names={lineup} suggestions={data.suggestions} placeholder="Named acts — the basis of a TRANSFERRED claim" onresolved={() => formEl.requestSubmit()} />
							</div>
						</div>
						<div class="space-y-2 border-t border-line pt-3">
							<p class="text-sm">
								<span class="mr-1 font-mono text-xs text-dim">3</span>“And is there anything that comes with it — drinks deals, food, free entry before a certain time?”
								<NotAsked when={gaps.has('perks')} />
							</p>
							<!-- Only a standing night's date can have an every-week offer; a one-off's are its own. -->
							{#if occurrence?.residencyId}<p class="text-xs text-dim">Then: “Is that every week, or just this one?”</p>{/if}
							<PerksEditor
								perks={occurrence?.perks ?? []}
								today={data.today}
								scope={occurrence?.residencyId ? { start: 'once', once: `just ${shortDate(occurrence.date)}` } : null}
								confirm
							/>
						</div>
					{/key}
				{/if}
			</section>

			{#if !venueOnLine}
				<p class="panel text-xs text-dim">
					<span class="mr-2 font-mono text-dim">6</span>Question 6 is about the room, so it’s asked of {data.venue.name}, not
					{dial === 'organiser' ? 'the organiser' : 'whoever this number turns out to be'}. This call won’t record an answer to it — or move
					{data.venue.name}’s next-call date.
				</p>
			{:else}
			<section class="panel space-y-3 border-chill/40 bg-chill/5">
				<h2 class="font-semibold"><span class="mr-2 font-mono text-xs text-dim">6</span>The one that earns its place<NotAsked when={gaps.has('conversationTest')} /></h2>
				<p>“If I came through with friends and we wanted to actually talk — could we? Or is it full-volume?”</p>
				<div class="grid gap-2 sm:grid-cols-3">
					{#each Q6 as q (q.test)}
						<label
							class="cursor-pointer rounded-md border p-4 text-sm {q6 === q.test ? `${REGISTER_RING[q.register]} bg-ink` : 'border-line hover:border-dim'}"
						>
							<input type="radio" name="q6" value={q.test} bind:group={q6} class="sr-only" />
							<span class="block">{q.answer}</span>
							<span class="mt-1 block font-mono text-[11px] {REGISTER_TONE[q.register]}">→ {label(q.register)}</span>
						</label>
					{/each}
				</div>
				{#if q6}
					<button type="button" class="text-xs text-dim underline" onclick={() => (q6 = '')}>Not asked on this call</button>
				{/if}
				{#if !data.venue.conversationTest}
					<p class="text-xs text-chill">
						Never asked at this venue. Its nights’ registers are guessed from the category — which is how the book drifted
						toward High-Energy.
					</p>
				{/if}
				{#if q6 && data.residencies.length}
					<p class="text-xs text-dim">
						Saving reclasses {data.residencies.length === 1 ? 'its standing night' : `all ${data.residencies.length} standing nights here`}
						as {label(Q6.find((q) => q.test === q6)!.register)}{#if data.residencies.some((r) => r.attendedAt)} — except any judged in the room, which keep the room’s{/if}.
					</p>
				{/if}
			</section>
			{/if}

			<section class="panel space-y-4">
				<h2 class="font-semibold"><span class="mr-2 font-mono text-xs text-dim">7–8</span>What’s coming, and who to ask next time</h2>
				<label class="field">
					<span>“Anything coming up in the next few weeks I should know about?”</span>
					<textarea name="comingUp" rows="3" class="input" placeholder="Goes into the venue’s notes, dated. Log a dated night for anything firm."></textarea>
				</label>
				{#if mode !== 'none' && ident !== 'promoter'}
					<div class="field">
						<span>“Who’s the best person to call about this each time — you, or someone else?” Recording a promoter reroutes every future call about {mode === 'standing' ? 'this standing night' : 'this date'}.</span>
						{#key `${mode}-${residencyId}-${occurrenceId}`}
							<OrganiserPicker name="q8" organisers={data.organisers} value={ownOrganiser} placeholder="Someone else? Search organisers, or type a new name" />
						{/key}
					</div>
				{/if}
				{#if dial === 'venue'}
				<div class="grid gap-3 sm:grid-cols-[minmax(0,1fr)_160px_180px]">
					<label class="field"><span>Best person to call<NotAsked when={gaps.has('contactName')} /></span><input name="contactName" class="input" value={data.venue.contactName ?? ''} placeholder="—" /></label>
					<label class="field"><span>Their role<NotAsked when={gaps.has('contactRole')} /></span>
						<select name="contactRole" class="input" value={data.venue.contactRole ?? ''}>
							<option value="">—</option>
							{#each ROLES as r (r)}<option value={r}>{r}</option>{/each}
						</select>
					</label>
					<label class="field"><span>Numbers</span><input name="phone" type="tel" class="input" value={showPhones(data.venue.phones)} placeholder="none on file" title="In the order to try them, “ / ”-separated" /></label>
				</div>
				<div class="grid gap-3 sm:grid-cols-2 sm:items-center">
					<label class="flex items-center gap-2 text-sm">
						<input type="checkbox" name="whatsapp" checked={data.venue.whatsapp} /> {dialled ?? 'Their number'} is on WhatsApp — the reverse-flow channel
					</label>
					<input name="bestTime" class="input" value={data.venue.bestTimeToReach ?? ''} placeholder="Best time to reach them" />
				</div>
				{/if}
			</section>

			<blockquote class="panel border-l-4 border-l-line">
				“Great, I’ve got it. If anything changes — time, cover, cancellation — this number’s on WhatsApp, just send it
				through.”
			</blockquote>
		</main>

		<aside class="space-y-4">
			<section class="panel {data.reminders.some((r) => r.due && r.due < data.today) ? 'border-energy/50' : ''}">
				<div class="mb-2 flex items-center justify-between">
					<h3 class="panel-title">You asked yourself to</h3>
					<span class="font-mono text-xs text-dim">{data.reminders.length || ''}</span>
				</div>
				<Reminders
					items={data.reminders}
					today={data.today}
					subject={{ kind: 'venue', id: data.venue.id, label: data.venue.name }}
					showSubject={data.reminders.some((r) => r.subject.kind !== 'venue')}
				/>
			</section>
			<section class="panel">
				<h3 class="panel-title mb-3">On file</h3>
				<dl class="space-y-1.5 font-mono text-xs">
					<div class="flex justify-between"><dt>Last called</dt><dd class={data.venue.lastContacted ? '' : 'text-social'}>{data.venue.lastContacted ? shortDate(data.venue.lastContacted) : 'never'}</dd></div>
					<div class="flex justify-between"><dt>Last attended</dt><dd class={data.venue.lastAttended ? '' : 'text-social'}>{data.venue.lastAttended ? shortDate(data.venue.lastAttended) : 'never'}</dd></div>
					<div class="flex justify-between"><dt>A night that clears F2</dt><dd class="text-dim">{data.venue.clearsF2 == null ? 'not judged' : data.venue.clearsF2 ? 'yes' : 'none'}</dd></div>
					<!-- The judged register, else question 6's guess, else nothing — never a category's. -->
					<div class="flex justify-between gap-2"><dt>Register</dt>
						{#if data.venue.register}
							<dd class="text-right {REGISTER_TONE[data.venue.register]}">{REGISTER_LABEL[data.venue.register]} <span class="text-dim">(judged in the room{data.venue.registerJudgedAt ? `, ${shortDate(data.venue.registerJudgedAt)}` : ''})</span></dd>
						{:else if data.venue.conversationTest}
							<dd class="text-right {REGISTER_TONE[data.venue.provisionalRegister ?? '']}">{REGISTER_LABEL[data.venue.provisionalRegister ?? '']} <span class="text-dim">(from question 6)</span></dd>
						{:else}
							<dd class="text-social">NOT ASKED YET</dd>
						{/if}
					</div>
					<div class="flex justify-between gap-2"><dt>Paid client</dt><dd class="text-right">{data.venue.paidNow.length ? data.venue.paidNow.map((p) => `${p.product}, to ${shortDate(p.endDate)}`).join('; ') : 'no'} <a href="/venues/{data.venue.id}" class="text-chill underline">edit</a></dd></div>
				</dl>
			</section>

			{#if data.residencies.length}
				<section class="panel">
					<h3 class="panel-title mb-3">Standing nights</h3>
					<ul class="space-y-2">
						{#each data.residencies as r (r.id)}
							{@const origin = registerOrigin(r, data.venue)}
							<li class="border-b border-line pb-2 last:border-0">
								<p class="text-sm">{r.eventName}</p>
								<p class="font-mono text-[11px] {r.startTime ? 'text-dim' : 'text-social'}">
									{DOW[r.dayOfWeek]} · {r.startTime ?? 'no time'}
								</p>
								<!-- Three provenances, three looks: a guess must not wear a judgement's typeface. -->
								<p class="font-mono text-[11px]">
									{#if origin.kind === 'room'}
										<span class="font-semibold {REGISTER_TONE[r.register]}">{REGISTER_LABEL[r.register]}</span> <span class="text-vetted">({originLabel(origin)})</span>
									{:else if origin.kind === 'q6'}
										<span class={REGISTER_TONE[r.register]}>{REGISTER_LABEL[r.register]}</span> <span class="text-dim">({originLabel(origin)})</span>
									{:else}
										<span class="text-dim italic">{REGISTER_LABEL[r.register]}?</span> <span class="text-dim italic">({originLabel(origin)})</span>
									{/if}
								</p>
							</li>
						{/each}
					</ul>
					{#if sameRegister}
						<p class="mt-2 text-xs text-dim">
							{data.residencies.length} nights, one register between them. Question 6 reclasses all {data.residencies.length} at once.
						</p>
					{/if}
				</section>
			{/if}

			{#if data.occurrences.length}
				<section class="panel">
					<h3 class="panel-title mb-3">Coming up</h3>
					<ul class="space-y-1 font-mono text-[11px]">
						{#each data.occurrences as o (o.id)}
							<li class={o.status === 'CONFIRMED' ? '' : 'text-dim'}>
								{shortDate(o.date)} · {o.eventName} · {o.status.toLowerCase()}{#if o.callNote}<span class="block text-social">needs a call: {o.callNote}</span>{/if}
							</li>
						{/each}
					</ul>
				</section>
			{/if}

			<section class="panel">
				<h3 class="panel-title mb-2">Never say</h3>
				<ul class="list-disc space-y-1 pl-4 text-xs text-fg/80">
					<li>“We’ll feature you” — that’s a Rule F2 judgement, not a call.</li>
					<li>“Is it good?” — the answer is worthless and invites pressure.</li>
					<li>Any promise of coverage. The register records, it doesn’t queue.</li>
				</ul>
				<p class="mt-3 text-xs text-fg/80 italic">
					If they ask to be featured: “Listings are free — if the details check out, you’re in. The picks come from us
					actually turning up, and nobody can buy one.”
				</p>
			</section>
		</aside>
	</div>

	<footer class="fixed inset-x-0 bottom-0 border-t border-line bg-panel/95 px-4 py-3 backdrop-blur sm:px-6">
		{#if form?.error}
			<p class="mb-2 text-sm text-energy">{form.error}</p>
		{/if}
		<div class="flex flex-wrap items-center gap-2 text-sm">
			{#each [['reached', 'Reached them', 'border-vetted text-vetted'], ['no-answer', 'No answer', 'border-fg'], ['call-back', 'Call back', 'border-fg']] as [key, text, on] (key)}
				<label class="cursor-pointer rounded-md border px-3 py-2 {outcome === key ? on : 'border-line hover:border-dim'}">
					<input type="radio" name="outcome" value={key} bind:group={outcome} class="sr-only" required />{text}
				</label>
			{/each}
			<!-- Read-only: the tier is worked out from the nights (tier.ts). Nothing on this screen sets one. -->
			<p class="max-w-72 font-mono text-[11px] leading-tight {data.tier.tier === 'C' ? 'text-energy' : 'text-dim'}" title="Derived from this venue’s nights — not something to set">
				{data.tier.text}
			</p>
			<span class="text-dim">Spoke to</span>
			<select name="source" class="input w-auto" value={defaultSource}>
				{#each SOURCES as s (s.key)}<option value={s.key}>{s.label}</option>{/each}
			</select>
			{#if derivedClaim}
				<span class="font-mono text-xs text-dim" title="Derived from the source and the lineup — not chosen">
					→ <span class={derivedClaim === 'TRANSFERRED' ? 'text-vetted' : 'text-fg'}>{derivedClaim}</span>
				</span>
			{/if}
			<p class="hidden max-w-56 text-xs text-dim 2xl:block">
				{outcome && outcome !== 'reached'
					? 'Only contact details and the next-call date save without reaching them.'
					: 'The claim follows the lineup. Doubt an act? Leave them off it.'}
			</p>
			<button class="btn-primary ml-auto" disabled={saving}>{saving ? 'Saving…' : 'Save call'}</button>
		</div>
	</footer>
</form>
