-- Who we're speaking to on each WhatsApp number. Pure expand: one new enum and
-- two nullable columns on InboxContact. No row is touched, and nothing in the
-- register (venues, acts, organisers, nights) is altered.
CREATE TYPE "InboxPersonRole" AS ENUM ('MANAGER', 'OWNER', 'MARKETING', 'PROMOTER', 'HOST', 'BAND_LEADER', 'MEMBER', 'AGENT');
ALTER TABLE "InboxContact" ADD COLUMN     "person" TEXT,
ADD COLUMN     "personRole" "InboxPersonRole";
