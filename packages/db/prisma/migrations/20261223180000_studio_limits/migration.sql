-- AlterEnum
ALTER TYPE "PlanVersionReason" ADD VALUE 'before_template';

-- AlterTable
ALTER TABLE "TeamInvite" ADD COLUMN     "studioRole" "StudioRole";

-- AlterTable
ALTER TABLE "WeddingStudioLink" ADD COLUMN     "dateAtUnlink" DATE;

-- Links ended before this column existed are anchored to the date as it is now.
UPDATE "WeddingStudioLink" AS l SET "dateAtUnlink" = w."date"
FROM "Wedding" AS w
WHERE w."id" = l."weddingId" AND l."unlinkedAt" IS NOT NULL;

-- A grace without an anchor would last as long as the date keeps moving.
ALTER TABLE "WeddingStudioLink" ADD CONSTRAINT "WeddingStudioLink_grace_anchor_check" CHECK (NOT "fullAccessAtUnlink" OR "dateAtUnlink" IS NOT NULL);
