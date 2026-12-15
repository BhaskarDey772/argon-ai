// Load test: submits many different photos at once and follows them through validation and all three services.
// Nothing is skipped: every photo has to pass the normal validation rules first.
//   node scripts/load-test.ts --count 50 --size 2400 --cleanup
import { parseArgs } from 'node:util';
import { makePortrait } from './portraits.ts';

const { values: args } = parseArgs({
  options: {
    api: { type: 'string', default: 'http://localhost:4000' },
    count: { type: 'string', default: '50' },
    size: { type: 'string', default: '2400' }, // JPEG width in px: bigger = more CPU per image
    cleanup: { type: 'boolean', default: false }, // delete the test images afterwards
    timeout: { type: 'string', default: '900' }, // seconds
  },
});
const COUNT = Number(args.count);
const POLL_MS = 1000;
const IDS_PER_REQUEST = 100;
const FILES_PER_UPLOAD = 10; // the API's limit
const STAGES = ['convert', 'compress', 'variants'];
const SERVICES = ['validate', ...STAGES];

interface Stage { stage: string; status: string; attempts: number; durationMs: number | null; inputBytes: number; outputBytes: number }
interface Image {
  id: string; createdAt: string; updatedAt: string; variants: unknown[];
  status: 'processing' | 'accepted' | 'rejected'; reasons: { message: string }[];
  pipeline: { status: string; error: { stage: string; message: string } | null; stages: Stage[] } | null;
}

async function getJson<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(args.api + path, init);
  if (!res.ok) throw new Error(`${init?.method ?? 'GET'} ${path}: ${res.status} ${await res.text()}`);
  return (await res.json()) as T;
}

/** Phone-sized JPEGs plus one PNG in ten, each with its own random backdrop. */
async function makePhotos(): Promise<File[]> {
  return Promise.all(
    Array.from({ length: COUNT }, async (_, n) => {
      const format = n % 10 === 9 ? 'png' : 'jpeg';
      const bytes = await makePortrait(format === 'png' ? 1080 : Number(args.size), format);
      return new File([new Uint8Array(bytes)], `load-${n}.${format}`);
    }),
  );
}

/** Sends every request at the same moment. */
async function uploadAll(photos: File[]): Promise<{ ids: string[]; errors: string[] }> {
  const batches = Array.from({ length: Math.ceil(photos.length / FILES_PER_UPLOAD) }, (_, i) =>
    photos.slice(i * FILES_PER_UPLOAD, (i + 1) * FILES_PER_UPLOAD),
  );
  const results = await Promise.allSettled(
    batches.map((batch) => {
      const form = new FormData();
      batch.forEach((photo) => form.append('files', photo));
      return getJson<{ data: Image[] }>('/api/images', { method: 'POST', body: form });
    }),
  );
  return {
    ids: results.flatMap((r) => (r.status === 'fulfilled' ? r.value.data.map((image) => image.id) : [])),
    errors: results.flatMap((r) => (r.status === 'rejected' ? [String(r.reason)] : [])),
  };
}

async function fetchAll(ids: string[]): Promise<Image[]> {
  const pages = Array.from({ length: Math.ceil(ids.length / IDS_PER_REQUEST) }, (_, i) => ids.slice(i * IDS_PER_REQUEST, (i + 1) * IDS_PER_REQUEST));
  const results = await Promise.all(pages.map((p) => getJson<{ data: Image[] }>(`/api/images?limit=${IDS_PER_REQUEST}&ids=${p.join(',')}`)));
  return results.flatMap((r) => r.data);
}

const isFinished = (i: Image) => i.status === 'rejected' || i.pipeline?.status === 'completed' || i.pipeline?.status === 'failed';
const percentile = (sorted: number[], p: number) => sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))] ?? 0;
const seconds = (ms: number) => `${(ms / 1000).toFixed(1)}s`;

/** Prints one line per second; the queue with the growing backlog is the one to scale. */
async function printBacklog(startedAt: number): Promise<void> {
  const { data } = await getJson<{ data: Record<string, Record<string, number>> }>('/api/queues');
  const cells = SERVICES.map((s) => `${s} ${String(data[s]!.waiting! + data[s]!.delayed!).padStart(4)} waiting ${String(data[s]!.active).padStart(2)} active`);
  console.log(`${seconds(Date.now() - startedAt).padStart(7)}  ${cells.join('  |  ')}`);
}

async function waitForAll(ids: string[], startedAt: number): Promise<Image[]> {
  for (;;) {
    const images = await fetchAll(ids);
    if (images.every(isFinished)) return images;
    if (Date.now() - startedAt > Number(args.timeout) * 1000) throw new Error(`Timed out, ${images.filter((i) => !isFinished(i)).length} unfinished`);
    await new Promise((resolve) => setTimeout(resolve, POLL_MS));
  }
}

function report(images: Image[], uploadMs: number): void {
  const completed = images.filter((i) => i.pipeline?.status === 'completed');
  const start = Math.min(...images.map((i) => Date.parse(i.createdAt)));
  const end = Math.max(...images.map((i) => Date.parse(i.updatedAt)));
  const latencies = completed.map((i) => Date.parse(i.updatedAt) - Date.parse(i.createdAt)).sort((a, b) => a - b);
  const rejected = images.filter((i) => i.status === 'rejected');
  console.log(`\nValidation accepted ${images.length - rejected.length}/${images.length}`);
  for (const image of rejected) console.log(`  REJECTED ${image.id}: ${image.reasons.map((r) => r.message).join('; ')}`);
  console.log(`Completed ${completed.length}/${images.length}, all with 3 variants: ${completed.every((i) => i.variants.length === 3)}`);
  console.log(`Uploads took ${seconds(uploadMs)}; first image stored to last image done: ${seconds(end - start)} = ${(images.length / ((end - start) / 1000)).toFixed(1)} images/s`);
  console.log(`Time per image including queueing: p50 ${seconds(percentile(latencies, 0.5))}, p95 ${seconds(percentile(latencies, 0.95))}`);
  for (const name of STAGES) {
    const rows = images.flatMap((i) => i.pipeline?.stages ?? []).filter((s) => s.stage === name && s.status === 'done');
    const work = rows.map((s) => s.durationMs ?? 0).sort((a, b) => a - b);
    const ratio = rows.reduce((sum, s) => sum + s.outputBytes, 0) / rows.reduce((sum, s) => sum + s.inputBytes, 0);
    const size = name === 'compress' ? `, output is ${(ratio * 100).toFixed(0)}% of input` : '';
    const retried = rows.filter((s) => s.attempts > 1).length;
    console.log(`  ${name.padEnd(9)} work p50 ${Math.round(percentile(work, 0.5))} ms, p95 ${Math.round(percentile(work, 0.95))} ms${size}, retried ${retried}`);
  }
  for (const image of images.filter((i) => i.pipeline?.error)) console.log(`  FAILED ${image.id}: ${image.pipeline!.error!.stage}: ${image.pipeline!.error!.message}`);
}

async function cleanUp(ids: string[]): Promise<void> {
  const queue = [...ids];
  const deleter = async () => {
    for (let id = queue.pop(); id; id = queue.pop()) {
      const res = await fetch(`${args.api}/api/images/${id}`, { method: 'DELETE' });
      if (!res.ok) console.error(`Could not delete ${id}: ${res.status}`);
    }
  };
  await Promise.all(Array.from({ length: 10 }, deleter));
  console.log(`Deleted ${ids.length} test images`);
}

console.log(`Creating ${COUNT} different photos...`);
const photos = await makePhotos();
console.log(`Uploading all of them at once (${(photos.reduce((sum, p) => sum + p.size, 0) / 1024 / 1024).toFixed(0)} MB)`);
const startedAt = Date.now();
const ticker = setInterval(() => void printBacklog(startedAt).catch((err: unknown) => console.error(String(err))), POLL_MS);
try {
  const { ids, errors } = await uploadAll(photos);
  const uploadMs = Date.now() - startedAt;
  if (errors.length) console.error(`${errors.length} upload requests failed, first: ${errors[0]}`);
  if (ids.length === 0) throw new Error('Nothing was uploaded');
  const images = await waitForAll(ids, startedAt);
  report(images, uploadMs);
  clearInterval(ticker);
  if (args.cleanup) await cleanUp(ids);
  if (errors.length || images.some((i) => i.pipeline?.status !== 'completed')) process.exitCode = 1;
} finally {
  clearInterval(ticker);
}
