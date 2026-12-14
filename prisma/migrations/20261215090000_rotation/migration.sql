-- Acts that take turns on a standing night: an ordered rotation and one
-- anchor date (when rotation[1] plays). Pure expand: two columns, empty/null on
-- every existing night, so nothing reads differently until a rotation is set.
ALTER TABLE "Residency" ADD COLUMN     "rotation" TEXT[] DEFAULT ARRAY[]::TEXT[],
ADD COLUMN     "rotationAnchor" DATE;

-- Empty, or two or more acts with an anchor — and never with "a different act
-- every week" (rotatingAct), which says the opposite: nothing known ahead.
-- That the anchor falls on one of the night's own dates is checked by the app.
ALTER TABLE "Residency" ADD CONSTRAINT "Residency_rotation_check" CHECK (
  coalesce(cardinality("rotation"), 0) = 0
  OR (cardinality("rotation") >= 2 AND "rotationAnchor" IS NOT NULL AND NOT "rotatingAct")
);

-- Whose turn a date is: the same rule as lib/build/actsOn.ts turnOn(). Turns
-- count the night's own recurrence from the anchor — weeks, fortnights, or
-- months (a monthly night falls once a month) — in either direction; a
-- cancelled week still uses its turn. NULL with no rotation, or a seasonal night.
CREATE OR REPLACE FUNCTION rotation_act(rotation TEXT[], anchor DATE, recurrence "Recurrence", d DATE) RETURNS TEXT
LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE WHEN coalesce(cardinality(rotation), 0) < 2 OR anchor IS NULL THEN NULL
    ELSE rotation[1 + ((((CASE recurrence
        WHEN 'WEEKLY' THEN (d - anchor) / 7
        WHEN 'FORTNIGHTLY' THEN (d - anchor) / 14
        WHEN 'MONTHLY' THEN ((extract(year FROM d) * 12 + extract(month FROM d)) - (extract(year FROM anchor) * 12 + extract(month FROM anchor)))::int
      END) % cardinality(rotation)) + cardinality(rotation)) % cardinality(rotation))]
  END
$$;

-- TRANSFERRED, taught about rotations (otherwise as 20261111181000):
--  - a standing night with a rotation transfers when its other names do, or
--    when EVERY act in the rotation does — whichever turn it is;
--  - a date with no lineup of its own on such a night is judged on that
--    date's turn, billed first, then the night's other names.
CREATE OR REPLACE FUNCTION enforce_transferred() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE billed TEXT[]; rotating BOOLEAN; rot TEXT[]; anchor DATE; rec "Recurrence"; turn TEXT;
BEGIN
  IF NEW."claimType" IS DISTINCT FROM 'TRANSFERRED' THEN RETURN NEW; END IF;
  billed := NEW."lineup";
  -- Nested, not AND: plpgsql may evaluate NEW."rotatingAct" on an Occurrence, which has no such column.
  IF TG_TABLE_NAME = 'Residency' THEN
    IF NEW."rotatingAct" THEN
      RAISE EXCEPTION 'transferred_rotating_needs_dated_lineup: a different act every week transfers only on a date with a named lineup'
        USING ERRCODE = '23514';
    END IF;
    IF coalesce(cardinality(NEW."rotation"), 0) > 0
       AND NOT EXISTS (SELECT 1 FROM unnest(NEW."rotation") n WHERE NOT coalesce((act_for(n))."transfers", false)) THEN
      RETURN NEW;
    END IF;
  END IF;
  IF TG_TABLE_NAME = 'Occurrence' THEN
    IF coalesce(cardinality(billed), 0) = 0 AND NEW."residencyId" IS NOT NULL THEN
      SELECT "lineup", "rotatingAct", "rotation", "rotationAnchor", "recurrence" INTO billed, rotating, rot, anchor, rec
        FROM "Residency" WHERE "id" = NEW."residencyId";
      IF rotating THEN
        RAISE EXCEPTION 'transferred_rotating_needs_dated_lineup: name this date''s act before it can transfer'
          USING ERRCODE = '23514';
      END IF;
      turn := rotation_act(rot, anchor, rec, NEW."date");
      IF turn IS NOT NULL THEN
        billed := array_prepend(turn, array_remove(coalesce(billed, '{}'), turn));
      END IF;
    END IF;
  END IF;
  IF EXISTS (SELECT 1 FROM unnest(coalesce(billed, '{}')) n WHERE (act_for(n))."transfers") THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'transferred_needs_transferring_act: no act in this lineup transfers'
    USING ERRCODE = '23514';
END
$$;
