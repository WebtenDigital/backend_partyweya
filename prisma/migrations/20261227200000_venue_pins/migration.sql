-- Zone from a map pin, stage 2: where a venue is on the ground.
-- Additive only: new nullable columns and two new enums. Nothing existing is
-- read, changed or dropped, and no venue gets a pin here — pins arrive by hand
-- (the Pin field) and, later, from the stage 4 backfill that YSM runs.
--
-- Internal, like everything below Venue's "internal only" line: public_events
-- lists its own columns and gains none; anon has no grant on "Venue".

CREATE TYPE "PinSource" AS ENUM ('MANUAL', 'WHATSAPP', 'GOOGLE');
CREATE TYPE "ZoneSource" AS ENUM ('COMPUTED', 'OVERRIDE');

ALTER TABLE "Venue"
  ADD COLUMN "lat"           DOUBLE PRECISION,
  ADD COLUMN "lng"           DOUBLE PRECISION,
  ADD COLUMN "pinSource"     "PinSource",
  ADD COLUMN "googlePlaceId" TEXT,
  ADD COLUMN "parish"        TEXT,
  ADD COLUMN "district"      TEXT,
  ADD COLUMN "zoneSource"    "ZoneSource",
  ADD COLUMN "nearLine"      TEXT[] DEFAULT ARRAY[]::TEXT[];

-- A pin is a whole pin: both coordinates and where they came from, or none of them.
ALTER TABLE "Venue"
  ADD CONSTRAINT "Venue_pin_whole" CHECK (
    ("lat" IS NULL AND "lng" IS NULL AND "pinSource" IS NULL)
    OR ("lat" IS NOT NULL AND "lng" IS NOT NULL AND "pinSource" IS NOT NULL)
  ),
  ADD CONSTRAINT "Venue_pin_range" CHECK (
    "lat" IS NULL OR ("lat" BETWEEN -90 AND 90 AND "lng" BETWEEN -180 AND 180)
  );
