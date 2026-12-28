-- Posters (carousel fix 2): a night's flyer, kept for good. Additive only:
-- two new tables, two new enums, one new settlement action. Nothing existing
-- changes; inbox-media keeps its 90-day expiry.

-- CreateEnum
CREATE TYPE "PosterSource" AS ENUM ('WHATSAPP', 'UPLOAD', 'URL');

-- CreateEnum
CREATE TYPE "DriveStatus" AS ENUM ('PENDING', 'STORED', 'FAILED');

-- AlterEnum
ALTER TYPE "SettleAction" ADD VALUE 'POSTER';

-- CreateTable
CREATE TABLE "Poster" (
    "id" TEXT NOT NULL,
    "residencyId" TEXT,
    "date" DATE,
    "occurrenceId" TEXT,
    "storagePath" TEXT NOT NULL,
    "sha256" TEXT NOT NULL,
    "mimeType" TEXT NOT NULL,
    "bytes" INTEGER NOT NULL,
    "width" INTEGER,
    "height" INTEGER,
    "source" "PosterSource" NOT NULL,
    "messageId" TEXT,
    "imageUrl" TEXT,
    "originalUrl" TEXT,
    "showsDate" BOOLEAN NOT NULL,
    "showsGuest" BOOLEAN NOT NULL,
    "addedBy" TEXT NOT NULL,
    "addedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "retiredAt" TIMESTAMP(3),
    "driveFileId" TEXT,
    "driveStatus" "DriveStatus" NOT NULL DEFAULT 'PENDING',
    "driveError" TEXT,
    "driveAttempts" INTEGER NOT NULL DEFAULT 0,
    "driveLastAttemptAt" TIMESTAMP(3),

    CONSTRAINT "Poster_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "DriveGrant" (
    "id" TEXT NOT NULL DEFAULT 'drive',
    "email" TEXT NOT NULL,
    "refreshToken" TEXT NOT NULL,
    "folderId" TEXT,
    "folderName" TEXT,
    "grantedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastError" TEXT,
    "lastErrorAt" TIMESTAMP(3),

    CONSTRAINT "DriveGrant_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "Poster_residencyId_idx" ON "Poster"("residencyId");

-- CreateIndex
CREATE INDEX "Poster_occurrenceId_idx" ON "Poster"("occurrenceId");

-- CreateIndex
CREATE INDEX "Poster_sha256_idx" ON "Poster"("sha256");

-- CreateIndex
CREATE INDEX "Poster_driveStatus_idx" ON "Poster"("driveStatus");

-- AddForeignKey
ALTER TABLE "Poster" ADD CONSTRAINT "Poster_residencyId_fkey" FOREIGN KEY ("residencyId") REFERENCES "Residency"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Poster" ADD CONSTRAINT "Poster_occurrenceId_fkey" FOREIGN KEY ("occurrenceId") REFERENCES "Occurrence"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Poster" ADD CONSTRAINT "Poster_messageId_fkey" FOREIGN KEY ("messageId") REFERENCES "InboxMessage"("id") ON DELETE SET NULL ON UPDATE CASCADE;


-- What a poster belongs to: exactly one of a standing night (residencyId alone),
-- one date of it (residencyId + date), or a dated night (occurrenceId alone).
ALTER TABLE "Poster" ADD CONSTRAINT "Poster_belongs_to_one" CHECK (
    ("residencyId" IS NOT NULL AND "occurrenceId" IS NULL)
    OR ("residencyId" IS NULL AND "occurrenceId" IS NOT NULL AND "date" IS NULL)
);

-- A standing poster is used every week: it must name no date and no guest.
ALTER TABLE "Poster" ADD CONSTRAINT "Poster_standing_is_generic" CHECK (
    NOT ("residencyId" IS NOT NULL AND "date" IS NULL AND ("showsDate" OR "showsGuest"))
);

-- At most one live poster per standing night, per date, per dated night: a new one retires the old.
CREATE UNIQUE INDEX "Poster_one_live_standing" ON "Poster"("residencyId") WHERE "date" IS NULL AND "retiredAt" IS NULL AND "residencyId" IS NOT NULL;
CREATE UNIQUE INDEX "Poster_one_live_per_date" ON "Poster"("residencyId", "date") WHERE "date" IS NOT NULL AND "retiredAt" IS NULL;
CREATE UNIQUE INDEX "Poster_one_live_per_occurrence" ON "Poster"("occurrenceId") WHERE "occurrenceId" IS NOT NULL AND "retiredAt" IS NULL;

-- One Drive grant per database.
ALTER TABLE "DriveGrant" ADD CONSTRAINT "DriveGrant_one_row" CHECK ("id" = 'drive');

-- Internal: never readable through Supabase's public API (the grant holds a refresh token).
ALTER TABLE "Poster" ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON "Poster" FROM anon, authenticated;
ALTER TABLE "DriveGrant" ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON "DriveGrant" FROM anon, authenticated;
