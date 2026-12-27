// Parish → zone, from the decisions already made: the area → zone map
// (data/partyweya_area_zone_map.csv) and the division each zone sits in
// (data/0_zone.csv, as in the Zone table). Never a guess: a parish is settled
// only when its own name is an area of the map *and* that area's division is
// the parish's own division. Everything else is "?" with what is known about it.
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
	'Wakiso / Kyengera TC': (p) => p.subcounty === 'WAKISO TOWN COUNCIL' || p.subcounty === 'KYENGERA TOWN COUNCIL',
	Mukono: (p) => p.district === 'MUKONO',
	'Outside Kampala region': () => false // UPCOUNTRY: none of these three districts
};
for (const z of zones) if (!(z.division in SCOPES)) throw new Error(`No UBOS reading for zone ${z.name}'s division "${z.division}"`);
const divisionOf = new Map(zones.map((z) => [z.name, z.division]));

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
		const inScope = zones.filter((z) => SCOPES[z.division](p)).map((z) => z.name);
		if (inScope.length === 1) basis.push(`no area of this name; the only zone for ${divisionOf.get(inScope[0])} is ${inScope[0]}`);
		else if (inScope.length > 1) basis.push(`no area of this name; ${divisionOf.get(inScope[0])} holds ${inScope.join(' / ')}`);
		else basis.push(`outside every zone's division`);
	}
	for (const h of elsewhere) basis.push(`"${h.part}" is also area "${h.a.area}" → ${h.a.zone} (${h.a.division_or_district}), another division`);
	const sc = strip(p.subcounty.replace(/\s+(TOWN COUNCIL|DIVISION|MUNICIPALITY)$/, ''));
	if (zone === '?') for (const a of areaHits(sc).filter(scoped)) basis.push(`its sub-county is named after area "${a.area}" → ${a.zone}`);
	out.push([p.district, p.subcounty, p.parish, zone, basis.join('; ')]);
}
process.stdout.write(out.map((r) => r.map(cell).join(',')).join('\n') + '\n');
if (process.argv[3]) writeFileSync(process.argv[3], ['key,zone', ...out.slice(1).map((r) => [r.slice(0, 3).join('|'), r[3]].map(cell).join(','))].join('\n') + '\n');

const settled = out.slice(1).filter((r) => r[3] !== '?').length;
console.error(`${out.length - 1} parishes: ${settled} settled, ${out.length - 1 - settled} "?"`);
const zonesWith = new Set(out.slice(1).map((r) => r[3]));
console.error(`zones with no settled parish: ${zones.map((z) => z.name).filter((z) => z !== 'UPCOUNTRY' && !zonesWith.has(z)).join(', ') || 'none'}`);
console.error(`areas that name no parish here (${areas.filter((a) => a.zone !== 'UPCOUNTRY' && !used.has(a.area)).length}): ${areas.filter((a) => a.zone !== 'UPCOUNTRY' && !used.has(a.area)).map((a) => a.area).join(', ')}`);
