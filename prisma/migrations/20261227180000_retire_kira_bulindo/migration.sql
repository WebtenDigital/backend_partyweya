-- Zone rulings, round 3 (YSM, 27 Dec 2026). Data only; runs after
-- 20261227120000_zones_kyambogo_kira_wakiso.
--
-- 1. KIRA–BULINDO is retired into KIRA: its venues move to KIRA, then the
--    zone is marked inactive. It stays in the table, not deleted, so anything
--    that names it still resolves. Its areas moved in the previous migration.
-- 2. BULENGA–KYENGERA's division is "Kyengera TC", now that Wakiso town is in WAKISO.
-- 3. Areas follow their parish: six rural Mukono areas go to UPCOUNTRY,
--    Namanve to KIREKA–BWEYOGERERE, Komamboga to KYANJA.
-- 4. Eight places in the SALAAMA and BUZIGA parishes become MUNYONYO areas.
--
-- Each statement is a no-op when run twice. Moves name the zone they leave, so
-- anything moved by hand in the meantime is left alone.

-- 1. Venues first, then the zone. updatedAt moves too, so a venue page opened
--    before this ran refuses to save over it ("changed since you loaded").
UPDATE "Venue" SET "zoneName" = 'KIRA', "updatedAt" = now() WHERE "zoneName" = 'KIRA–BULINDO';
UPDATE "Zone" SET "active" = false WHERE "name" = 'KIRA–BULINDO' AND "active";

-- 2.
UPDATE "Zone" SET "division" = 'Kyengera TC' WHERE "name" = 'BULENGA–KYENGERA' AND "division" = 'Wakiso / Kyengera TC';

-- 3.
UPDATE "AreaZone" AS a SET "zoneName" = m.to_zone
FROM (VALUES
  ('Kasawo', 'MUKONO', 'UPCOUNTRY'),
  ('Nakifuma', 'MUKONO', 'UPCOUNTRY'),
  ('Nakisunga', 'MUKONO', 'UPCOUNTRY'),
  ('Kalagi', 'MUKONO', 'UPCOUNTRY'),
  ('Kisoga', 'MUKONO', 'UPCOUNTRY'),
  ('Mbalala', 'MUKONO', 'UPCOUNTRY'),
  ('Namanve', 'MUKONO', 'KIREKA–BWEYOGERERE'),
  ('Komamboga', 'KAWEMPE', 'KYANJA')
) AS m (area, from_zone, to_zone)
WHERE a."area" = m.area AND a."zoneName" = m.from_zone;

-- 4.
INSERT INTO "AreaZone" ("area", "zoneName") VALUES
  ('Bulingugwe Island', 'MUNYONYO'),
  ('Katuso', 'MUNYONYO'),
  ('Kigaaga', 'MUNYONYO'),
  ('Kosovo', 'MUNYONYO'),
  ('Kyamula', 'MUNYONYO'),
  ('Mawanga', 'MUNYONYO'),
  ('Mulungu', 'MUNYONYO'),
  ('Nakinyuguzi', 'MUNYONYO')
ON CONFLICT ("area") DO NOTHING;
