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
	{#if mark}
		<p class="text-xs"><a href={mark.href} class="text-chill underline">{mark.line}</a></p>
	{:else}
		<button type="button" class="text-xs text-social underline" onclick={() => (ui.open = { mediaId: media.id, phone, view, caption })}>Lead from this flyer</button>
	{/if}
{/if}
