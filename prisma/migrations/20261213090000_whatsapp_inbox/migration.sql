-- WhatsApp inbox, stage 1 (receive-only). Pure expand: two enums and three
-- new tables; no existing table is altered and no row is touched. Telnyx's
-- webhook writes InboxMessage / InboxAccountEvent; /inbox reads them and
-- writes InboxContact. Nothing here changes the register.
CREATE TYPE "InboxDirection" AS ENUM ('IN', 'OUT_ECHO');
CREATE TYPE "InboxKind" AS ENUM ('TEXT', 'IMAGE', 'VIDEO', 'AUDIO', 'VOICE', 'DOCUMENT', 'STICKER', 'LOCATION', 'CONTACT', 'REACTION', 'EDIT', 'REVOKE', 'UNPARSED');
CREATE TABLE "InboxMessage" (
    "id" TEXT NOT NULL,
    "telnyxEventId" TEXT NOT NULL,
    "messageId" TEXT,
    "wamid" TEXT,
    "direction" "InboxDirection" NOT NULL,
    "contactPhone" TEXT NOT NULL,
    "eventType" TEXT NOT NULL,
    "kind" "InboxKind" NOT NULL,
    "text" TEXT,
    "caption" TEXT,
    "mediaMeta" JSONB,
    "refersTo" TEXT,
    "editsMessageId" TEXT,
    "revokesMessageId" TEXT,
    "sentAt" TIMESTAMP(3) NOT NULL,
    "receivedAt" TIMESTAMP(3) NOT NULL,
    "raw" JSONB NOT NULL,
    "reviewedAt" TIMESTAMP(3),
    "reviewNote" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "InboxMessage_pkey" PRIMARY KEY ("id")
);
CREATE TABLE "InboxContact" (
    "phone" TEXT NOT NULL,
    "label" TEXT,
    "venueId" TEXT,
    "actId" TEXT,
    "organiserId" TEXT,
    "ignored" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "InboxContact_pkey" PRIMARY KEY ("phone")
);
CREATE TABLE "InboxAccountEvent" (
    "id" TEXT NOT NULL,
    "telnyxEventId" TEXT NOT NULL,
    "wabaId" TEXT,
    "event" TEXT NOT NULL,
    "occurredAt" TIMESTAMP(3) NOT NULL,
    "raw" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "InboxAccountEvent_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "InboxMessage_telnyxEventId_key" ON "InboxMessage"("telnyxEventId");
CREATE UNIQUE INDEX "InboxMessage_messageId_key" ON "InboxMessage"("messageId");
CREATE INDEX "InboxMessage_contactPhone_sentAt_idx" ON "InboxMessage"("contactPhone", "sentAt");
CREATE INDEX "InboxMessage_wamid_idx" ON "InboxMessage"("wamid");
CREATE INDEX "InboxMessage_refersTo_idx" ON "InboxMessage"("refersTo");
CREATE INDEX "InboxMessage_reviewedAt_idx" ON "InboxMessage"("reviewedAt");
CREATE UNIQUE INDEX "InboxAccountEvent_telnyxEventId_key" ON "InboxAccountEvent"("telnyxEventId");
CREATE INDEX "InboxAccountEvent_occurredAt_idx" ON "InboxAccountEvent"("occurredAt");
ALTER TABLE "InboxMessage" ADD CONSTRAINT "InboxMessage_editsMessageId_fkey" FOREIGN KEY ("editsMessageId") REFERENCES "InboxMessage"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "InboxMessage" ADD CONSTRAINT "InboxMessage_revokesMessageId_fkey" FOREIGN KEY ("revokesMessageId") REFERENCES "InboxMessage"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "InboxContact" ADD CONSTRAINT "InboxContact_venueId_fkey" FOREIGN KEY ("venueId") REFERENCES "Venue"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "InboxContact" ADD CONSTRAINT "InboxContact_actId_fkey" FOREIGN KEY ("actId") REFERENCES "Act"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "InboxContact" ADD CONSTRAINT "InboxContact_organiserId_fkey" FOREIGN KEY ("organiserId") REFERENCES "Organiser"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- ─── Guards Prisma can't express ───────────────────────────────────────
-- A number is attached to at most one of a venue, an act or an organiser.
ALTER TABLE "InboxContact" ADD CONSTRAINT inbox_contact_one_subject
  CHECK (num_nonnulls("venueId", "actId", "organiserId") <= 1);
-- An edit links to an original, or a revoke does — never one row both.
ALTER TABLE "InboxMessage" ADD CONSTRAINT inbox_message_edits_or_revokes
  CHECK (num_nonnulls("editsMessageId", "revokesMessageId") <= 1);

-- Private: messages from the public are never readable through the anon key.
ALTER TABLE "InboxMessage" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "InboxContact" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "InboxAccountEvent" ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON "InboxMessage" FROM anon, authenticated;
REVOKE ALL ON "InboxContact" FROM anon, authenticated;
REVOKE ALL ON "InboxAccountEvent" FROM anon, authenticated;
