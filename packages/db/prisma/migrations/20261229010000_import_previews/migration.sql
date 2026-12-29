-- Previews of a guest list: short-lived copies of a parsed file. UNLOGGED writes no WAL, and
-- pg_dump --no-unlogged-table-data leaves the rows out of every backup; after a crash the table
-- comes back empty, which only asks for the file again.
CREATE UNLOGGED TABLE "ImportPreview" (
  "id" TEXT NOT NULL,
  "weddingId" TEXT NOT NULL,
  "userId" TEXT NOT NULL,
  "data" BYTEA NOT NULL,
  "size" INTEGER NOT NULL,
  "expiresAt" TIMESTAMPTZ(3) NOT NULL,
  "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "ImportPreview_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "ImportPreview_size_check"
    CHECK ("size" = octet_length("data") AND "size" <= 1048576)
);

CREATE UNIQUE INDEX "ImportPreview_weddingId_userId_key"
  ON "ImportPreview" ("weddingId", "userId");

CREATE INDEX "ImportPreview_userId_createdAt_idx"
  ON "ImportPreview" ("userId", "createdAt");

CREATE INDEX "ImportPreview_expiresAt_idx"
  ON "ImportPreview" ("expiresAt");

ALTER TABLE "ImportPreview"
  ADD CONSTRAINT "ImportPreview_weddingId_fkey"
  FOREIGN KEY ("weddingId") REFERENCES "Wedding"("id")
  ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "ImportPreview"
  ADD CONSTRAINT "ImportPreview_userId_fkey"
  FOREIGN KEY ("userId") REFERENCES "User"("id")
  ON DELETE CASCADE ON UPDATE CASCADE;
