-- Paid clients, dated (additive: Venue/Act/Organiser.paidClient stay until a
-- later release drops them). A venue, act or organiser pays for a period; a
-- night is PAID on a date inside one (src/lib/build/paid.ts). Internal only.

-- CreateTable
CREATE TABLE "PaidEngagement" (
    "id" TEXT NOT NULL,
    "venueId" TEXT,
    "actId" TEXT,
    "organiserId" TEXT,
    "product" TEXT NOT NULL,
    "startDate" DATE NOT NULL,
    "endDate" DATE NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PaidEngagement_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "PaidEngagement_venueId_idx" ON "PaidEngagement"("venueId");

-- CreateIndex
CREATE INDEX "PaidEngagement_actId_idx" ON "PaidEngagement"("actId");

-- CreateIndex
CREATE INDEX "PaidEngagement_organiserId_idx" ON "PaidEngagement"("organiserId");

-- CreateIndex
CREATE INDEX "PaidEngagement_startDate_endDate_idx" ON "PaidEngagement"("startDate", "endDate");

-- AddForeignKey
ALTER TABLE "PaidEngagement" ADD CONSTRAINT "PaidEngagement_venueId_fkey" FOREIGN KEY ("venueId") REFERENCES "Venue"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PaidEngagement" ADD CONSTRAINT "PaidEngagement_actId_fkey" FOREIGN KEY ("actId") REFERENCES "Act"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PaidEngagement" ADD CONSTRAINT "PaidEngagement_organiserId_fkey" FOREIGN KEY ("organiserId") REFERENCES "Organiser"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- Exactly one client; both dates inclusive, the end never before the start.
ALTER TABLE "PaidEngagement" ADD CONSTRAINT paid_engagement_one_client
  CHECK (num_nonnulls("venueId", "actId", "organiserId") = 1);
ALTER TABLE "PaidEngagement" ADD CONSTRAINT paid_engagement_dates
  CHECK ("endDate" >= "startDate");

-- Never public: no view reads it, and the public roles can't.
ALTER TABLE "PaidEngagement" ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON "PaidEngagement" FROM anon, authenticated;
