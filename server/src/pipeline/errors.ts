import { pipeline } from '../config.ts';
import { StorageError } from '../storage/s3.ts';

export interface Failure {
  code: string;
  message: string;
  /** Retrying can't help (bad file), so the job stops at once. */
  permanent: boolean;
}

/** The file itself is bad. */
export class UnprocessableError extends Error {
  constructor(message: string, cause?: unknown) {
    super(message, { cause });
    this.name = 'UnprocessableError';
  }
}

const detail = (err: unknown): string => (err instanceof Error ? err.message : String(err)).split('\n')[0]!.trim();

/** Turns any thrown error into the reason stored in the database and shown to the user. */
export function describeFailure(err: unknown): Failure {
  if (err instanceof UnprocessableError) {
    return { code: 'UNPROCESSABLE_IMAGE', message: `${err.message}: ${detail(err.cause)}`, permanent: true };
  }
  if (err instanceof StorageError && err.notFound) {
    return { code: 'SOURCE_MISSING', message: 'The stored source file no longer exists', permanent: true };
  }
  if (err instanceof StorageError) {
    return { code: 'STORAGE_UNAVAILABLE', message: `Could not reach file storage after ${pipeline.maxAttempts} attempts`, permanent: false };
  }
  if (err instanceof Error && /stalled more than/.test(err.message)) {
    return { code: 'WORKER_CRASHED', message: 'The worker stopped repeatedly while processing this image', permanent: true };
  }
  return { code: 'INTERNAL_ERROR', message: 'Unexpected error while processing this image', permanent: false };
}
