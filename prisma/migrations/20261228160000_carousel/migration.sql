-- The weekly carousel (carousel fix 5): drawn by the backend from the week's
-- pasted card list. Additive only: one new enum, three new tables. Nothing
-- existing changes; no register table is touched.

-- CreateEnum
CREATE TYPE "CarouselPhotoKind" AS ENUM ('COVER', 'BACKGROUND');

-- CreateTable
CREATE TABLE "CarouselPhoto" (
    "id" TEXT NOT NULL,
    "kind" "CarouselPhotoKind" NOT NULL,
    "storagePath" TEXT NOT NULL,
    "sha256" TEXT NOT NULL,
    "mimeType" TEXT NOT NULL,
    "bytes" INTEGER NOT NULL,
    "width" INTEGER NOT NULL,
    "height" INTEGER NOT NULL,
    "fileName" TEXT NOT NULL,
    "credit" TEXT NOT NULL,
    "focusX" DOUBLE PRECISION NOT NULL DEFAULT 0.5,
    "focusY" DOUBLE PRECISION NOT NULL DEFAULT 0.5,
    "zoom" DOUBLE PRECISION NOT NULL DEFAULT 1,
    "usedBefore" DATE,
    "addedBy" TEXT NOT NULL,
    "addedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "retiredAt" TIMESTAMP(3),

    CONSTRAINT "CarouselPhoto_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CarouselVersion" (
    "id" TEXT NOT NULL,
    "week" DATE NOT NULL,
    "n" INTEGER NOT NULL,
    "cards" JSONB NOT NULL,
    "coverCredit" TEXT,
    "note" TEXT,
    "savedBy" TEXT NOT NULL,
    "savedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "renderedAt" TIMESTAMP(3),
    "renders" JSONB,

    CONSTRAINT "CarouselVersion_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CarouselPhotoUse" (
    "versionId" TEXT NOT NULL,
    "photoId" TEXT NOT NULL,
    "role" "CarouselPhotoKind" NOT NULL,
    "fromSlide" INTEGER,
    "toSlide" INTEGER,

    CONSTRAINT "CarouselPhotoUse_pkey" PRIMARY KEY ("versionId","photoId")
);

-- CreateIndex
CREATE UNIQUE INDEX "CarouselPhoto_sha256_key" ON "CarouselPhoto"("sha256");

-- CreateIndex
CREATE UNIQUE INDEX "CarouselVersion_week_n_key" ON "CarouselVersion"("week", "n");

-- CreateIndex
CREATE INDEX "CarouselPhotoUse_photoId_idx" ON "CarouselPhotoUse"("photoId");

-- AddForeignKey
ALTER TABLE "CarouselPhotoUse" ADD CONSTRAINT "CarouselPhotoUse_versionId_fkey" FOREIGN KEY ("versionId") REFERENCES "CarouselVersion"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CarouselPhotoUse" ADD CONSTRAINT "CarouselPhotoUse_photoId_fkey" FOREIGN KEY ("photoId") REFERENCES "CarouselPhoto"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- Checked in SQL: a focus point is inside the photo, zoom crops in (never
-- out), and a background use names its slides (the cover is slide 1).
ALTER TABLE "CarouselPhoto" ADD CONSTRAINT "CarouselPhoto_focus_check" CHECK ("focusX" >= 0 AND "focusX" <= 1 AND "focusY" >= 0 AND "focusY" <= 1);
ALTER TABLE "CarouselPhoto" ADD CONSTRAINT "CarouselPhoto_zoom_check" CHECK ("zoom" >= 1 AND "zoom" <= 4);
ALTER TABLE "CarouselPhotoUse" ADD CONSTRAINT "CarouselPhotoUse_slides_check" CHECK (
  ("role" = 'COVER' AND "fromSlide" IS NULL AND "toSlide" IS NULL)
  OR ("role" = 'BACKGROUND' AND "fromSlide" >= 2 AND "toSlide" >= "fromSlide")
);
