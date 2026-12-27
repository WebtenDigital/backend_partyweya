-- Three new zones and the area moves that come with them (YSM, 27 Dec 2026),
-- from the zone outlines' parish rulings (data/geo/zone-decisions.csv) and the
-- area → zone map (data/partyweya_area_zone_map.csv). Data only, additive.
--
-- No venue changes: Venue.zoneName is stored, not derived from AreaZone. What
-- changes is the zone the register suggests for a venue in a moved area, and
-- the zone pickers, which list the new zones. KIRA–BULINDO loses its areas
-- here; its venues move and the zone is retired in a migration of its own.
--
-- Each statement is a no-op when run twice, and an area that was moved by hand
-- in the meantime is left alone (each move names the zone it leaves).

INSERT INTO "Zone" ("name", "division", "active", "sortOrder") VALUES
  ('KYAMBOGO', 'Nakawa', true, 65),
  ('KIRA', 'Kira MC', true, 165),
  ('WAKISO', 'Wakiso', true, 225)
ON CONFLICT ("name") DO NOTHING;

UPDATE "AreaZone" AS a SET "zoneName" = m.to_zone
FROM (VALUES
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
  ('Nkokonjeru', 'MUKONO', 'UPCOUNTRY')
) AS m (area, from_zone, to_zone)
WHERE a."area" = m.area AND a."zoneName" = m.from_zone;
