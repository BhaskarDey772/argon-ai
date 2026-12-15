import { Queue } from 'bullmq';
import { Redis } from 'ioredis';
import { config, pipeline } from './config.ts';

/** One queue per service, so each has its own backlog and is scaled on its own. */
export const QUEUES = ['validate', 'convert', 'compress', 'variants'] as const;
export type QueueName = (typeof QUEUES)[number];

export interface ImageJob {
  imageId: string;
  /** Pipeline run the job belongs to; validation uses 0. */
  run: number;
}

/** BullMQ workers need maxRetriesPerRequest: null (wait for Redis); producers should fail fast instead. */
export const connect = (maxRetriesPerRequest: number | null): Redis => {
  const redis = new Redis(config.redisUrl, { maxRetriesPerRequest });
  redis.on('error', (err: Error) => console.error('[redis]', err.message));
  return redis;
};

const producer = connect(3);

const queues = new Map(
  QUEUES.map((name) => [
    name,
    new Queue<ImageJob>(name, {
      connection: producer,
      defaultJobOptions: {
        attempts: pipeline.maxAttempts,
        backoff: { type: 'exponential', delay: pipeline.retryDelayMs },
        removeOnComplete: { age: 3600, count: 5000 },
        removeOnFail: { age: 7 * 24 * 3600 },
      },
    }),
  ]),
);

const queue = (name: QueueName): Queue<ImageJob> => queues.get(name)!;

/**
 * The id is deterministic, so enqueueing the same image and run twice is a no-op. That is why a stage can
 * write to the database first and enqueue second: if it dies in between, the retry simply enqueues again.
 */
export async function enqueue(name: QueueName, job: ImageJob): Promise<void> {
  await queue(name).add(name, job, { jobId: `${job.imageId}-r${job.run}` });
}

export async function queueCounts(): Promise<Record<string, Record<string, number>>> {
  const entries = await Promise.all(
    QUEUES.map(async (name) => [name, await queue(name).getJobCounts('waiting', 'active', 'delayed', 'failed')] as const),
  );
  return Object.fromEntries(entries);
}

const CHANNEL = 'image-changed';

/** Tells every API instance that an image's row changed. Only a hint (the row is the truth), so never throws. */
export async function publishChange(imageId: string): Promise<void> {
  try {
    await producer.publish(CHANNEL, imageId);
  } catch (err) {
    console.error('[events] publish failed:', err);
  }
}

export async function subscribeToChanges(onChange: (imageId: string) => void): Promise<void> {
  const subscriber = connect(null);
  subscriber.on('message', (_channel: string, imageId: string) => onChange(imageId));
  await subscriber.subscribe(CHANNEL);
}
