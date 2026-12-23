ALTER TABLE "StudioSubscription"
  ADD COLUMN "purchaseRequestId" TEXT,
  ADD COLUMN "paymentHeld" BOOLEAN NOT NULL DEFAULT false;

-- One open page per owner, kept by the database itself: a release from before the unique
-- indexes opens a second page without giving up the first, and would otherwise fail on them.
CREATE FUNCTION "payment_one_open"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  UPDATE "Payment" SET "status" = 'failed'
  WHERE "status" = 'pending'
    AND ("weddingId" = NEW."weddingId" OR "studioId" = NEW."studioId");
  RETURN NEW;
END $$;

CREATE TRIGGER "Payment_one_open" BEFORE INSERT ON "Payment"
  FOR EACH ROW WHEN (NEW."status" = 'pending') EXECUTE FUNCTION "payment_one_open"();
