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
});

export async function putObject(key: string, body: Buffer, contentType: string): Promise<void> {
  await client.send(new PutObjectCommand({ Bucket: bucket, Key: key, Body: body, ContentType: contentType }));
}

export async function getObjectBuffer(key: string): Promise<Buffer> {
  const res = await client.send(new GetObjectCommand({ Bucket: bucket, Key: key }));
  if (!res.Body) throw new Error(`S3 object ${key} has no body`);
  return Buffer.from(await res.Body.transformToByteArray());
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
