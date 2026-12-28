// "Lead from this flyer" on screen: the page provides it, each MediaView reads
// it (a handled flyer's line, or the button), and the one overlay opens beside
// the flyer. Context, not a module-level store: nothing shared across requests.
import { getContext, setContext } from 'svelte';
import { deserialize } from '$app/forms';
import { invalidateAll } from '$app/navigation';
import type { Suggestion } from '#lib/components/LineupInput.svelte';

export interface FlyerMark {
	line: string;
	href: string;
	skipped?: boolean;
	poster?: { standing: boolean; done: string | null }; // an EVIDENCE flyer: "Use as poster"
}
export interface FlyerData {
	marks: Record<string, FlyerMark>; // by media id
	own: string[]; //                     our own numbers
	venues: { id: string; name: string; zoneName: string | null }[];
	zones: string[];
	suggestions: Suggestion[];
}
/** What a collector-flyer suggestion (stage 2) fills the form with — checked against the flyer before saving. */
export interface FlyerPrefill {
	suggestionId: string;
	venueId: string | null;
	venueName: string;
	repeat: 'once' | 'weekly';
	date: string;
	startTime: string | null;
	price: string | null;
	acts: string[];
	name: string | null;
	category: string | null;
	offer: { kind: string; label: string; condition: string | null; until: string | null } | null;
}
export interface OpenFlyer {
	mediaId: string;
	phone: string;
	view: 'image' | 'pdf' | 'file';
	caption: string | null;
	prefill?: FlyerPrefill;
}

export class FlyerUi {
	open = $state<OpenFlyer | null>(null);
	notice = $state<{ message: string; href: string } | null>(null);
	busy = $state<string | null>(null); // the media id a skip / undo is saving for
	constructor(readonly data: () => FlyerData) {}

	/**
	 * Skip / undo / use as poster, posted to the page's own action. A fetch, not a <form>: the
	 * week review shows flyers inside its apply form, and forms don't nest.
	 */
	async post(action: 'skip' | 'unskip' | 'poster', mediaId: string, fields: Record<string, string> = {}) {
		const body = new FormData();
		body.set('mediaId', mediaId);
		for (const [k, v] of Object.entries(fields)) body.set(k, v);
		this.busy = mediaId;
		try {
			const res = await fetch(`?/${action}`, { method: 'POST', body, headers: { 'x-sveltekit-action': 'true' } });
			const result = deserialize(await res.text());
			if (result.type === 'failure') this.notice = { message: String(result.data?.error ?? 'The save failed. Nothing was written.'), href: '' };
			else if (result.type === 'success') {
				const done = result.data?.done as { message?: string; href?: string } | undefined;
				await invalidateAll(); // the page first, then the line saying so
				if (done?.message) this.notice = { message: done.message, href: done.href ?? '' };
			} else this.notice = { message: 'The save failed. Nothing was written.', href: '' };
		} catch {
			this.notice = { message: 'No connection — nothing was saved.', href: '' };
		} finally {
			this.busy = null;
		}
	}
}

const KEY = Symbol('flyer');
export const provideFlyer = (ui: FlyerUi) => setContext(KEY, ui);
export const flyerUi = () => getContext<FlyerUi | undefined>(KEY);
