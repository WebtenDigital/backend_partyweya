-- A sender kind "Collector": numbers that gather flyers for PartyWeya (our own
-- numbers, the business number's self-chat, a friend forwarding flyers).
-- Additive only: every existing contact stays not a collector.
ALTER TABLE "InboxContact" ADD COLUMN "collector" BOOLEAN NOT NULL DEFAULT false;

-- "Skip — not listing": a flyer looked at and not listed, with an optional
-- reason. Its settlement has no night, so the one-night rule allows exactly
-- that: one night, or a SKIP with none. (Compared as text: a new enum value
-- can't be used in the transaction that adds it.)
ALTER TYPE "SettleAction" ADD VALUE 'SKIP';
ALTER TABLE "InboxSettlement" DROP CONSTRAINT inbox_settlement_one_night;
ALTER TABLE "InboxSettlement" ADD CONSTRAINT inbox_settlement_one_night
  CHECK (num_nonnulls("occurrenceId", "residencyId") = 1 OR ("action"::text = 'SKIP' AND num_nonnulls("occurrenceId", "residencyId") = 0));
