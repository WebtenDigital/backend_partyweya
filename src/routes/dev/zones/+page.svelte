<script lang="ts">
	// Dev only. Leaflet from its CDN; the base map (OpenStreetMap tiles) is only
	// a backdrop for checking the lines by eye and can be switched off.
	import { onMount } from 'svelte';
	let { data } = $props();
	let el: HTMLDivElement;

	const COLOURS = ['#1b9e77', '#d95f02', '#7570b3', '#e7298a', '#66a61e', '#e6ab02', '#a6761d', '#1f78b4', '#b2df8a', '#fb9a99'];

	onMount(async () => {
		const css = document.createElement('link');
		css.rel = 'stylesheet';
		css.href = 'https://unpkg.com/leaflet@1.9.4/dist/leaflet.css';
		document.head.append(css);
		await new Promise((done) => {
			const s = document.createElement('script');
			s.src = 'https://unpkg.com/leaflet@1.9.4/dist/leaflet.js';
			s.onload = done;
			document.head.append(s);
		});
		const L = (window as any).L;
		const map = L.map(el, { preferCanvas: true }).setView([0.33, 32.6], 11);
		(window as any).__pwmap = map; // dev only: lets a screenshot script move the view
		const base = L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, attribution: '© OpenStreetMap contributors' }).addTo(map);
		const lines = L.geoJSON(data.parishes, { style: { color: '#555', weight: 0.6, fill: false, opacity: 0.6 } });
		const zones = L.geoJSON(data.zones, {
			style: (f: any) => ({ color: '#111', weight: 2, fillColor: COLOURS[data.zones.features.indexOf(f) % COLOURS.length], fillOpacity: 0.28 }),
			onEachFeature: (f: any, layer: any) => layer.bindTooltip(f.properties.zone, { permanent: true, direction: 'center', className: 'zone-label' })
		}).addTo(map);
		const unsettled = L.geoJSON(data.unsettled, {
			style: { color: '#c00', weight: 1, dashArray: '4 3', fillColor: '#f33', fillOpacity: 0.12 },
			onEachFeature: (f: any, layer: any) => layer.bindTooltip(`? ${f.properties.parish} · ${f.properties.subcounty}`)
		}).addTo(map);
		const questions = L.geoJSON(data.questions, {
			style: { color: '#7b2cbf', weight: 3, dashArray: '6 4', fill: false },
			onEachFeature: (f: any, layer: any) => layer.bindTooltip(f.properties.question)
		}).addTo(map);
		lines.addTo(map);
		for (const p of data.points)
			L.circleMarker([p.lat, p.lng], { radius: 6, color: '#000', fillColor: '#ff0', fillOpacity: 1, weight: 2 })
				.bindTooltip(`${p.label}: ${p.zone ?? 'no zone'} · ${p.lines.map((l: any) => `${l.zone} ${l.metres} m`).join(', ')}`, { permanent: true, direction: 'right' })
				.addTo(map);
		L.control.layers({ 'OpenStreetMap (backdrop)': base, 'No base map': L.layerGroup() }, { Zones: zones, 'Unsettled parishes (?)': unsettled, 'Open questions': questions, 'Parish lines': lines }).addTo(map);
		map.fitBounds(zones.getBounds());
	});

	const bySubcounty = $derived(
		Object.entries(
			data.list.reduce((g: Record<string, typeof data.list>, r) => (((g[`${r.district} · ${r.subcounty}`] ??= []).push(r)), g), {})
		)
	);
</script>

<svelte:head><title>Zones (dev)</title></svelte:head>

<div class="flex h-screen flex-col md:flex-row">
	<div bind:this={el} class="h-[60vh] w-full md:h-full md:flex-1"></div>
	<aside class="w-full overflow-y-auto border-l p-3 text-sm md:w-[26rem]">
		<h1 class="text-base font-semibold">Zone outlines — dev only</h1>
		<p class="text-gray-600">{data.zones.features.length} zones drawn from settled parishes · {data.list.length} parishes unsettled (“?”), dashed red on the map.</p>
		{#each data.points as p (p.label)}
			<p class="mt-2"><b>{p.label}</b> ({p.lat}, {p.lng}): {p.parish?.parish ?? 'no parish'} → <b>{p.zone ?? 'no zone'}</b>{#if p.lines.length} · lines within 200 m: {p.lines.map((l) => `${l.zone} ${l.metres} m`).join(', ')}{/if}</p>
		{/each}
		<h2 class="mt-3 font-semibold">Open questions <span class="font-normal text-gray-600">(purple, nothing applied)</span></h2>
		<ul>
			{#each data.questions.features as f (f.properties.parish)}
				<li class="ml-2"><span class="font-mono">{f.properties.parish}</span> — {f.properties.question}</li>
			{:else}
				<li class="ml-2 text-gray-600">none</li>
			{/each}
		</ul>
		<h2 class="mt-3 font-semibold">Unsettled parishes</h2>
		{#if !bySubcounty.length}<p class="ml-2 text-gray-600">none: every parish has a zone</p>{/if}
		{#each bySubcounty as [sc, rows] (sc)}
			<h3 class="mt-2 font-medium">{sc} ({rows.length})</h3>
			<ul>
				{#each rows as r (r.parish)}
					<li class="ml-2"><span class="font-mono">{r.parish}</span> — <span class="text-gray-600">{r.basis}</span></li>
				{/each}
			</ul>
		{/each}
	</aside>
</div>

<style>
	:global(.zone-label) {
		background: rgba(255, 255, 255, 0.85);
		border: 0;
		box-shadow: none;
		font: 600 10px/1.1 system-ui;
		padding: 1px 3px;
	}
</style>
