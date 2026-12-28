// Renders a carousel from a card-list TSV and local photos — no database, no
// Storage, nothing written but the PNGs. For checking the design against a
// reference strip, and for timing.
//
//   node --import ./scripts/test-resolve.mjs scripts/render-carousel.ts <cards.tsv> <week Monday> <out dir>
//        [--cover file.jpg@fx,fy,zoom] [--credit "All Events Kampala"]
//        [--bg file.jpg@from-to@fx,fy,zoom …] [--chill dark|outline] [--sizes ig,tt]
//
// Posters can't be passed: every card with a Poster link shows UNRESOLVED,
// every blank one the grey frame.

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parseCards } from '#lib/build/carousel.js';
import { fitErrors, previewOf, renderCarousel, type PhotoIn } from '#lib/server/carousel-render.js';
import type { ChillPill, Size } from '#lib/build/carousel-design.js';

const [tsv, week, outDir, ...rest] = process.argv.slice(2);
if (!tsv || !week || !outDir) {
	console.error('usage: render-carousel.ts <cards.tsv> <week Monday> <out dir> [--cover f@fx,fy,zoom] [--credit text] [--bg f@from-to@fx,fy,zoom] [--chill dark|outline] [--sizes ig,tt]');
	process.exit(2);
}
const STATIC = resolve(import.meta.dirname, '../static');
const load = async (p: string) => {
	const b = readFileSync(join(STATIC, p));
	return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer;
};
const photo = (spec: string): PhotoIn => {
	const [file, focus = '0.5,0.5,1'] = spec.split('@');
	const [fx, fy, zoom] = focus.split(',').map(Number);
	return { bytes: new Uint8Array(readFileSync(file)), focusX: fx, focusY: fy, zoom: zoom || 1 };
};
let cover: PhotoIn | null = null;
let credit = '';
let chill: ChillPill = 'dark';
let sizes: Size[] = ['ig', 'tt'];
const backgrounds: (PhotoIn & { from: number; to: number })[] = [];
for (let i = 0; i < rest.length; i += 2) {
	const [flag, v] = [rest[i], rest[i + 1]];
	if (flag === '--cover') cover = photo(v);
	else if (flag === '--credit') credit = v;
	else if (flag === '--chill') chill = v as ChillPill;
	else if (flag === '--sizes') sizes = v.split(',') as Size[];
	else if (flag === '--bg') {
		const [file, range, focus] = v.split('@');
		const [from, to] = range.split('-').map(Number);
		backgrounds.push({ ...photo(`${file}@${focus ?? '0.5,0.5,1'}`), from, to });
	}
}

const { cards, errors } = parseCards(readFileSync(tsv, 'utf8'), week);
if (errors.length) {
	for (const e of errors) console.error(`row ${e.row}: ${e.message}`);
	process.exit(1);
}
const t0 = Date.now();
const fit = await fitErrors(cards, load);
console.log(`fit check: ${cards.length} cards in ${Date.now() - t0} ms`);
if (fit.errors.length) {
	for (const e of fit.errors) console.error(`card ${e.card + 1}: ${e.message}`);
	process.exit(1);
}
mkdirSync(outDir, { recursive: true });
const out = await renderCarousel({ cards, credit, cover, backgrounds, posters: new Map(), chill }, load, sizes);
for (const s of sizes) {
	const o = out[s]!;
	for (const f of o.files) writeFileSync(join(outDir, f.name), f.png);
	writeFileSync(join(outDir, `${s}-strip.png`), o.strip);
	writeFileSync(join(outDir, `${s}-preview.jpg`), await previewOf(o));
	const mb = o.files.map((f) => f.png.length / 1e6);
	console.log(`${s}: ${o.files.length} slides in ${o.ms} ms · largest ${Math.max(...mb).toFixed(2)} MB · solid arrows ${o.layout.solid.length}, faded ${o.layout.faded.length}`);
}
console.log(`total ${Date.now() - t0} ms → ${outDir}`);
