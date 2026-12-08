import { config } from './config.ts';
import { boss, startQueue, QUEUE } from './queue.ts';
import { processImage, markProcessingFailed } from './images/processor.ts';
import { warmUpFaceModel } from './validation/faces.ts';

export async function startWorker(): Promise<void> {
  await Promise.all([startQueue(), warmUpFaceModel()]);
  await boss.work(
    QUEUE,
    { localConcurrency: config.workerConcurrency, includeMetadata: true, pollingIntervalSeconds: 1 },
    async ([job]) => {
      if (!job) return;
      const { imageId } = job.data as { imageId: string };
      try {
        await processImage(imageId);
      } catch (err) {
        console.error(`[worker] attempt ${job.retryCount + 1} failed for ${imageId}:`, err);
        if (job.retryCount >= job.retryLimit) await markProcessingFailed(imageId);
        throw err; // let pg-boss schedule the retry with backoff
      }
    },
  );
  console.log(`[worker] listening on "${QUEUE}" (concurrency ${config.workerConcurrency})`);
}

// Standalone mode: `npm run worker` to scale workers independently of the API.
if (import.meta.url === `file://${process.argv[1]}`) {
  startWorker().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
