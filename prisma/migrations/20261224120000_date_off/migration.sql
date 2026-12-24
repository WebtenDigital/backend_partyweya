-- A date taken off, kept for good: who said it, why, the date as it was before, and its Undo.
-- Additive only: a new enum and a new table; nothing existing changes. Internal — never public.
-- CreateEnum
CREATE TYPE "OffSaidBy" AS ENUM ('VENUE', 'ACT', 'FLYER', 'US');

-- CreateTable
CREATE TABLE "DateOff" (
    "id" TEXT NOT NULL,
    "occurrenceId" TEXT NOT NULL,
    "residencyId" TEXT,
    "date" DATE NOT NULL,
    "reason" TEXT NOT NULL,
    "saidBy" "OffSaidBy" NOT NULL,
    "source" "Source",
    "via" TEXT NOT NULL,
    "before" JSONB NOT NULL,
    "madeForOff" BOOLEAN NOT NULL DEFAULT false,
    "offAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "offBy" TEXT NOT NULL,
    "undoneAt" TIMESTAMP(3),
    "undoneBy" TEXT,

    CONSTRAINT "DateOff_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "DateOff_occurrenceId_idx" ON "DateOff"("occurrenceId");

-- CreateIndex
CREATE INDEX "DateOff_residencyId_date_idx" ON "DateOff"("residencyId", "date");

-- AddForeignKey
ALTER TABLE "DateOff" ADD CONSTRAINT "DateOff_occurrenceId_fkey" FOREIGN KEY ("occurrenceId") REFERENCES "Occurrence"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DateOff" ADD CONSTRAINT "DateOff_residencyId_fkey" FOREIGN KEY ("residencyId") REFERENCES "Residency"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Never public: no access for Supabase's API roles (as InboxSuggestion, PaidEngagement).
ALTER TABLE "DateOff" ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON "DateOff" FROM anon, authenticated;
