-- How much of a payment the provider has returned, as far as its events told.
ALTER TABLE "Payment" ADD COLUMN "refundedAmountMinor" INTEGER;
