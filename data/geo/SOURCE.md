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
- **Projection:** Arc 1960 / UTM zone 36N (EPSG:21096). The `.prj` files leave out the datum shift to WGS84. The `.qpj` files beside them carry it (`TOWGS84[-160,-6,-302,0,0,0,0]`). Without it, every line would move about 250 m, so the build gives it explicitly.

The parish layer is clean in the three districts: no gaps or overlaps. The district layer was drawn district by district and needs cleaning: snapping and `-clean` remove its hairline gaps and overlaps.

## Build

```sh
sh scripts/geo/build.sh "<folder with the unzipped shapefiles>"      # mapshaper 0.6.121 via npx
node scripts/geo/check.ts <full-detail parishes .geo.json> 0.335979,32.5788914
```

| File | What it is |
|---|---|
| `parish-zones.csv` | Every parish in Kampala, Wakiso and Mukono → a zone or `?`, with its basis (`scripts/geo/parish-zones.mjs`) |
| `parishes.geo.json` | Those parishes, simplified to 20 m on shared lines, with district, sub-county, parish and zone |
| `zones.geo.json` | The settled parishes merged per zone. A `?` parish belongs to no zone. |
| `districts.geo.json` | All 128 districts, simplified to 300 m, for a pin outside every zone |

## How a parish gets its zone

A parish is settled only if both of these hold:
- Its name is an area in `data/partyweya_area_zone_map.csv`. Case, punctuation and doubled letters are ignored. So are trailing qualifiers such as I–IV, A/B, WARD, ESTATE and NORTH, and each part of a joined name counts. Two spellings are listed by hand: CIVIC CENTER = Civic Centre, NAJJANANKUBI = Najjanankumbi.
- That area's division (the Zone table's `division`) is the parish's own division.

Everything else is `?`, with what is known about it in the basis: the zones its division holds, or another division's area of the same name.

Reading the Zone table's divisions as UBOS units:
- Kampala's five divisions are sub-counties.
- An MC (Kira, Nansana, Makindye-Ssabagabo, Entebbe) is a county.
- A TC (Kasangati, Katabi, Kajjansi, Wakiso, Kyengera) is a sub-county.
- "Mukono" is the whole district, because its areas include rural sub-counties.
