// "Lead from this flyer" on screen: the page provides it, each MediaView reads
// it (a handled flyer's line, or the button), and the one overlay opens beside
// the flyer. Context, not a module-level store: nothing shared across requests.
import { getContext, setContext } from 'svelte';
import type { Suggestion } from '#lib/components/LineupInput.svelte';

export interface FlyerMark {
	line: string;
	href: string;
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
	constructor(readonly data: () => FlyerData) {}
}

const KEY = Symbol('flyer');
export const provideFlyer = (ui: FlyerUi) => setContext(KEY, ui);
export const flyerUi = () => getContext<FlyerUi | undefined>(KEY);
