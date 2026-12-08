// Builds QA fixtures from face-api's MIT-licensed demo photos (stock group shots).
// Usage: node scripts/make-fixtures.ts
import sharp, { type Region } from 'sharp';
import { createRequire } from 'node:module';
import path from 'node:path';
import fs from 'node:fs/promises';

const require = createRequire(import.meta.url);
const demo = path.join(path.dirname(require.resolve('@vladmandic/face-api/package.json')), 'demo');
const out = path.resolve('test/fixtures');
await fs.mkdir(out, { recursive: true });

// Group photo → "multiple faces".
await fs.copyFile(path.join(demo, 'sample1.jpg'), path.join(out, 'multiple-faces.jpg'));

// Tight crops of individual faces (native resolution) → valid single-face portraits.
const crops: [string, string, Region][] = [
  ['valid-1.jpg', 'sample1.jpg', { left: 250, top: 150, width: 560, height: 750 }],
  ['valid-2.jpg', 'sample3.jpg', { left: 1380, top: 100, width: 540, height: 750 }],
];
for (const [name, src, region] of crops) {
  await sharp(path.join(demo, src)).extract(region).jpeg({ quality: 92 }).toFile(path.join(out, name));
}
const valid = path.join(out, 'valid-1.jpg');
// Mild blur keeps the face detectable → isolates the BLURRY rule; heavy blur also loses the face.
await sharp(path.join(out, 'valid-2.jpg')).blur(1.5).jpeg({ quality: 92 }).toFile(path.join(out, 'blurry-face.jpg'));
await sharp(valid).blur(5).jpeg({ quality: 92 }).toFile(path.join(out, 'blurry.jpg'));
await sharp(valid).resize({ width: 300 }).jpeg({ quality: 92 }).toFile(path.join(out, 'low-resolution.jpg'));
// Same photo, re-encoded + slightly resized + brightened → near duplicate.
await sharp(valid).resize({ width: 600 }).modulate({ brightness: 1.05 }).jpeg({ quality: 70 }).toFile(path.join(out, 'similar-to-valid-1.jpg'));
await sharp(valid).png().toFile(path.join(out, 'valid-1-as.png'));
// Face shrunk inside a big canvas → "face too far away".
const small = await sharp(valid).resize({ width: 420 }).toBuffer();
await sharp({ create: { width: 1700, height: 1800, channels: 3, background: '#7a8a99' } })
  .composite([{ input: small, left: 640, top: 700 }])
  .jpeg({ quality: 92 })
  .toFile(path.join(out, 'face-too-small.jpg'));
// Landscape with no face.
await sharp({ create: { width: 1200, height: 900, channels: 3, background: '#3b7' } })
  .composite([{ input: Buffer.from('<svg width="1200" height="900"><circle cx="600" cy="450" r="300" fill="#fd3"/><rect x="100" y="700" width="1000" height="40" fill="#222"/></svg>') }])
  .jpeg().toFile(path.join(out, 'no-face.jpg'));
// Wrong formats.
await sharp(valid).webp().toFile(path.join(out, 'wrong-format.webp'));
await fs.writeFile(path.join(out, 'fake-image.png'), 'this is not an image, just text with a .png name');
// valid-2.heic is produced separately (sharp's prebuilt libvips cannot encode HEVC), e.g.
// uv run --with pillow-heif python -c "...Image.open('valid-2.jpg').save('valid-2.heic')"
console.log('fixtures written to', out);
