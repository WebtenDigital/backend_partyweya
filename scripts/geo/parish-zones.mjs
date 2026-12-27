// Parish → zone, from the decisions already made: the area → zone map
// (data/partyweya_area_zone_map.csv), the division each zone sits in
// (data/0_zone.csv, as in the Zone table) and YSM's rulings on the rest
// (data/geo/zone-decisions.csv). Never a guess: a parish is settled when YSM
// ruled on it, or when its own name is an area of the map *and* that area's
// division is the parish's own division. Everything else is "?" with what is
// known about it.
//
//   node scripts/geo/parish-zones.mjs <parishes.csv> <join.csv>  > data/geo/parish-zones.csv
//   (build.sh runs it; join.csv is key,zone for joining the zone onto the outlines)
//
// The input has district, county, subcounty, parish (UBOS 2016 parishes).
import { readFileSync, writeFileSync } from 'node:fs';

const csv = (text) => {
	const [head, ...rows] = text.trim().split(/\r?\n/).map(splitCsv);
	return rows.map((r) => Object.fromEntries(head.map((h, i) => [h, r[i] ?? ''])));
};
function splitCsv(line) {
	const out = [];
	let cur = '', q = false;
	for (let i = 0; i < line.length; i++) {
		const c = line[i];
		if (q) {
			if (c === '"' && line[i + 1] === '"') (cur += '"'), i++;
			else if (c === '"') q = false;
			else cur += c;
		} else if (c === '"') q = true;
		else if (c === ',') out.push(cur), (cur = '');
		else cur += c;
	}
	out.push(cur);
	return out;
}
const cell = (s) => (/[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s);

const parishes = csv(readFileSync(process.argv[2], 'utf8'));
const areas = csv(readFileSync(new URL('../../data/partyweya_area_zone_map.csv', import.meta.url), 'utf8'));
const zones = csv(readFileSync(new URL('../../data/0_zone.csv', import.meta.url), 'utf8'));
const decisions = csv(readFileSync(new URL('../../data/geo/zone-decisions.csv', import.meta.url), 'utf8'));

// What each zone's division means in UBOS units. This reading is the one
// judgement here, so it is written out: Kampala's five divisions are
// sub-counties; a municipality (MC) is a county; a town council (TC) is a
// sub-county; "Mukono" is the district, because its areas include rural
// sub-counties (Kasawo, Mpunge, Nakisunga) and Nakifuma county.
const SCOPES = {
	'Kampala Central': (p) => p.district === 'KAMPALA' && p.subcounty === 'CENTRAL',
	Nakawa: (p) => p.district === 'KAMPALA' && p.subcounty === 'NAKAWA',
	Kawempe: (p) => p.district === 'KAMPALA' && p.subcounty === 'KAWEMPE',
	Rubaga: (p) => p.district === 'KAMPALA' && p.subcounty === 'RUBAGA',
	Makindye: (p) => p.district === 'KAMPALA' && p.subcounty === 'MAKINDYE',
	'Kira MC': (p) => p.county === 'KIRA MUNICIPALITY',
	'Nansana MC': (p) => p.county === 'NANSANA MUNICIPALITY',
	'Kasangati TC': (p) => p.subcounty === 'KASANGATI TOWN COUNCIL',
	'Makindye-Ssabagabo MC': (p) => p.county === 'SSABAGABO-MAKINDYE MUNICIPALITY',
	'Katabi / Kajjansi TC': (p) => p.subcounty === 'KATABI TOWN COUNCIL' || p.subcounty === 'KAJJANSI TOWN COUNCIL',
	'Entebbe MC': (p) => p.county === 'ENTEBBE MUNICIPALITY',
	'Kyengera TC': (p) => p.subcounty === 'KYENGERA TOWN COUNCIL',
	Mukono: (p) => p.district === 'MUKONO',
	// WAKISO (YSM, 27 Dec 2026): Wakiso town council and the rural sub-counties
	// outside every other town zone, islands (Bussi) included.
	Wakiso: (p) =>
		p.district === 'WAKISO' &&
		['WAKISO TOWN COUNCIL', 'KAKIRI', 'KAKIRI TOWN COUNCIL', 'MASULITA', 'MASULITA TOWN COUNCIL', 'KASANJE', 'WAKISO', 'NAMAYUMBA', 'NAMAYUMBA TOWN COUNCIL', 'MENDE', 'BUSSI'].includes(p.subcounty),
	'Outside Kampala region': () => false // UPCOUNTRY: none of these three districts
};
for (const z of zones) if (!(z.division in SCOPES)) throw new Error(`No UBOS reading for zone ${z.name}'s division "${z.division}"`);
const divisionOf = new Map(zones.map((z) => [z.name, z.division]));
// A retired zone (active FALSE: KIRA–BULINDO) takes no parish and is offered nowhere.
const retired = new Set(zones.filter((z) => z.active.toUpperCase() !== 'TRUE').map((z) => z.name));

// YSM's rulings, most specific first: a parish (district|sub-county|parish), a
// sub-county (district|sub-county), a whole division as SCOPES reads it. A
// ruling that names no parish or no zone stops the build: a typo must not
// quietly leave parishes unsettled.
const keyOf = (p) => `${p.district}|${p.subcounty}|${p.parish}`;
const RANK = { parish: 0, subcounty: 1, division: 2 };
for (const d of decisions) {
	if (!(d.scope in RANK)) throw new Error(`zone-decisions.csv: unknown scope "${d.scope}"`);
	if (!divisionOf.has(d.zone)) throw new Error(`zone-decisions.csv: "${d.zone}" isn't a zone in data/0_zone.csv`);
	if (retired.has(d.zone)) throw new Error(`zone-decisions.csv: "${d.zone}" is retired`);
	if (d.scope === 'division' && !(d.match in SCOPES)) throw new Error(`zone-decisions.csv: no UBOS reading for division "${d.match}"`);
}
const ruling = (p) => {
	const all = decisions
		.filter((d) =>
			d.scope === 'parish' ? d.match === keyOf(p) : d.scope === 'subcounty' ? d.match === `${p.district}|${p.subcounty}` : SCOPES[d.match](p)
		)
		.sort((a, b) => RANK[a.scope] - RANK[b.scope]);
	// Two equally specific rulings that disagree (overlapping divisions): stop, don't pick one.
	const tied = all.filter((d) => d.scope === all[0]?.scope && d.zone !== all[0].zone);
	if (tied.length) throw new Error(`zone-decisions.csv: ${keyOf(p)} has rulings that disagree: ${[all[0], ...tied].map((d) => `${d.match} → ${d.zone}`).join(', ')}`);
	return all[0];
};
const ruled = new Set();

// Names: case and punctuation dropped; doubled letters folded (Luganda spellings
// vary: Nateete/NATETE, Kyaliwajjala/KYALIWAJALA, Buwate/BUWAATE).
const fold = (s) => s.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]/g, '').replace(/(.)\1+/g, '$1');
// Spellings folding can't reach, each the same place under another spelling.
const ALIAS = { [fold('CIVIC CENTER')]: 'Civic Centre', [fold('NAJJANANKUBI')]: 'Najjanankumbi' };
// A parish named after an area plus a qualifier: KOLOLO II, NSAMBYA ESTATE, NANSANA EAST WARD.
const QUALIFIER = /\s+(I|II|III|IV|V|A|B|WARD|CENTRAL|ESTATE|RAILWAY|POLICE BARRACKS|INSTITUTION|PRISONS|UNIVERSITY|NORTH|SOUTH|EAST|WEST)$/;
const strip = (s) => {
	let t = s.trim().replace(/\s+/g, ' ');
	while (QUALIFIER.test(t)) t = t.replace(QUALIFIER, '');
	return t;
};

const byName = new Map();
for (const a of areas) {
	const k = fold(a.area);
	byName.set(k, [...(byName.get(k) ?? []), a]);
}
const areaHits = (name) => {
	const k = fold(name);
	return byName.get(k) ?? (ALIAS[k] ? byName.get(fold(ALIAS[k])) : undefined) ?? [];
};

const used = new Set();
const out = [['district', 'sub-county', 'parish', 'zone', 'basis']];
for (const p of parishes) {
	const scoped = (a) => SCOPES[a.division_or_district]?.(p);
	// The parish's name, or each part of a joined one (KANSANGA-MUYENGA, KISOZI/KITEMU).
	const parts = p.parish.split(/[-/]/).map(strip).filter(Boolean);
	const hits = parts.flatMap((part) => areaHits(part).map((a) => ({ part, a })));
	const here = hits.filter((h) => scoped(h.a));
	const elsewhere = hits.filter((h) => !scoped(h.a));
	const zonesHere = [...new Set(here.map((h) => h.a.zone))];

	let zone = '?';
	const basis = [];
	if (zonesHere.length === 1) {
		zone = zonesHere[0];
		for (const h of here) used.add(h.a.area);
		const how = here.map((h) => `area "${h.a.area}"${fold(h.part) === fold(h.a.area) ? '' : ` (spelt ${h.part})`}`);
		basis.push(`${[...new Set(how)].join(' + ')}, ${zone} in ${divisionOf.get(zone)}`);
		if (parts.some((part) => !areaHits(part).length)) basis.push(`not an area: ${parts.filter((part) => !areaHits(part).length).join(', ')}`);
	} else if (zonesHere.length > 1) {
		basis.push(`names areas in different zones: ${here.map((h) => `${h.a.area} → ${h.a.zone}`).join(', ')}`);
	} else {
		const inScope = zones.filter((z) => !retired.has(z.name) && SCOPES[z.division](p)).map((z) => z.name);
		if (inScope.length === 1) basis.push(`no area of this name; the only zone for ${divisionOf.get(inScope[0])} is ${inScope[0]}`);
		else if (inScope.length > 1) basis.push(`no area of this name; ${divisionOf.get(inScope[0])} holds ${inScope.join(' / ')}`);
		else basis.push(`outside every zone's division`);
	}
	for (const h of elsewhere) basis.push(`"${h.part}" is also area "${h.a.area}" → ${h.a.zone} (${h.a.division_or_district}), another division`);
	const sc = strip(p.subcounty.replace(/\s+(TOWN COUNCIL|DIVISION|MUNICIPALITY)$/, ''));
	if (zone === '?') for (const a of areaHits(sc).filter(scoped)) basis.push(`its sub-county is named after area "${a.area}" → ${a.zone}`);
	const r = ruling(p);
	if (r) {
		ruled.add(r);
		const what = r.scope === 'division' ? `every parish of ${r.match}` : r.scope === 'subcounty' ? `sub-county ${r.match}` : 'this parish';
		const was = zone === '?' ? '' : zone === r.zone ? ' (its name agrees)' : ` (overrides ${zone} from its name)`;
		basis.unshift(`${r.decided}: ${what} → ${r.zone}${was}${r.note ? ` — ${r.note}` : ''}`);
		zone = r.zone;
	}
	// Zones nest in divisions, except where YSM ruled otherwise: say so on the row.
	// (UPCOUNTRY is everything outside the zones; it has no division to cross.)
	if (zone !== '?' && zone !== 'UPCOUNTRY' && !SCOPES[divisionOf.get(zone)](p)) basis.push(`crosses a division: ${zone} is in ${divisionOf.get(zone)}, UBOS has this parish in ${p.county} / ${p.subcounty}`);
	out.push([p.district, p.subcounty, p.parish, zone, basis.join('; ')]);
}
process.stdout.write(out.map((r) => r.map(cell).join(',')).join('\n') + '\n');
if (process.argv[3]) writeFileSync(process.argv[3], ['key,zone', ...out.slice(1).map((r) => [r.slice(0, 3).join('|'), r[3]].map(cell).join(','))].join('\n') + '\n');

for (const d of decisions) if (!ruled.has(d)) throw new Error(`zone-decisions.csv: ${d.scope} "${d.match}" matches no parish`);
const settled = out.slice(1).filter((r) => r[3] !== '?').length;
console.error(`${out.length - 1} parishes: ${settled} settled, ${out.length - 1 - settled} "?"`);
const zonesWith = new Set(out.slice(1).map((r) => r[3]));
console.error(`zones with no settled parish: ${zones.map((z) => z.name).filter((z) => z !== 'UPCOUNTRY' && !retired.has(z) && !zonesWith.has(z)).join(', ') || 'none'}`);
console.error(`areas that name no parish here (${areas.filter((a) => a.zone !== 'UPCOUNTRY' && !used.has(a.area)).length}): ${areas.filter((a) => a.zone !== 'UPCOUNTRY' && !used.has(a.area)).map((a) => a.area).join(', ')}`);
