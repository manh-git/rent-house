-- AlterTable
ALTER TABLE "Media" ADD COLUMN     "ai_confidence" DOUBLE PRECISION,
ADD COLUMN     "ai_declared" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "ai_detected" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "ai_generator" TEXT,
ADD COLUMN     "ai_signals" JSONB;

-- AlterTable
ALTER TABLE "Posts" ADD COLUMN     "has_ai_images" BOOLEAN NOT NULL DEFAULT false;
