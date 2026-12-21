-- Offers: THEME joins DRINK / FOOD / ENTRY (OTHER stays). And OFFER, the week
-- review's record of an offer a sender named, with the message as evidence.
-- Additive enum values only.
ALTER TYPE "PerkKind" ADD VALUE 'THEME';
ALTER TYPE "SettleAction" ADD VALUE 'OFFER';
