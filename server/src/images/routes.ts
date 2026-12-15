import { randomUUID } from 'node:crypto';
import { Router, type ErrorRequestHandler, type Request } from 'express';
import multer from 'multer';
import rateLimit from 'express-rate-limit';
import { fileTypeFromBuffer } from 'file-type';
import { config } from '../config.ts';
import { putObject, deleteObjects } from '../storage/s3.ts';
import { enqueue, publishChange } from '../queue.ts';
import { allPipelineKeys } from '../pipeline/keys.ts';
import { failStage, startNewRun } from '../pipeline/repository.ts';
import { reason } from '../validation/evaluate.ts';
import type { ImageStatus } from '../generated/prisma/enums.ts';
import { toDto } from './dto.ts';
import { streamEvents } from './events.ts';
import * as repo from './repository.ts';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const STATUSES: readonly string[] = ['processing', 'accepted', 'rejected'] satisfies ImageStatus[];
const isStatus = (s: unknown): s is ImageStatus => typeof s === 'string' && STATUSES.includes(s);

// Memory storage: files are capped at 20 MB × 10 and we need the bytes for magic-number sniffing anyway.
// ponytail: proxying bytes through the API caps throughput; move to presigned direct-to-S3 uploads
//           (+ S3 event → queue) when upload volume makes the API the bottleneck.
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: config.upload.maxFileBytes, files: config.upload.maxFilesPerRequest },
});

const processingLimiter = rateLimit({
  windowMs: 60_000,
  limit: config.rateLimitPerMinute,
  standardHeaders: 'draft-8',
  legacyHeaders: false,
});

class HttpError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

/** Busboy decodes filenames as latin1; recover UTF-8 and strip control chars. Display-only, never a path. */
const cleanName = (name: string) =>
  Buffer.from(name, 'latin1').toString('utf8').replace(/[\u0000-\u001f\u007f]/g, '').slice(0, 255) || 'unnamed';

const encodeCursor = (row: repo.PublicImage) =>
  Buffer.from(JSON.stringify({ createdAt: row.createdAt.toISOString(), id: row.id })).toString('base64url');

function decodeCursor(raw: string): repo.Cursor {
  try {
    const c: unknown = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8'));
    if (
      typeof c === 'object' && c !== null &&
      'createdAt' in c && typeof c.createdAt === 'string' && !Number.isNaN(Date.parse(c.createdAt)) &&
      'id' in c && typeof c.id === 'string' && UUID_RE.test(c.id)
    ) {
      return { createdAt: c.createdAt, id: c.id };
    }
  } catch {
    /* fall through */
  }
  throw new HttpError(400, 'Invalid cursor');
}

async function acceptFile(file: Express.Multer.File) {
  const base = { originalName: cleanName(file.originalname), sizeBytes: file.size };
  // Trust magic bytes, not the client's extension or Content-Type.
  const detected = await fileTypeFromBuffer(file.buffer);
  if (!detected || !config.upload.allowedMimeTypes.includes(detected.mime)) {
    return repo.insertImage({
      ...base,
      mimeType: detected?.mime ?? null,
      status: 'rejected',
      rejectionReasons: [reason('UNSUPPORTED_FORMAT')],
    });
  }
  const id = randomUUID();
  const originalKey = `originals/${id}.${detected.ext}`; // server-generated key: no path traversal
  await putObject(originalKey, file.buffer, detected.mime);
  const row = await repo.insertImage({ ...base, id, mimeType: detected.mime, originalKey });
  try {
    await enqueue('validate', { imageId: id, run: 0 });
  } catch (err) {
    await repo.updateImage(id, { status: 'rejected', rejectionReasons: [reason('PROCESSING_FAILED')] });
    throw err;
  }
  return row;
}

export const imagesRouter = Router();

/** POST /api/images — multipart "files"; returns 202 with one record per file. */
imagesRouter.post('/', processingLimiter, upload.array('files', config.upload.maxFilesPerRequest), async (req, res) => {
  const files = Array.isArray(req.files) ? req.files : [];
  if (!files.length) throw new HttpError(400, 'No files uploaded (multipart field "files")');
  const rows = await Promise.all(files.map(acceptFile));
  res.status(202).json({ data: await Promise.all(rows.map(toDto)) });
});

/** GET /api/images?status=&ids=a,b&limit=&cursor= */
imagesRouter.get('/', async (req, res) => {
  const { status, ids: rawIds, cursor: rawCursor } = req.query;
  if (status !== undefined && !isStatus(status)) throw new HttpError(400, 'Invalid status');
  const ids = typeof rawIds === 'string' && rawIds ? rawIds.split(',') : undefined;
  if (ids && (ids.length > 100 || !ids.every((id) => UUID_RE.test(id)))) throw new HttpError(400, 'Invalid ids');
  const limit = Math.min(Math.max(Number(req.query.limit) || 50, 1), 100);
  const cursor = typeof rawCursor === 'string' && rawCursor ? decodeCursor(rawCursor) : undefined;

  const [rows, counts] = await Promise.all([repo.listImages({ status, ids, limit, cursor }), repo.statusCounts()]);
  const last = rows.at(-1);
  res.json({
    data: await Promise.all(rows.map(toDto)),
    meta: {
      nextCursor: rows.length === limit && last ? encodeCursor(last) : null,
      counts,
    },
  });
});

imagesRouter.get('/events', streamEvents);

imagesRouter.get('/:id', async (req, res) => {
  if (!UUID_RE.test(req.params.id)) throw new HttpError(400, 'Invalid id');
  const row = await repo.findImage(req.params.id);
  if (!row) throw new HttpError(404, 'Image not found');
  res.json({ data: await toDto(row) });
});

/** POST /api/images/:id/reprocess: run the pipeline again from the stored original, after a failure or on demand. */
imagesRouter.post('/:id/reprocess', processingLimiter, async (req: Request<{ id: string }>, res) => {
  const { id } = req.params;
  if (!UUID_RE.test(id)) throw new HttpError(400, 'Invalid id');
  if (!(await repo.findImage(id))) throw new HttpError(404, 'Image not found');
  const run = await startNewRun(id);
  if (run === null) throw new HttpError(409, 'This image is already being processed, or was never accepted');
  try {
    await enqueue('convert', { imageId: id, run });
  } catch (err) {
    // Without this the image would sit in "queued" with no job behind it.
    await failStage({ imageId: id, run }, 'convert', 0, { code: 'QUEUE_UNAVAILABLE', message: 'The job queue is unavailable', permanent: false });
    throw err;
  }
  const row = await repo.findImage(id);
  if (!row) throw new HttpError(404, 'Image not found');
  res.status(202).json({ data: await toDto(row) });
});

imagesRouter.delete('/:id', async (req, res) => {
  if (!UUID_RE.test(req.params.id)) throw new HttpError(400, 'Invalid id');
  const row = await repo.findImage(req.params.id);
  if (!row) throw new HttpError(404, 'Image not found');
  await repo.deleteImage(row.id);
  await publishChange(row.id); // other open pages drop the photo too
  await deleteObjects([row.originalKey, row.processedKey, row.thumbKey, ...allPipelineKeys(row.id)]);
  res.status(204).end();
});

export const errorHandler: ErrorRequestHandler = (err, _req, res, _next) => {
  if (err instanceof multer.MulterError) {
    const status = err.code === 'LIMIT_FILE_SIZE' ? 413 : 400;
    const message =
      err.code === 'LIMIT_FILE_SIZE' ? `Each file must be under ${config.upload.maxFileBytes / 1024 / 1024} MB` : err.message;
    res.status(status).json({ error: message });
    return;
  }
  if (err instanceof HttpError) {
    res.status(err.status).json({ error: err.message });
    return;
  }
  console.error('[api]', err);
  res.status(500).json({ error: 'Internal server error' });
};
