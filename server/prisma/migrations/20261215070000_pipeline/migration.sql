-- CreateEnum
CREATE TYPE "pipeline_status" AS ENUM ('queued', 'converting', 'compressing', 'generating', 'completed', 'failed');

-- CreateEnum
CREATE TYPE "stage_status" AS ENUM ('running', 'done', 'failed');

-- AlterTable
ALTER TABLE "images" ADD COLUMN     "pipeline_run" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "pipeline_status" "pipeline_status";

-- CreateTable
CREATE TABLE "image_stages" (
    "image_id" UUID NOT NULL,
    "stage" VARCHAR(16) NOT NULL,
    "status" "stage_status" NOT NULL,
    "attempts" INTEGER NOT NULL,
    "input_bytes" INTEGER,
    "output_bytes" INTEGER,
    "compression_ratio" DOUBLE PRECISION,
    "error_code" VARCHAR(64),
    "error_message" TEXT,
    "started_at" TIMESTAMPTZ(6) NOT NULL,
    "finished_at" TIMESTAMPTZ(6),

    CONSTRAINT "image_stages_pkey" PRIMARY KEY ("image_id","stage")
);

-- CreateTable
CREATE TABLE "image_variants" (
    "image_id" UUID NOT NULL,
    "name" VARCHAR(16) NOT NULL,
    "key" VARCHAR(512) NOT NULL,
    "url" TEXT NOT NULL,
    "format" VARCHAR(16) NOT NULL,
    "width" INTEGER NOT NULL,
    "height" INTEGER NOT NULL,
    "bytes" INTEGER NOT NULL,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "image_variants_pkey" PRIMARY KEY ("image_id","name")
);

-- AddForeignKey
ALTER TABLE "image_stages" ADD CONSTRAINT "image_stages_image_id_fkey" FOREIGN KEY ("image_id") REFERENCES "images"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "image_variants" ADD CONSTRAINT "image_variants_image_id_fkey" FOREIGN KEY ("image_id") REFERENCES "images"("id") ON DELETE CASCADE ON UPDATE CASCADE;

