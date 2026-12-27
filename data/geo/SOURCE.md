# Zone outlines: source and build

## Source

- **Dataset:** "Uganda administrative boundaries", Humanitarian Data Exchange (HDX), id `43000dec-31c4-45b6-a147-9db03fc3ff68`
  <https://data.humdata.org/dataset/43000dec-31c4-45b6-a147-9db03fc3ff68>
- **Source:** Uganda Bureau of Statistics (UBOS); published on HDX by the Uganda Red Cross Society
- **Licence:** Public Domain / No restrictions (CC0)
- **File:** `UGANDA BOUNDARIES SHAPEFILES AS OF 17 08 2018.zip` (42,708,120 bytes,
  sha256 `f64e8df3d3aa40c21caed4dc884703c9e72c6504f2768f322b985397482327c0`)
- **Dataset date:** 17 Aug 2018 (HDX metadata last modified 3 Apr 2024)
- **Downloaded:** 27 Dec 2026
- **Layers used:**
  - `PARISHES_2016_UTM_36N`: 7,572 parishes, 2016 boundaries. Fields `DName2016`, `CName2016`, `SName2016`, `PName2016`. Only Kampala, Wakiso and Mukono are kept: 331 parishes.
  - `DISTRICTS_2018_UTM_36N`: 128 districts, 2018 boundaries. Field `DName2018`.
  - The county and sub-county layers aren't needed: every parish already carries its county and sub-county.
- **Projection:** Arc 1960 / UTM zone 36N (EPSG:21096), with the datum shift given by hand. See "Projection" below.

The parish layer is clean in the three districts: no gaps or overlaps. The district layer was drawn district by district and needs cleaning: snapping and `-clean` remove its hairline gaps and overlaps.

## Projection

**Source CRS.** Arc 1960 / UTM zone 36N, EPSG:21096:
- Clarke 1880 (RGS) ellipsoid (a = 6378249.145, 1/f = 293.465);
- Transverse Mercator: central meridian 33°E, latitude of origin 0, scale 0.9996, false easting 500000, false northing 0, metres.

**The trap.** Each layer's `.prj` (ESRI WKT, `D_Arc_1960`) has no datum shift to WGS84. Read as it stands, the coordinates come out on the Clarke ellipsoid but are labelled WGS84. The `.qpj` beside each layer has the same CRS with `TOWGS84[-160,-6,-302,0,0,0,0]`.

**The transform applied.** `scripts/geo/build.sh` passes the source CRS to mapshaper as a proj4 string, `-proj wgs84 init="…"`:

```
+proj=utm +zone=36 +a=6378249.145 +rf=293.465 +towgs84=-160,-6,-302,0,0,0,0 +units=m +no_defs
```

This is a 3-parameter geocentric translation from Arc 1960 to WGS84:
- dX = −160 m, dY = −6 m, dZ = −302 m;
- no rotation, no scale.

These are EPSG's published values for Arc 1960 to WGS 84, and the values in the `.qpj`. They are good to a few metres over Uganda.

**How it was checked (27 Dec 2026, Kampala's 96 parishes).**
- *Size of the shift.* Built with the shift, every line moves 316 m from the same build without it (81 m west, 305 m north). The `.prj` read as it stands gives the build without it.
- *Against roads.* Many parish lines run down the middle of main roads, so I took OpenStreetMap's main roads in Kampala (Overpass, primary to tertiary roads; used for this check only, nothing stored). I counted the parish-line vertices within 8 m of a road, then searched shifts of ±400 m in 10 m steps (refined to 2 m) for the best fit:
  - with the shift: 16.5% of vertices on a road as built; the best fit is only 6 m east and 2 m north away, inside a road's width;
  - without it: 2.4% as built. The best fit needs a move of 86 m east and 304 m south, which is the datum shift itself, found from the roads alone.
- *Lines that follow named roads.* Measured on the final zone lines, within 30 m:
  - CBD / RUBAGA on Lubiri Ring Rd: 100%;
  - BUGOLOBI / BUKOTO–NTINDA on Jinja Rd: 100%;
  - KAWEMPE / KYANJA on Kisaasi Rd: 100%;
  - CBD / KOLOLO on Yusuf Lule Rd and Jinja Rd: 91%;
  - KOLOLO / MULAGO–MAKERERE along Kira Rd: within 100 m for about 2.6 km.

**To verify again.** Rebuild with `init` set to the string above without `+towgs84=…`. Compare a few known road junctions against Google's map with each build: the shifted build should sit on them, and the other about 300 m north-west of them.

## Build

```sh
sh scripts/geo/build.sh "<folder with the unzipped shapefiles>"      # mapshaper 0.6.121 via npx
node scripts/geo/check.ts <full-detail parishes .geo.json> 0.335979,32.5788914
```

| File | What it is |
|---|---|
| `zone-decisions.csv` | YSM's rulings: a whole division, a sub-county or one parish → a zone, dated. Hand-written; the build reads it. |
| `parish-zones.csv` | Every parish in Kampala, Wakiso and Mukono → a zone or `?`, with its basis (`scripts/geo/parish-zones.mjs`) |
| `parishes.geo.json` | Those parishes, simplified to 20 m on shared lines, with district, sub-county, parish and zone |
| `zones.geo.json` | The settled parishes merged per zone. A `?` parish belongs to no zone. |
| `districts.geo.json` | All 128 districts, simplified to 300 m, for a pin outside every zone |

## How a parish gets its zone

The zones and their divisions come from `data/0_zone.csv`, the Zone table's rows. A parish is settled in one of two ways:

1. **YSM ruled on it** in `zone-decisions.csv`. The most specific ruling wins: a parish, then a sub-county, then a whole division. A ruling that matches no parish, or names no zone, stops the build.
2. **Its name settles it**, which needs both of these:
   - Its name is an area in `data/partyweya_area_zone_map.csv`. Case, punctuation and doubled letters are ignored. So are trailing qualifiers such as I–IV, A/B, WARD, ESTATE and NORTH, and each part of a joined name counts. Two spellings are listed by hand: CIVIC CENTER = Civic Centre, NAJJANANKUBI = Najjanankumbi.
   - That area's division (the Zone table's `division`) is the parish's own division.

Zones nest in divisions except where YSM ruled otherwise (Maganjo and Matuga, UBOS's Nansana MC, are in KAWEMPE). If two rulings of the same rank disagree on a parish, the build stops. A retired zone (`active` FALSE in the zone list: KIRA–BULINDO, merged into KIRA on 27 Dec 2026) takes no parish; a ruling that names one stops the build. Every such row says "crosses a division" in its basis, and no check rejects it.

Everything else is `?`, with what is known about it in the basis: the zones its division holds, or another division's area of the same name.

Reading the Zone table's divisions as UBOS units:
- Kampala's five divisions are sub-counties.
- An MC (Kira, Nansana, Makindye-Ssabagabo, Entebbe) is a county.
- A TC (Kasangati, Katabi, Kajjansi, Wakiso, Kyengera) is a sub-county.
- "Mukono" is the whole district. Since 27 Dec 2026 the MUKONO zone is only Mukono Municipality (Central and Goma divisions) plus SEETA-NAZIGO and MPUNGE, by ruling. The rest of the district is ruled UPCOUNTRY, so UPCOUNTRY has an outline there.
- "Wakiso" (WAKISO, new on 27 Dec 2026) is WAKISO TC plus the rural sub-counties KAKIRI, KAKIRI TC, MASULITA, MASULITA TC, KASANJE, WAKISO, NAMAYUMBA, NAMAYUMBA TC, MENDE and BUSSI (the islands). BULENGA–KYENGERA's division is "Kyengera TC" (KYENGERA TOWN COUNCIL), relabelled from "Wakiso / Kyengera TC" when Wakiso town joined WAKISO.
