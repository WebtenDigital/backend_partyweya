-- CreateEnum
CREATE TYPE "ReadTrigger" AS ENUM ('BUTTON', 'REREAD', 'SCHEDULED', 'WHATSAPP');

-- AlterTable
ALTER TABLE "InboxSuggestionRun" ADD COLUMN     "batchId" TEXT,
ADD COLUMN     "trigger" "ReadTrigger";

-- CreateTable
CREATE TABLE "InboxReadBatch" (
    "id" TEXT NOT NULL,
    "slot" TEXT,
    "week" DATE NOT NULL,
    "trigger" "ReadTrigger" NOT NULL,
    "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finishedAt" TIMESTAMP(3),
    "due" INTEGER NOT NULL DEFAULT 0,
    "read" INTEGER NOT NULL DEFAULT 0,
    "failed" INTEGER NOT NULL DEFAULT 0,
    "left" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "costUsd" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "stoppedBy" TEXT,
    "error" TEXT,

    CONSTRAINT "InboxReadBatch_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "InboxReadBatch_slot_key" ON "InboxReadBatch"("slot");

-- CreateIndex
CREATE INDEX "InboxReadBatch_week_startedAt_idx" ON "InboxReadBatch"("week", "startedAt");

-- CreateIndex
CREATE INDEX "InboxSuggestionRun_batchId_idx" ON "InboxSuggestionRun"("batchId");

-- AddForeignKey
ALTER TABLE "InboxSuggestionRun" ADD CONSTRAINT "InboxSuggestionRun_batchId_fkey" FOREIGN KEY ("batchId") REFERENCES "InboxReadBatch"("id") ON DELETE SET NULL ON UPDATE CASCADE;


-- Inbox data stays server-only: no Supabase client role reads or writes it.
ALTER TABLE "InboxReadBatch" ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON "InboxReadBatch" FROM anon, authenticated;
