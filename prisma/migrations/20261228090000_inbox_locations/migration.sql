-- WhatsApp locations (Zone Stage 3, item 3): additive only.

-- Where a sender shared, read out of the message, and what YSM decided about
-- it as a venue's pin. Nothing here writes a pin: that is a tap.
ALTER TABLE "InboxMessage"
    ADD COLUMN "lat" DOUBLE PRECISION,
    ADD COLUMN "lng" DOUBLE PRECISION,
    ADD COLUMN "placeName" TEXT,
    ADD COLUMN "placeAddress" TEXT,
    ADD COLUMN "pinVenueId" TEXT,
    ADD COLUMN "pinAnswer" TEXT,
    ADD COLUMN "pinAnsweredAt" TIMESTAMP(3),
    ADD COLUMN "pinVia" TEXT;

ALTER TABLE "InboxMessage" ADD CONSTRAINT "InboxMessage_pinVenueId_fkey" FOREIGN KEY ("pinVenueId") REFERENCES "Venue"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Locations already stored: their coordinates are in mediaMeta (the message's
-- location object, as WhatsApp sent it). Only plain decimal numbers in range
-- are read; anything else stays null and is never offered as a pin.
UPDATE "InboxMessage" SET
    "lat" = ("mediaMeta"->>'latitude')::double precision,
    "lng" = ("mediaMeta"->>'longitude')::double precision,
    "placeName" = NULLIF(btrim("mediaMeta"->>'name'), ''),
    "placeAddress" = NULLIF(btrim("mediaMeta"->>'address'), '')
WHERE "kind" = 'LOCATION'
  AND jsonb_typeof("mediaMeta") = 'object'
  AND CASE
        WHEN ("mediaMeta"->>'latitude') ~ '^\s*-?[0-9]+(\.[0-9]+)?\s*$' AND ("mediaMeta"->>'longitude') ~ '^\s*-?[0-9]+(\.[0-9]+)?\s*$'
        THEN abs(("mediaMeta"->>'latitude')::double precision) <= 90 AND abs(("mediaMeta"->>'longitude')::double precision) <= 180
        ELSE false
      END;
