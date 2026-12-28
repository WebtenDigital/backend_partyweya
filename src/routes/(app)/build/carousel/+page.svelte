<script lang="ts">
	import { enhance } from '$app/forms';
	import { MOODS, time12, priceLabel } from '#lib/build/carousel.js';
	import { addDays, shortDate } from '#lib/build/week.js';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();

	let paste = $state('');
	$effect(() => {
		if (form && 'paste' in form && typeof form.paste === 'string') paste = form.paste;
	});
	let busy = $state('');
	const working = (what: string) => ({ submitter }: { submitter: HTMLElement | null }) => {
		busy = what;
		// Preview saves nothing: show its answer without reloading the page's data (thumbnails, renders).
		const reload = !submitter?.hasAttribute('data-preview');
		return async ({ update }: { update: (o?: { reset?: boolean; refreshAll?: boolean; navigate?: boolean }) => Promise<void> }) => {
			await update({ reset: false, refreshAll: reload, navigate: false });
			busy = '';
		};
	};
	// Every action carries the week: a bare "?/name" drops the page's ?week=, the action can't tell which
	// week it's for, and the reload after it lands on the default week — clearing what the action showed.
	const act = (name: string) => `?/${name}&week=${data.week}`;
	let editing = $state<number | null>(null);
	let size = $state<'ig' | 'tt'>('ig');

	const covers = $derived(data.library.filter((p) => p.kind === 'COVER'));
	const backgrounds = $derived(data.library.filter((p) => p.kind === 'BACKGROUND'));
	/** A photo another week already uses: a cover, ever; a background, within 4 weeks. */
	const usedElsewhere = (p: (typeof data.library)[number]) => {
		const others = p.weeks.filter((w) => w !== data.week);
		if (p.kind === 'COVER') return others[0] ?? null;
		const near = others.filter((w) => Math.abs(Date.parse(w) - Date.parse(data.week)) <= 28 * 86_400_000);
		return near[near.length - 1] ?? null;
	};
	let cover = $state('');
	let credit = $state('');
	let bgs = $state<{ id: string; from: number; to: number }[]>([]);
	$effect.pre(() => {
		cover = data.photos.coverId ?? '';
		credit = data.photos.credit;
		bgs = [0, 1, 2].map((i) => {
			const b = data.photos.backgrounds[i];
			const d = data.defaults[i];
			return { id: b?.photoId ?? '', from: b?.from ?? d?.from ?? 2, to: b?.to ?? d?.to ?? 2 };
		});
	});
	function chooseCover(id: string) {
		cover = id;
		const p = covers.find((c) => c.id === id);
		if (p && !credit.trim()) credit = p.credit;
	}
	// Column k (0-based) prints on slide k + 2; data.slides[0] is the cover.
	const slideOf = (k: number) => data.slides[k + 1] ?? '';
	const byColumn = $derived(
		data.cards.reduce<{ column: number; cards: typeof data.cards }[]>((acc, c) => {
			const last = acc[acc.length - 1];
			if (last && last.column === c.column) last.cards.push(c);
			else acc.push({ column: c.column, cards: [c] });
			return acc;
		}, [])
	);
</script>

<svelte:head><title>Carousel · {data.week}</title></svelte:head>

<header class="flex flex-wrap items-end justify-between gap-4 border-b border-line bg-ink px-4 py-6 text-fg sm:px-6">
	<div>
		<p class="font-mono text-[11px] tracking-[0.2em] text-dim uppercase">Build · the weekly carousel</p>
		<h1 class="mt-1 text-2xl font-semibold tracking-tight">Carousel, week of {shortDate(data.week)}</h1>
		<p class="mt-1 text-xs text-dim">
			{#if data.n}Version {data.n} · {data.cards.length} cards on {data.columns} slides, plus the cover{:else}No card list yet{/if}
		</p>
	</div>
	<nav class="flex flex-wrap gap-4 text-sm">
		<a class="underline" href="/build/carousel?week={addDays(data.week, -7)}">← Week before</a>
		<a class="underline" href="/build/carousel?week={addDays(data.week, 7)}">Week after →</a>
		<a class="underline" href="/build/carousel/photos?week={data.week}" data-photos-link>Photo library</a>
		<a class="underline" href="/build">Build</a>
	</nav>
</header>

<main class="min-h-screen space-y-4 bg-ink px-4 py-5 text-fg sm:px-6">
	{#if form?.saved}<p class="panel text-sm text-vetted" data-saved>{form.saved}</p>{/if}
	{#if !data.storage}<p class="panel text-sm text-energy">Storage isn’t configured: photos, card images and renders can’t be stored.</p>{/if}

	<!-- ── The card list ── -->
	<section class="panel space-y-3" data-paste>
		<h2 class="panel-title">{data.n ? 'Paste a new card list' : 'Paste the card list'}</h2>
		<p class="text-xs text-dim">
			From the Published tab of PARTYWEYA CAROUSEL LIST, header row included: Column · Day · Date · Event · Venue · Area · Start · Mood · Price · Line · Poster. What’s pasted is what prints — word for word. Pasting again makes a new version; the photos stay.
		</p>
		<form method="POST" class="space-y-2" use:enhance={working('paste')}>
			<textarea class="input h-40 w-full font-mono text-xs" name="paste" bind:value={paste} data-paste-box></textarea>
			<div class="flex gap-2">
				<button class="btn h-10" formaction={act('preview')} disabled={!paste.trim() || !!busy} data-preview>{busy === 'paste' ? 'Checking…' : 'Preview'}</button>
				<button class="btn-primary h-10" formaction={act('save')} disabled={!paste.trim() || !!busy} data-save-paste>Save as a version</button>
			</div>
		</form>
		{#if form?.pasteError}<p class="text-sm text-energy" data-paste-error>{form.pasteError}</p>{/if}
		{#if form?.preview}
			{#if form.preview.errors.length}
				<ul class="space-y-1 text-sm text-energy" data-refused>
					{#each form.preview.errors as e (e.row + e.message)}<li>Row {e.row}: {e.message}</li>{/each}
				</ul>
			{:else}
				<p class="text-sm text-vetted" data-preview-ok>{form.preview.cards.length} cards, all fit. Save to make it a version.</p>
				<div class="overflow-x-auto">
					<table class="w-full text-left text-xs">
						<thead class="text-dim"><tr><th>Col</th><th>Day</th><th>Event</th><th>Venue • Area</th><th>Mood</th><th>Starts</th><th>Price</th><th>Line</th><th>Poster</th></tr></thead>
						<tbody>
							{#each form.preview.cards as c, i (i)}
								<tr class="border-t border-line"><td>{c.column}</td><td>{c.day}</td><td>{c.event}</td><td>{c.venue} • {c.area}</td><td>{c.mood}</td><td>{time12(c.start)}</td><td>{priceLabel(c.price)}</td><td>{c.line}</td><td>{c.poster ? 'link' : 'grey frame'}</td></tr>
							{/each}
						</tbody>
					</table>
				</div>
			{/if}
		{/if}
	</section>

	{#if data.n}
		<!-- ── The cards, as they print ── -->
		<section class="panel space-y-3" data-cards>
			<h2 class="panel-title">The cards (version {data.n})</h2>
			<p class="text-xs text-dim">Editing a card here is the only way to change what prints. It makes a new version; render again to see it.</p>
			{#if form?.cardError}<p class="text-sm text-energy" data-card-error>Card {Number(form.cardIndex) + 1}: {form.cardError}</p>{/if}
			{#each byColumn as col, k (col.column)}
				<div class="space-y-1">
					<p class="font-mono text-[11px] tracking-[0.15em] text-dim uppercase">{slideOf(k)}</p>
					{#each col.cards as c (c.index)}
						<div class="rounded border border-line p-2 text-sm" data-card={c.index}>
							<div class="flex flex-wrap items-baseline justify-between gap-2">
								<span><b>{c.event}</b> · {c.venue} • {c.area} · {c.mood} · {time12(c.start)}{priceLabel(c.price) ? ` · ${priceLabel(c.price)}` : ''}</span>
								<span class="text-xs">
									{#if c.state === 'image'}<span class="text-vetted" data-poster-state="image">poster: {c.image?.kind === 'poster' ? 'library' : 'card image'}</span>
									{:else if c.state === 'frame'}<span class="text-dim" data-poster-state="frame">grey frame</span>
									{:else}<span class="text-energy" data-poster-state="unresolved">poster unresolved</span>{/if}
									· <button type="button" class="underline" onclick={() => (editing = editing === c.index ? null : c.index)}>{editing === c.index ? 'close' : 'edit'}</button>
								</span>
							</div>
							<p class="text-xs text-dim">{c.line}</p>
							{#if c.state === 'unresolved'}
								<form method="POST" action={act('image')} enctype="multipart/form-data" class="mt-2 flex flex-wrap items-end gap-2" use:enhance={working(`image${c.index}`)} data-resolve={c.index}>
									<input type="hidden" name="index" value={c.index} />
									<p class="w-full text-xs text-dim">The Poster link ({c.poster.slice(0, 60)}) isn’t a library poster. Give this card its flyer — it’s kept for this card only, not as a night’s poster.</p>
									<input class="input" type="file" name="file" accept="image/jpeg,image/png,image/webp" />
									<input class="input min-w-64 flex-1" name="imageUrl" placeholder="…or a direct image link" />
									<button class="btn h-9 text-sm" disabled={!!busy}>{busy === `image${c.index}` ? 'Adding…' : 'Add image'}</button>
								</form>
							{/if}
							{#if editing === c.index}
								<form method="POST" action={act('card')} class="mt-2 grid gap-2 sm:grid-cols-4" use:enhance={working(`card${c.index}`)} data-edit={c.index}>
									<input type="hidden" name="index" value={c.index} />
									<label class="field sm:col-span-2"><span>Event (one line; shrinks to 85% at most)</span><input class="input" name="event" value={c.event} /></label>
									<label class="field"><span>Venue</span><input class="input" name="venue" value={c.venue} /></label>
									<label class="field"><span>Area</span><input class="input" name="area" value={c.area} /></label>
									<label class="field"><span>Start (24-hour)</span><input class="input" name="start" value={c.start} /></label>
									<label class="field"><span>Mood</span><select class="input" name="mood" value={c.mood}>{#each MOODS as m (m)}<option>{m}</option>{/each}</select></label>
									<label class="field"><span>Price (Free, or as written)</span><input class="input" name="price" value={c.price} /></label>
									<label class="field"><span>Poster link</span><input class="input" name="poster" value={c.poster} /></label>
									<label class="field sm:col-span-4"><span>Line (2 lines on the card at most)</span><input class="input" name="line" value={c.line} data-edit-line /></label>
									<div><button class="btn-primary h-10" disabled={!!busy} data-edit-save>{busy === `card${c.index}` ? 'Saving…' : 'Save card'}</button></div>
								</form>
							{/if}
						</div>
					{/each}
				</div>
			{/each}
		</section>

		<!-- ── Photos ── -->
		<section class="panel space-y-3" data-photos>
			<h2 class="panel-title">Photos</h2>
			<p class="text-xs text-dim">
				One cover (used once, ever) and up to three backgrounds (not again within 4 weeks), each across a run of slides — the cover is slide 1, so the strip is slides 2–{data.columns + 1}. Focus points and zoom are set on <a class="underline" href="/build/carousel/photos?week={data.week}">the photo library</a>.
			</p>
			<form method="POST" action={act('photos')} class="space-y-3" use:enhance={working('photos')}>
				<div class="flex flex-wrap items-end gap-3">
					<label class="field">
						<span>Cover</span>
						<select class="input" name="cover" value={cover} onchange={(e) => chooseCover((e.currentTarget as HTMLSelectElement).value)} data-cover>
							<option value="">— none —</option>
							{#each covers as p (p.id)}
								{@const used = usedElsewhere(p)}
								<option value={p.id} disabled={!!used}>{p.fileName}{used ? ` — used week of ${used}` : p.lastUse ? ` — last used ${p.lastUse}` : ''}</option>
							{/each}
						</select>
					</label>
					<label class="field"><span>Credit (prints as “Cover: …”)</span><input class="input" name="credit" bind:value={credit} data-credit /></label>
				</div>
				{#each bgs as b, i (i)}
					<div class="flex flex-wrap items-end gap-3" data-bg={i}>
						<label class="field">
							<span>Background {i + 1}</span>
							<select class="input" name="bg{i}" bind:value={b.id}>
								<option value="">— none —</option>
								{#each backgrounds as p (p.id)}
									{@const used = usedElsewhere(p)}
									<option value={p.id} disabled={!!used}>{p.fileName}{used ? ` — used week of ${used}` : p.lastUse ? ` — last used ${p.lastUse}` : ''}</option>
								{/each}
							</select>
						</label>
						<label class="field"><span>From slide</span><input class="input w-20" type="number" name="bg{i}from" min="2" max={data.columns + 1} bind:value={b.from} /></label>
						<label class="field"><span>To slide</span><input class="input w-20" type="number" name="bg{i}to" min="2" max={data.columns + 1} bind:value={b.to} /></label>
					</div>
				{/each}
				<button class="btn-primary h-10" disabled={!!busy} data-save-photos>{busy === 'photos' ? 'Saving…' : 'Save photos'}</button>
			</form>
			{#if form?.photosError}<p class="text-sm text-energy" data-photos-error>{form.photosError}</p>{/if}
		</section>

		<!-- ── Render ── -->
		<section class="panel space-y-3" data-render>
			<div class="flex flex-wrap items-center justify-between gap-3">
				<h2 class="panel-title">Render</h2>
				<form method="POST" action={act('render')} use:enhance={working('render')}>
					<button class="btn-primary h-10" disabled={!!busy || !data.storage} data-render-button>{busy === 'render' ? 'Rendering…' : `Render version ${data.n}`}</button>
				</form>
			</div>
			{#if form?.renderError}<p class="text-sm text-energy" data-render-error>{form.renderError}</p>{/if}
			{#if data.blocked.length}
				<ul class="text-sm text-energy" data-blocked>
					{#each data.blocked as b (b)}<li>{b}</li>{/each}
				</ul>
			{/if}
			{#if data.renders}
				<p class="text-xs text-dim">
					Version {data.renders.n}{data.renders.current ? '' : ' — older than the current version; render again'} · Instagram {(data.renders.ms.ig / 1000).toFixed(1)} s, TikTok {(data.renders.ms.tt / 1000).toFixed(1)} s · largest slide {(data.renders.largest / 1e6).toFixed(1)} MB
				</p>
				<div class="flex gap-2 text-sm">
					<button type="button" class="btn h-9 {size === 'ig' ? 'border-fg' : ''}" onclick={() => (size = 'ig')}>Instagram 1080 × 1440</button>
					<button type="button" class="btn h-9 {size === 'tt' ? 'border-fg' : ''}" onclick={() => (size = 'tt')}>TikTok 1080 × 1270</button>
				</div>
				{@const src = size === 'ig' ? data.renders.ig : data.renders.tt}
				{#if src}
					<div class="overflow-x-auto rounded border border-line bg-black" data-strip-preview>
						<div class="relative inline-block h-[360px]">
							<img {src} alt="The whole carousel, cover first, slides side by side" class="block h-[360px] max-w-none" />
							{#each data.slides.slice(1) as _, i (i)}
								<span class="pointer-events-none absolute top-0 h-full w-px bg-white/40" style="left:{((i + 1) * 1080 * 360) / (size === 'ig' ? 1440 : 1270)}px"></span>
							{/each}
						</div>
					</div>
					<p class="text-xs text-dim">The faint lines are the slide edges: backgrounds, arrows and the bridge strokes run across them; cards and text never do.</p>
				{/if}
				{#if data.renders.zip}
					<a class="btn-primary inline-block h-10 leading-6" href={data.renders.zip} data-download>Download the slides (zip)</a>
					<p class="text-xs text-dim">{data.slides.length * 2} PNGs: {data.slides[0]} … and the same as TT-…</p>
				{/if}
			{/if}
		</section>

		<!-- ── History ── -->
		<section class="panel space-y-2" data-history>
			<h2 class="panel-title">Versions</h2>
			<ul class="divide-y divide-line text-sm">
				{#each data.history as v (v.n)}
					<li class="py-1.5" data-version={v.n}>
						<b>v{v.n}</b> · {v.savedBy} · {new Date(v.savedAt).toLocaleString('en-GB', { timeZone: 'Africa/Kampala', dateStyle: 'medium', timeStyle: 'short' })}{v.rendered ? ' · rendered' : ''}
						<span class="block text-xs text-dim">{v.note}</span>
					</li>
				{/each}
			</ul>
		</section>
	{/if}
</main>
