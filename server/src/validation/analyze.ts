import sharp, { type Sharp } from 'sharp';
import heicConvert from 'heic-convert';
import { rules } from '../config.ts';
import { detectFaces, type FaceBox } from './faces.ts';
import { laplacianVariance, dHash } from './metrics.ts';

const DETECT_WIDTH = 640; // detector input; SSD resizes to 300px internally anyway
const BLUR_WIDTH = 256; // cap the scale so blur scores are comparable across image sizes
const THUMB_WIDTH = 480;

const isHeic = (mime: string | null) => mime === 'image/heic' || mime === 'image/heif';

export interface Normalized {
  jpeg: Buffer;
  thumb: Buffer;
  width: number;
  height: number;
}

export interface ContentAnalysis {
  faces: FaceBox[];
  blurScore: number;
  phash: bigint;
  width: number;
  height: number;
}

/**
 * sharp's prebuilt libvips ships without an HEVC decoder (patents), so HEIC goes through
 * libheif compiled to WASM (heic-convert) first. Everything else is returned untouched.
 */
export const toDecodable = async (buffer: Buffer, mime: string | null): Promise<Buffer> =>
  isHeic(mime) ? Buffer.from(await heicConvert({ buffer, format: 'JPEG', quality: 0.95 })) : buffer;

/** Decode any accepted format into an EXIF-oriented, metadata-stripped JPEG. */
export async function normalize(buffer: Buffer, mime: string | null): Promise<Normalized> {
  const decodable = await toDecodable(buffer, mime);
  // .rotate() applies EXIF orientation; sharp drops EXIF/GPS on output by default (privacy).
  const jpeg = await sharp(decodable, { limitInputPixels: rules.maxInputPixels })
    .rotate()
    .jpeg({ quality: 90, mozjpeg: true })
    .toBuffer({ resolveWithObject: true });
  const thumb = await sharp(jpeg.data).resize({ width: THUMB_WIDTH, withoutEnlargement: true }).jpeg({ quality: 80 }).toBuffer();
  return { jpeg: jpeg.data, thumb, width: jpeg.info.width, height: jpeg.info.height };
}

async function grayRaw(pipeline: Sharp) {
  const { data, info } = await pipeline.greyscale().raw().toBuffer({ resolveWithObject: true });
  return { data, width: info.width, height: info.height };
}

/** Blur on the face region when there is exactly one face: portraits often have intentional bokeh. */
async function blurScore(jpeg: Buffer, faceInFullRes: FaceBox | null): Promise<number> {
  let img = sharp(jpeg);
  if (faceInFullRes) {
    const meta = await sharp(jpeg).metadata();
    const left = Math.max(0, Math.floor(faceInFullRes.x));
    const top = Math.max(0, Math.floor(faceInFullRes.y));
    const width = Math.min(meta.width - left, Math.ceil(faceInFullRes.width));
    const height = Math.min(meta.height - top, Math.ceil(faceInFullRes.height));
    if (width > 8 && height > 8) img = img.extract({ left, top, width, height });
  }
  // Never upscale: interpolation smooths edges and would make every small face look blurry.
  const g = await grayRaw(img.resize({ width: BLUR_WIDTH, withoutEnlargement: true }));
  return laplacianVariance(g.data, g.width, g.height);
}

async function perceptualHash(jpeg: Buffer): Promise<bigint> {
  const g = await grayRaw(sharp(jpeg).resize(9, 8, { fit: 'fill' }));
  return dHash(g.data);
}

/** Runs the expensive content analysis on a normalized JPEG. */
export async function analyzeContent(jpeg: Buffer, width: number, height: number): Promise<ContentAnalysis> {
  const { data, info } = await sharp(jpeg)
    .resize({ width: DETECT_WIDTH, withoutEnlargement: true })
    .removeAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  const scale = width / info.width;
  const faces = (await detectFaces(data, info.width, info.height)).map((f) => ({
    x: f.x * scale,
    y: f.y * scale,
    width: f.width * scale,
    height: f.height * scale,
    score: f.score,
  }));
  const [blur, phash] = await Promise.all([
    blurScore(jpeg, faces.length === 1 ? faces[0]! : null),
    perceptualHash(jpeg),
  ]);
  return { faces, blurScore: blur, phash, width, height };
}
