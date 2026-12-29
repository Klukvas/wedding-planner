ALTER TABLE "Payment" ADD COLUMN "providerTransactionId" TEXT;

CREATE UNIQUE INDEX "Payment_provider_providerTransactionId_key"
  ON "Payment"("provider", "providerTransactionId");
