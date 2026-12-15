import {
  S3Client,
  PutObjectCommand,
  GetObjectCommand,
  DeleteObjectsCommand,
  HeadBucketCommand,
  CreateBucketCommand,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { config } from '../config.ts';

/** Fail fast at startup instead of on the first S3 call. */
function required(name: string, value: string | undefined): string {
  if (!value) throw new Error(`Missing required env var ${name} (see .env.example in the repo root)`);
  return value;
}

const { region, endpoint, signedUrlTtlSeconds } = config.s3;
const bucket = required('S3_BUCKET', config.s3.bucket);
const accessKeyId = required('AWS_ACCESS_KEY_ID', config.s3.accessKeyId);
const secretAccessKey = required('AWS_SECRET_ACCESS_KEY', config.s3.secretAccessKey);

const client = new S3Client({
  region,
  endpoint,
  forcePathStyle: Boolean(endpoint), // S3-compatible local servers need path-style
  credentials: { accessKeyId, secretAccessKey },
  maxAttempts: 2, // the job queue does the long retries
  // Without these a connection that dies mid-request hangs the worker: by default the SDK only logs a warning.
  requestHandler: { connectionTimeout: 5_000, socketTimeout: 8_000, requestTimeout: 60_000, throwOnRequestTimeout: true },
});

/** Any S3 failure, so callers can tell "storage is down" apart from "this image is bad". */
export class StorageError extends Error {
  readonly notFound: boolean;
  constructor(operation: string, key: string, cause: unknown) {
    super(`S3 ${operation} failed for ${key}: ${cause instanceof Error ? cause.message || cause.name : String(cause)}`, { cause });
    this.name = 'StorageError';
    this.notFound = cause instanceof Error && cause.name === 'NoSuchKey';
  }
}

/** Canonical (unsigned) object URL, stored in the database. */
export const objectUrl = (key: string): string =>
  endpoint ? `${endpoint}/${bucket}/${key}` : `https://${bucket}.s3.${region}.amazonaws.com/${key}`;

export async function putObject(key: string, body: Buffer, contentType: string): Promise<void> {
  try {
    await client.send(new PutObjectCommand({ Bucket: bucket, Key: key, Body: body, ContentType: contentType }));
  } catch (err) {
    throw new StorageError('upload', key, err);
  }
}

export async function getObjectBuffer(key: string): Promise<Buffer> {
  try {
    const res = await client.send(new GetObjectCommand({ Bucket: bucket, Key: key }));
    if (!res.Body) throw new Error('empty response body');
    return Buffer.from(await res.Body.transformToByteArray());
  } catch (err) {
    throw new StorageError('download', key, err);
  }
}

export async function deleteObjects(keys: (string | null)[]): Promise<void> {
  const objects = keys.filter((k): k is string => Boolean(k)).map((Key) => ({ Key }));
  if (objects.length === 0) return;
  await client.send(new DeleteObjectsCommand({ Bucket: bucket, Delete: { Objects: objects } }));
}

/** Bucket stays private; the browser only ever gets short-lived signed GET URLs. */
export async function signedUrl(key: string | null): Promise<string | null> {
  if (!key) return null;
  return getSignedUrl(client, new GetObjectCommand({ Bucket: bucket, Key: key }), {
    expiresIn: signedUrlTtlSeconds,
  });
}

/**
 * Startup check. On real AWS the bucket must already exist (IAM keys usually can't create buckets);
 * on a local S3-compatible server (S3_ENDPOINT set) a fresh bucket is created for convenience.
 */
export async function ensureBucket(): Promise<void> {
  try {
    await client.send(new HeadBucketCommand({ Bucket: bucket }));
  } catch (err) {
    if (!endpoint) {
      throw new Error(`S3 bucket "${bucket}" in ${region} is not accessible with the configured AWS credentials`, {
        cause: err,
      });
    }
    await client.send(new CreateBucketCommand({ Bucket: bucket }));
  }
}
