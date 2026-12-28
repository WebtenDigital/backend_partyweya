<script module lang="ts">
	import { invalidateAll } from '$app/navigation';

	// FAILED media on screen is retried once per page view, in one request:
	// collected for a moment, sent after the page has loaded, never awaited by it.
	const asked = new Set<string>();
	let pending: string[] = [];
	let timer: ReturnType<typeof setTimeout> | undefined;

	function retryLater(messageId: string) {
		if (asked.has(messageId)) return;
		asked.add(messageId);
		pending.push(messageId);
		clearTimeout(timer);
		timer = setTimeout(async () => {
			const messageIds = pending;
			pending = [];
			try {
				const res = await fetch('/api/inbox/media/retry', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ messageIds }) });
				const got = (await res.json()) as Record<string, number>;
				if (got.stored || got.deduplicated) await invalidateAll();
			} catch {
				/* the daily job tries again */
			}
		}, 400);
	}
</script>

<script lang="ts">
	import { onMount } from 'svelte';
	import { mediaNote, retryable, sizeLabel, viewOf, type MediaRow } from '#lib/inbox/media.js';
	import { flyerUi } from '#lib/inbox/flyer-ui.svelte.js';

	let {
		messageId,
		kind,
		caption,
		media,
		phone = null,
		compact = false
	}: { messageId: string; kind: string; caption: string | null; media: MediaRow | null | undefined; phone?: string | null; compact?: boolean } = $props();

	// "Lead from this flyer": under every stored image or document, where the page offers it.
	const ui = flyerUi();
	const mark = $derived(media && ui ? ui.data().marks[media.id] : undefined);
	// "Skip — not listing": an optional reason, then the skip.
	let skipping = $state(false);
	let reason = $state('');
	const skip = async () => {
		if (!ui || !media) return;
		await ui.post('skip', media.id, { reason });
		skipping = false;
		reason = '';
	};

	// "Use as poster" on an EVIDENCE flyer: this date only unless standing is chosen.
	let posting = $state(false);
	let scope = $state<'date' | 'standing'>('date');
	let showsDate = $state(false);
	let showsGuest = $state(false);
	const generic = $derived(!showsDate && !showsGuest);
	const usePoster = async () => {
		if (!ui || !media) return;
		await ui.post('poster', media.id, { scope, ...(showsDate && { showsDate: 'on' }), ...(showsGuest && { showsGuest: 'on' }) });
		posting = false;
		scope = 'date';
	};

	const WORD: Record<string, string> = { IMAGE: 'image', VIDEO: 'video', DOCUMENT: 'document', STICKER: 'sticker' };
	const view = $derived(media?.status === 'STORED' ? viewOf(media.mimeType) : null);
	const href = $derived(media ? `/api/inbox/media/${media.id}` : '');
	const name = $derived(media?.fileName ?? (view === 'pdf' ? 'document.pdf' : 'file'));

	onMount(() => {
		if (media && retryable(media)) retryLater(messageId);
	});
</script>

{#if view === 'image'}
	<a href={href} target="_blank" rel="noopener" class="block w-fit" title="Open full size">
		<img
			src={href}
			alt={caption ?? 'image'}
			loading="lazy"
			decoding="async"
			width={media?.width ?? undefined}
			height={media?.height ?? undefined}
			class="h-auto w-auto rounded border border-line bg-ink object-contain {compact ? 'max-h-40 max-w-[12rem]' : 'max-h-72 max-w-full sm:max-w-xs'}"
		/>
	</a>
	{#if caption}<p class="whitespace-pre-wrap">{caption}</p>{/if}
{:else if view === 'pdf' || view === 'file'}
	<div class="flex w-fit max-w-full items-center gap-3 rounded border border-line bg-ink/60 px-3 py-2">
		<span aria-hidden="true">{view === 'pdf' ? '📄' : '📎'}</span>
		<span class="min-w-0">
			<span class="block truncate text-sm">{name}</span>
			<span class="block font-mono text-[10px] text-dim">{view === 'pdf' ? 'PDF' : media?.mimeType}{media?.bytes ? ` · ${sizeLabel(media.bytes)}` : ''}</span>
		</span>
		<a href={view === 'pdf' ? href : `${href}?download`} target="_blank" rel="noopener" class="text-xs text-chill underline">{view === 'pdf' ? 'open' : 'download'}</a>
	</div>
	{#if caption}<p class="whitespace-pre-wrap">{caption}</p>{/if}
{:else}
	<p>
		{WORD[kind] ?? kind.toLowerCase()}{caption ? `: ${caption}` : ''}
		<span class={media?.status === 'FAILED' && !retryable(media) ? 'text-energy' : 'text-dim'}>— {media ? mediaNote(media) : 'media not stored'}</span>
	</p>
{/if}
{#if ui && media && view && phone}
	{#if mark?.skipped}
		<p class="text-xs text-dim">
			{mark.line}
			<button type="button" class="ml-1 text-chill underline" disabled={ui.busy === media.id} onclick={() => ui.post('unskip', media.id)}>undo</button>
		</p>
	{:else if mark}
		<p class="text-xs"><a href={mark.href} class="text-chill underline">{mark.line}</a></p>
		{#if mark.poster?.done}
			<p class="text-xs text-dim" data-poster-mark>{mark.poster.done}</p>
		{:else if mark.poster && view === 'image' && posting}
			<div class="space-y-2 rounded border border-line px-3 py-2 text-xs" data-poster-form>
				<div class="flex flex-wrap gap-3">
					<label class="flex items-center gap-1"><input type="radio" value="date" bind:group={scope} /> this date only</label>
					{#if mark.poster.standing}
						<label class="flex items-center gap-1 {generic ? '' : 'text-dim'}"><input type="radio" value="standing" bind:group={scope} disabled={!generic} /> every week (standing)</label>
					{/if}
				</div>
				<div class="flex flex-wrap gap-3">
					<label class="flex items-center gap-1"><input type="checkbox" bind:checked={showsDate} onchange={() => showsDate && (scope = 'date')} /> shows a date</label>
					<label class="flex items-center gap-1"><input type="checkbox" bind:checked={showsGuest} onchange={() => showsGuest && (scope = 'date')} /> shows a guest act</label>
				</div>
				{#if mark.poster.standing && !generic}<p class="text-dim">A flyer that shows a date or a guest is this date’s poster only.</p>{/if}
				<p class="flex gap-3">
					<button type="button" class="btn h-9" disabled={ui.busy === media.id} onclick={usePoster}>{ui.busy === media.id ? 'Saving…' : 'Use as poster'}</button>
					<button type="button" class="text-dim underline" onclick={() => (posting = false)}>cancel</button>
				</p>
			</div>
		{:else if mark.poster && view === 'image'}
			<p class="text-xs"><button type="button" class="text-social underline" onclick={() => (posting = true)}>Use as poster</button></p>
		{/if}
	{:else if skipping}
		<div class="flex flex-wrap items-center gap-2 text-xs">
			<!-- svelte-ignore a11y_autofocus -->
			<input
				bind:value={reason}
				autofocus
				maxlength="200"
				class="input h-9 min-w-[15rem] flex-1 placeholder:text-dim"
				placeholder="Why? (optional) e.g. past date"
				aria-label="Why it isn’t listed"
				onkeydown={(e) => {
					if (e.key === 'Enter') (e.preventDefault(), skip()); // never submits a form it sits in
					if (e.key === 'Escape') skipping = false;
				}}
			/>
			<button type="button" class="btn h-9" disabled={ui.busy === media.id} onclick={skip}>{ui.busy === media.id ? 'Skipping…' : 'Skip'}</button>
			<button type="button" class="text-dim underline" onclick={() => (skipping = false)}>cancel</button>
		</div>
	{:else}
		<p class="flex flex-wrap gap-3 text-xs">
			<button type="button" class="text-social underline" onclick={() => (ui.open = { mediaId: media.id, phone, view, caption })}>Lead from this flyer</button>
			<button type="button" class="text-dim underline" onclick={() => (skipping = true)}>Skip — not listing</button>
		</p>
	{/if}
{/if}
