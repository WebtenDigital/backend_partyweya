-- Moving a one-off to another date: the night keeps its row (its id is renamed
-- when it carries the date; every foreign key to Occurrence cascades on update)
-- and this table keeps the old id and date. Additive only: one new table.
-- Nothing existing changes.

-- CreateTable
CREATE TABLE "OccurrenceMove" (
    "id" TEXT NOT NULL,
    "occurrenceId" TEXT NOT NULL,
    "fromId" TEXT NOT NULL,
    "fromDate" DATE NOT NULL,
    "toDate" DATE NOT NULL,
    "movedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "movedBy" TEXT NOT NULL,

    CONSTRAINT "OccurrenceMove_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "OccurrenceMove_fromId_idx" ON "OccurrenceMove"("fromId");

-- CreateIndex
CREATE INDEX "OccurrenceMove_occurrenceId_idx" ON "OccurrenceMove"("occurrenceId");

-- AddForeignKey
ALTER TABLE "OccurrenceMove" ADD CONSTRAINT "OccurrenceMove_occurrenceId_fkey" FOREIGN KEY ("occurrenceId") REFERENCES "Occurrence"("id") ON DELETE CASCADE ON UPDATE CASCADE;
