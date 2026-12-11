-- Why a night is on Wednesday's call list. Pure expand: one nullable column.
-- The sheet import writes it from NEEDS A CALL; a call that confirms the night
-- clears it. No rows touched.
ALTER TABLE "Occurrence" ADD COLUMN "callNote" TEXT;
