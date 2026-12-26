-- The WhatsApp review (step 1): additive only.
-- The system's own replies, sent through the Telnyx API.
ALTER TYPE "InboxDirection" ADD VALUE 'OUT_SYSTEM';

-- A command from REVIEW_PHONE ("review", or a tap on [Apply plain confirms]): stored like any message, read by nothing.
ALTER TABLE "InboxMessage" ADD COLUMN "command" TEXT;

-- Where an Apply came from: 'WHATSAPP', or null for the web page.
ALTER TABLE "InboxSettlement" ADD COLUMN "via" TEXT;

-- A WhatsApp review's Apply, taken once.
ALTER TABLE "InboxReadBatch" ADD COLUMN "appliedAt" TIMESTAMP(3);
