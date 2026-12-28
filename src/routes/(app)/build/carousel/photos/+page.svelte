<script lang="ts">
	import { enhance } from '$app/forms';
	import { cropRect, creditOf } from '#lib/build/carousel.js';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();
	// Actions keep the page's ?week= (a bare "?/name" drops it), so "← Carousel" still goes back to that week.
	const act = (name: string) => `?/${name}${data.back ? `&week=${data.back}` : ''}`;

	// ── Upload: straight to Storage through a one-time link, then ?/add takes it in ──
	let file = $state<File | null>(null);
	let kind = $state<'COVER' | 'BACKGROUND'>('BACKGROUND');
	let uploading = $state(false);
	let uploadError = $state('');
	let addForm = $state<HTMLFormElement>();
	let addPath = $state('');
	let addName = $state('');
	async function upload() {
		if (!file) return;
		uploading = true;
		uploadError = '';
		try {
			const sign = await fetch('/build/carousel/photos/upload', { method: 'POST' });
			if (!sign.ok) throw new Error(await sign.text());
			const { path, url } = (await sign.json()) as { path: string; url: string };
			const put = await fetch(url, { method: 'PUT', headers: { 'content-type': file.type || 'application/octet-stream', 'x-upsert': 'true' }, body: file });
			if (!put.ok) throw new Error(`Storage refused the upload (HTTP ${put.status}).`);
			addPath = path;
			addName = file.name;
			await Promise.resolve();
			addForm?.requestSubmit();
		} catch (e) {
			uploadError = e instanceof Error ? e.message : 'The upload failed.';
			uploading = false;
		}
	}

	// ── Focus and zoom: the preview uses the renderer's own crop rule ──
	type P = (typeof data.photos)[number];
	let edits = $state<Record<string, { fx: number; fy: number; zoom: number }>>({});
	/** What's set for a photo: the unsaved change, or what's saved. Read-only — the handlers below write. */
	const view = (p: P) => edits[p.id] ?? { fx: p.focusX, fy: p.focusY, zoom: p.zoom };
	function setFocus(p: P, e: MouseEvent) {
		const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
		const round = (v: number) => Math.min(1, Math.max(0, Math.round(v * 1000) / 1000));
		edits[p.id] = { ...view(p), fx: round((e.clientX - r.left) / r.width), fy: round((e.clientY - r.top) / r.height) };
	}
	const setZoom = (p: P, v: string) => (edits[p.id] = { ...view(p), zoom: Number(v) });
	/** The frames each kind is cropped to: a cover's two sizes; a background over three slides and over two. */
	const frames = (p: P) =>
		p.kind === 'COVER'
			? [
					{ label: 'Instagram cover', w: 1080, h: 1440, cuts: 0 },
					{ label: 'TikTok cover', w: 1080, h: 1270, cuts: 0 }
				]
			: [
					{ label: '3 slides (Instagram)', w: 3240, h: 1440, cuts: 3 },
					{ label: '2 slides (Instagram)', w: 2160, h: 1440, cuts: 2 }
				];
	function crop(p: P, f: { w: number; h: number }, width: number) {
		const x = view(p);
		const r = cropRect(p.width, p.height, f.w, f.h, x.fx, x.fy, x.zoom);
		const k = width / f.w;
		return { k, style: `width:${r.sw * k}px;height:${r.sh * k}px;left:${-r.left * k}px;top:${-r.top * k}px` };
	}
	const dirty = (p: P) => {
		const x = edits[p.id];
		return !!x && (x.fx !== p.focusX || x.fy !== p.focusY || x.zoom !== p.zoom);
	};
</script>

<svelte:head><title>Carousel photos</title></svelte:head>

<header class="flex flex-wrap items-end justify-between gap-4 border-b border-line bg-ink px-4 py-6 text-fg sm:px-6">
	<div>
		<p class="font-mono text-[11px] tracking-[0.2em] text-dim uppercase">Carousel · photo library</p>
		<h1 class="mt-1 text-2xl font-semibold tracking-tight">Photos</h1>
	</div>
	<nav class="text-sm"><a class="underline" href="/build/carousel{data.back ? `?week=${data.back}` : ''}">← Carousel</a></nav>
</header>

<main class="min-h-screen space-y-4 bg-ink px-4 py-5 text-fg sm:px-6">
	{#if form?.notice}<p class="panel text-sm text-vetted" data-notice>{form.notice}</p>{/if}
	{#if form?.error}<p class="panel text-sm text-energy" data-error>{form.error}</p>{/if}

	<section class="panel space-y-3" data-upload>
		<h2 class="panel-title">Add a photo</h2>
		{#if !data.storage}
			<p class="text-sm text-energy">Storage isn’t configured — photos can’t be added.</p>
		{:else}
			<p class="text-xs text-dim">
				Upload each photo once. A cover is used once, ever; a background not again within 4 weeks. The credit comes from the file name (“The Guvnor 2.jpg” → “The Guvnor”); you can change it.
			</p>
			<div class="flex flex-wrap items-end gap-3">
				<label class="field">
					<span>Photo (JPEG, PNG or WebP, up to 30 MB)</span>
					<input class="input" type="file" accept="image/jpeg,image/png,image/webp" onchange={(e) => (file = (e.currentTarget as HTMLInputElement).files?.[0] ?? null)} data-photo-file />
				</label>
				<label class="field">
					<span>Use as</span>
					<select class="input" bind:value={kind} data-photo-kind>
						<option value="BACKGROUND">Background</option>
						<option value="COVER">Cover</option>
					</select>
				</label>
				<button class="btn-primary h-10" type="button" disabled={!file || uploading} onclick={upload} data-photo-upload>{uploading ? 'Uploading…' : 'Upload'}</button>
			</div>
			{#if file}<p class="text-xs text-dim">Credit will be “{creditOf(file.name)}”.</p>{/if}
			{#if uploadError}<p class="text-sm text-energy">{uploadError}</p>{/if}
			<form
				bind:this={addForm}
				method="POST"
				action={act('add')}
				class="hidden"
				use:enhance={() =>
					async ({ update }) => {
						uploading = false;
						file = null;
						await update();
					}}
			>
				<input type="hidden" name="path" value={addPath} />
				<input type="hidden" name="fileName" value={addName} />
				<input type="hidden" name="kind" value={kind} />
			</form>
		{/if}
	</section>

	{#each data.photos as p (p.id)}
		{@const x = view(p)}
		<section class="panel space-y-3" data-photo={p.id}>
			<div class="flex flex-wrap items-baseline justify-between gap-2">
				<h2 class="panel-title">{p.fileName} <span class="text-xs font-normal text-dim">· {p.kind === 'COVER' ? 'cover' : 'background'} · {p.width} × {p.height}</span></h2>
				<span class="text-xs {p.lastUse ? 'text-energy' : 'text-dim'}" data-last-use>
					{#if p.lastUse}Last used: week of {p.lastUse}{p.weeks.length > 1 ? ` (${p.weeks.length} weeks)` : ''}{:else}Not used yet{/if}
				</span>
			</div>
			<div class="flex flex-wrap gap-4">
				<div class="space-y-1">
					<p class="text-xs text-dim">Click the photo to set its focus point.</p>
					{#if p.thumb}
						<button type="button" class="relative block w-[260px] cursor-crosshair" onclick={(e) => setFocus(p, e)} data-focus-pick>
							<img src={p.thumb} alt={p.fileName} class="block w-full" />
							<span class="absolute h-4 w-4 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-white bg-energy" style="left:{x.fx * 100}%;top:{x.fy * 100}%"></span>
						</button>
					{:else}
						<p class="text-xs text-energy">No thumbnail.</p>
					{/if}
				</div>
				<div class="flex flex-wrap gap-4">
					{#each frames(p) as f (f.label)}
						{@const width = p.kind === 'COVER' ? 150 : 360}
						{@const c = crop(p, f, width)}
						<div class="space-y-1">
							<p class="text-xs text-dim">{f.label}</p>
							<div class="relative overflow-hidden bg-black" style="width:{width}px;height:{f.h * c.k}px">
								{#if p.thumb}<img src={p.thumb} alt="" class="absolute max-w-none" style={c.style} />{/if}
								{#each Array.from({ length: Math.max(0, f.cuts - 1) }) as _, i (i)}
									<span class="absolute top-0 h-full w-px bg-white/70" style="left:{((i + 1) * width) / f.cuts}px"></span>
								{/each}
							</div>
						</div>
					{/each}
				</div>
			</div>
			<form method="POST" action={act('photo')} use:enhance class="flex flex-wrap items-end gap-3">
				<input type="hidden" name="id" value={p.id} />
				<input type="hidden" name="focusX" value={x.fx} />
				<input type="hidden" name="focusY" value={x.fy} />
				<label class="field">
					<span>Zoom ({x.zoom.toFixed(2)}×)</span>
					<input type="range" name="zoom" min="1" max="2.5" step="0.01" value={x.zoom} oninput={(e) => setZoom(p, (e.currentTarget as HTMLInputElement).value)} data-zoom />
				</label>
				<label class="field">
					<span>Credit</span>
					<input class="input" name="credit" value={p.credit} />
				</label>
				<label class="field">
					<span>Used before (MEDIA LOG week)</span>
					<input class="input" type="date" name="usedBefore" value={p.usedBefore ?? ''} />
				</label>
				<button class="btn-primary h-10" data-photo-save>{dirty(p) ? 'Save focus & details' : 'Save'}</button>
				{#if form?.saved === p.id}<span class="text-xs text-vetted">Saved.</span>{/if}
			</form>
			<form method="POST" action={act('retire')} use:enhance>
				<input type="hidden" name="id" value={p.id} />
				<button class="text-xs text-dim underline">Take out of the library</button>
			</form>
		</section>
	{:else}
		<p class="panel text-sm text-dim">No photos yet.</p>
	{/each}

	<section class="panel space-y-2" data-media-log>
		<h2 class="panel-title">Paste the MEDIA LOG</h2>
		<p class="text-xs text-dim">From the carousel sheet’s MEDIA LOG tab, tab-separated: Week · Cover file · Cover file ID · Cover credit · Background files · Background file IDs. Photos are matched by file name and marked as used that week.</p>
		<form method="POST" action={act('mediaLog')} use:enhance class="space-y-2">
			<textarea class="input h-28 w-full font-mono text-xs" name="log"></textarea>
			<button class="btn h-9 text-sm">Read the log</button>
		</form>
	</section>
</main>
