<script lang="ts">
	import { enhance } from '$app/forms';
	import PaidEngagements from '#lib/components/PaidEngagements.svelte';
	import { invalidateAll } from '$app/navigation';
	import HomeLogo from '#lib/components/HomeLogo.svelte';
	import ThisWeek from '#lib/components/ThisWeek.svelte';
	import { DAYS } from '#lib/build/add.js';
	import { shortDate } from '#lib/build/week.js';
	import { placeResolver } from '#lib/place.js';
	import { showPhones } from '#lib/phones.js';
	import { placeName, showPin } from '#lib/pin.js';
	import PinField, { type PinPreview } from '#lib/components/PinField.svelte';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();
	const v = $derived(data.venue);
	let saving = $state(false);

	// ── Contact: saved through the venue list's own action, /venues?/contact. ──
	const ROLES = ['OWNER', 'MANAGER', 'MARKETING', 'PROMOTER', 'HOST'];
	let contactSaving = $state(false);
	let contactSaved = $state(false);
	let contactError = $state<string | null>(null);
	// svelte-ignore state_referenced_locally
	let whatsapp = $state(data.venue.whatsapp);

	// ── The venue itself: name, location, surroundings, zone. ──
	// svelte-ignore state_referenced_locally
	const place = placeResolver(data.areas);
	// svelte-ignore state_referenced_locally
	let name = $state(data.venue.name);
	// svelte-ignore state_referenced_locally
	let location = $state(data.venue.location ?? '');
	// svelte-ignore state_referenced_locally
	let areas = $state<string[]>([...data.venue.areas]);
	// svelte-ignore state_referenced_locally
	let zone = $state(data.venue.zone ?? '');
	let placing = $state(false);
	let placeForm: HTMLFormElement;

	// ── The pin: when there is one, the zone comes from it, not from the address. ──
	// svelte-ignore state_referenced_locally
	let pin = $state(showPin(data.venue.lat, data.venue.lng));
	let pinPreview = $state<PinPreview | null>(null);
	const pinned = $derived(!!pin.trim());
	const pinChanged = $derived(pin.trim() !== showPin(v.lat, v.lng));
	// What saving the new pin would do to the zone, said before it's saved.
	const pinEffect = $derived.by(() => {
		if (!pinChanged || !pinPreview) return null;
		const a = pinPreview.after;
		if (a.nearLine.length) return a.zoneName ? `Saving keeps ${a.zoneName} and asks you to pick: the pin is near the line.` : 'Saving leaves NO ZONE until you pick: the pin is near the line.';
		if (a.zoneSource === null && a.zoneName && a.zoneName !== pinPreview.at.zone)
			return `Saving keeps ${a.zoneName} for now — it was typed before the pin, which says ${pinPreview.at.zone ?? 'nowhere'}. It goes on the Pin disagrees list.`;
		if (a.zoneSource === 'OVERRIDE') return `Saving keeps ${a.zoneName} (set by hand) — the pin says ${pinPreview.at.zone}.`;
		if (a.zoneName !== (v.zone ?? null)) return a.zoneName ? `Saving sets the zone to ${a.zoneName}.` : 'Saving leaves the venue with NO ZONE.';
		return null;
	});
	// A zone chosen here is YSM's pick, even when it's the one already set (near the line).
	let picked = $state(false);
	const pickZone2 = (z: string) => ((zone = z), (picked = true), (zoneFromAddress = false), (offer = null), setTimeout(() => placeForm.requestSubmit()));

	// Empty fills itself; a zone someone chose is only ever offered a change.
	let zoneFromAddress = false; // filled from the address on this visit, so it may keep following it
	let offer = $state<{ zone: string; area: string } | null>(null);
	function readZone() {
		if (pinned) return (offer = null); // the pin decides; the address only describes
		const read = place.areasFromLocation(location);
		const z = place.zoneForAreas(read).zone;
		offer = null;
		if (!z) return; // nothing resolves: say nothing, guess nothing
		if (!zone || zoneFromAddress) {
			zone = z;
			zoneFromAddress = true;
		} else if (z !== zone) offer = { zone: z, area: read[0] };
	}
	const pickZone = () => ((zoneFromAddress = false), (offer = null), (picked = true));

	// Surroundings: from the vocabulary only — a free-text area is how the zone map breaks.
	let areaDraft = $state('');
	let areaError = $state<string | null>(null);
	function addArea() {
		const a = place.canonical(areaDraft);
		if (!areaDraft.trim()) return;
		if (!a) {
			areaError = `“${areaDraft.trim()}” isn’t in the area vocabulary — pick one from the list.`;
			return;
		}
		if (!areas.includes(a)) areas.push(a);
		areaDraft = '';
		areaError = null;
	}
	const touches = $derived(place.zoneForAreas(areas).alsoTouches.filter((z) => z !== zone));

	// On save: only the FIRST surrounding is compared with the zone. The rest are
	// allowed to cross a boundary, and are shown as "also touches", not flagged.
	let mismatch = $state<{ area: string; zone: string } | null>(null);
	let keptFor = ''; // "Keep" said for this first-area/zone pair
	const firstZone = () => (areas[0] ? place.zoneForAreas([areas[0]]).zone : null);
	function resolveMismatch(use: boolean) {
		if (use && mismatch) zone = mismatch.zone;
		else keptFor = `${areas[0]}|${zone}`;
		mismatch = null;
		placeForm.requestSubmit();
	}
</script>

<svelte:head><title>{v.name}</title></svelte:head>

<div class="min-h-screen bg-ink text-fg">
	<header class="flex flex-wrap items-end justify-between gap-4 border-b border-line px-4 py-6 sm:px-6">
		<div class="flex items-center gap-5">
			<HomeLogo week={data.currentWeek} />
			<div>
				<p class="font-mono text-[11px] tracking-[0.2em] text-dim uppercase">
					{[v.zone ?? 'NO ZONE', v.division].filter(Boolean).join(' · ')}
				</p>
				<h1 class="mt-1 text-2xl font-semibold tracking-tight">{v.name}</h1>
				{#if v.location}<p class="text-sm text-dim">{v.location}</p>{/if}
			</div>
		</div>
		<nav class="flex flex-wrap gap-2 text-sm">
			{#if v.phone}
				<a href="/calls/{v.id}" class="btn">Log a call</a>
			{:else}
				<!-- The list's own status: no number, nothing to dial. -->
				<button type="button" class="btn cursor-not-allowed opacity-50" disabled title="Save a number first">Log a call · no number</button>
			{/if}
			<a href="/add?venue={v.id}" class="btn">+ Add a night</a>
			<a href="/venues" class="btn">All venues</a>
			<ThisWeek />
		</nav>
	</header>

	<div class="grid gap-6 px-4 py-5 sm:px-6 lg:grid-cols-[minmax(0,1fr)_300px]">
		<main class="min-w-0 space-y-4">
			<form
				method="POST"
				action="?/place"
				class="panel space-y-3"
				bind:this={placeForm}
				use:enhance={({ cancel }) => {
					const z = pinned ? null : firstZone(); // with a pin, the zone is the pin's
					if (z && z !== zone && keptFor !== `${areas[0]}|${zone}`) {
						mismatch = { area: areas[0], zone: z };
						cancel();
						return;
					}
					placing = true;
					return async ({ update }) => {
						await update({ reset: false });
						placing = false;
						zoneFromAddress = false;
						if (!form?.placeError) ((pin = showPin(data.venue.lat, data.venue.lng)), (picked = false));
					};
				}}
			>
				<input type="hidden" name="updatedAt" value={v.updatedAt} />
				<input type="hidden" name="areasSent" value="1" />
				{#if picked}<input type="hidden" name="zonePicked" value="1" />{/if}
				{#each areas as a (a)}<input type="hidden" name="areas" value={a} />{/each}
				<h2 class="panel-title">The venue</h2>
				<p class="text-xs text-dim">Public, like the venue’s name and zone. Renaming keeps its id: <span class="font-mono">{v.id}</span>.</p>
				<div class="grid gap-3 sm:grid-cols-[minmax(0,1fr)_minmax(0,1.4fr)_200px]">
					<label class="field"><span>Name</span><input name="name" class="input h-11" required bind:value={name} /></label>
					<label class="field"><span>Location</span>
						<input name="location" class="input h-11" placeholder="The address, as the venue would give it" bind:value={location} oninput={readZone} />
					</label>
					<label class="field"><span>Zone</span>
						<select name="zoneName" class="input h-11 font-mono text-xs {zone ? '' : 'text-social'}" bind:value={zone} onchange={pickZone}>
							<option value="">NO ZONE</option>
							{#each data.zones as z (z)}<option value={z}>{z}</option>{/each}
						</select>
					</label>
				</div>
				<PinField name="pin" bind:value={pin} venueId={v.id} bind:preview={pinPreview} />
				{#if pinEffect}<p class="text-sm text-social">{pinEffect}</p>{/if}
				{#if !pinChanged && v.nearLine.length}
					<div class="flex flex-wrap items-center gap-2 rounded-md border border-social/60 bg-social/5 px-3 py-2 text-sm">
						<span><strong>Near the line:</strong> <span class="font-mono text-xs">{v.nearLine.join(' or ')}</span>{v.zone ? ` · set to ${v.zone}` : ''}. Which is it?</span>
						{#each v.nearLine as z (z)}<button type="button" class="btn h-9" disabled={placing} onclick={() => pickZone2(z)}>{z}</button>{/each}
					</div>
				{:else if !pinChanged && v.pinDisagrees}
					<div class="flex flex-wrap items-center gap-2 rounded-md border border-social/60 bg-social/5 px-3 py-2 text-sm">
						<span><strong>Pin disagrees:</strong> <span class="font-mono text-xs">{v.zone ?? 'NO ZONE'}</span> <span class="text-dim">(typed before the pin)</span> → pin says <span class="font-mono text-xs">{v.pinZone ?? 'nowhere: it’s outside every district'}</span></span>
						{#if v.pinZone}<button type="button" class="btn h-9" disabled={placing} onclick={() => pickZone2(v.pinZone!)}>Use {v.pinZone}</button>{/if}
					</div>
				{:else if !pinChanged && v.zoneSource === 'OVERRIDE' && v.pinZone !== v.zone}
					<p class="flex flex-wrap items-center gap-2 text-sm">
						<span>pin says <strong class="font-mono text-xs">{v.pinZone ?? 'nowhere'}</strong> · set to <strong class="font-mono text-xs">{v.zone ?? 'NO ZONE'}</strong></span>
						{#if v.pinZone}<button type="button" class="btn h-9" disabled={placing} onclick={() => pickZone2(v.pinZone!)}>Use {v.pinZone}</button>{/if}
					</p>
				{/if}
				{#if pinPreview?.surrounding && areas[0] !== pinPreview.surrounding.area}
					<p class="flex flex-wrap items-center gap-2 text-sm">
						<span class="text-dim">The pin is in {placeName(pinPreview.at.parish ?? '')} parish.</span>
						<button type="button" class="btn h-9" onclick={() => (areas = [pinPreview!.surrounding!.area, ...areas.filter((a) => a !== pinPreview!.surrounding!.area)])}>
							{areas.includes(pinPreview.surrounding.area) ? `Make ${pinPreview.surrounding.area} the first surrounding` : `Add ${pinPreview.surrounding.area} as the first surrounding`}
						</button>
					</p>
				{/if}
				{#if offer}
					<p class="flex flex-wrap items-center gap-2 text-sm">
						<span>This address reads as <strong class="font-mono text-xs">{offer.zone}</strong> <span class="text-dim">(from “{offer.area}”)</span></span>
						<button type="button" class="btn h-9" onclick={() => ((zone = offer!.zone), (offer = null))}>Use it</button>
						<button type="button" class="btn h-9" onclick={() => (offer = null)}>Ignore</button>
					</p>
				{/if}

				<div class="field">
					<span>Surroundings <span class="font-normal normal-case text-dim">— what’s around the venue, not where it is. The first one is the zone’s anchor.</span></span>
					<div class="flex flex-wrap items-center gap-1.5">
						{#each areas as a, i (a)}
							<span class="inline-flex h-9 items-center gap-1 rounded-md border px-2 text-sm {i === 0 ? 'border-chill/60' : 'border-line'}">
								{a}
								<button type="button" class="px-1 text-dim hover:text-energy" aria-label="Remove {a}" onclick={() => areas.splice(i, 1)}>×</button>
							</span>
						{/each}
						<input
							class="input h-9 w-48"
							list="area-vocabulary"
							placeholder={areas.length ? 'add another' : 'add an area'}
							bind:value={areaDraft}
							oninput={() => (areaError = null)}
							onchange={addArea}
							onkeydown={(e) => {
								if (e.key === 'Enter') {
									e.preventDefault();
									addArea();
								}
							}}
							aria-label="Add a surrounding area"
						/>
						<datalist id="area-vocabulary">
							{#each data.areas as a (a.area)}<option value={a.area}></option>{/each}
						</datalist>
					</div>
					{#if areaError}<p class="text-xs text-energy">{areaError}</p>{/if}
					{#if touches.length}<p class="text-xs text-dim">also touches {touches.join(', ')}</p>{/if}
				</div>

				{#if mismatch}
					<div class="flex flex-wrap items-center gap-2 rounded-md border border-social/60 bg-social/5 px-3 py-2 text-sm">
						<span>
							{mismatch.area} is in <strong class="font-mono text-xs">{mismatch.zone}</strong>,
							{#if zone}but this venue is set to <strong class="font-mono text-xs">{zone}</strong>.{:else}and this venue has no zone.{/if}
						</span>
						<button type="button" class="btn h-9" onclick={() => resolveMismatch(true)}>Use {mismatch.zone}</button>
						<button type="button" class="btn h-9" onclick={() => resolveMismatch(false)}>{zone ? `Keep ${zone}` : 'Leave it empty'}</button>
					</div>
				{/if}
				{#if form?.placeError}<p class="text-sm text-energy">{form.placeError}</p>{/if}
				<div class="flex items-center gap-3">
					<button class="btn-primary h-11" disabled={placing}>{placing ? 'Saving…' : 'Save venue'}</button>
					{#if form?.placed}<span class="text-sm text-vetted">Saved ✓</span>{/if}
				</div>
			</form>

			<form
				method="POST"
				action="?/facts"
				class="panel space-y-3"
				use:enhance={() => {
					saving = true;
					return async ({ update }) => {
						await update({ reset: false });
						saving = false;
					};
				}}
			>
				<input type="hidden" name="updatedAt" value={v.updatedAt} />
				<h2 class="panel-title">Venue facts</h2>
				<p class="text-xs text-dim">The same on their Tuesday as their Saturday. Public, like the venue’s name and zone.</p>
				<div class="grid gap-3 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_160px]">
					<label class="field"><span>Dress code</span><input name="dressCode" class="input h-11" placeholder="Smart casual, no slippers" value={v.dressCode ?? ''} /></label>
					<label class="field"><span>Parking</span><input name="parkingNote" class="input h-11" placeholder="Secure parking behind the building" value={v.parkingNote ?? ''} /></label>
					<label class="field"><span>Serves food</span>
						<select name="hasFood" class="input h-11" value={v.hasFood == null ? '' : v.hasFood ? 'yes' : 'no'}>
							<option value="">not known</option><option value="yes">yes</option><option value="no">no</option>
						</select>
					</label>
				</div>
				{#if form?.error}<p class="text-sm text-energy">{form.error}</p>{/if}
				<div class="flex items-center gap-3">
					<button class="btn-primary h-11" disabled={saving}>{saving ? 'Saving…' : 'Save facts'}</button>
					{#if form?.saved}<span class="text-sm text-vetted">Saved ✓</span>{/if}
				</div>
			</form>

			{#if data.mismatches.length || data.register.judged || data.register.guess || data.readings.length}
				<section class="panel space-y-2 text-sm">
					<h2 class="panel-title">From visits</h2>
					<p class="text-xs">
						Register:
						{#if data.register.judged}<strong>judged {data.register.judged.replace('_', '-').toLowerCase()}</strong>{data.register.judgedAt ? ` (${shortDate(data.register.judgedAt)})` : ''}{:else}<span class="text-dim">never judged in the room</span>{/if}
						{#if data.register.guess}<span class="text-dim"> · guess from question 6: {data.register.guess.replace('_', '-').toLowerCase()}{data.register.guessAt ? ` (${shortDate(data.register.guessAt)})` : ''}</span>{/if}
					</p>
					{#if data.readings.length}
						<p class="font-mono text-[10px] tracking-wider text-social uppercase">Question 6, against the room</p>
						<ul class="space-y-0.5 text-xs">
							{#each data.readings as r (r.id)}
								<li class={r.reading!.verdict === 'held' ? 'text-dim' : ''}><span class="font-mono text-dim">{shortDate(r.date)}</span> · {r.eventName} · {r.reading!.text}</li>
							{/each}
						</ul>
					{/if}
					{#if data.mismatches.length}
						<p class="font-mono text-[10px] tracking-wider text-social uppercase">What the register said, and what was true</p>
						<ul class="space-y-0.5 text-xs">
							{#each data.mismatches as m (m.id)}
								{#each m.mismatches as line (line)}<li><span class="font-mono text-dim">{shortDate(m.date)}</span> · {m.eventName} · {line}</li>{/each}
							{/each}
						</ul>
					{/if}
				</section>
			{/if}

			<section class="panel">
				<h2 class="panel-title mb-3">Standing nights <span class="font-normal text-dim normal-case">— open one to edit it and its offers</span></h2>
				{#if data.residencies.length === 0}<p class="text-sm text-dim">None.</p>{/if}
				<ul class="divide-y divide-line">
					{#each data.residencies as r (r.id)}
						<li><a href="/residencies/{r.id}" class="flex h-11 items-center justify-between text-sm hover:text-chill">
							<span>{r.eventName}{#if !r.active} <span class="text-energy/80">(stopped — {r.stoppedReason ?? 'no reason recorded'})</span>{/if}</span>
							<span class="font-mono text-xs text-dim">{DAYS[r.dayOfWeek]} · {r.startTime ?? 'no time'}</span>
						</a></li>
					{/each}
				</ul>
			</section>

			{#if data.occurrences.length}
				<section class="panel">
					<h2 class="panel-title mb-3">Coming up</h2>
					<ul class="divide-y divide-line">
						{#each data.occurrences as o (o.id)}
							<li><a href="/occurrences/{o.id}" class="flex h-11 items-center justify-between text-sm hover:text-chill">
								<span>{o.eventName}</span><span class="font-mono text-xs text-dim">{shortDate(o.date)} · {o.status.toLowerCase()}</span>
							</a></li>
						{/each}
					</ul>
				</section>
			{/if}
			<PaidEngagements items={data.engagements} today={data.today} />
		</main>

		<aside class="space-y-4">
			<form
				method="POST"
				action="/venues?/contact"
				class="panel space-y-3"
				use:enhance={() => {
					contactSaving = true;
					contactSaved = false;
					contactError = null;
					return async ({ result }) => {
						if (result.type === 'success') {
							await invalidateAll(); // fresh updatedAt for every form, and "Log a call" goes live
							contactSaved = true;
						} else {
							contactError = (result.type === 'failure' && (result.data?.error as string)) || 'The save failed. Nothing was written.';
						}
						contactSaving = false;
					};
				}}
			>
				<input type="hidden" name="id" value={v.id} />
				<input type="hidden" name="updatedAt" value={v.updatedAt} />
				<h3 class="panel-title">Contact</h3>
				<label class="field"><span>Numbers <span class="font-normal normal-case text-dim">— in the order to try them; paste two as “0773814441 / 0703944142”</span></span>
					<input name="phone" type="tel" inputmode="tel" autocomplete="off" class="input h-11 font-mono {v.phone ? '' : 'placeholder:text-social'}" placeholder="no number" value={showPhones(v.phones)} />
				</label>
				<label class="flex h-9 items-center gap-2 text-sm">
					<input type="hidden" name="whatsapp" value={whatsapp ? 'true' : 'false'} />
					<input type="checkbox" class="size-5" bind:checked={whatsapp} />
					{v.phone ? `${v.phone} is on WhatsApp` : 'On WhatsApp'}
				</label>
				<label class="field"><span>Ask for</span><input name="contactName" class="input h-11" placeholder="—" value={v.contactName ?? ''} /></label>
				<label class="field"><span>Role</span>
					<select name="contactRole" class="input h-11" value={v.contactRole ?? ''}>
						<option value="">—</option>
						{#each ROLES as r (r)}<option value={r}>{r}</option>{/each}
					</select>
				</label>
				<dl class="font-mono text-xs">
					<div class="flex justify-between"><dt>Last called</dt><dd class={v.lastContacted ? '' : 'text-social'}>{v.lastContacted ? shortDate(v.lastContacted) : 'never'}</dd></div>
				</dl>
				{#if contactError}<p class="text-sm text-energy">{contactError}</p>{/if}
				<div class="flex items-center gap-3">
					<button class="btn-primary h-11" disabled={contactSaving}>{contactSaving ? 'Saving…' : 'Save contact'}</button>
					{#if contactSaved}<span class="text-sm text-vetted">Saved ✓</span>{/if}
				</div>
				<p class="text-xs text-dim">Saving a number here is not a call — the call queue is untouched.</p>
			</form>
		</aside>
	</div>
</div>
