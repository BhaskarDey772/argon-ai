// End-to-end check against a running stack: full run, duplicate reprocess, rejected photos stay out, cleanup.
//   node scripts/check-pipeline.ts        (API=http://localhost:4000)
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { makePortrait } from './portraits.ts';

const API = process.env.API ?? 'http://localhost:4000';
const fixture = (name: string) => fs.readFile(new URL(`../test/fixtures/${name}`, import.meta.url));

interface Image {
  id: string;
  status: 'processing' | 'accepted' | 'rejected';
  reasons: { code: string }[];
  pipeline: null | { status: string; run: number; error: { code: string; stage: string; message: string } | null; stages: { stage: string; attempts: number; compressionRatio: number | null }[] };
  variants: { name: string; url: string; storageUrl: string; width: number; bytes: number }[];
}

async function upload(name: string, bytes: Buffer): Promise<string> {
  const form = new FormData();
  form.append('files', new Blob([new Uint8Array(bytes)]), name);
  const res = await fetch(`${API}/api/images`, { method: 'POST', body: form });
  assert.equal(res.status, 202);
  return ((await res.json()) as { data: Image[] }).data[0]!.id;
}

async function settled(id: string): Promise<Image> {
  for (let i = 0; i < 120; i++) {
    const { data } = (await (await fetch(`${API}/api/images/${id}`)).json()) as { data: Image };
    if (data.status === 'rejected' || ['completed', 'failed'].includes(data.pipeline?.status ?? '')) return data;
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  throw new Error(`${id} did not finish`);
}

const reprocess = async (id: string) => (await fetch(`${API}/api/images/${id}/reprocess`, { method: 'POST' })).status;
const storageUrls = (image: Image) => image.variants.map((v) => v.storageUrl);

const id = await upload('photo.png', await makePortrait(1600, 'png'));
const first = await settled(id);
assert.equal(first.status, 'accepted', JSON.stringify(first.reasons));
assert.equal(first.pipeline?.status, 'completed', JSON.stringify(first.pipeline?.error));
assert.deepEqual(first.variants.map((v) => v.name), ['thumbnail', 'web', 'full']);
assert.ok(first.pipeline!.stages.find((s) => s.stage === 'compress')!.compressionRatio! < 1);
for (const variant of first.variants) {
  const body = await (await fetch(variant.url)).arrayBuffer();
  assert.equal(body.byteLength, variant.bytes, `${variant.name} in S3 matches the recorded size`);
}
assert.equal((await fetch(first.variants[0]!.storageUrl)).status, 403, 'the bucket is private');
console.log('ok  an accepted photo goes through all three services; variants are downloadable');

const statuses = await Promise.all([reprocess(id), reprocess(id), reprocess(id)]);
assert.deepEqual(statuses.sort(), [202, 409, 409], 'only one of three simultaneous requests starts a run');
const second = await settled(id);
assert.equal(second.pipeline?.run, 2);
assert.deepEqual(storageUrls(second), storageUrls(first), 'same three objects, no duplicates');
assert.equal(second.pipeline?.stages.length, 3);
console.log('ok  reprocessing (three simultaneous requests) → one new run, still three variants');

const damaged = (await fixture('valid-1.jpg')).subarray(0, 12_000);
const rejects: [string, Buffer, string][] = [
  ['no-face.jpg', await fixture('no-face.jpg'), 'NO_FACE'],
  ['low-resolution.jpg', await fixture('low-resolution.jpg'), 'RESOLUTION_TOO_LOW'],
  ['damaged.jpg', damaged, 'PROCESSING_FAILED'],
];
for (const [name, bytes, code] of rejects) {
  const image = await settled(await upload(name, bytes));
  assert.equal(image.status, 'rejected');
  assert.ok(image.reasons.some((r) => r.code === code), `${name}: expected ${code}, got ${JSON.stringify(image.reasons)}`);
  assert.equal(image.pipeline, null, `${name} must never enter the pipeline`);
  assert.equal(image.variants.length, 0);
  assert.equal(await reprocess(image.id), 409, 'a rejected photo cannot be pushed in through reprocess either');
  await fetch(`${API}/api/images/${image.id}`, { method: 'DELETE' });
}
console.log('ok  photos that break a validation rule never enter the pipeline, not even through reprocess');

assert.equal((await fetch(`${API}/api/images/${id}`, { method: 'DELETE' })).status, 204);
assert.equal((await fetch(first.variants[0]!.url)).status, 404, 'variants are removed from S3');
console.log('ok  delete removes the variants from S3');
