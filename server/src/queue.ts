import { PgBoss } from 'pg-boss';
import { config } from './config.ts';

// Postgres-backed job queue (SKIP LOCKED under the hood): durable, retryable,
// horizontally scalable workers, and no extra infra (Redis) to run.
export const QUEUE = 'image.validate';
export const RETRY_LIMIT = 2;

export const boss = new PgBoss(config.databaseUrl);

let started: Promise<void> | undefined;
export function startQueue(): Promise<void> {
  started ??= (async () => {
    boss.on('error', (err) => console.error('[queue]', err));
    await boss.start();
    await boss.createQueue(QUEUE, { retryLimit: RETRY_LIMIT, retryBackoff: true, notify: true });
  })();
  return started;
}

export const enqueueValidation = (imageId: string) => boss.send(QUEUE, { imageId });
