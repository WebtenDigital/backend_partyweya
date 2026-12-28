<script lang="ts">
	// A night's poster, on its page: the one the carousel shows now, the
	// night's posters (live, then history), and the form — an upload or a
	// direct image link. "This date only" unless standing is chosen; a flyer
	// that shows a date or a guest is never the standing poster. Posts to
	// ?/poster (savePoster). A poster is evidence: it changes no fact of the night.
	import { enhance } from '$app/forms';
	import { shortDate } from '#lib/build/week.js';

	type Row = {
		id: string;
		date: string | null;
		source: string;
		showsDate: boolean;
		showsGuest: boolean;
		addedBy: string;
		addedAt: string;
		retiredAt: string | null;
		driveStatus: string;
		driveError: string | null;
		driveUrl: string | null;
	};
	let {
		poster,
		form
	}: {
		poster: { posters: Row[]; current: { id: string; rule: 'date' | 'standing'; driveUrl: string } | null; standing: boolean; date: string | null; dates: string[] };
		form: { poster?: string; posterError?: string } | null | undefined;
	} = $props();

	// Vercel refuses a request body over 4.5 MB before it reaches the app: say so here, before the upload.
	const BODY_MAX = 4.5 * 1024 * 1024;
	let open = $state(false);
	let busy = $state(false);
	let scope = $state<'date' | 'standing'>('date');
	let showsDate = $state(false);
	let showsGuest = $state(false);
	let tooBig = $state(false);
	const generic = $derived(!showsDate && !showsGuest);
	const live = $derived(poster.posters.filter((p) => !p.retiredAt));
	const history = $derived(poster.posters.filter((p) => p.retiredAt));
	const SOURCE: Record<string, string> = { WHATSAPP: 'WhatsApp flyer', UPLOAD: 'upload', URL: 'image link' };
	const when = (p: Row) => (p.date ? `${shortDate(p.date)} only` : poster.date && !poster.standing ? `${shortDate(poster.date)} only` : 'every week');
</script>

<section id="poster" class="panel scroll-mt-4 space-y-3" data-poster-panel>
	<h2 class="panel-title">Poster</h2>
	{#if poster.current}
		<p class="text-sm">
			The carousel uses
			<a href={poster.current.driveUrl} target="_blank" rel="noopener" class="text-chill underline" data-poster-current>this poster</a>
			— {poster.current.rule === 'date' ? 'this date’s own' : 'the standing one'}.
		</p>
	{:else}
		<p class="text-sm text-dim">No poster the carousel can use{poster.date ? ` on ${shortDate(poster.date)}` : ''} yet.</p>
	{/if}

	{#if live.length}
		<ul class="flex flex-wrap gap-3">
			{#each live as p (p.id)}
				<li class="w-36 space-y-1 text-xs">
					<a href="/api/posters/{p.id}/file" target="_blank" rel="noopener" class="block">
						<img src="/api/posters/{p.id}/file" alt="poster" loading="lazy" class="max-h-48 w-full rounded border border-line bg-ink object-contain" />
					</a>
					<p>{when(p)}{p.showsGuest ? ' · shows a guest' : ''}{p.showsDate ? ' · shows a date' : ''}</p>
					<p class="text-dim">{SOURCE[p.source] ?? p.source} · {p.addedBy} · {shortDate(p.addedAt.slice(0, 10))}</p>
					{#if p.driveUrl}
						<a href={p.driveUrl} target="_blank" rel="noopener" class="text-chill underline">in Drive</a>
					{:else if p.driveStatus === 'FAILED'}
						<p class="text-energy">Drive copy failed — {p.driveError ?? 'retried'}. <a href="/posters" class="underline">/posters</a></p>
					{:else}
						<p class="text-dim">Drive copy on its way</p>
					{/if}
				</li>
			{/each}
		</ul>
	{/if}

	{#if form?.poster}<p class="text-sm text-vetted">{form.poster}</p>{/if}
	{#if form?.posterError}<p class="text-sm text-energy">{form.posterError}</p>{/if}

	{#if open}
		<form
			method="POST"
			action="?/poster"
			enctype="multipart/form-data"
			class="space-y-3 rounded border border-line p-3"
			use:enhance={({ cancel }) => {
				if (tooBig) return cancel();
				busy = true;
				return async ({ result, update }) => {
					busy = false;
					if (result.type === 'success') {
						open = false;
						scope = 'date';
						showsDate = showsGuest = false;
					}
					await update({ reset: result.type === 'success' });
				};
			}}
		>
			<div class="flex flex-wrap items-center gap-4 text-sm">
				<label class="flex items-center gap-1"><input type="radio" name="scope" value="date" bind:group={scope} /> this date only</label>
				{#if poster.standing && !poster.date}
					{#if scope === 'date'}
						<select name="date" class="input h-9" aria-label="Which date">
							{#each poster.dates as d (d)}<option value={d}>{shortDate(d)}</option>{/each}
						</select>
					{/if}
				{/if}
				{#if poster.standing}
					<label class="flex items-center gap-1 {generic ? '' : 'text-dim'}"><input type="radio" name="scope" value="standing" bind:group={scope} disabled={!generic} /> every week (standing)</label>
				{/if}
			</div>
			<div class="flex flex-wrap gap-4 text-sm">
				<label class="flex items-center gap-1"><input type="checkbox" name="showsDate" bind:checked={showsDate} onchange={() => showsDate && (scope = 'date')} /> shows a date</label>
				<label class="flex items-center gap-1"><input type="checkbox" name="showsGuest" bind:checked={showsGuest} onchange={() => showsGuest && (scope = 'date')} /> shows a guest act</label>
			</div>
			{#if poster.standing && !generic}<p class="text-xs text-dim">A flyer that shows a date or a guest is one date’s poster only.</p>{/if}
			<label class="field"><span>Image — JPEG, PNG or WebP</span>
				<input
					type="file"
					name="file"
					accept="image/jpeg,image/png,image/webp"
					class="text-sm"
					onchange={(e) => (tooBig = (e.currentTarget.files?.[0]?.size ?? 0) > BODY_MAX)}
				/>
			</label>
			{#if tooBig}<p class="text-xs text-energy">That file is over 4.5 MB, more than an upload can carry here — paste its direct image link instead, or use a smaller copy.</p>{/if}
			<label class="field"><span>…or a direct image link (not an Instagram post or profile)</span><input name="imageUrl" type="url" class="input h-10" placeholder="https://…/flyer.jpg" /></label>
			<label class="field"><span>Where it was posted (optional)</span><input name="originalUrl" type="url" class="input h-10" placeholder="https://instagram.com/p/…" /></label>
			<div class="flex gap-3">
				<button class="btn-primary h-10" disabled={busy || tooBig}>{busy ? 'Saving…' : 'Save poster'}</button>
				<button type="button" class="text-sm text-dim underline" onclick={() => (open = false)}>cancel</button>
			</div>
		</form>
	{:else}
		<button type="button" class="btn h-10 text-sm" onclick={() => (open = true)}>{live.length ? 'New poster' : 'Add a poster'}</button>
	{/if}

	{#if history.length}
		<details class="text-xs text-dim">
			<summary>Earlier posters ({history.length})</summary>
			<ul class="mt-1 space-y-1">
				{#each history as p (p.id)}
					<li>
						<a href="/api/posters/{p.id}/file" target="_blank" rel="noopener" class="underline">{when(p)}</a>
						· {SOURCE[p.source] ?? p.source} · added {shortDate(p.addedAt.slice(0, 10))} · replaced {shortDate(p.retiredAt!.slice(0, 10))}
						{#if p.driveUrl}· <a href={p.driveUrl} target="_blank" rel="noopener" class="underline">Drive</a>{/if}
					</li>
				{/each}
			</ul>
		</details>
	{/if}
</section>
