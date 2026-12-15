import { consume, isLastAttempt } from './run-service.ts';
import { markProcessingFailed, processImage } from '../images/processor.ts';
import { warmUpFaceModel } from '../validation/faces.ts';
import { publishChange } from '../queue.ts';

/** Part 1 validation. Accepted images are handed to the conversion queue. */
export async function start(): Promise<void> {
  await warmUpFaceModel();
  const worker = consume('validate', async (job) => {
    const { imageId } = job.data;
    try {
      await processImage(imageId);
    } catch (err) {
      console.error(`[validate] attempt ${job.attemptsMade + 1} failed for ${imageId}:`, err);
      if (isLastAttempt(job)) await markProcessingFailed(imageId);
      throw err;
    } finally {
      await publishChange(imageId);
    }
  });
  // Jobs BullMQ fails by itself (worker crashed repeatedly) never reach the catch above.
  worker.on('failed', (job) => {
    if (!job?.finishedOn) return;
    markProcessingFailed(job.data.imageId)
      .then(() => publishChange(job.data.imageId))
      .catch((err: unknown) => console.error('[validate] could not record failure:', err));
  });
}
