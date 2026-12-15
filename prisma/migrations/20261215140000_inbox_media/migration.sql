-- Stage 1c: inbox images and documents, stored in Supabase Storage ("inbox-media").
-- Additive only: a new enum and a new table; InboxMessage is unchanged.

CREATE TYPE "InboxMediaStatus" AS ENUM ('STORED', 'FAILED', 'EXPIRED');

CREATE TABLE "InboxMedia" (
    "id" TEXT NOT NULL,
    "messageId" TEXT NOT NULL,
    "storagePath" TEXT,
    "mimeType" TEXT NOT NULL,
    "bytes" INTEGER,
    "sha256" TEXT,
    "width" INTEGER,
    "height" INTEGER,
    "fileName" TEXT,
    "status" "InboxMediaStatus" NOT NULL,
    "storedAt" TIMESTAMP(3),
    "expiresAt" TIMESTAMP(3),
    "lastError" TEXT,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "lastAttemptAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "InboxMedia_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "InboxMedia_messageId_key" ON "InboxMedia"("messageId");
CREATE INDEX "InboxMedia_status_idx" ON "InboxMedia"("status");
CREATE INDEX "InboxMedia_sha256_idx" ON "InboxMedia"("sha256");
CREATE INDEX "InboxMedia_expiresAt_idx" ON "InboxMedia"("expiresAt");

ALTER TABLE "InboxMedia" ADD CONSTRAINT "InboxMedia_messageId_fkey" FOREIGN KEY ("messageId") REFERENCES "InboxMessage"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Stored only through the server (Prisma, the table owner). Like the other
-- inbox tables, no API access: RLS on with no policies.
ALTER TABLE "InboxMedia" ENABLE ROW LEVEL SECURITY;
