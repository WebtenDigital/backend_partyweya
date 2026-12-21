-- Stage 2: Claude pre-fills the week review. Suggestions are a pre-fill, never a write;
-- InboxSettlement.suggestionId records which applied action came from one. Additive only.
-- CreateEnum
CREATE TYPE "SuggestAction" AS ENUM ('CONFIRM', 'TIME', 'PRICE', 'LINEUP', 'OFF', 'REMOVE', 'ADD', 'OFFER', 'FLYER_LEAD');

-- CreateEnum
CREATE TYPE "SuggestConfidence" AS ENUM ('EXACT', 'LIKELY', 'UNSURE');

-- CreateEnum
CREATE TYPE "SuggestStatus" AS ENUM ('OPEN', 'ACCEPTED', 'EDITED', 'DISMISSED', 'STALE');

-- AlterTable
ALTER TABLE "InboxSettlement" ADD COLUMN     "suggestionId" TEXT;

-- CreateTable
CREATE TABLE "InboxSuggestionRun" (
    "id" TEXT NOT NULL,
    "contactPhone" TEXT NOT NULL,
    "week" DATE NOT NULL,
    "lastMessageId" TEXT,
    "lastMessageAt" TIMESTAMP(3),
    "model" TEXT NOT NULL,
    "inputTokens" INTEGER NOT NULL DEFAULT 0,
    "outputTokens" INTEGER NOT NULL DEFAULT 0,
    "cacheReadTokens" INTEGER NOT NULL DEFAULT 0,
    "cacheWriteTokens" INTEGER NOT NULL DEFAULT 0,
    "costUsd" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "notes" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "mediaSent" INTEGER NOT NULL DEFAULT 0,
    "mediaOmitted" INTEGER NOT NULL DEFAULT 0,
    "error" TEXT,
    "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finishedAt" TIMESTAMP(3),

    CONSTRAINT "InboxSuggestionRun_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "InboxSuggestion" (
    "id" TEXT NOT NULL,
    "week" DATE NOT NULL,
    "contactPhone" TEXT NOT NULL,
    "runId" TEXT NOT NULL,
    "residencyId" TEXT,
    "occurrenceId" TEXT,
    "date" DATE,
    "action" "SuggestAction" NOT NULL,
    "payload" JSONB NOT NULL,
    "confidence" "SuggestConfidence" NOT NULL,
    "reason" TEXT NOT NULL,
    "evidenceMessageIds" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "status" "SuggestStatus" NOT NULL DEFAULT 'OPEN',
    "dismissReason" TEXT,
    "decidedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "InboxSuggestion_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "InboxSuggestionRun_week_contactPhone_idx" ON "InboxSuggestionRun"("week", "contactPhone");

-- CreateIndex
CREATE INDEX "InboxSuggestion_week_contactPhone_status_idx" ON "InboxSuggestion"("week", "contactPhone", "status");

-- AddForeignKey
ALTER TABLE "InboxSuggestion" ADD CONSTRAINT "InboxSuggestion_runId_fkey" FOREIGN KEY ("runId") REFERENCES "InboxSuggestionRun"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- Message-derived, internal only: no view reads these, and the public roles can't.
ALTER TABLE "InboxSuggestionRun" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "InboxSuggestion" ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON "InboxSuggestionRun" FROM anon, authenticated;
REVOKE ALL ON "InboxSuggestion" FROM anon, authenticated;
