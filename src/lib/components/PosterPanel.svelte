<script lang="ts">
	// A night's poster, on its page: the form first — a drop zone for the image
	// (click, drag, or paste), or a direct image link — then the poster the
	// carousel shows now, the night's live posters, and the history. "This date
	// only" unless standing is chosen; a flyer that shows a date or a guest is
	// never the standing poster. Posts to ?/poster (savePoster). A poster is
	// evidence: it changes no fact of the night.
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
	const TYPES = ['image/jpeg', 'image/png', 'image/webp'];
	let busy = $state(false);
	let scope = $state<'date' | 'standing'>('date');
	let showsDate = $state(false);
	let showsGuest = $state(false);
	const generic = $derived(!showsDate && !showsGuest);

	// The chosen image: a file (picked, dropped or pasted) — kept in the hidden input, so the form sends it.
	let input = $state<HTMLInputElement>();
	let file = $state<File | null>(null);
	let preview = $state<string | null>(null);
	let notImage = $state(false);
	let dragging = $state(false);
	let link = $state('');
	let linkBroken = $state(false);
	const tooBig = $derived(!!file && file.size > BODY_MAX);
	const linkOk = $derived(/^https?:\/\/\S+$/i.test(link.trim()));
	const ready = $derived((!!file && !tooBig) || (!file && linkOk));

	function choose(f: File | null | undefined) {
		if (preview) URL.revokeObjectURL(preview);
		preview = null;
		notImage = false;
		if (!f) {
			file = null;
			if (input) input.value = '';
			return;
		}
		if (!TYPES.includes(f.type)) {
			notImage = true;
			file = null;
			if (input) input.value = '';
			return;
		}
		file = f;
		preview = URL.createObjectURL(f);
		// A dropped or pasted file goes into the input too, so the form sends it.
		if (input && input.files?.[0] !== f) {
			const dt = new DataTransfer();
			dt.items.add(f);
			input.files = dt.files;
		}
	}
	const size = (n: number) => (n >= 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);
	const pick = () => input?.click();
	// Cmd+V of a copied image, anywhere on the page — text pastes are left alone.
	function onpaste(e: ClipboardEvent) {
		const f = [...(e.clipboardData?.files ?? [])].find((x) => x.type.startsWith('image/'));
		if (!f) return;
		e.preventDefault();
		choose(f);
	}

	const live = $derived(poster.posters.filter((p) => !p.retiredAt));
	const history = $derived(poster.posters.filter((p) => p.retiredAt));
	const SOURCE: Record<string, string> = { WHATSAPP: 'WhatsApp flyer', UPLOAD: 'upload', URL: 'image link' };
	const when = (p: Row) => (p.date ? `${shortDate(p.date)} only` : poster.date && !poster.standing ? `${shortDate(poster.date)} only` : 'every week');
	const linkName = (u: string) => {
		try {
			const x = new URL(u);
			return `${x.hostname}${decodeURIComponent(x.pathname).replace(/^.*(\/[^/]+)$/, '…$1')}`;
		} catch {
			return u;
		}
	};
</script>

<svelte:window {onpaste} />

<section id="poster" class="panel scroll-mt-4 space-y-3" data-poster-panel>
	<h2 class="panel-title">Poster</h2>

	<form
		method="POST"
		action="?/poster"
		enctype="multipart/form-data"
		class="space-y-3"
		use:enhance={({ cancel }) => {
			if (!ready) return cancel();
			busy = true;
			return async ({ result, update }) => {
				busy = false;
				if (result.type === 'success') {
					choose(null);
					link = '';
					scope = 'date';
					showsDate = showsGuest = false;
				}
				await update({ reset: result.type === 'success' });
			};
		}}
	>
		<input bind:this={input} type="file" name="file" accept={TYPES.join(',')} class="sr-only" tabindex="-1" aria-hidden="true" onchange={(e) => choose(e.currentTarget.files?.[0])} />

		<!-- The drop zone: click, Enter/Space, drag-and-drop, or paste. -->
		<div
			role="button"
			tabindex="0"
			aria-label="Choose the flyer image"
			data-dropzone
			class="flex min-h-40 cursor-pointer flex-col items-center justify-center gap-2 rounded-md border-2 border-dashed px-4 py-6 text-center transition-colors focus:border-chill focus:outline-none {dragging
				? 'border-chill bg-ink'
				: tooBig || notImage
					? 'border-energy/60'
					: 'border-line hover:border-dim'}"
			onclick={pick}
			onkeydown={(e) => {
				if (e.key === 'Enter' || e.key === ' ') (e.preventDefault(), pick());
			}}
			ondragover={(e) => (e.preventDefault(), (dragging = true))}
			ondragleave={() => (dragging = false)}
			ondrop={(e) => {
				e.preventDefault();
				dragging = false;
				choose(e.dataTransfer?.files?.[0]);
			}}
		>
			{#if file && preview}
				<img src={preview} alt="The chosen flyer" class="max-h-56 max-w-full rounded border border-line bg-ink object-contain" />
				<p class="max-w-full truncate text-sm" data-chosen>{file.name} <span class="text-dim">· {size(file.size)}</span></p>
				{#if tooBig}
					<p class="text-sm text-energy" data-too-big>Over 4.5 MB — more than an upload can carry here. Use a smaller copy, or paste its direct image link below.</p>
				{/if}
				<p class="flex gap-4 text-xs">
					<button type="button" class="text-chill underline" onclick={(e) => (e.stopPropagation(), pick())}>Change</button>
					<button type="button" class="text-dim underline" onclick={(e) => (e.stopPropagation(), choose(null))}>Remove</button>
				</p>
			{:else if !file && linkOk && !linkBroken}
				<img src={link.trim()} alt="The linked flyer" class="max-h-56 max-w-full rounded border border-line bg-ink object-contain" onerror={() => (linkBroken = true)} />
				<p class="max-w-full truncate text-sm" data-chosen>{linkName(link.trim())} <span class="text-dim">· from the link</span></p>
				<p class="flex gap-4 text-xs">
					<button type="button" class="text-chill underline" onclick={(e) => (e.stopPropagation(), pick())}>Choose a file instead</button>
					<button type="button" class="text-dim underline" onclick={(e) => (e.stopPropagation(), (link = ''))}>Remove</button>
				</p>
			{:else}
				<svg viewBox="0 0 24 24" class="h-8 w-8 text-dim" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
					<path d="M12 16V4m0 0-4 4m4-4 4 4" />
					<path d="M4 15v3a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-3" />
				</svg>
				<p class="text-sm font-medium">Drop the flyer here, or click to choose</p>
				<p class="text-xs text-dim">JPEG, PNG or WebP · up to 4.5 MB · or paste a copied image</p>
				{#if notImage}<p class="text-sm text-energy">That isn’t a JPEG, PNG or WebP image.</p>{/if}
				{#if linkOk && linkBroken}<p class="text-xs text-dim">The link doesn’t preview here — it may still work; the server checks it when you save.</p>{/if}
			{/if}
		</div>

		<label class="field">
			<span>…or paste a direct image link (not an Instagram post or profile)</span>
			<input name="imageUrl" type="url" class="input h-10" placeholder="https://…/flyer.jpg" bind:value={link} oninput={() => (linkBroken = false)} disabled={!!file} />
			{#if file}<span class="text-dim">A file is chosen — remove it to use a link.</span>{/if}
		</label>

		<div class="flex flex-wrap items-center gap-x-4 gap-y-2 text-sm">
			<label class="flex items-center gap-1"><input type="radio" name="scope" value="date" bind:group={scope} /> this date only</label>
			{#if poster.standing && !poster.date && scope === 'date'}
				<select name="date" class="input h-9 w-auto" aria-label="Which date">
					{#each poster.dates as d (d)}<option value={d}>{shortDate(d)}</option>{/each}
				</select>
			{/if}
			{#if poster.standing}
				<label class="flex items-center gap-1 {generic ? '' : 'text-dim'}"><input type="radio" name="scope" value="standing" bind:group={scope} disabled={!generic} /> every week (standing)</label>
			{/if}
		</div>
		<div class="flex flex-wrap gap-x-4 gap-y-2 text-sm">
			<label class="flex items-center gap-1"><input type="checkbox" name="showsDate" bind:checked={showsDate} onchange={() => showsDate && (scope = 'date')} /> shows a date</label>
			<label class="flex items-center gap-1"><input type="checkbox" name="showsGuest" bind:checked={showsGuest} onchange={() => showsGuest && (scope = 'date')} /> shows a guest act</label>
		</div>
		{#if poster.standing && !generic}<p class="text-xs text-dim">A flyer that shows a date or a guest is one date’s poster only.</p>{/if}

		<label class="field"><span>Where it was posted (optional)</span><input name="originalUrl" type="url" class="input h-10" placeholder="https://instagram.com/p/…" /></label>

		{#if form?.poster}<p class="text-sm text-vetted">{form.poster}</p>{/if}
		{#if form?.posterError}<p class="text-sm text-energy">{form.posterError}</p>{/if}
		<button class="btn-primary h-10" disabled={busy || !ready} data-save-poster>{busy ? 'Saving…' : 'Save poster'}</button>
	</form>

	<div class="space-y-3 border-t border-line pt-3">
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
	</div>
</section>
