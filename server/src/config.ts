const env = process.env;
const num = (value: string | undefined, fallback: number) => (value === undefined || value === '' ? fallback : Number(value));

export const config = {
  port: num(env.PORT, 4000),
  // Only matters for cross-origin dev setups; in production the API serves the frontend on the same origin.
  webOrigin: env.WEB_ORIGIN ?? 'http://localhost:5173',
  // Number of reverse proxies in front of the app (Render: 1). 0 = trust none (local).
  trustProxy: num(env.TRUST_PROXY, 0),
  databaseUrl: env.DATABASE_URL ?? 'postgres://app:app@localhost:5433/images',
  dbPoolMax: num(env.DB_POOL_MAX, 10),
  redisUrl: env.REDIS_URL || 'redis://localhost:6380',
  // true: the API process also runs validation and all three pipeline services (single-process dev).
  runWorker: env.RUN_WORKER !== 'false',
  workerConcurrency: num(env.WORKER_CONCURRENCY, 2),
  // Upload and reprocess requests allowed per client IP.
  rateLimitPerMinute: num(env.RATE_LIMIT_PER_MINUTE, 30),
  // Required values are checked when the S3 client is built (storage/s3.ts), so pure modules/tests need no creds.
  s3: {
    bucket: env.S3_BUCKET,
    region: env.AWS_REGION || 'us-east-1',
    // Empty = real AWS S3. Set only for an S3-compatible server (e.g. the docker-compose RustFS).
    endpoint: env.S3_ENDPOINT || undefined,
    accessKeyId: env.AWS_ACCESS_KEY_ID,
    secretAccessKey: env.AWS_SECRET_ACCESS_KEY,
    signedUrlTtlSeconds: 15 * 60,
  },
  upload: {
    maxFileBytes: 20 * 1024 * 1024,
    maxFilesPerRequest: 10,
    allowedMimeTypes: ['image/jpeg', 'image/png', 'image/heic', 'image/heif'],
  },
};

// Validation thresholds live in one place so they can be tuned without touching logic.
export const rules = {
  minFileBytes: 10 * 1024,
  minWidth: 512,
  minHeight: 512,
  maxInputPixels: 100_000_000, // decompression-bomb guard for sharp
  // Laplacian variance of the face crop (or whole image if no single face), ≤256px wide. Lower = blurrier.
  blurThreshold: 25,
  // Face box's longer edge relative to the image's shorter edge.
  minFaceRatio: 0.12,
  faceMinConfidence: 0.5,
  // dHash Hamming distance (0–64) at or below which two images are "too similar".
  similarityMaxDistance: 6,
};

// One entry per service. A failed attempt is retried with exponential backoff before the job is marked failed.
export const pipeline = {
  maxAttempts: 3,
  retryDelayMs: 1000,
  convertQuality: 92, // near-lossless master that the next two services read
  compressQuality: 78,
  variants: [
    { name: 'thumbnail', maxEdge: 320, quality: 75 },
    { name: 'web', maxEdge: 1280, quality: 80 },
    { name: 'full', maxEdge: null, quality: null }, // the compressed image, byte for byte
  ],
} as const;

export type Rules = typeof rules;
