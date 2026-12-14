// Rendering the carousel template to PNG: satori lays out real text with the
// real fonts, resvg rasterises. No browser, no screenshots, nothing generated.
//
// The fonts are read from static/ through the app's own fetch, so the same
// path works in dev and on Vercel. If any font cannot be loaded, rendering
// fails outright: there is no substitute typeface to fall back to, by design.
// A wrong typeface is DBA drift, and it would ship silently.

import satori from 'satori';
import { Resvg } from '@resvg/resvg-js';
import { MONO, SANS, SLIDE_W, coverSlide, entrySlide } from '#lib/build/slide.js';
import type { Entry } from '#lib/build/roundup.js';

type Weight = 400 | 500 | 600 | 700 | 800 | 900;
const FONT_FILES: { name: string; weight: Weight; path: string }[] = [
	{ name: SANS, weight: 500, path: '/fonts/TT-Firs-Neue-Medium.woff' },
	{ name: SANS, weight: 700, path: '/fonts/TT-Firs-Neue-Bold.woff' },
	{ name: SANS, weight: 900, path: '/fonts/TT-Firs-Neue-Black.woff' },
	{ name: MONO, weight: 600, path: '/fonts/IBM-Plex-Mono-SemiBold.woff' }
];
const LOGO = '/brand/partyweya.png';

/** Reads a file the app serves from static/. */
export type Load = (path: string) => Promise<ArrayBuffer>;

export const loadFrom =
	(fetch: typeof globalThis.fetch): Load =>
	async (path) => {
		const res = await fetch(path);
		if (!res.ok) throw new Error(`Slide asset ${path} could not be loaded (${res.status}). Not rendering without it.`);
		return res.arrayBuffer();
	};

interface Assets {
	fonts: { name: string; weight: Weight; style: 'normal'; data: ArrayBuffer }[];
	logo: string;
}
let cached: Promise<Assets> | null = null;

async function assets(load: Load): Promise<Assets> {
	cached ??= (async () => {
		const [logo, ...data] = await Promise.all([load(LOGO), ...FONT_FILES.map((f) => load(f.path))]);
		return {
			fonts: FONT_FILES.map((f, i) => ({ name: f.name, weight: f.weight, style: 'normal' as const, data: data[i] })),
			logo: `data:image/png;base64,${Buffer.from(logo).toString('base64')}`
		};
	})().catch((e) => {
		cached = null; // a failed load is not remembered: the next request tries again
		throw e;
	});
	return cached;
}

async function png(tree: ReturnType<typeof entrySlide>, a: Assets) {
	// satori's types want a ReactNode; the plain {type, props} tree is exactly that shape.
	const svg = await satori(tree as unknown as Parameters<typeof satori>[0], { width: SLIDE_W, height: 1350, fonts: a.fonts });
	return new Resvg(svg, { fitTo: { mode: 'width', value: SLIDE_W }, font: { loadSystemFonts: false } }).render().asPng();
}

export async function renderEntry(e: Entry, line: string, load: Load) {
	const a = await assets(load);
	return png(entrySlide(e, line, a.logo), a);
}

export async function renderCover(entries: Entry[], week: string, load: Load) {
	const a = await assets(load);
	return png(coverSlide(entries, week, a.logo), a);
}
