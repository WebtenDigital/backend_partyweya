<script lang="ts">
	// Acts that take turns on a standing night: the order (add with the act
	// search, reorder, remove), and "On [one of its dates] it's [act]", which
	// fixes the order in time. Below, the next six dates and whose turn each is.
	// Posts rotation[] (in order), rotationOn and rotationAct; the server works
	// out the anchor (lib/build/actsOn.ts anchorFor) and checks it again.
	// Shared by the residency page and /add.
	import LineupInput, { type Suggestion } from './LineupInput.svelte';
	import { addDays, shortDate } from '#lib/build/week.js';
	import { DAYS, isoDay, nextOn } from '#lib/build/add.js';
	import { anchorFor, nextTurns, rotationError, runsOn, turnOn, type RuleActs } from '#lib/build/actsOn.js';

	let {
		rule,
		rotation = [],
		rotationAnchor = null,
		today,
		suggestions = [],
		clashes = [],
		onresolved = () => {}
	}: {
		rule: Omit<RuleActs, 'rotation' | 'rotationAnchor'>; // the night's dates: dayOfWeek, recurrence, anchorDate, monthlyOrdinal
		rotation?: string[];
		rotationAnchor?: string | null;
		today: string;
		suggestions?: Suggestion[];
		clashes?: { date: string; act: string; venueName: string }[]; // as saved: an act of this night also on elsewhere that date
		onresolved?: () => void;
	} = $props();

	// svelte-ignore state_referenced_locally — seeded once; the parent re-keys per record.
	let acts = $state<string[]>([...rotation]);
	let key = $state(0);
	let input = $state<LineupInput>();
	export const confirm = () => input?.confirm() ?? true;

	// The night's own dates around today: some back (the order may be known from a past week), more ahead.
	const dates = $derived.by(() => {
		if (typeof rule.dayOfWeek !== 'number') return [];
		const all: string[] = [];
		for (let d = nextOn(addDays(today, -7 * 26), rule.dayOfWeek); d <= addDays(today, 7 * 52); d = addDays(d, 7)) if (runsOn(rule, d)) all.push(d);
		const now = all.findIndex((d) => d >= today);
		const i = now < 0 ? all.length : now;
		return all.slice(Math.max(0, i - 4), i + 8);
	});

	// "On [date] it's [act]": seeded from the saved anchor — the next date and whose turn it is.
	// svelte-ignore state_referenced_locally
	const seeded = rotationAnchor && rotation.length >= 2 ? nextTurns({ ...rule, lineup: [], rotation, rotationAnchor }, today, 1)[0] : null;
	// svelte-ignore state_referenced_locally
	let on = $state(seeded?.date ?? '');
	// svelte-ignore state_referenced_locally
	let act = $state(seeded?.act ?? rotation[0] ?? '');
	$effect(() => {
		if (!on && dates.length) on = dates.find((d) => d >= today) ?? dates[0];
		if (acts.length && !acts.includes(act)) act = acts[0];
	});

	const full = $derived<RuleActs>({ ...rule, lineup: [], rotation: acts, rotationAnchor: acts.length >= 2 && on && act ? anchorFor({ ...rule, lineup: [], rotation: acts }, on, act) : null });
	const problem = $derived(acts.length ? rotationError(full) : null);
	const preview = $derived(problem || acts.length < 2 ? [] : nextTurns(full, today, 6));

	function move(i: number, by: number) {
		const j = i + by;
		if (j < 0 || j >= acts.length) return;
		const next = [...acts];
		[next[i], next[j]] = [next[j], next[i]];
		acts = next;
		key++;
	}
	function drop(i: number) {
		acts = acts.filter((_, j) => j !== i);
		key++;
	}
	const label = (d: string) => `${DAYS[isoDay(d)].slice(0, 3)} ${shortDate(d)}`;
</script>

<div class="space-y-2">
	<p class="text-xs text-dim">The acts in the order they play — add with the search, then put them in order.</p>
	{#key key}
		<LineupInput bind:this={input} name="rotation" value={acts} bind:names={acts} {suggestions} placeholder="Quintet Band, Vipi Band" {onresolved} />
	{/key}
	{#if acts.length}
		<ol class="space-y-1 text-sm">
			{#each acts as a, i (a)}
				<li class="flex items-center gap-2">
					<span class="w-5 font-mono text-[11px] text-dim">{i + 1}.</span>
					<span class="min-w-0 flex-1 truncate">{a}</span>
					<button type="button" class="h-9 w-9 rounded border border-line text-xs disabled:opacity-30" disabled={i === 0} onclick={() => move(i, -1)} aria-label="Earlier">↑</button>
					<button type="button" class="h-9 w-9 rounded border border-line text-xs disabled:opacity-30" disabled={i === acts.length - 1} onclick={() => move(i, 1)} aria-label="Later">↓</button>
					<button type="button" class="h-9 w-9 rounded border border-line text-xs" onclick={() => drop(i)} aria-label="Remove {a}">×</button>
				</li>
			{/each}
		</ol>
	{/if}
	<div class="flex flex-wrap items-center gap-2 text-sm">
		<span>On</span>
		<select name="rotationOn" class="input h-11" bind:value={on} aria-label="One of the night's dates">
			{#each dates as d (d)}<option value={d}>{label(d)}{d < today ? ' (past)' : ''}</option>{/each}
		</select>
		<span>it’s</span>
		<select name="rotationAct" class="input h-11" bind:value={act} aria-label="Whose turn that date is" disabled={acts.length < 2}>
			{#each acts as a (a)}<option value={a}>{a}</option>{/each}
		</select>
	</div>
	{#if acts.length === 1}<p class="text-xs text-energy">Name at least two — one act every week is the resident act.</p>
	{:else if problem}<p class="text-xs text-energy">{problem}</p>{/if}
	{#if preview.length}
		<ul class="space-y-0.5 font-mono text-xs">
			{#each preview as p (p.date)}
				{@const also = clashes.filter((c) => c.date === p.date && c.act === p.act)}
				<li><span class="text-dim">{label(p.date)}</span> · {p.act ?? '—'}{p.act && turnOn(full, p.date) === act && p.date === on ? ' ←' : ''}{#each also as c (c.venueName)}<span class="text-energy"> ⚠ also on at {c.venueName}</span>{/each}</li>
			{/each}
		</ul>
	{/if}
	<p class="text-xs text-dim">
		A cancelled week still uses its turn — venues keep the order. One week different? Swap that date from the call or the week review; the order stays.
	</p>
</div>
