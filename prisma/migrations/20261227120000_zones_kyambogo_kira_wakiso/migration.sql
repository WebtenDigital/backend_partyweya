-- Three new zones and the area moves that come with them (YSM, 27 Dec 2026),
-- from the zone outlines' parish rulings (data/geo/zone-decisions.csv) and the
-- area → zone map (data/partyweya_area_zone_map.csv). Data only, additive.
--
-- No venue changes: Venue.zoneName is stored, not derived from AreaZone. What
-- changes is the zone the register suggests for a venue in a moved area, and
-- the zone pickers, which list the new zones. KIRA–BULINDO loses its areas
-- here; its venues move and the zone is retired in the next migration.
--
-- Fails loudly, changes nothing: PW Dev isn't a copy of production, so before
-- anything is written every zone and area named here is checked. A missing
-- one, or an area found in a zone other than the one it leaves (or, on a second
-- run, the one it goes to), raises an error listing every problem. The whole
-- migration is one statement, so an error leaves nothing half done.
--
-- A second run changes nothing (0 rows).

DO $migration$
DECLARE
	problems text[] := '{}';
	r record;
	cnt int;
BEGIN
	CREATE TEMP TABLE _m1227a_zones (name text, division text, sort_order int) ON COMMIT DROP;
	INSERT INTO _m1227a_zones VALUES
		('KYAMBOGO', 'Nakawa', 65),
		('KIRA', 'Kira MC', 165),
		('WAKISO', 'Wakiso', 225);

	CREATE TEMP TABLE _m1227a_moves (area text, from_zone text, to_zone text) ON COMMIT DROP;
	INSERT INTO _m1227a_moves VALUES
		-- KYAMBOGO: the parish named Kyambogo joins the zone
		('Kyambogo', 'BUKOTO–NTINDA', 'KYAMBOGO'),
		-- KIRA: Buwate and Kungu, and all of KIRA–BULINDO's areas (Kira town)
		('Buwate', 'KYANJA', 'KIRA'),
		('Kungu', 'KYANJA', 'KIRA'),
		('Bulindo', 'KIRA–BULINDO', 'KIRA'),
		('Kira', 'KIRA–BULINDO', 'KIRA'),
		('Mulawa', 'KIRA–BULINDO', 'KIRA'),
		('Najjera', 'KIRA–BULINDO', 'KIRA'),
		-- WAKISO: Wakiso town and Kakiri
		('Wakiso', 'BULENGA–KYENGERA', 'WAKISO'),
		('Kakiri', 'BULENGA–KYENGERA', 'WAKISO'),
		-- MUNYONYO: the SALAAMA and BUZIGA parishes
		('Salaama', 'MAKINDYE', 'MUNYONYO'),
		('Kiruddu', 'MAKINDYE', 'MUNYONYO'),
		('Buziga', 'KABALAGALA–MUYENGA', 'MUNYONYO'),
		-- Ndejje is the Makindye-Ssabagabo one
		('Ndejje', 'KASANGATI', 'ENTEBBE RD. NORTH'),
		-- MUKONO is the municipality only; these are outside Mukono district
		('Kayunga', 'MUKONO', 'UPCOUNTRY'),
		('Nkokonjeru', 'MUKONO', 'UPCOUNTRY');

	-- A new zone already there must be this one (a second run), not another.
	FOR r IN SELECT w.name, w.division, z.division AS found FROM _m1227a_zones w JOIN "Zone" z ON z.name = w.name WHERE z.division IS DISTINCT FROM w.division LOOP
		problems := problems || format('zone %s exists with division "%s", expected "%s"', r.name, r.found, r.division);
	END LOOP;
	-- Every zone an area leaves or goes to.
	FOR r IN
		SELECT DISTINCT zone FROM (SELECT from_zone AS zone FROM _m1227a_moves UNION SELECT to_zone FROM _m1227a_moves) x
		WHERE NOT EXISTS (SELECT 1 FROM "Zone" z WHERE z.name = x.zone) AND NOT EXISTS (SELECT 1 FROM _m1227a_zones w WHERE w.name = x.zone)
	LOOP
		problems := problems || format('zone %s is missing', r.zone);
	END LOOP;
	-- Every area, in the zone it leaves (or, on a second run, the one it goes to).
	FOR r IN
		SELECT m.area, m.from_zone, m.to_zone, a."zoneName" AS found FROM _m1227a_moves m LEFT JOIN "AreaZone" a ON a.area = m.area
		WHERE a."zoneName" IS DISTINCT FROM m.from_zone AND a."zoneName" IS DISTINCT FROM m.to_zone
	LOOP
		problems := problems || CASE WHEN r.found IS NULL THEN format('area %s is missing', r.area)
			ELSE format('area %s is in %s, expected %s (or already %s)', r.area, r.found, r.from_zone, r.to_zone) END;
	END LOOP;
	IF cardinality(problems) > 0 THEN
		RAISE EXCEPTION '20261227120000_zones_kyambogo_kira_wakiso changed nothing: %', array_to_string(problems, '; ');
	END IF;

	INSERT INTO "Zone" ("name", "division", "active", "sortOrder")
	SELECT name, division, true, sort_order FROM _m1227a_zones
	ON CONFLICT ("name") DO NOTHING;
	GET DIAGNOSTICS cnt = ROW_COUNT;
	RAISE NOTICE 'zones added: %', cnt;

	UPDATE "AreaZone" a SET "zoneName" = m.to_zone FROM _m1227a_moves m WHERE a.area = m.area AND a."zoneName" = m.from_zone;
	GET DIAGNOSTICS cnt = ROW_COUNT;
	RAISE NOTICE 'areas moved: %', cnt;

	DROP TABLE _m1227a_zones, _m1227a_moves;
END
$migration$;
