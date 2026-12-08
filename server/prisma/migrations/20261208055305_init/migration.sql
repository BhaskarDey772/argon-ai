-- CreateEnum
CREATE TYPE "image_status" AS ENUM ('processing', 'accepted', 'rejected');

-- CreateTable
CREATE TABLE "images" (
    "id" UUID NOT NULL,
    "original_name" VARCHAR(255) NOT NULL,
    "mime_type" VARCHAR(64),
    "size_bytes" INTEGER NOT NULL,
    "status" "image_status" NOT NULL DEFAULT 'processing',
    "rejection_reasons" JSONB NOT NULL DEFAULT '[]',
    "original_key" VARCHAR(512),
    "processed_key" VARCHAR(512),
    "thumb_key" VARCHAR(512),
    "width" INTEGER,
    "height" INTEGER,
    "face_count" INTEGER,
    "blur_score" DOUBLE PRECISION,
    "phash" BIGINT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "images_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "images_created_at_id_idx" ON "images"("created_at" DESC, "id" DESC);

-- CreateIndex
CREATE INDEX "images_status_created_at_id_idx" ON "images"("status", "created_at" DESC, "id" DESC);

-- Similarity check only compares against accepted images; a partial index keeps that set small.
-- (Hand-written: Prisma schema cannot express partial indexes.)
CREATE INDEX "images_accepted_phash_idx" ON "images" ("phash") WHERE "status" = 'accepted';
