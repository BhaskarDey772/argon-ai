import { test } from 'node:test';
import assert from 'node:assert/strict';
import { laplacianVariance, dHash, hammingDistance } from '../src/validation/metrics.ts';
import { evaluateBasics, evaluateContent, type Reason } from '../src/validation/evaluate.ts';

const R = {
  minFileBytes: 10_240, minWidth: 512, minHeight: 512,
  blurThreshold: 25, minFaceRatio: 0.12, similarityMaxDistance: 6,
};
const codes = (reasons: Reason[]) => reasons.map((r) => r.code);
const goodFace = { width: 200, height: 250 };
const ok = { width: 1000, height: 1200, faces: [goodFace], blurScore: 100, nearestDistance: 30 };

test('laplacianVariance: flat image scores 0, checkerboard scores high', () => {
  const flat = new Uint8Array(100).fill(128);
  const checker = Uint8Array.from({ length: 100 }, (_, i) => ((i % 10) + Math.floor(i / 10)) % 2 ? 255 : 0);
  assert.equal(laplacianVariance(flat, 10, 10), 0);
  assert.ok(laplacianVariance(checker, 10, 10) > 10_000);
});

test('dHash: identical input → distance 0, inverted gradient → distance 64', () => {
  const ramp = Uint8Array.from({ length: 72 }, (_, i) => (i % 9) * 20);
  const reversed = Uint8Array.from({ length: 72 }, (_, i) => (8 - (i % 9)) * 20);
  assert.equal(hammingDistance(dHash(ramp), dHash(ramp)), 0);
  assert.equal(hammingDistance(dHash(ramp), dHash(reversed)), 64);
});

test('dHash fits a signed Postgres BIGINT', () => {
  const h = dHash(Uint8Array.from({ length: 72 }, (_, i) => 255 - (i % 9)));
  assert.ok(h >= -(2n ** 63n) && h < 2n ** 63n);
});

test('dHash rejects wrong buffer size', () => {
  assert.throws(() => dHash(new Uint8Array(64)));
});

test('evaluateBasics: tiny file and low resolution are both reported', () => {
  assert.deepEqual(codes(evaluateBasics({ sizeBytes: 500, width: 300, height: 400 }, R)), ['FILE_TOO_SMALL', 'RESOLUTION_TOO_LOW']);
  assert.deepEqual(evaluateBasics({ sizeBytes: 50_000, width: 512, height: 512 }, R), []);
});

test('evaluateContent: a good headshot passes', () => {
  assert.deepEqual(evaluateContent(ok, R), []);
});

test('evaluateContent: each rule triggers its own reason', () => {
  assert.deepEqual(codes(evaluateContent({ ...ok, faces: [] }, R)), ['NO_FACE']);
  assert.deepEqual(codes(evaluateContent({ ...ok, faces: [goodFace, goodFace] }, R)), ['MULTIPLE_FACES']);
  assert.deepEqual(codes(evaluateContent({ ...ok, faces: [{ width: 80, height: 100 }] }, R)), ['FACE_TOO_SMALL']);
  assert.deepEqual(codes(evaluateContent({ ...ok, blurScore: 10 }, R)), ['BLURRY']);
  assert.deepEqual(codes(evaluateContent({ ...ok, nearestDistance: 6 }, R)), ['TOO_SIMILAR']);
});

test('evaluateContent: first upload (no neighbours) is never "too similar"', () => {
  assert.deepEqual(evaluateContent({ ...ok, nearestDistance: null }, R), []);
});

test('evaluateContent: reports every failing rule at once', () => {
  const bad = { ...ok, faces: [goodFace, goodFace], blurScore: 1, nearestDistance: 0 };
  assert.deepEqual(codes(evaluateContent(bad, R)), ['MULTIPLE_FACES', 'BLURRY', 'TOO_SIMILAR']);
});
