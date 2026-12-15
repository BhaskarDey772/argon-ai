import { getObjectBuffer, putObject } from '../storage/s3.ts';
import { normalize, analyzeContent, type Normalized } from '../validation/analyze.ts';
import { evaluateBasics, evaluateContent, reason } from '../validation/evaluate.ts';
import { enqueue } from '../queue.ts';
import { findImageForProcessing, updateImage, finalizeWithSimilarityCheck, rejectIfProcessing } from './repository.ts';

const keysFor = (id: string) => ({ processed: `processed/${id}.jpg`, thumb: `thumbs/${id}.jpg` });

/** Set in the same write that accepts an image, so "accepted" always means "in the pipeline". */
const FIRST_RUN = { pipelineStatus: 'queued', pipelineRun: 1 } as const;

/**
 * Validation pipeline, cheapest checks first:
 *   decode/convert (HEIC→JPEG) → size/resolution → faces → blur → similarity (under lock).
 * Idempotent: a retried job simply recomputes and overwrites the same keys/row.
 */
export async function processImage(imageId: string): Promise<void> {
  const image = await findImageForProcessing(imageId);
  // Accepted but still queued: a previous attempt may have died before the enqueue below. Adding it twice is harmless.
  if (image?.status === 'accepted' && image.pipelineStatus === 'queued') return enqueue('convert', { imageId, run: image.pipelineRun });
  if (!image || image.status !== 'processing' || !image.originalKey) return; // deleted or already finalized

  const original = await getObjectBuffer(image.originalKey);
  let normalized: Normalized;
  try {
    normalized = await normalize(original, image.mimeType);
  } catch (err) {
    // Corrupt/undecodable file: permanent failure, retrying won't help.
    console.warn(`[worker] decode failed for ${imageId}: ${err instanceof Error ? err.message : err}`);
    await updateImage(imageId, { status: 'rejected', rejectionReasons: [reason('PROCESSING_FAILED')] });
    return;
  }

  const { jpeg, thumb, width, height } = normalized;
  const keys = keysFor(imageId);
  await Promise.all([putObject(keys.processed, jpeg, 'image/jpeg'), putObject(keys.thumb, thumb, 'image/jpeg')]);
  const base = { processedKey: keys.processed, thumbKey: keys.thumb, width, height };

  const basicFailures = evaluateBasics({ sizeBytes: image.sizeBytes, width, height });
  if (basicFailures.length) {
    await updateImage(imageId, { ...base, status: 'rejected', rejectionReasons: basicFailures });
    return;
  }

  const metrics = await analyzeContent(jpeg, width, height);
  const verdict = await finalizeWithSimilarityCheck(imageId, metrics.phash, (nearestDistance) => {
    const failures = evaluateContent({ ...metrics, nearestDistance });
    return {
      ...base,
      faceCount: metrics.faces.length,
      blurScore: metrics.blurScore,
      status: failures.length ? 'rejected' : 'accepted',
      rejectionReasons: failures,
      ...(failures.length ? {} : FIRST_RUN),
    };
  });
  if (verdict.status === 'accepted') await enqueue('convert', { imageId, run: FIRST_RUN.pipelineRun });
}

/** Called once a job has exhausted its retries (e.g. storage outage). Never overrides a verdict that was reached. */
export const markProcessingFailed = (imageId: string): Promise<void> => rejectIfProcessing(imageId, [reason('PROCESSING_FAILED')]);
