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
}
export interface FlyerData {
	marks: Record<string, FlyerMark>; // by media id
	own: string[]; //                     our own numbers
	venues: { id: string; name: string; zoneName: string | null }[];
	zones: string[];
	suggestions: Suggestion[];
}
export interface OpenFlyer {
	mediaId: string;
	phone: string;
	view: 'image' | 'pdf' | 'file';
	caption: string | null;
}

export class FlyerUi {
	open = $state<OpenFlyer | null>(null);
	notice = $state<{ message: string; href: string } | null>(null);
	busy = $state<string | null>(null); // the media id a skip / undo is saving for
	constructor(readonly data: () => FlyerData) {}

	/**
	 * Skip / undo, posted to the page's own action. A fetch, not a <form>: the
	 * week review shows flyers inside its apply form, and forms don't nest.
	 */
	async post(action: 'skip' | 'unskip', mediaId: string, fields: Record<string, string> = {}) {
		const body = new FormData();
		body.set('mediaId', mediaId);
		for (const [k, v] of Object.entries(fields)) body.set(k, v);
		this.busy = mediaId;
		try {
			const res = await fetch(`?/${action}`, { method: 'POST', body, headers: { 'x-sveltekit-action': 'true' } });
			const result = deserialize(await res.text());
			if (result.type === 'failure') this.notice = { message: String(result.data?.error ?? 'The save failed. Nothing was written.'), href: '' };
			else if (result.type === 'success') {
				const done = result.data?.done as { message?: string } | undefined;
				await invalidateAll(); // the page first, then the line saying so
				if (done?.message) this.notice = { message: done.message, href: '' };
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
