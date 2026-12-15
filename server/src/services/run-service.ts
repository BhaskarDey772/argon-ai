import { UnrecoverableError, Worker, type Job } from 'bullmq';
import sharp from 'sharp';
import { config } from '../config.ts';
import { connect, enqueue, publishChange, type ImageJob, type QueueName } from '../queue.ts';
import { describeFailure } from '../pipeline/errors.ts';
import { beginStage, failStage, finishStage, type Stage, type StageResult } from '../pipeline/repository.ts';
import type { Image } from '../generated/prisma/client.ts';

// One thread per image: capacity then comes from concurrency and replicas, not from hidden libvips threads.
sharp.concurrency(1);

const workers: Worker<ImageJob>[] = [];

/** On SIGTERM (scale-down, deploy) take no new jobs, finish the current ones, then exit. */
function shutDown(): void {
  void Promise.allSettled(workers.map((worker) => worker.close())).then(() => process.exit(0));
}

export function consume(name: QueueName, handler: (job: Job<ImageJob>) => Promise<void>): Worker<ImageJob> {
  const worker = new Worker<ImageJob>(name, handler, {
    connection: connect(null),
    concurrency: config.workerConcurrency,
    // If this process dies, its lock expires and another worker picks the job up.
    lockDuration: 30_000,
    stalledInterval: 10_000,
  });
  worker.on('error', (err) => console.error(`[${name}]`, err.message));
  worker.on('stalled', (jobId) => console.warn(`[${name}] ${jobId} was abandoned by a dead worker, requeued`));
  if (workers.push(worker) === 1) {
    process.once('SIGTERM', shutDown);
    process.once('SIGINT', shutDown);
  }
  console.log(`[${name}] service ready (concurrency ${config.workerConcurrency})`);
  return worker;
}

export const isLastAttempt = (job: Job): boolean => job.attemptsMade + 1 >= (job.opts.attempts ?? 1);

interface StageService {
  stage: Stage;
  next: Stage | null;
  work: (image: Image) => Promise<StageResult>;
}

/** The part all three services share: claim → work → record → hand over to the next queue. */
export function runStageService({ stage, next, work }: StageService): void {
  const handOver = async (job: ImageJob): Promise<void> => {
    if (next) await enqueue(next, job);
    await publishChange(job.imageId);
  };

  const recordFailure = async (job: Job<ImageJob>, attempts: number, err: unknown): Promise<void> => {
    if (await failStage(job.data, stage, attempts, describeFailure(err))) await publishChange(job.data.imageId);
  };

  const worker = consume(stage, async (job) => {
    const attempt = job.attemptsMade + 1;
    try {
      const begun = await beginStage(job.data, stage, attempt);
      if (begun.kind === 'stale') return; // deleted, or replaced by a newer run
      if (begun.kind === 'already-done') return await handOver(job.data); // died between the DB write and the enqueue
      await publishChange(job.data.imageId);
      const result = await work(begun.image);
      if (await finishStage(job.data, stage, result)) await handOver(job.data);
    } catch (err) {
      const failure = describeFailure(err);
      console.error(`[${stage}] ${job.id} attempt ${attempt}/${job.opts.attempts} failed (${failure.code}):`, err);
      if (failure.permanent || isLastAttempt(job)) await recordFailure(job, attempt, err);
      if (failure.permanent) throw new UnrecoverableError(failure.message);
      throw err; // BullMQ retries with backoff
    }
  });

  // Jobs that keep killing their worker are failed by BullMQ itself, without calling the handler above.
  worker.on('failed', (job, err) => {
    if (!job?.finishedOn) return; // will be retried
    recordFailure(job, job.attemptsMade, err).catch((e: unknown) => console.error(`[${stage}] could not record failure:`, e));
  });
}
