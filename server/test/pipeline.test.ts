// Runs the real decode + face/blur/hash analysis on fixture images (no DB/S3 needed).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { normalize, analyzeContent } from '../src/validation/analyze.ts';
import { evaluateBasics, evaluateContent, type ReasonCode } from '../src/validation/evaluate.ts';
import { hammingDistance } from '../src/validation/metrics.ts';

const fixture = (name: string) => new URL(`./fixtures/${name}`, import.meta.url);

async function run(name: string, mime = 'image/jpeg', nearestHash: bigint | null = null): Promise<{ codes: ReasonCode[]; phash?: bigint }> {
  const buf = await fs.readFile(fixture(name));
  const n = await normalize(buf, mime);
  const basics = evaluateBasics({ sizeBytes: buf.length, width: n.width, height: n.height });
  if (basics.length) return { codes: basics.map((r) => r.code) };
  const m = await analyzeContent(n.jpeg, n.width, n.height);
  const nearestDistance = nearestHash === null ? null : hammingDistance(m.phash, nearestHash);
  return { codes: evaluateContent({ ...m, nearestDistance }).map((r) => r.code), phash: m.phash };
}

const cases: [string, string, ReasonCode[]][] = [
  ['valid-1.jpg', 'image/jpeg', []],
  ['valid-2.heic', 'image/heic', []],
  ['low-resolution.jpg', 'image/jpeg', ['RESOLUTION_TOO_LOW']],
  ['blurry-face.jpg', 'image/jpeg', ['BLURRY']],
  ['multiple-faces.jpg', 'image/jpeg', ['MULTIPLE_FACES']],
  ['face-too-small.jpg', 'image/jpeg', ['FACE_TOO_SMALL']],
  ['no-face.jpg', 'image/jpeg', ['NO_FACE']],
];

for (const [name, mime, expected] of cases) {
  test(`fixture ${name} → ${expected.join(', ') || 'accepted'}`, async () => {
    const { codes } = await run(name, mime);
    for (const code of expected) assert.ok(codes.includes(code), `${name}: expected ${code}, got ${codes}`);
    if (expected.length === 0) assert.deepEqual(codes, []);
  });
}

test('near-duplicate (resized, re-encoded, brightened) is too similar; a different person is not', async () => {
  const { phash = null } = await run('valid-1.jpg');
  assert.ok((await run('similar-to-valid-1.jpg', 'image/jpeg', phash)).codes.includes('TOO_SIMILAR'));
  assert.ok(!(await run('valid-2.jpg', 'image/jpeg', phash)).codes.includes('TOO_SIMILAR'));
});
