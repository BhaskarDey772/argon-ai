import sharp from 'sharp';
import { pipeline, rules } from '../config.ts';
import { toDecodable } from '../validation/analyze.ts';

// Pure image transforms: bytes in, bytes out. No S3, database or queue, so they are testable on their own.

export interface Encoded {
  data: Buffer;
  width: number;
  height: number;
}

export interface Variant extends Encoded {
  name: string;
}

const open = (buffer: Buffer) => sharp(buffer, { limitInputPixels: rules.maxInputPixels });

/** Any accepted format → upright, metadata-free, high-quality JPEG. Throws when the file can't be decoded. */
export async function toJpeg(buffer: Buffer, mime: string | null): Promise<Encoded> {
  const { data, info } = await open(await toDecodable(buffer, mime))
    .rotate()
    .flatten({ background: '#ffffff' }) // PNG transparency would otherwise turn black
    .jpeg({ quality: pipeline.convertQuality })
    .toBuffer({ resolveWithObject: true });
  return { data, width: info.width, height: info.height };
}

/** Same pixels, smaller file. Keeps the input if re-encoding would make it bigger. */
export async function compressJpeg(jpeg: Buffer): Promise<Buffer> {
  const out = await open(jpeg).jpeg({ quality: pipeline.compressQuality, mozjpeg: true }).toBuffer();
  return out.length < jpeg.length ? out : jpeg;
}

/**
 * `full` is the compressed file as is. Smaller sizes are cut from the converted master instead,
 * so they are not compressed twice. Never upscales.
 */
export async function makeVariants(master: Buffer, compressed: Buffer): Promise<Variant[]> {
  const { width, height } = await open(compressed).metadata();
  return Promise.all(
    pipeline.variants.map(async ({ name, maxEdge, quality }) => {
      // Already small enough: re-encoding would only risk a "web" file bigger than "full".
      if (maxEdge === null || Math.max(width, height) <= maxEdge) return { name, data: compressed, width, height };
      const { data, info } = await open(master)
        .resize({ width: maxEdge, height: maxEdge, fit: 'inside' })
        .jpeg({ quality, mozjpeg: true })
        .toBuffer({ resolveWithObject: true });
      return { name, data, width: info.width, height: info.height };
    }),
  );
}
