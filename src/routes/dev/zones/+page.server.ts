// Dev only: the zone outlines built from UBOS parishes (scripts/geo/build.sh),
// for checking them by eye before any venue uses them. 404 anywhere but `vite dev`.
import { error } from '@sveltejs/kit';
import { dev } from '$app/env';
import { readFileSync } from 'node:fs';
import { shapes, within, near, type GeoCollection } from '#lib/geo/locate.js';
import type { PageServerLoad } from './$types';

type Parish = { district: string; subcounty: string; parish: string; zone: string };
const file = (f: string) => readFileSync(`data/geo/${f}`, 'utf8');

const POINTS = [{ label: 'DSTRKT24 Kampala', lat: 0.335979, lng: 32.5788914 }];
// Parishes with a question open for YSM: outlined in purple, nothing applied.
const QUESTIONS: Record<string, string> = {
	'KAMPALA|MAKINDYE|SALAAMA': 'MUNYONYO? UBOS’s own Munyonyo village point is in this parish (now MAKINDYE)',
	'KAMPALA|MAKINDYE|BUZIGA': 'MUNYONYO? a second Munyonyo point (gazetteer) is in this parish (now KABALAGALA–MUYENGA)',
	'KAMPALA|NAKAWA|KYAMBOGO': 'KYAMBOGO? the parish named Kyambogo, now BUKOTO–NTINDA',
	'WAKISO|KIRA DIVISION|KIRA': 'KIRA? Kira town’s parish, the whole of KIRA–BULINDO'
};

export const load: PageServerLoad = () => {
	if (!dev) error(404);
	const zones = JSON.parse(file('zones.geo.json')) as GeoCollection<{ zone: string }>;
	const parishes = JSON.parse(file('parishes.geo.json')) as GeoCollection<Parish>;
	const [head, ...rows] = file('parish-zones.csv').trim().split('\n');
	void head;
	const list = rows
		.map((line) => {
			const cells: string[] = [];
			let cur = '', q = false;
			for (const c of line) {
				if (c === '"') q = !q;
				else if (c === ',' && !q) (cells.push(cur), (cur = ''));
				else cur += c;
			}
			cells.push(cur);
			const [district, subcounty, parish, zone, basis] = cells;
			return { district, subcounty, parish, zone, basis };
		})
		.filter((r) => r.zone === '?');
	const zs = shapes(zones), ps = shapes(parishes);
	const points = POINTS.map((p) => ({
		...p,
		parish: within(ps, p.lat, p.lng)[0]?.properties ?? null,
		zone: within(zs, p.lat, p.lng)[0]?.properties.zone ?? null,
		lines: near(zs, p.lat, p.lng, 200).map((n) => ({ zone: n.shape.properties.zone, metres: Math.round(n.metres) }))
	}));
	const key = (p: Parish) => `${p.district}|${p.subcounty}|${p.parish}`;
	const questions = parishes.features
		.filter((f) => key(f.properties) in QUESTIONS)
		.map((f) => ({ ...f, properties: { ...f.properties, question: QUESTIONS[key(f.properties)] } }));
	return {
		zones,
		questions: { type: 'FeatureCollection' as const, features: questions },
		unsettled: { type: 'FeatureCollection' as const, features: parishes.features.filter((f) => f.properties.zone === '?') },
		parishes,
		list,
		points
	};
};
