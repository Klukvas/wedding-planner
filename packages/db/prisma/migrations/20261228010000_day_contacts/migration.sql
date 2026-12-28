CREATE TYPE "DayContactRole" AS ENUM (
  'groom', 'bride', 'parent', 'witness', 'coordinator',
  'host', 'venue', 'photographer', 'videographer',
  'music', 'decorator', 'transport', 'other'
);

ALTER TYPE "DeletionKind" ADD VALUE 'day_contact';

ALTER TABLE "DeletionRequest"
  ADD COLUMN "dayContactId" TEXT;

CREATE TABLE "DayContact" (
  "id" TEXT NOT NULL,
  "weddingId" TEXT NOT NULL,
  "eventId" TEXT,
  "vendorId" TEXT,
  "guestId" TEXT,
  "name" TEXT NOT NULL,
  "role" "DayContactRole" NOT NULL,
  "company" TEXT,
  "phoneE164" TEXT,
  "email" TEXT,
  "arrivalTime" TEXT,
  "callFor" TEXT,
  "privateNote" TEXT,
  "sourcePhone" TEXT,
  "sortOrder" INTEGER NOT NULL DEFAULT 0,
  "version" INTEGER NOT NULL DEFAULT 0,
  "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMPTZ(3) NOT NULL,

  CONSTRAINT "DayContact_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "DayContact_source_check"
    CHECK (num_nonnulls("vendorId", "guestId") <= 1),
  CONSTRAINT "DayContact_name_check"
    CHECK (length(btrim("name")) > 0),
  CONSTRAINT "DayContact_phone_check"
    CHECK ("phoneE164" ~ '^\+[1-9][0-9]{6,14}$'),
  CONSTRAINT "DayContact_arrival_check"
    CHECK ("arrivalTime" ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'),
  CONSTRAINT "DayContact_order_check"
    CHECK ("sortOrder" >= 0 AND "version" >= 0)
);

ALTER TABLE "TimelineItem"
  ADD COLUMN "responsibleContactId" TEXT;

CREATE INDEX "DayContact_weddingId_sortOrder_id_idx"
  ON "DayContact" ("weddingId", "sortOrder", "id");

CREATE INDEX "DayContact_eventId_idx"
  ON "DayContact" ("eventId");

CREATE INDEX "DayContact_vendorId_idx"
  ON "DayContact" ("vendorId");

CREATE INDEX "DayContact_guestId_idx"
  ON "DayContact" ("guestId");

CREATE INDEX "TimelineItem_responsibleContactId_idx"
  ON "TimelineItem" ("responsibleContactId");

ALTER TABLE "DayContact"
  ADD CONSTRAINT "DayContact_weddingId_fkey"
  FOREIGN KEY ("weddingId") REFERENCES "Wedding"("id")
  ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "DayContact"
  ADD CONSTRAINT "DayContact_eventId_fkey"
  FOREIGN KEY ("eventId") REFERENCES "Event"("id")
  ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "DayContact"
  ADD CONSTRAINT "DayContact_vendorId_fkey"
  FOREIGN KEY ("vendorId") REFERENCES "Vendor"("id")
  ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "DayContact"
  ADD CONSTRAINT "DayContact_guestId_fkey"
  FOREIGN KEY ("guestId") REFERENCES "Guest"("id")
  ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "TimelineItem"
  ADD CONSTRAINT "TimelineItem_responsibleContactId_fkey"
  FOREIGN KEY ("responsibleContactId") REFERENCES "DayContact"("id")
  ON DELETE SET NULL ON UPDATE CASCADE;

CREATE INDEX "DeletionRequest_dayContactId_idx" ON "DeletionRequest" ("dayContactId");
