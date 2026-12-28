<script lang="ts">
	import FlyerLayer from '#lib/components/FlyerLayer.svelte';
	import { FlyerUi, provideFlyer } from '#lib/inbox/flyer-ui.svelte.js';
	import MediaView from '#lib/components/MediaView.svelte';
	// One WhatsApp thread, in the messages' own time order. Ours (sent from the phone
	// app) on the right. An edit shows its new text, a delete says so; media is named,
	// not stored. Nothing here sends — or changes the register, but for the
	// explicit "save this number on the act / venue / organiser" buttons. Who we're
	// speaking to (the person on the number) is the inbox's own record.
	import { enhance } from '$app/forms';
	import { goto } from '$app/navigation';
	import HomeLogo from '#lib/components/HomeLogo.svelte';
	import GlobalSearch from '#lib/components/GlobalSearch.svelte';
	import WeekPanel from '#lib/components/WeekPanel.svelte';
	import { shortDate } from '#lib/build/week.js';
	import { roleWord, whoLabel } from '#lib/inbox/who.js';
	import { ROLES, ROLE_ONE } from '#lib/build/acts.js';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();

	// "Lead from this flyer": every MediaView on the page reads this.
	const flyer = new FlyerUi(() => data.flyer);
	provideFlyer(flyer);
	const time = (iso: string) => `${shortDate(iso.slice(0, 10))} ${new Date(iso).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', timeZone: 'Africa/Kampala' })}`;
	const m = $derived(data.match);
	const unknown = $derived(m.status === 'unknown' || m.status === 'ambiguous');
	// A matched number can still be the wrong one (a band's number printed as a venue's
	// booking line): "Not them? Change" opens the same box, and an attachment wins.
	let changing = $state(false);
	// Search as you type: each pause re-runs the page's search through the URL (?q=),
	// so results, refresh and the Search button (kept for no-JS) all agree.
	// The box keeps its own text, so a slower result arriving can't overwrite newer keystrokes.
	// svelte-ignore state_referenced_locally
	let query = $state(data.q ?? '');
	let typing: ReturnType<typeof setTimeout> | undefined;
	function typeahead(e: Event) {
		const q = (e.currentTarget as HTMLInputElement).value.trim();
		changing = true; // keep the box open while the query is short or cleared
		clearTimeout(typing);
		typing = setTimeout(() => {
			const url = new URL(location.href);
			if (q.length >= 2) url.searchParams.set('q', q);
			else url.searchParams.delete('q');
			// SvelteKit 3: `reset: false` keeps focus and scroll (keepFocus / noScroll are gone, and ignored if passed).
			goto(url, { reset: false, replace: true });
		}, 250);
	}
	// The person on the number: edited in place, and carried by every "This is them".
	// svelte-ignore state_referenced_locally
	let person = $state(data.person ?? '');
	// svelte-ignore state_referenced_locally
	let personRole = $state(data.personRole ?? '');
	let editingWho = $state(false);
	// "ACT · MOSES, MANAGER" — a booking line or an unknown number keeps its own label.
	const typeLabel = $derived(
		m.status === 'matched' && m.candidate.type !== 'booking' ? whoLabel(m.candidate.label, data.person, data.personRole) : m.status === 'matched' ? m.candidate.label : null
	);
	// "Add as new" when the search finds nothing: which kind is being added, and its one question.
	let adding = $state<'' | 'act' | 'venue' | 'organiser'>('');
	let newRole = $state('');
	let newLocation = $state('');
	// "Did you mean …?" comes back as a refusal: keep it on this page (and its ?q=) rather than following the action's address.
	const inPlace = () => async ({ result, update }: { result: { type: string }; update: (o?: { navigate?: boolean }) => Promise<void> }) => {
		await update(result.type === 'failure' ? { navigate: false } : undefined);
	};
	const pending = $derived(form && 'pending' in form ? (form.pending as { type: string; name: string; role: string; location: string }) : null);
	const close = $derived(form && 'close' in form ? (form.close as { type: string; id: string; name: string; via: string }[]) : null);
	const unreviewed = $derived(data.messages.filter((x) => x.row.direction === 'IN' && !x.row.reviewedAt).length);
	const MEDIA: Record<string, string> = { IMAGE: 'image', VIDEO: 'video', DOCUMENT: 'document', STICKER: 'sticker' };
</script>

<svelte:head><title>Inbox · {data.phone}</title></svelte:head>

<div class="min-h-screen bg-ink text-fg">
	<header class="flex flex-wrap items-end justify-between gap-4 border-b border-line px-4 py-6 sm:px-6">
		<div class="flex items-center gap-5">
			<HomeLogo week={data.currentWeek} />
			<div class="min-w-0">
				<a href="/inbox" class="font-mono text-[11px] tracking-[0.2em] text-chill uppercase">← Inbox</a>
				<h1 class="mt-1 text-2xl font-semibold tracking-tight">
					{#if m.status === 'matched'}{m.candidate.name}{:else if m.status === 'ambiguous'}Ambiguous{:else if m.status === 'collector'}{data.label ?? data.person ?? 'Collector'}{:else}{data.label ?? 'Unknown'}{/if}
				</h1>
				<p class="font-mono text-xs text-dim">
					{data.phone}
					{#if m.status === 'matched'}·
						<span class="text-[10px] tracking-wider {m.candidate.type === 'booking' ? '' : 'uppercase'}">{typeLabel}</span>
						{#if m.via === 'contact'}<span class="ml-1 rounded border border-line px-1 text-[10px]">attached by hand</span>{/if}
						· <button type="button" class="text-chill underline" onclick={() => (editingWho = !editingWho)}>edit who</button>
						· <a href={m.candidate.href} class="text-chill underline">open {m.candidate.type === 'booking' ? 'the venue' : m.candidate.label.toLowerCase()} →</a>{#if m.via !== 'contact' && !changing && !data.found} · <button type="button" class="text-chill underline" onclick={() => (changing = true)}>not them? change</button>{/if}{/if}
					{#if m.status === 'collector'}· <span class="rounded border border-chill/60 px-1 text-[10px] tracking-wider text-chill uppercase">collector</span>
						<span class="text-[10px]">gathers flyers for PartyWeya</span>{/if}
					{#if data.ignored}· <span class="text-social">ignored</span>{/if}
				</p>
			</div>
		</div>
		<nav class="ml-auto flex flex-wrap gap-2 text-sm"><GlobalSearch /></nav>
	</header>

	<main class="mx-auto max-w-3xl space-y-4 px-4 py-5">
		{#if form?.error && !pending}<p class="text-sm text-energy" role="alert">{form.error}</p>{/if}
		{#if form && 'added' in form && form.added}<p class="text-sm text-vetted" data-added>Added {form.added.name} as a new {form.added.type}, with this number attached.</p>{/if}

		{#if m.status === 'ambiguous'}
			<section class="panel space-y-1 text-sm">
				<p class="text-social">This number is on more than one record — none is picked for you:</p>
				<ul class="list-disc pl-5">
					{#each m.candidates as c (c.type + c.id)}<li><a href={c.href} class="underline">{c.name}</a> <span class="text-dim">· {c.label}</span></li>{/each}
				</ul>
			</section>
		{/if}

		{#snippet whoFields()}
			<!-- The person on this number — one record can have several numbers, each a different person. Blank role: not told. -->
			<div class="flex flex-wrap gap-2">
				<input bind:value={person} class="input h-11 flex-1" placeholder="Person — “Moses”" aria-label="Person" />
				<select bind:value={personRole} class="input h-11 w-44" aria-label="Their role">
					<option value="">role not told</option>
					{#each data.roles as r (r)}<option value={r}>{roleWord(r)}</option>{/each}
				</select>
			</div>
		{/snippet}

		{#if editingWho && m.status === 'matched'}
			<form method="POST" action="?/who" class="panel space-y-2" use:enhance={() => async ({ update }) => { await update({ reset: false }); editingWho = false; }}>
				<h2 class="panel-title">Who on this number</h2>
				{@render whoFields()}
				<input type="hidden" name="person" value={person} /><input type="hidden" name="personRole" value={personRole} />
				<button class="btn h-11 text-sm">Save who</button>
				<p class="text-xs text-dim">Kept on the inbox’s contact for {data.phone}, not on {m.candidate.name}’s record.</p>
			</form>
		{/if}

		{#if unknown || data.found || changing}
			<!-- Who is this? Attaching writes the inbox's own contact, never the record. -->
			<section class="panel space-y-2">
				<h2 class="panel-title">Who is this?</h2>
				<form method="GET" class="flex gap-2">
					<input name="q" bind:value={query} oninput={typeahead} autocomplete="off" class="input h-11 flex-1" placeholder="Search venues, acts, organisers" aria-label="Search the register" />
					<button class="btn h-11">Search</button>
				</form>
				{@render whoFields()}
				{#if data.found}
					{#each [{ type: 'venue', list: data.found.venues }, { type: 'act', list: data.found.acts }, { type: 'organiser', list: data.found.organisers }] as { type, list } (type)}
						{#each list as r (r.id)}
							<form method="POST" action="?/attach" use:enhance class="flex items-center justify-between gap-2 border-b border-line/50 py-1 text-sm">
								<input type="hidden" name="type" value={type} /><input type="hidden" name="id" value={r.id} />
								<input type="hidden" name="person" value={person} /><input type="hidden" name="personRole" value={personRole} />
								<span>{r.name} <span class="font-mono text-[10px] text-dim uppercase">{type}</span></span>
								<button class="btn h-9 text-xs">This is them</button>
							</form>
						{/each}
					{/each}
					{@const none = !data.found.venues.length && !data.found.acts.length && !data.found.organisers.length}
					<!-- The matches just listed: "None of these" means none of them comes back as "Did you mean …?". -->
					{@const shown = [...data.found.venues.map((r) => `venue:${r.id}`), ...data.found.acts.map((r) => `act:${r.id}`), ...data.found.organisers.map((r) => `organiser:${r.id}`)].join(',')}
					{#if none}<p class="text-xs text-dim">Nothing by that name.</p>{/if}
					<!-- Add it as new: the same record /add or the roster makes, then this number attached to it. No night, no zone. -->
					{#if close && pending && pending.name === data.q}
						<div class="space-y-1 rounded border border-line p-2" data-close>
							<p class="text-sm">Did you mean …?</p>
							{#each close as c (c.type + c.id)}
								<form method="POST" action="?/attach" use:enhance class="flex items-center justify-between gap-2 border-b border-line/50 py-1 text-sm">
									<input type="hidden" name="type" value={c.type} /><input type="hidden" name="id" value={c.id} />
									<input type="hidden" name="person" value={person} /><input type="hidden" name="personRole" value={personRole} />
									<span>{c.name}{#if c.via !== c.name} <span class="text-xs text-dim">(also “{c.via}”)</span>{/if} <span class="font-mono text-[10px] text-dim uppercase">{c.type}</span></span>
									<button class="btn h-9 text-xs" data-that-one={c.id}>That one</button>
								</form>
							{/each}
							<form method="POST" action="?/addNew" use:enhance={inPlace} class="pt-1">
								<input type="hidden" name="type" value={pending.type} /><input type="hidden" name="name" value={pending.name} />
								<input type="hidden" name="role" value={pending.role} /><input type="hidden" name="location" value={pending.location} />
								<input type="hidden" name="person" value={person} /><input type="hidden" name="personRole" value={personRole} />
								<input type="hidden" name="confirmNew" value="yes" /><input type="hidden" name="shown" value={shown} />
								<button class="btn h-9 text-xs" data-add-anyway>No, add new {pending.type}</button>
							</form>
						</div>
					{:else}
						<div class="space-y-2" data-add-new>
							<div class="flex flex-wrap items-center gap-2 text-sm">
								<span>{none ? `Add “${data.q}” as new:` : `None of these — add “${data.q}” as new:`}</span>
								{#each [['act', 'Act'], ['venue', 'Venue'], ['organiser', 'Organiser']] as [t, label] (t)}
									<button type="button" class="btn h-9 text-xs {adding === t ? 'border-chill' : ''}" onclick={() => (adding = adding === t ? '' : (t as typeof adding))} data-add-type={t}>{label}</button>
								{/each}
							</div>
							{#if adding}
								<form method="POST" action="?/addNew" use:enhance={inPlace} class="flex flex-wrap items-end gap-2">
									<input type="hidden" name="type" value={adding} /><input type="hidden" name="name" value={data.q} /><input type="hidden" name="shown" value={shown} />
									<input type="hidden" name="person" value={person} /><input type="hidden" name="personRole" value={personRole} />
									{#if adding === 'act'}
										<label class="field"><span>Act type</span>
											<select name="role" class="input h-10" required bind:value={newRole} data-new-role>
												<option value="" disabled>Pick one</option>
												{#each ROLES as r (r)}<option value={r}>{ROLE_ONE[r]}</option>{/each}
											</select>
										</label>
									{:else if adding === 'venue'}
										<label class="field"><span>Location (optional)</span>
											<input name="location" class="input h-10" placeholder="Kisementi, off Acacia Ave" bind:value={newLocation} data-new-location />
										</label>
									{/if}
									<button class="btn-primary h-10 text-sm" disabled={adding === 'act' && !newRole} data-create>Add {adding} and attach this number</button>
								</form>
								{#if adding === 'venue'}<p class="text-xs text-dim">No zone yet: it joins the venues’ “No pin” list, and its zone comes from a pin.</p>{/if}
							{/if}
						</div>
					{/if}
					{#if form?.error && pending}<p class="text-sm text-energy" role="alert">{form.error}</p>{/if}
				{/if}
				<div class="flex flex-wrap gap-2 pt-1">
					<form method="POST" action="?/collector" use:enhance>
						<input type="hidden" name="person" value={person} /><input type="hidden" name="personRole" value={personRole} />
						<button class="btn h-11 text-sm">Collector — gathers flyers for us</button>
					</form>
					<form method="POST" action="?/ignore" use:enhance><input type="hidden" name="ignored" value="true" /><button class="btn h-11 text-sm">Ignore — a personal number</button></form>
					<form method="POST" action="?/label" use:enhance class="flex gap-2">
						<input name="label" value={data.label ?? ''} class="input h-11" placeholder="A name for this number" aria-label="Label" />
						<button class="btn h-11 shrink-0 whitespace-nowrap text-sm">Save name</button>
					</form>
				</div>
			</section>
		{/if}

		<!-- The writes to the register here: explicit, and never over a filled field. The person
		     fills the record's contact name (and role, where it's one the record holds) only if empty. -->
		{#if data.saveOnAct}
			<form method="POST" action="?/saveOnAct" use:enhance class="panel flex flex-wrap items-center justify-between gap-2 text-sm">
				<input type="hidden" name="actId" value={data.saveOnAct.id} />
				<span>{data.saveOnAct.name} has no phone on file.</span>
				<button class="btn h-11">Also save this number on the act (WhatsApp)</button>
			</form>
		{/if}
		{#if data.saveOnVenue}
			<form method="POST" action="?/saveOnVenue" use:enhance class="panel flex flex-wrap items-center justify-between gap-2 text-sm">
				<input type="hidden" name="venueId" value={data.saveOnVenue.id} />
				<span>{data.saveOnVenue.name} doesn’t list this number.</span>
				<button class="btn h-11">Also save this number on the venue</button>
			</form>
		{/if}
		{#if data.saveOnOrganiser}
			<form method="POST" action="?/saveOnOrganiser" use:enhance class="panel flex flex-wrap items-center justify-between gap-2 text-sm">
				<input type="hidden" name="organiserId" value={data.saveOnOrganiser.id} />
				<span>{data.saveOnOrganiser.name} has no phone on file.</span>
				<button class="btn h-11">Also save this number on the organiser (WhatsApp)</button>
			</form>
		{/if}

		{#if data.weekBlocks.length}
			<!-- This sender's week, settled from the thread — the same panel as the week review. -->
			<section class="space-y-2">
				<p class="flex flex-wrap items-baseline justify-between gap-2 text-xs text-dim">
					<span>Week of {data.week} — settle it from here</span>
					<a href="/inbox/week?week={data.week}" class="text-chill underline">the whole week’s review →</a>
				</p>
				<WeekPanel blocks={data.weekBlocks} week={data.week} venues={data.venues} nights={data.nights} />
			</section>
		{/if}

		<div class="flex flex-wrap items-center justify-between gap-2">
			<p class="text-xs text-dim">{data.messages.length} message{data.messages.length === 1 ? '' : 's'} · {unreviewed} unreviewed</p>
			<div class="flex flex-wrap gap-2">
				{#if m.status === 'matched' && m.via === 'contact'}<form method="POST" action="?/detach" use:enhance><button class="btn h-11 text-sm">Not them</button></form>{/if}
				{#if m.status === 'collector'}<form method="POST" action="?/detach" use:enhance><button class="btn h-11 text-sm">Not a collector</button></form>{/if}
				{#if data.ignored}<form method="POST" action="?/ignore" use:enhance><input type="hidden" name="ignored" value="false" /><button class="btn h-11 text-sm">Stop ignoring</button></form>{/if}
				<form method="POST" action="?/reviewAll" use:enhance><button class="btn-primary h-11 text-sm" disabled={!unreviewed}>Mark all reviewed</button></form>
			</div>
		</div>

		<ol class="space-y-2">
			{#each data.messages as s (s.row.id)}
				{@const ours = s.row.direction === 'OUT_ECHO' || s.row.direction === 'OUT_SYSTEM'}
				<li class="flex {ours ? 'justify-end' : 'justify-start'}">
					<div class="max-w-[85%] space-y-1 rounded-md border px-3 py-2 text-sm {ours ? 'border-chill/40 bg-chill/10' : 'border-line bg-panel'} {s.row.direction === 'IN' && !s.row.reviewedAt ? 'border-l-4 border-l-social' : ''}">
						<p class="font-mono text-[10px] text-dim">{s.row.direction === 'OUT_ECHO' ? 'you, from phone · ' : s.row.direction === 'OUT_SYSTEM' ? 'PartyWeya (system) · ' : ''}{time(s.row.sentAt)}{s.edited ? ' · edited' : ''}</p>
						{#if s.deleted}
							<p class="text-dim italic">deleted by sender</p>
							{#if s.text}<details class="text-xs text-dim"><summary class="cursor-pointer">what it said</summary>{s.text}</details>{/if}
						{:else if s.orphan}
							<p class="text-dim italic">{s.row.kind === 'EDIT' ? `edited a message that never reached us: ${s.text ?? ''}` : 'deleted a message that never reached us'}</p>
						{:else if s.row.kind === 'TEXT'}
							<p class="whitespace-pre-wrap">{s.text}</p>
						{:else if s.row.kind === 'VOICE' || s.row.kind === 'AUDIO'}
							<p>🎙 voice note — listen on the phone</p>
						{:else if MEDIA[s.row.kind]}
							<MediaView messageId={s.row.id} kind={s.row.kind} caption={s.row.caption} media={s.row.media} phone={data.phone} />
						{:else if s.row.kind === 'LOCATION'}
							<p>📍 {s.text ?? 'a location'}</p>
						{:else if s.row.kind === 'CONTACT'}
							<p>a contact card <span class="text-dim">— open on the phone</span></p>
						{:else if s.row.kind === 'REACTION'}
							<p>reacted {s.text ?? ''}</p>
						{:else}
							<p class="text-social">Couldn’t read this message.</p>
						{/if}
						{#if s.edited && s.originalText}<details class="text-xs text-dim"><summary class="cursor-pointer">original</summary>{s.originalText}</details>{/if}
						{#if s.row.raw}<details class="text-xs"><summary class="cursor-pointer text-dim">raw JSON</summary><pre class="mt-1 max-h-64 overflow-auto font-mono text-[10px]">{s.row.raw}</pre></details>{/if}
						<form method="POST" action="?/note" use:enhance class="flex gap-1 pt-1">
							<input type="hidden" name="id" value={s.row.id} />
							<input name="note" value={s.row.reviewNote ?? ''} class="input h-9 flex-1 text-xs" placeholder="note" aria-label="Review note" />
							<button class="btn h-9 text-xs">Save</button>
						</form>
					</div>
				</li>
			{/each}
		</ol>
	</main>
</div>

<FlyerLayer ui={flyer} />
