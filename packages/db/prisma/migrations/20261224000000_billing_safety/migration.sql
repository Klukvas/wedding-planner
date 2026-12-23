ALTER TYPE "PaymentStatus" ADD VALUE 'held';

ALTER TABLE "Payment"
  ADD COLUMN "paidAmountMinor" INTEGER,
  ADD COLUMN "paidCurrency" TEXT,
  ADD COLUMN "refundDue" TEXT;

ALTER TABLE "Wedding" ADD COLUMN "retentionNoticeTriedAt" TIMESTAMPTZ(3);

-- Older duplicates are given up first, or the indexes below could not be built. A page among
-- them that is still paid later is recorded all the same.
UPDATE "Payment" AS p SET "status" = 'failed'
WHERE p."status" = 'pending' AND EXISTS (
  SELECT 1 FROM "Payment" AS q
  WHERE q."status" = 'pending'
    AND (q."weddingId" = p."weddingId" OR q."studioId" = p."studioId")
    AND (q."createdAt", q."id") > (p."createdAt", p."id")
);

CREATE UNIQUE INDEX "Payment_open_wedding_key" ON "Payment" ("weddingId") WHERE "status" = 'pending';
CREATE UNIQUE INDEX "Payment_open_studio_key" ON "Payment" ("studioId") WHERE "status" = 'pending';
