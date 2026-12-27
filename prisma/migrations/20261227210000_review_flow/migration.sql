-- The WhatsApp review, step 2 ([Go through them]): additive only.

-- A Wednesday call chosen from WhatsApp is recorded like any other settlement:
-- the night's callNote gets a line, the night itself is unchanged.
ALTER TYPE "SettleAction" ADD VALUE 'CALL';

-- Each message the review sends that asks for a tap, and the tap that answered
-- it. A button's id names its step: a second tap finds it answered.
CREATE TABLE "InboxReviewStep" (
    "id" TEXT NOT NULL,
    "batchId" TEXT NOT NULL,
    "parentId" TEXT,
    "kind" TEXT NOT NULL,
    "senderPhone" TEXT,
    "suggestionId" TEXT,
    "data" JSONB,
    "messageId" TEXT,
    "sentAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "answer" TEXT,
    "answeredAt" TIMESTAMP(3),
    "result" JSONB,

    CONSTRAINT "InboxReviewStep_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "InboxReviewStep_batchId_idx" ON "InboxReviewStep"("batchId");

ALTER TABLE "InboxReviewStep" ADD CONSTRAINT "InboxReviewStep_batchId_fkey" FOREIGN KEY ("batchId") REFERENCES "InboxReadBatch"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "InboxReviewStep" ADD CONSTRAINT "InboxReviewStep_parentId_fkey" FOREIGN KEY ("parentId") REFERENCES "InboxReviewStep"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Internal, like every inbox table.
ALTER TABLE "InboxReviewStep" ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON "InboxReviewStep" FROM anon, authenticated;
