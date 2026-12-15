# Photo Upload, Validation & Media Pipeline

Users upload photos. Each one is validated (Part 1), and every accepted photo then goes through a media pipeline of three
independent services (Part 2): **conversion → compression → variant generation**. The page shows each step live, and a
failed photo shows why it failed and can be reprocessed.

| Layer    | Choice                                                                                      |
| -------- | ------------------------------------------------------------------------------------------- |
| Frontend | React 19, Vite, TypeScript, Tailwind CSS v4, shadcn/ui                                      |
| API      | Node.js 26, Express 5, TypeScript (run natively, `tsc` only checks types)                   |
| Queue    | BullMQ on Redis, one queue per service                                                      |
| Database | PostgreSQL with Prisma 7                                                                    |
| Storage  | AWS S3, private bucket, presigned URLs                                                      |
| Images   | `sharp` (libvips, mozjpeg), `heic-convert` (HEIC), `@vladmandic/face-api` (face detection)  |

## Setup

You need Docker with Compose, and an S3 bucket plus an IAM user with `s3:GetObject`, `s3:PutObject`, `s3:DeleteObject`
and `s3:ListBucket` on it.

```bash
cp .env.example .env            # fill in AWS_ACCESS_KEY_ID, AWS_SECRET_ACCESS_KEY, AWS_REGION, S3_BUCKET
docker compose up -d --build    # Postgres, Redis, migrations, API + frontend, all workers
```

Then open <http://localhost:4000>.

Compose sets its own database and Redis addresses, so a hosted `DATABASE_URL` in `.env` is never touched.

The test and load scripts run on the host (Node 22.18 or newer):

```bash
cd server && npm install
npm test                        # unit tests, no services needed
npm run check-pipeline          # end to end against the running stack
npm run load-test               # 30 photos at once
./scripts/smoke.sh              # every Part 1 validation rule
```

## Architecture

```
Browser ── POST /api/images ──► API ──► S3 originals/<id>.<ext>
   ▲                             │ ──► Postgres (status: processing)
   │                             └───► queue: validate ──► Validation service ── rejected, with reasons
   │                                                              │ accepted
   │                                                              ▼
   │                             queue: convert  ──► Conversion service    HEIC/PNG/JPEG → normalized JPEG
   │                                                              ▼
   │                             queue: compress ──► Compression service   mozjpeg, records bytes and ratio
   │                                                              ▼
   │                             queue: variants ──► Variant service       thumbnail 320 px, web 1280 px, full
   │                                                              │
   │   every service: read S3 → work → write S3 → write Postgres → enqueue the next stage
   │                                                              │ "image <id> changed"
   └── server-sent events ◄── API ◄── Redis pub/sub ◄─────────────┘
```

| Path                        | What it is                                                                        |
| --------------------------- | --------------------------------------------------------------------------------- |
| `server/src/services/`      | One file per service, plus `run-service.ts`: the claim, retry and hand-over logic they share |
| `server/src/pipeline/`      | `transform.ts` (pure image code), `repository.ts` (state changes), `errors.ts`, `keys.ts` |
| `server/src/worker.ts`      | Entry point: `node src/worker.ts convert` runs exactly one service                |
| `server/src/images/`        | REST routes, SSE stream, Part 1 validation                                        |
| `docker-compose.yml`        | One image, one container type per service                                         |

### Decisions

- **Three queues, not one job with three steps.** Each service has its own backlog, so you can see which one is behind
  and scale only that one. A failure in one stage doesn't repeat the stages before it on retry.
- **Services are stateless.** A worker holds nothing between jobs: files are in S3, state in Postgres, work in Redis.
  Any replica can take any job, and killing one loses nothing.
- **One codebase and one image, separate processes.** Services only share the queue, the database and S3 and could be split
  into repositories. For one team that would add build and versioning work without any benefit yet.
- **Postgres is the source of truth, Redis only carries work.** Progress and failure reasons stay in Postgres after a job
  has left the queue.
- **SSE instead of WebSockets.** Updates only go one way, it is plain HTTP, and browsers reconnect by themselves. Workers
  run in other containers, so they announce changes over Redis pub/sub and each API instance forwards them. Nothing is
  replayed after a disconnect: the page reloads the list whenever the stream opens.
- **Variants are generated ahead of time, not resized on request** (Cloudflare Images, Lambda@Edge). Reads stay cheap and
  predictable, at the price of storage. An on-demand resizer makes more sense with many or unknown sizes.

### Processing the same image twice

| Risk                                    | What prevents it                                                                       |
| --------------------------------------- | -------------------------------------------------------------------------------------- |
| Reprocess clicked twice                 | Starting a run is one conditional `UPDATE`. One request gets `202`, the others `409`    |
| Same job queued twice                   | Job id is `<imageId>-r<run>`; BullMQ ignores an id it already has                      |
| Late job from an earlier run            | Jobs carry their run number; every write requires it to be the current one            |
| Worker dies after saving, before enqueueing the next stage | The job is delivered again, sees its stage is done and only enqueues |
| Duplicate variants                      | S3 keys depend only on the image id, and `(image_id, name)` is the primary key         |

### Failures

| Failure                          | What happens                                                                             |
| -------------------------------- | ---------------------------------------------------------------------------------------- |
| Photo breaks a validation rule   | Rejected with every reason. It never enters the pipeline, not even through reprocess      |
| File can't be converted          | Fails at conversion at once, without retries: `UNPROCESSABLE_IMAGE`                       |
| S3 unreachable                   | 3 attempts with exponential backoff, then `STORAGE_UNAVAILABLE`                           |
| Worker killed mid-job            | Its lock expires after up to 30 s and another worker takes the job                        |
| Job that keeps killing workers   | Given up after the second crash: `WORKER_CRASHED`                                         |
| Redis restarted                  | Jobs are in the append-only file; workers reconnect                                       |

The reason is stored in `image_stages` (stage, attempts, code, message), returned by the API and shown on the photo with a
**Reprocess** button. Reprocessing starts again from the stored original.

### Data

- `images`: upload, validation result, `pipeline_status`, `pipeline_run`.
- `image_stages`, key `(image_id, stage)`: status, attempts, timings, input and output bytes, compression ratio, error.
- `image_variants`, key `(image_id, name)`: S3 key and URL, format, width, height, bytes.

```
originals/<id>.<ext>
images/<id>/converted.jpg
images/<id>/compressed.jpg
images/<id>/variants/{thumbnail,web,full}.jpg
```

### REST API

| Method | Path                         | Notes                                                                             |
| ------ | ---------------------------- | --------------------------------------------------------------------------------- |
| POST   | `/api/images`                | multipart `files`, up to 10 per request, 20 MB each → `202`                       |
| GET    | `/api/images`                | `?status=&ids=a,b&limit=&cursor=` → `{data, meta: {nextCursor, counts}}`           |
| GET    | `/api/images/:id`            | validation result, pipeline stages, variants with presigned URLs (15 min)         |
| GET    | `/api/images/events`         | server-sent events, each one `{images, deletedIds}`                             |
| POST   | `/api/images/:id/reprocess`  | `202`; `409` if a run is in progress or the image was never accepted             |
| DELETE | `/api/images/:id`            | removes the row and every S3 object                                               |
| GET    | `/api/queues`                | waiting, active, delayed and failed jobs per service                              |

## Load test

```bash
cd server
npm run load-test -- --cleanup                      # 30 photos (--count to change), one worker per service
docker compose up -d --no-recreate --scale validate=3 --scale convert=2 --scale compress=3 --scale variants=4
npm run load-test -- --cleanup                      # the same load, more workers
```

It creates photos that are all different, sends every upload request at the same moment through the public API, prints each
queue's backlog every second, and ends with throughput, latency and time per stage. `--cleanup` deletes the test photos.

Nothing is skipped: each photo is a sharp portrait on its own random backdrop and has to pass every validation rule before
it enters the pipeline. Compose only raises the upload rate limit (`RATE_LIMIT_PER_MINUTE`).

Measured on a 12-core laptop on a mobile hotspot, against S3 in us-east-1, with `--count 50` (2400 px JPEG, one PNG in ten), one
CPU and one job at a time per worker:

| Workers (validate / convert / compress / variants) | Accepted and completed | Total time | p50 / p95 per photo, with queueing |
| -------------------------------------------------- | ---------------------- | ---------- | ---------------------------------- |
| 1 / 1 / 1 / 1                                      | 50 / 50                | 125 s      | 74 s / 120 s                       |
| 3 / 2 / 3 / 4                                      | 50 / 50                | 69 s       | 47 s / 64 s                        |

- The uploads themselves finish in 5 to 8 seconds in both cases. The queues absorb the burst.
- With one worker each, the backlog sits in front of validation (face detection), so that is the first service to scale.
  Variant generation is the slowest of the three pipeline services (about 2 s per photo, compared with 1.5 s).
- The internet connection is the limit on this setup, not the code. In another 3 / 2 / 3 / 4 run the connection kept
  dropping: 14 attempts failed and were retried, all 50 photos still completed, but it took 184 s.

## Failure demo

Each worker is on two Docker networks: `backend` (Redis and Postgres, no internet) and `egress` (internet). Removing
`egress` simulates an S3 outage for a single service, and it can still report the failure.

```bash
# 1. S3 outage → upload a photo → "Could not reach file storage after 3 attempts"
docker network disconnect aragon-image-uploader_egress aragon-image-uploader-compress-1
# 2. Recover → click Reprocess → completes, still three variants
docker network connect aragon-image-uploader_egress aragon-image-uploader-compress-1

# Kill a worker during a load test: its job is requeued and finishes
docker kill aragon-image-uploader-compress-1 && docker start aragon-image-uploader-compress-1
docker compose logs -f compress
```

`npm run check-pipeline` also covers three simultaneous reprocess requests, and proves that photos breaking a validation
rule never enter the pipeline.

## Tradeoffs and next steps

- **Every stage goes through S3.** That keeps workers stateless, but each stage spends part of its time on downloads and
  uploads. Run the workers in the bucket's region, where this is much faster.
- **HEIC is decoded twice**, once for validation and once for conversion. Reusing the validation output would save that
  work but tie the pipeline to Part 1's internals.
- **Reprocessing restarts all three stages** instead of resuming at the failed one. Simpler, and always correct.
- **Scaling is manual.** In production, scale each service on its queue length (KEDA, or ECS with a CloudWatch metric).
- **Redis is a single node.** Use a managed one with a replica in production.
- **Uploads pass through the API**, which needs the bytes to check the real file type. At higher volume use presigned
  uploads straight to S3.
- **A photo deleted mid-job can leave an object in S3.** A lifecycle rule or a sweeper job would remove it.
- **No authentication.** Images would belong to a user, and every query would filter by that user.
- **Face detection runs on the CPU** (about 250 ms per image), and the duplicate check is a linear scan over accepted
  photos, fine up to roughly a million rows.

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
  WASM (`heic-convert`), then normalised by sharp. The browser can't
  preview HEIC, so the card shows a placeholder until the server thumbnail is ready.

## Security

- Magic-byte type detection. Client extension and `Content-Type` are ignored.
- Object keys are server-generated UUIDs, never derived from filenames (no path traversal). Filenames are display-only,
  UTF-8 repaired, stripped of control characters and truncated. React escapes them on render.
- Upload limits: 20 MB/file, 10 files/request, 30 upload requests/min/IP (`express-rate-limit`). `sharp` `limitInputPixels`
  guards against decompression bombs.
- EXIF (including GPS) is stripped from processed images and thumbnails.
- Private bucket, short-lived presigned URLs, `helmet` headers, CORS locked to the web origin, input validation on every
  query parameter (status enum, UUIDs, limit bounds, cursor shape), generic 500s (details only in server logs).

## Hosted deploy

`render.yaml` runs everything in one process (`RUN_WORKER=true`) on Render with Neon, and needs a `REDIS_URL`. That is
enough for a small demo; the Compose setup above is the one that scales.
