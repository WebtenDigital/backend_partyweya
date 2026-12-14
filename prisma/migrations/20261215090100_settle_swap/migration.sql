-- The week review's two answers on a rotation night. On their own: a value
-- added by ADD VALUE can't be used in the transaction that adds it.
ALTER TYPE "SettleAction" ADD VALUE 'SWAP';
ALTER TYPE "SettleAction" ADD VALUE 'REANCHOR';
