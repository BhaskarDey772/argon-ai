// Runs the three services' image work on real fixtures (no S3, database or queue needed).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import sharp from 'sharp';
import { compressJpeg, makeVariants, toJpeg } from '../src/pipeline/transform.ts';

const fixture = (name: string) => fs.readFile(new URL(`./fixtures/${name}`, import.meta.url));
const largePhoto = async () =>
  sharp(await fixture('valid-1.jpg')).resize({ width: 2400 }).withMetadata({ orientation: 6 }).jpeg({ quality: 95 }).toBuffer();

for (const [name, mime] of [['valid-2.heic', 'image/heic'], ['valid-1-as.png', 'image/png'], ['valid-1.jpg', 'image/jpeg']] as const) {
  test(`conversion turns ${name} into a JPEG`, async () => {
    const { data, width, height } = await toJpeg(await fixture(name), mime);
    const meta = await sharp(data).metadata();
    assert.deepEqual([meta.format, meta.width, meta.height], ['jpeg', width, height]);
  });
}

test('conversion applies EXIF rotation and strips metadata', async () => {
  const source = await largePhoto();
  const before = await sharp(source).metadata();
  const after = await sharp((await toJpeg(source, 'image/jpeg')).data).metadata();
  assert.deepEqual([after.width, after.height], [before.height, before.width]);
  assert.equal(after.exif, undefined);
});

test('conversion rejects a damaged file', async () => {
  const truncated = (await fixture('valid-1.jpg')).subarray(0, 4000);
  await assert.rejects(toJpeg(truncated, 'image/jpeg'));
});

test('compression keeps the resolution and never returns a bigger file', async () => {
  const { data, width, height } = await toJpeg(await largePhoto(), 'image/jpeg');
  const once = await compressJpeg(data);
  const meta = await sharp(once).metadata();
  assert.ok(once.length < data.length);
  assert.deepEqual([meta.width, meta.height], [width, height]);
  assert.ok((await compressJpeg(once)).length <= once.length);
});

test('variants: thumbnail and web are bounded, full is the compressed file', async () => {
  const { data } = await toJpeg(await largePhoto(), 'image/jpeg');
  const compressed = await compressJpeg(data);
  const [thumbnail, web, full] = await makeVariants(data, compressed);
  assert.equal(Math.max(thumbnail!.width, thumbnail!.height), 320);
  assert.equal(Math.max(web!.width, web!.height), 1280);
  assert.equal(full!.data, compressed);
});

test('variants never upscale a small image', async () => {
  const { data, width, height } = await toJpeg(await fixture('low-resolution.jpg'), 'image/jpeg');
  const [, web] = await makeVariants(data, data);
  assert.deepEqual([web!.width, web!.height], [width, height]);
});
