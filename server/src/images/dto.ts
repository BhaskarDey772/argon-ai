import { signedUrl } from '../storage/s3.ts';
import type { PublicImage } from './repository.ts';

type StageRow = PublicImage['stages'][number];

const STAGE_ORDER = ['convert', 'compress', 'variants'];
const VARIANT_ORDER = ['thumbnail', 'web', 'full'];

const toStage = (s: StageRow) => ({
  stage: s.stage,
  status: s.status,
  attempts: s.attempts,
  inputBytes: s.inputBytes,
  outputBytes: s.outputBytes,
  compressionRatio: s.compressionRatio,
  durationMs: s.finishedAt ? s.finishedAt.getTime() - s.startedAt.getTime() : null,
  error: s.errorCode ? { code: s.errorCode, message: s.errorMessage } : null,
});

/** API shape of an image. The bucket is private, so every URL handed out is presigned and short-lived. */
export async function toDto(row: PublicImage) {
  const stages = row.stages.map(toStage).sort((a, b) => STAGE_ORDER.indexOf(a.stage) - STAGE_ORDER.indexOf(b.stage));
  const failed = stages.find((s) => s.error);
  const variants = await Promise.all(
    row.variants.map(async ({ key, url, ...meta }) => ({ ...meta, url: await signedUrl(key), storageUrl: url })),
  );
  return {
    id: row.id,
    originalName: row.originalName,
    status: row.status,
    reasons: row.rejectionReasons,
    sizeBytes: row.sizeBytes,
    width: row.width,
    height: row.height,
    faceCount: row.faceCount,
    blurScore: row.blurScore,
    previewUrl: await signedUrl(row.thumbKey ?? row.variants.find((v) => v.name === 'thumbnail')?.key ?? null),
    pipeline: row.pipelineStatus && {
      status: row.pipelineStatus,
      run: row.pipelineRun,
      error: failed ? { stage: failed.stage, ...failed.error } : null,
      stages,
    },
    variants: variants.sort((a, b) => VARIANT_ORDER.indexOf(a.name) - VARIANT_ORDER.indexOf(b.name)),
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}
