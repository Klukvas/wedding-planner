-- AlterTable
ALTER TABLE "FloorPlan" ADD COLUMN     "parts" JSONB NOT NULL DEFAULT '[]';

-- AlterTable
ALTER TABLE "HallTemplate" ADD COLUMN     "parts" JSONB NOT NULL DEFAULT '[]';
