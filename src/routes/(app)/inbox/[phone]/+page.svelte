<script lang="ts">
	// One WhatsApp thread, in the messages' own time order. Ours (sent from the phone
	// app) on the right. An edit shows its new text, a delete says so; media is named,
	// not stored. Nothing here sends — or changes the register, but for the one
	// explicit "save this number on the act".
	import { enhance } from '$app/forms';
	import { goto } from '$app/navigation';
	import HomeLogo from '#lib/components/HomeLogo.svelte';
	import { shortDate } from '#lib/build/week.js';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();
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
			goto(url, { keepFocus: true, noScroll: true, replaceState: true });
		}, 250);
	}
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
					{#if m.status === 'matched'}{m.candidate.name}{:else if m.status === 'ambiguous'}Ambiguous{:else}{data.label ?? 'Unknown'}{/if}
				</h1>
				<p class="font-mono text-xs text-dim">
					{data.phone}
					{#if m.status === 'matched'}· {m.candidate.label}{m.via === 'contact' ? ' (attached by hand)' : ''} · <a href={m.candidate.href} class="text-chill underline">open {m.candidate.type === 'booking' ? 'the venue' : m.candidate.label.toLowerCase()} →</a>{#if m.via !== 'contact' && !changing && !data.found} · <button type="button" class="text-chill underline" onclick={() => (changing = true)}>not them? change</button>{/if}{/if}
					{#if data.ignored}· <span class="text-social">ignored</span>{/if}
				</p>
			</div>
		</div>
	</header>

	<main class="mx-auto max-w-3xl space-y-4 px-4 py-5">
		{#if form?.error}<p class="text-sm text-energy" role="alert">{form.error}</p>{/if}

		{#if m.status === 'ambiguous'}
			<section class="panel space-y-1 text-sm">
				<p class="text-social">This number is on more than one record — none is picked for you:</p>
				<ul class="list-disc pl-5">
					{#each m.candidates as c (c.type + c.id)}<li><a href={c.href} class="underline">{c.name}</a> <span class="text-dim">· {c.label}</span></li>{/each}
				</ul>
			</section>
		{/if}

		{#if unknown || data.found || changing}
			<!-- Who is this? Attaching writes the inbox's own contact, never the record. -->
			<section class="panel space-y-2">
				<h2 class="panel-title">Who is this?</h2>
				<form method="GET" class="flex gap-2">
					<input name="q" bind:value={query} oninput={typeahead} autocomplete="off" class="input h-11 flex-1" placeholder="Search venues, acts, organisers" aria-label="Search the register" />
					<button class="btn h-11">Search</button>
				</form>
				{#if data.found}
					{#each [{ type: 'venue', list: data.found.venues }, { type: 'act', list: data.found.acts }, { type: 'organiser', list: data.found.organisers }] as { type, list } (type)}
						{#each list as r (r.id)}
							<form method="POST" action="?/attach" use:enhance class="flex items-center justify-between gap-2 border-b border-line/50 py-1 text-sm">
								<input type="hidden" name="type" value={type} /><input type="hidden" name="id" value={r.id} />
								<span>{r.name} <span class="font-mono text-[10px] text-dim uppercase">{type}</span></span>
								<button class="btn h-9 text-xs">This is them</button>
							</form>
						{/each}
					{/each}
					{#if !data.found.venues.length && !data.found.acts.length && !data.found.organisers.length}<p class="text-xs text-dim">Nothing by that name.</p>{/if}
				{/if}
				<div class="flex flex-wrap gap-2 pt-1">
					<form method="POST" action="?/ignore" use:enhance><input type="hidden" name="ignored" value="true" /><button class="btn h-11 text-sm">Ignore — a personal number</button></form>
					<form method="POST" action="?/label" use:enhance class="flex gap-2">
						<input name="label" value={data.label ?? ''} class="input h-11" placeholder="A name for this number" aria-label="Label" />
						<button class="btn h-11 shrink-0 whitespace-nowrap text-sm">Save name</button>
					</form>
				</div>
			</section>
		{/if}

		{#if data.saveOnAct}
			<!-- The one write to the register here: explicit, and only onto an act with no number. -->
			<form method="POST" action="?/saveOnAct" use:enhance class="panel flex flex-wrap items-center justify-between gap-2 text-sm">
				<input type="hidden" name="actId" value={data.saveOnAct.id} />
				<span>{data.saveOnAct.name} has no phone on file.</span>
				<button class="btn h-11">Also save this number on the act (WhatsApp)</button>
			</form>
		{/if}

		<div class="flex flex-wrap items-center justify-between gap-2">
			<p class="text-xs text-dim">{data.messages.length} message{data.messages.length === 1 ? '' : 's'} · {unreviewed} unreviewed</p>
			<div class="flex flex-wrap gap-2">
				{#if m.status === 'matched' && m.via === 'contact'}<form method="POST" action="?/detach" use:enhance><button class="btn h-11 text-sm">Not them</button></form>{/if}
				{#if data.ignored}<form method="POST" action="?/ignore" use:enhance><input type="hidden" name="ignored" value="false" /><button class="btn h-11 text-sm">Stop ignoring</button></form>{/if}
				<form method="POST" action="?/reviewAll" use:enhance><button class="btn-primary h-11 text-sm" disabled={!unreviewed}>Mark all reviewed</button></form>
			</div>
		</div>

		<ol class="space-y-2">
			{#each data.messages as s (s.row.id)}
				{@const ours = s.row.direction === 'OUT_ECHO'}
				<li class="flex {ours ? 'justify-end' : 'justify-start'}">
					<div class="max-w-[85%] space-y-1 rounded-md border px-3 py-2 text-sm {ours ? 'border-chill/40 bg-chill/10' : 'border-line bg-panel'} {s.row.direction === 'IN' && !s.row.reviewedAt ? 'border-l-4 border-l-social' : ''}">
						<p class="font-mono text-[10px] text-dim">{ours ? 'you, from phone · ' : ''}{time(s.row.sentAt)}{s.edited ? ' · edited' : ''}</p>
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
							<p>{MEDIA[s.row.kind]}{s.row.caption ? `: ${s.row.caption}` : ''} <span class="text-dim">— media not stored yet</span></p>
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
