import fs from 'node:fs/promises';
import sharp from 'sharp';

const COLUMNS = 9;
const ROWS = 8;
const TILE = 120;

const randomTiles = (): string => {
  const tiles = Array.from({ length: COLUMNS * ROWS }, (_, i) => {
    const color = `hsl(${Math.floor(Math.random() * 360)} 45% ${Math.floor(10 + Math.random() * 80)}%)`;
    return `<rect x="${(i % COLUMNS) * TILE}" y="${Math.floor(i / COLUMNS) * TILE}" width="${TILE}" height="${TILE}" fill="${color}"/>`;
  });
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${COLUMNS * TILE}" height="${ROWS * TILE}">${tiles.join('')}</svg>`;
};

/**
 * A portrait that passes every validation rule and is different from all others: one sharp face in front of a
 * random backdrop. The same photo sent twice would rightly be rejected as a duplicate.
 */
export async function makePortrait(width: number, format: 'jpeg' | 'png'): Promise<Buffer> {
  const person = await sharp(await fs.readFile(new URL('../test/fixtures/valid-1.jpg', import.meta.url)))
    .resize({ height: 620 })
    .toBuffer();
  const scene = await sharp(Buffer.from(randomTiles())).composite([{ input: person, gravity: 'south' }]).png().toBuffer();
  const sized = sharp(scene).resize({ width }).sharpen({ sigma: Math.max(1, width / 800) }); // enlarging softens the face
  return format === 'png' ? sized.png().toBuffer() : sized.jpeg({ quality: 80 }).toBuffer();
}
