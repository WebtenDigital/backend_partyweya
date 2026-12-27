-- Zone rulings, rounds 3 to 5 (YSM, 27 Dec 2026). Data only; runs after
-- 20261227120000_zones_kyambogo_kira_wakiso.
--
-- 1. KIRA–BULINDO is retired into KIRA: every venue on it moves to KIRA,
--    however many there are, then the zone is marked inactive. It stays in the
--    table, not deleted, so anything that names it still resolves. Its areas
--    moved in the previous migration.
-- 2. BULENGA–KYENGERA's division is "Kyengera TC", now that Wakiso town is in WAKISO.
-- 3. Areas follow their parish: six rural Mukono areas go to UPCOUNTRY,
--    Namanve to KIREKA–BWEYOGERERE; Komamboga, Kisaasi, Kisota and Kikaaya
--    to KYANJA.
-- 4. Eight places in the SALAAMA and BUZIGA parishes become MUNYONYO areas.
--
-- Fails loudly, changes nothing: before anything is written, every zone and
-- area named here is checked, along with BULENGA–KYENGERA's current label and
-- that no area still points at KIRA–BULINDO. Any problem raises an error that
-- lists them all. The migration is one statement, so an error leaves nothing
-- half done.
--
-- A second run changes nothing (0 rows).

DO $migration$
DECLARE
	problems text[] := '{}';
	r record;
	cnt int;
BEGIN
	CREATE TEMP TABLE _m1227b_moves (area text, from_zone text, to_zone text) ON COMMIT DROP;
	INSERT INTO _m1227b_moves VALUES
		('Kasawo', 'MUKONO', 'UPCOUNTRY'),
		('Nakifuma', 'MUKONO', 'UPCOUNTRY'),
		('Nakisunga', 'MUKONO', 'UPCOUNTRY'),
		('Kalagi', 'MUKONO', 'UPCOUNTRY'),
		('Kisoga', 'MUKONO', 'UPCOUNTRY'),
		('Mbalala', 'MUKONO', 'UPCOUNTRY'),
		('Namanve', 'MUKONO', 'KIREKA–BWEYOGERERE'),
		('Komamboga', 'KAWEMPE', 'KYANJA'),
		('Kisaasi', 'BUKOTO–NTINDA', 'KYANJA'),
		('Kisota', 'KAWEMPE', 'KYANJA'),
		('Kikaaya', 'KAWEMPE', 'KYANJA');

	CREATE TEMP TABLE _m1227b_new (area text, zone text) ON COMMIT DROP;
	INSERT INTO _m1227b_new VALUES
		('Bulingugwe Island', 'MUNYONYO'),
		('Katuso', 'MUNYONYO'),
		('Kigaaga', 'MUNYONYO'),
		('Kosovo', 'MUNYONYO'),
		('Kyamula', 'MUNYONYO'),
		('Mawanga', 'MUNYONYO'),
		('Mulungu', 'MUNYONYO'),
		('Nakinyuguzi', 'MUNYONYO');

	-- Every zone this touches.
	FOR r IN
		SELECT DISTINCT zone FROM (
			SELECT unnest(ARRAY['KIRA–BULINDO', 'KIRA', 'BULENGA–KYENGERA']) AS zone
			UNION SELECT from_zone FROM _m1227b_moves UNION SELECT to_zone FROM _m1227b_moves UNION SELECT zone FROM _m1227b_new
		) x
		WHERE NOT EXISTS (SELECT 1 FROM "Zone" z WHERE z.name = x.zone)
	LOOP
		problems := problems || format('zone %s is missing', r.zone);
	END LOOP;
	-- BULENGA–KYENGERA's label, as it was or (a second run) as it will be.
	FOR r IN SELECT division FROM "Zone" WHERE name = 'BULENGA–KYENGERA' AND division NOT IN ('Wakiso / Kyengera TC', 'Kyengera TC') LOOP
		problems := problems || format('zone BULENGA–KYENGERA has division "%s", expected "Wakiso / Kyengera TC"', r.division);
	END LOOP;
	-- Every area, in the zone it leaves (or, on a second run, the one it goes to).
	FOR r IN
		SELECT m.area, m.from_zone, m.to_zone, a."zoneName" AS found FROM _m1227b_moves m LEFT JOIN "AreaZone" a ON a.area = m.area
		WHERE a."zoneName" IS DISTINCT FROM m.from_zone AND a."zoneName" IS DISTINCT FROM m.to_zone
	LOOP
		problems := problems || CASE WHEN r.found IS NULL THEN format('area %s is missing', r.area)
			ELSE format('area %s is in %s, expected %s (or already %s)', r.area, r.found, r.from_zone, r.to_zone) END;
	END LOOP;
	-- A new area already there must be in MUNYONYO (a second run), not elsewhere.
	FOR r IN SELECT n.area, n.zone, a."zoneName" AS found FROM _m1227b_new n JOIN "AreaZone" a ON a.area = n.area WHERE a."zoneName" <> n.zone LOOP
		problems := problems || format('area %s already exists, in %s, expected %s', r.area, r.found, r.zone);
	END LOOP;
	-- The previous migration moved KIRA–BULINDO's areas; one left would point at a retired zone.
	FOR r IN SELECT area FROM "AreaZone" WHERE "zoneName" = 'KIRA–BULINDO' LOOP
		problems := problems || format('area %s still points at KIRA–BULINDO', r.area);
	END LOOP;
	IF cardinality(problems) > 0 THEN
		RAISE EXCEPTION '20261227180000_retire_kira_bulindo changed nothing: %', array_to_string(problems, '; ');
	END IF;

	-- 1. Venues first, then the zone. updatedAt moves too, so a venue page opened
	--    before this ran refuses to save over it ("changed since you loaded").
	UPDATE "Venue" SET "zoneName" = 'KIRA', "updatedAt" = now() WHERE "zoneName" = 'KIRA–BULINDO';
	GET DIAGNOSTICS cnt = ROW_COUNT;
	RAISE NOTICE 'venues moved from KIRA–BULINDO to KIRA: %', cnt;
	IF EXISTS (SELECT 1 FROM "Venue" WHERE "zoneName" = 'KIRA–BULINDO') THEN
		RAISE EXCEPTION '20261227180000_retire_kira_bulindo changed nothing: venues are still on KIRA–BULINDO';
	END IF;
	UPDATE "Zone" SET "active" = false WHERE "name" = 'KIRA–BULINDO' AND "active";
	GET DIAGNOSTICS cnt = ROW_COUNT;
	RAISE NOTICE 'zones retired: %', cnt;

	-- 2.
	UPDATE "Zone" SET "division" = 'Kyengera TC' WHERE "name" = 'BULENGA–KYENGERA' AND "division" = 'Wakiso / Kyengera TC';
	GET DIAGNOSTICS cnt = ROW_COUNT;
	RAISE NOTICE 'zones relabelled: %', cnt;

	-- 3.
	UPDATE "AreaZone" a SET "zoneName" = m.to_zone FROM _m1227b_moves m WHERE a.area = m.area AND a."zoneName" = m.from_zone;
	GET DIAGNOSTICS cnt = ROW_COUNT;
	RAISE NOTICE 'areas moved: %', cnt;

	-- 4.
	INSERT INTO "AreaZone" ("area", "zoneName") SELECT area, zone FROM _m1227b_new ON CONFLICT ("area") DO NOTHING;
	GET DIAGNOSTICS cnt = ROW_COUNT;
	RAISE NOTICE 'areas added: %', cnt;

	DROP TABLE _m1227b_moves, _m1227b_new;
END
$migration$;
