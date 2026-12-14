<script lang="ts">
	// The "Inbox" header button: WhatsApp messages not yet reviewed. No badge at
	// zero; none either when the count couldn't be read (the inbox not set up yet).
	import { page } from '$app/state';

	const n = $derived((page.data.inboxUnreviewed as number | null | undefined) ?? 0);
</script>

<a href="/inbox" class="btn inline-flex items-center gap-2" title={n ? `${n} WhatsApp message${n === 1 ? '' : 's'} not reviewed` : undefined}>
	Inbox
	{#if n > 0}
		<span class="rounded-full bg-social px-1.5 py-0.5 font-mono text-[11px] leading-none font-semibold text-ink" aria-label="{n} unreviewed">{n}</span>
	{/if}
</a>
<a href="/inbox/week" class="btn inline-flex items-center" title="Settle each act’s and venue’s week from their replies">Week review</a>
