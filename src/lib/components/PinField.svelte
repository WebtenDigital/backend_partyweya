<script lang="ts" module>
	export type PinPreview = {
		ok: true;
		lat: number;
		lng: number;
		how: string;
		note?: string;
		at: { zone: string | null; parish: string | null; district: string | null; candidates: string[]; lines: { zone: string; metres: number }[] };
		nearLineMetres: number;
		after: { zoneName: string | null; zoneSource: 'COMPUTED' | 'OVERRIDE' | null; nearLine: string[] };
		surrounding: { area: string; zoneName: string } | null;
		sketch: { radius: number; near: number; zones: { zone: string; d: string; at: [number, number] | null }[]; parishes: { name: string; d: string }[] };
	};
</script>

<script lang="ts">
	// The Pin field, on the venue page and on /add: paste a Google Maps link, a Plus
	// Code or "lat, lng", and see the zone it resolves to — and a sketch of the zone
	// lines around it — before saving. The server reads it again on save.
	import { onMount } from 'svelte';
	import { PUBLIC_GOOGLE_MAPS_EMBED_KEY } from '$app/env/public';
	import { embedLink, mapsLink, placeName as title } from '#lib/pin.js';

	let {
		name,
		value = $bindable(''),
		venueId = null,
		preview = $bindable(null)
	}: { name: string; value?: string; venueId?: string | null; preview?: PinPreview | null } = $props();

	let error = $state<string | null>(null);
	let busy = $state(false);
	let timer: ReturnType<typeof setTimeout> | undefined;
	let asked = 0;

	async function resolve() {
		const q = value.trim();
		const ask = ++asked;
		if (!q) return ((preview = null), (error = null));
		busy = true;
		try {
			const res = await fetch(`/api/pin?q=${encodeURIComponent(q)}${venueId ? `&venue=${encodeURIComponent(venueId)}` : ''}`);
			const body = await res.json();
			if (ask !== asked) return; // a later keystroke has its own answer coming
			if (body.ok === true) ((preview = body), (error = null));
			else ((preview = null), (error = body.error ?? 'That pin doesn’t read.'));
		} catch {
			if (ask === asked) error = 'Couldn’t check the pin just now — it’s checked again on save.';
		} finally {
			if (ask === asked) busy = false;
		}
	}
	const later = () => (clearTimeout(timer), (timer = setTimeout(resolve, 350)));
	onMount(() => void (value.trim() && resolve()));

	const near = $derived(preview && preview.at.candidates.length > 1 ? preview.at : null);
	const embed = $derived(preview ? embedLink(preview.lat, preview.lng, PUBLIC_GOOGLE_MAPS_EMBED_KEY) : null);
</script>

<div class="field">
	<span>Pin <span class="font-normal normal-case text-dim">— a Google Maps link, a Plus Code, or “lat, lng”. The zone comes from it.</span></span>
	<input {name} class="input h-11 font-mono text-xs" autocomplete="off" placeholder="https://maps.app.goo.gl/… · 8HPH+9C Kampala · 0.33598, 32.57889" bind:value oninput={later} onchange={resolve} />
	{#if error}
		<p class="text-xs text-energy">{error}</p>
	{:else if busy && !preview}
		<p class="text-xs text-dim">Reading the pin…</p>
	{:else if preview}
		<div class="flex flex-wrap items-start gap-3">
			<svg viewBox="{-preview.sketch.radius} {-preview.sketch.radius} {preview.sketch.radius * 2} {preview.sketch.radius * 2}" class="size-48 shrink-0 rounded-md border border-line bg-ink" role="img" aria-label="Zone lines around the pin">
				{#each preview.sketch.parishes as p (p.name + p.d.length)}
					<path d={p.d} fill="none" stroke="currentColor" class="text-line" stroke-width="6" stroke-dasharray="20 14" />
				{/each}
				{#each preview.sketch.zones as z (z.zone)}
					<path d={z.d} fill={z.zone === preview.at.zone ? 'currentColor' : 'none'} fill-opacity="0.14" stroke="currentColor" class={z.zone === preview.at.zone ? 'text-chill' : 'text-dim'} stroke-width="14" />
				{/each}
				{#each preview.sketch.zones as z (z.zone)}
					{#if z.at}<text x={z.at[0]} y={z.at[1]} text-anchor="middle" font-size="150" fill="currentColor" class="text-dim font-mono">{z.zone}</text>{/if}
				{/each}
				<circle r={preview.sketch.near} fill="none" stroke="currentColor" class={near ? 'text-social' : 'text-dim'} stroke-width="8" stroke-dasharray="16 12" />
				<circle r="34" fill="currentColor" class="text-energy" />
			</svg>
			<div class="min-w-0 space-y-1 text-sm">
				{#if !preview.at.zone}
					<p class="text-energy">This pin is outside every district on the map — it places nothing. Check it.</p>
				{:else if near}
					<p>
						<strong class="text-social">Near the line:</strong>
						<span class="font-mono text-xs">{near.candidates.join(' or ')}</span>
						<span class="text-dim">— {near.lines.map((l) => `${l.metres} m from ${l.zone}`).join(', ')}. Pick the zone yourself.</span>
					</p>
				{:else}
					<p>→ <strong class="font-mono text-xs">{preview.at.zone}</strong></p>
				{/if}
				<p class="text-xs text-dim">
					{[preview.at.parish && `${title(preview.at.parish)} parish`, preview.at.district && title(preview.at.district)].filter(Boolean).join(' · ') || 'no parish'}
					· from {preview.how}
				</p>
				{#if preview.note}<p class="text-xs text-social">{preview.note}</p>{/if}
				<a class="text-xs text-chill underline" href={mapsLink(preview.lat, preview.lng)} target="_blank" rel="noopener noreferrer">{preview.lat}, {preview.lng} · open in Google Maps ↗</a>
			</div>
		</div>
		{#if embed}
			<iframe title="Google map of the pin" src={embed} class="h-64 w-full max-w-xl rounded-md border border-line" loading="lazy" referrerpolicy="strict-origin-when-cross-origin" allowfullscreen></iframe>
		{/if}
	{/if}
</div>
