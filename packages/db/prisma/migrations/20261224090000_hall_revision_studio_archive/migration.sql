-- AlterTable
ALTER TABLE "HallTemplate" ADD COLUMN     "revision" INTEGER NOT NULL DEFAULT 1;

-- AlterTable
ALTER TABLE "WeddingStudioLink" ADD COLUMN     "archivedAt" TIMESTAMPTZ(3);
