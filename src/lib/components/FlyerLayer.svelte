<script lang="ts">
	// The page's one "Lead from this flyer" layer: the open form, and the line
	// saying what the last one did. The page provides the FlyerUi.
	import FlyerLead from '#lib/components/FlyerLead.svelte';
	import type { FlyerUi } from '#lib/inbox/flyer-ui.svelte.js';

	let { ui }: { ui: FlyerUi } = $props();
</script>

{#if ui.notice}
	<p class="fixed right-4 bottom-4 z-40 max-w-md rounded border border-chill/50 bg-panel px-3 py-2 text-sm text-fg shadow" role="status">
		{ui.notice.message}
		{#if ui.notice.href}<a href={ui.notice.href} class="ml-1 text-chill underline">open</a>{/if}
		<button type="button" class="ml-2 text-dim" aria-label="Dismiss" onclick={() => (ui.notice = null)}>×</button>
	</p>
{/if}
{#if ui.open}
	{#key ui.open.mediaId}<FlyerLead {ui} flyer={ui.open} />{/key}
{/if}
