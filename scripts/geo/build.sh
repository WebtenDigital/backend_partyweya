#!/bin/sh
# Zone outlines from UBOS boundaries (see data/geo/SOURCE.md):
#
#   sh scripts/geo/build.sh <folder with the unzipped HDX shapefiles>
#
# Reads data/0_zone.csv (the zones), data/partyweya_area_zone_map.csv (areas)
# and data/geo/zone-decisions.csv (YSM's rulings). Writes data/geo/:
#   parish-zones.csv       every parish of Kampala, Wakiso and Mukono → zone or "?" (scripts/geo/parish-zones.mjs)
#   parishes.geo.json      those parishes, simplified, with district, subcounty, parish, zone
#   zones.geo.json         the settled parishes merged per zone
#   districts.geo.json     every district in Uganda, simplified: a pin outside every zone still gets one
#
# The shapefiles are Arc 1960 / UTM 36N (EPSG:21096). Their .prj leaves out the
# datum shift; without it every line moves ~300 m (316 m in Kampala), so the
# source CRS is given here with the TOWGS84 from the .qpj beside it. How that was
# checked: data/geo/SOURCE.md, "Projection".
set -eu
cd "$(dirname "$0")/../.."
SRC=$1
OUT=data/geo
MS=${MAPSHAPER:-npx -y mapshaper@0.6.121}
TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT
ARC='+proj=utm +zone=36 +a=6378249.145 +rf=293.465 +towgs84=-160,-6,-302,0,0,0,0 +units=m +no_defs'

# Parishes of the three districts the zones lie in (clean in the source: no
# gaps or overlaps). Points snapped, then simplified in metres on the shared
# topology before anything is merged: neighbours keep one common line, so no
# gap or sliver opens between them. 20 m is well inside the 100 m "near the
# line" distance.
$MS -i "$SRC/PARISHES_2016_UTM_36N.shp" \
	-filter '["KAMPALA", "WAKISO", "MUKONO"].indexOf(DName2016) > -1' \
	-rename-fields district=DName2016,county=CName2016,subcounty=SName2016,parish=PName2016 \
	-o "$TMP/parishes.csv"
node scripts/geo/parish-zones.mjs "$TMP/parishes.csv" "$TMP/join.csv" >"$OUT/parish-zones.csv"

$MS -i snap "$SRC/PARISHES_2016_UTM_36N.shp" \
	-filter '["KAMPALA", "WAKISO", "MUKONO"].indexOf(DName2016) > -1' \
	-clean \
	-rename-fields district=DName2016,county=CName2016,subcounty=SName2016,parish=PName2016 \
	-each 'key = district + "|" + subcounty + "|" + parish' \
	-join "$TMP/join.csv" keys=key,key string-fields=key,zone \
	-simplify interval=20 keep-shapes \
	-proj wgs84 init="$ARC" \
	-filter-fields district,subcounty,parish,zone \
	-o "$OUT/parishes.geo.json" format=geojson precision=0.00001

$MS -i "$OUT/parishes.geo.json" \
	-filter 'zone !== "?"' \
	-dissolve zone \
	-o "$OUT/zones.geo.json" format=geojson precision=0.00001

# Districts (2018, 128 of them) for naming a pin outside every zone. This layer
# was drawn district by district: -clean takes out the thousands of hairline
# gaps and overlaps along its lines before it is simplified.
$MS -i snap "$SRC/DISTRICTS_2018_UTM_36N.shp" \
	-clean \
	-simplify interval=300 keep-shapes \
	-proj wgs84 init="$ARC" \
	-rename-fields district=DName2018 \
	-filter-fields district \
	-o "$OUT/districts.geo.json" format=geojson precision=0.0001

ls -l "$OUT"
