CREATE TYPE "TimelineShareRole" AS ENUM ('host', 'venue', 'photographer', 'other');
CREATE TYPE "TimelineShareBlock" AS ENUM ('timeline', 'addresses', 'contacts');

ALTER TABLE "TimelineShare"
  ADD COLUMN "requestId" UUID,
  ADD COLUMN "role" "TimelineShareRole",
  ADD COLUMN "blocks" "TimelineShareBlock"[] NOT NULL DEFAULT ARRAY[]::"TimelineShareBlock"[],
  ADD CONSTRAINT "TimelineShare_role_configuration_check" CHECK (
    ("role" IS NULL AND cardinality("blocks") = 0)
    OR ("role" IS NOT NULL AND cardinality("blocks") > 0 AND array_position("blocks", NULL) IS NULL)
  );

CREATE TABLE "TimelineShareContact" (
  "shareId" TEXT NOT NULL,
  "contactId" TEXT NOT NULL,
  CONSTRAINT "TimelineShareContact_pkey" PRIMARY KEY ("shareId", "contactId"),
  CONSTRAINT "TimelineShareContact_shareId_fkey" FOREIGN KEY ("shareId")
    REFERENCES "TimelineShare"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "TimelineShareContact_contactId_fkey" FOREIGN KEY ("contactId")
    REFERENCES "DayContact"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE INDEX "TimelineShare_eventId_idx" ON "TimelineShare" ("eventId");
CREATE INDEX "TimelineShareContact_contactId_idx" ON "TimelineShareContact" ("contactId");

CREATE UNIQUE INDEX "TimelineShare_weddingId_requestId_key" ON "TimelineShare" ("weddingId", "requestId");
