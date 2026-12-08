# Photo Upload & Validation

Users select a batch of photos (any number at a time). Each photo is uploaded, validated asynchronously, and sorted into
**Accepted** or **Rejected** with a human-readable reason. Rejected photos can be removed individually or all at once.

| Layer      | Choice                                                                                       |
| ---------- | -------------------------------------------------------------------------------------------- |
| Frontend   | React 19 + Vite + TypeScript, Tailwind CSS v4, shadcn/ui (Base UI), Motion                   |
| API        | Node.js + Express 5 (REST), TypeScript (run natively via type stripping, `tsc` for checks)  |
| Database   | PostgreSQL 16 via **Prisma 7** (driver adapter `@prisma/adapter-pg`)                         |
| Queue      | **pg-boss** (Postgres-backed job queue)                                                      |
| Storage    | S3 through **AWS SDK v3** (`@aws-sdk/client-s3`, presigned URLs). Locally: RustFS (S3-compatible) |
| Images     | `sharp` (decode, EXIF-rotate, resize, thumbnails), `heic-convert` (HEIC → JPEG)              |
| Faces      | `@vladmandic/face-api` (SSD MobileNet v1) on the TensorFlow.js WASM backend                  |

## Run it

```bash
docker compose up -d postgres             # Postgres :5433 (add `s3` for local RustFS instead of AWS)

cp .env.example .env                      # repo root: fill in Neon DATABASE_URL + AWS keys / region / bucket

cd server
npm install                               # also runs `prisma generate`
npm run migrate                           # prisma migrate deploy
npm run dev                               # API + in-process worker on :4000
npm run typecheck                         # tsc --noEmit
npm test                                  # unit + pipeline tests (no DB/S3 needed)
./scripts/smoke.sh                        # end-to-end QA against the running API

cd ../web
npm install
npm run dev                               # http://localhost:5173 (proxies /api → :4000)
```

Node ≥ 22.18 (server `.ts` files run directly via Node's built-in type stripping — no build step; developed on Node 26).
Docker is only for local Postgres/S3; the app itself always runs with npm. With a Neon `DATABASE_URL` you can skip Docker.

### Production / single port

```bash
npm run build     # (repo root) install both apps, typecheck server, build web → web/dist
npm start         # prisma migrate deploy, then one process on $PORT: /api/* + the built frontend
```

When `web/dist` exists, the API serves it (hashed `/assets` cached forever, SPA fallback for other routes), so the
frontend and API share one origin: no CORS, no proxy.

### Deploy to Render (free) + Neon

1. Neon: create a project and copy the connection string (keep `?sslmode=require`). Pooled or direct both work:
   pg-boss polls every second, and `LISTEN/NOTIFY` (not available on the pooled endpoint) is only a latency hint.
2. AWS: create a private S3 bucket and an IAM user with `s3:GetObject`, `s3:PutObject`, `s3:DeleteObject`,
   `s3:ListBucket` on it.
3. Push to GitHub, then in Render: **New → Blueprint** and pick the repo. `render.yaml` sets the build/start commands,
   the health check and the free plan; Render prompts for `DATABASE_URL`, `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`,
   `AWS_REGION` and `S3_BUCKET` (or paste your root `.env` via Environment → "Add from .env").
   Node version comes from `.node-version`.

Free-tier caveats: the service sleeps after ~15 min without traffic (first request then takes ~1 min to wake), and
`WORKER_CONCURRENCY=1` keeps face detection inside the 512 MB limit (measured ~260 MB after processing).

## Architecture

```
 Browser ──(1) POST /api/images multipart, ≤10 files/request (client chunks bigger selections)
    │            ├─ magic-byte sniff (file-type) → bad format: row = rejected, nothing stored
    │            ├─ PutObject originals/<uuid>.<ext> → S3 (private bucket)
    │            ├─ INSERT images (status = processing)
    │            └─ pg-boss.send('image.validate', {imageId})       ◄── returns 202 immediately
    │
    │       Worker (same process by default, or `npm run worker` × N)
    │            ├─ GetObject original → HEIC? heic-convert → sharp: EXIF-rotate, strip metadata, JPEG
    │            ├─ PutObject processed/<id>.jpg + thumbs/<id>.jpg
    │            ├─ size / resolution checks (cheap, short-circuit)
    │            ├─ face detection → face count, face size, blur on face crop, dHash
    │            └─ TX { advisory lock → nearest accepted hash (Hamming) → UPDATE accepted|rejected }
    │
    └──(2) GET /api/images?ids=… every 1.5 s, only while something is processing
           → status, reasons, presigned thumbnail URL (15 min)
```

### Why these choices

- **Async processing via a queue.** Face detection + decoding is 300–500 ms of CPU per image. Doing it inside the
  request would block uploads and make a 12-photo batch slow. The API only stores and enqueues; the user sees each
  photo flip from *Checking…* to its verdict as soon as its own job finishes.
- **pg-boss instead of Redis/SQS.** Durable, retryable (2 retries, exponential backoff), uses `SKIP LOCKED` so workers
  scale horizontally, and needs no extra infrastructure — Postgres is already there. Swap for SQS/BullMQ if job volume
  outgrows Postgres.
- **Worker in-process by default, separable.** `RUN_WORKER=false` + `npm run worker` runs API and workers as separate
  deployments that scale independently.
- **Polling instead of WebSockets/SSE.** Simpler, stateless, works behind any load balancer. Polling is scoped to the
  pending ids and stops when nothing is pending. SSE would be the next step for lower latency.
- **Prisma 7 with the pg driver adapter.** Typed models, migrations, `groupBy` for counts. Two things Prisma can't
  express are raw SQL, on purpose: the partial index (`WHERE status = 'accepted'`) and the Hamming-distance query
  (`bit_count(phash # $1)`).
- **S3 with presigned GETs.** Bucket is private. The browser only receives 15-minute signed URLs for thumbnails.
  Uses real AWS S3 via `AWS_ACCESS_KEY_ID` / `AWS_SECRET_ACCESS_KEY` / `AWS_REGION` / `S3_BUCKET` (bucket must exist, stays private).
  For offline dev, set `S3_ENDPOINT=http://localhost:9010` to use the docker-compose RustFS instead — no code change.

### Database schema (`server/prisma/schema.prisma`)

`images`: `id uuid`, `original_name`, `mime_type`, `size_bytes`, `status image_status enum`,
`rejection_reasons jsonb` (`[{code, message}]`), `original_key / processed_key / thumb_key`, `width`, `height`,
`face_count`, `blur_score`, `phash bigint`, timestamps.

Indexes:
- `(created_at DESC, id DESC)` and `(status, created_at DESC, id DESC)` → the list endpoint uses **keyset pagination**
  (cost stays O(limit) at any depth, unlike OFFSET).
- Partial index on `phash WHERE status = 'accepted'` → the similarity check only looks at accepted photos.

### REST API

| Method | Path                | Notes                                                                                   |
| ------ | ------------------- | --------------------------------------------------------------------------------------- |
| POST   | `/api/images`       | multipart `files` (≤10 per request, ≤20 MB each). `202` with one record per file.        |
| GET    | `/api/images`       | `?status=accepted\|rejected\|processing&ids=a,b&limit=50&cursor=…` → `{data, meta: {nextCursor, counts}}` |
| GET    | `/api/images/:id`   | single image                                                                            |
| DELETE | `/api/images/:id`   | deletes the row and all S3 objects. `204`                                               |

## Validation rules

Thresholds live in `server/src/config.ts` (`rules`), so they can be tuned in one place.

| # | Rule                     | How                                                                                                  | Reason shown                |
|---|--------------------------|------------------------------------------------------------------------------------------------------|-----------------------------|
| 2 | Format (JPG/PNG/HEIC)    | Client: extension + MIME (HEIC often has empty MIME). Server: **magic bytes**, the client is not trusted | Unsupported format          |
| 1 | Too small                | `< 10 KB` or `< 512×512` after EXIF rotation                                                         | File is too small / Resolution is too low |
| 6 | Multiple faces           | SSD MobileNet v1, confidence ≥ 0.5                                                                   | Multiple faces detected     |
| 5 | Face too small           | face box's longer edge `< 12%` of the image's shorter edge                                           | Face is too far away        |
| 4 | Blurry                   | Variance of the Laplacian on the **face crop** (whole image if no single face), never upscaled; `< 25` | Photo is blurry            |
| 3 | Too similar              | 64-bit **dHash**; Hamming distance `≤ 6` to any *accepted* photo                                      | Too similar to another upload |
| – | No face                  | 0 faces                                                                                              | No face detected            |

Design notes:
- **All failing reasons are reported**, not just the first, so the user can fix everything in one go. Only
  size/resolution short-circuit, because analysing a 300 px image is pointless.
- **Blur on the face crop**: portraits often have intentional background bokeh. Whole-image blur would reject good
  headshots.
- **dHash** survives resizing, re-compression and brightness changes (tested in `pipeline.test.ts`). It's stored as a
  signed `BIGINT`, so Postgres computes distance with `bit_count(phash # $1)`.
- **Race condition**: two near-identical photos processed at the same moment could both pass. Accept/reject runs in a
  transaction behind `pg_advisory_xact_lock`, so the similarity check and the status update are atomic.
- **HEIC**: sharp's prebuilt libvips has no HEVC decoder (patent licensing), so HEIC is decoded by libheif compiled to
  WASM (`heic-convert`), then normalised by sharp. The converted JPEG is stored as `processed_key`. The browser can't
  preview HEIC, so the card shows a placeholder until the server thumbnail is ready.

## Security

- Magic-byte type detection. Client extension and `Content-Type` are ignored.
- Object keys are server-generated UUIDs, never derived from filenames (no path traversal). Filenames are display-only,
  UTF-8 repaired, stripped of control characters and truncated. React escapes them on render.
- Upload limits: 20 MB/file, 10 files/request, 30 uploads/min/IP (`express-rate-limit`). `sharp` `limitInputPixels`
  guards against decompression bombs.
- EXIF (including GPS) is stripped from processed images and thumbnails.
- Private bucket, short-lived presigned URLs, `helmet` headers, CORS locked to the web origin, input validation on every
  query parameter (status enum, UUIDs, limit bounds, cursor shape), generic 500s (details only in server logs).

## Tests & QA

```bash
cd server && npm test        # 17 tests: pixel math, rule evaluation, real pipeline on fixtures
./scripts/smoke.sh           # uploads every fixture to the running API and prints verdicts
```

Fixtures (`server/test/fixtures`, generated by `scripts/make-fixtures.ts` from face-api's MIT-licensed demo photos):

| Fixture                   | Expected                                  |
| ------------------------- | ----------------------------------------- |
| `valid-1.jpg`             | accepted                                  |
| `valid-2.heic`            | accepted (HEIC converted)                 |
| `blurry-face.jpg`         | Photo is blurry                           |
| `low-resolution.jpg`      | Resolution is too low                     |
| `multiple-faces.jpg`      | Multiple faces detected (3 found)         |
| `face-too-small.jpg`      | Face is too far away                      |
| `no-face.jpg`             | No face detected                          |
| `similar-to-valid-1.jpg`  | Too similar to another upload             |
| `wrong-format.webp`       | Unsupported format (client and server)    |
| `fake-image.png`          | Unsupported format (text renamed `.png`, caught by magic bytes) |

Manual QA checklist (UI):
1. Select 12 mixed photos at once → all appear under *In progress*, then each animates into Accepted/Rejected.
2. Drop a `.webp` or `.gif` → rejected instantly on the client, never uploaded.
3. Upload an iPhone HEIC → shows a placeholder, then a real thumbnail once converted.
4. Upload the same photo twice → second is *Too similar*. Delete the first, re-upload the second → accepted.
5. *Remove all* on rejected → rows and S3 objects deleted (check the RustFS console at :9011).
6. Reload the page → state restored from the API.
7. `curl -F files=@fake-image.png localhost:4000/api/images` → rejected by magic bytes even though the client was bypassed.
8. A file over 20 MB → `413` with a clear message.

## Known limits / next steps

- **Upload path**: bytes pass through the API (needed for magic-byte sniffing). At scale, switch to presigned
  direct-to-S3 uploads, with an S3 event → queue for validation.
- **Similarity scan** is linear over accepted hashes (fine to ~10⁶ rows). Beyond that use a BK-tree or a pgvector bit
  index, and scope the set per user.
- **Global advisory lock** serialises only the tiny finalise step. Key it per user once uploads are user-scoped.
- **No auth.** Images would be scoped by `user_id` (FK + index), and every query filtered by it.
- **Face detection on CPU/WASM** (~250 ms/image). Use `tfjs-node`/GPU or a hosted model for higher throughput.
- Deleting a photo while its job is mid-flight can leave its processed/thumb objects in S3. An S3 lifecycle rule or a
  sweeper job would clean those up.
