-- The WhatsApp week review's record: one row per action settled from a
-- sender's replies — the evidence (messageIds), and what writes nothing to
-- the register ("Leave"). Pure expand: one enum, one new table. No existing
-- table or row is touched; nothing in the register points at it.
CREATE TYPE "SettleAction" AS ENUM ('CONFIRM', 'TIME', 'PRICE', 'LINEUP', 'OFF', 'REMOVE', 'LEAVE', 'ADD');
CREATE TABLE "InboxSettlement" (
    "id" TEXT NOT NULL,
    "week" DATE NOT NULL,
    "senderPhone" TEXT NOT NULL,
    "senderKind" TEXT NOT NULL,
    "occurrenceId" TEXT,
    "residencyId" TEXT,
    "date" DATE NOT NULL,
    "action" "SettleAction" NOT NULL,
    "value" JSONB,
    "messageIds" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "appliedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "appliedBy" TEXT NOT NULL,
    CONSTRAINT "InboxSettlement_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "InboxSettlement_week_senderPhone_idx" ON "InboxSettlement"("week", "senderPhone");
CREATE INDEX "InboxSettlement_occurrenceId_idx" ON "InboxSettlement"("occurrenceId");
CREATE INDEX "InboxSettlement_residencyId_date_idx" ON "InboxSettlement"("residencyId", "date");

-- A settlement is about one night: a dated row, or a standing night's date.
ALTER TABLE "InboxSettlement" ADD CONSTRAINT inbox_settlement_one_night
  CHECK (num_nonnulls("occurrenceId", "residencyId") = 1);

ALTER TABLE "InboxSettlement" ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON "InboxSettlement" FROM anon, authenticated;
