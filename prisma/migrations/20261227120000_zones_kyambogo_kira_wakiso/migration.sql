-- Three new zones (YSM, 27 Dec 2026), from the zone outlines' parish rulings
-- (data/geo/zone-decisions.csv), and the three areas of the area → zone map that
-- move with them (data/partyweya_area_zone_map.csv). Data only, additive.
--
-- No venue changes: Venue.zoneName is stored, not derived from AreaZone. What
-- changes is what the register suggests for a venue whose areas include Kakiri,
-- Ndejje or Buwate, and the zone pickers, which list the new zones.
--
-- Each statement is a no-op when run twice, and an area that was moved by hand
-- in the meantime is left alone.

INSERT INTO "Zone" ("name", "division", "active", "sortOrder") VALUES
  ('KYAMBOGO', 'Nakawa', true, 65),
  ('KIRA', 'Kira MC', true, 165),
  ('WAKISO', 'Wakiso rural', true, 225)
ON CONFLICT ("name") DO NOTHING;

UPDATE "AreaZone" SET "zoneName" = 'WAKISO' WHERE "area" = 'Kakiri' AND "zoneName" = 'BULENGA–KYENGERA';
UPDATE "AreaZone" SET "zoneName" = 'ENTEBBE RD. NORTH' WHERE "area" = 'Ndejje' AND "zoneName" = 'KASANGATI';
UPDATE "AreaZone" SET "zoneName" = 'KIRA' WHERE "area" = 'Buwate' AND "zoneName" = 'KYANJA';
