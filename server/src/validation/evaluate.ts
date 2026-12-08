import { rules as defaultRules, type Rules } from '../config.ts';

export const REASONS = {
  UNSUPPORTED_FORMAT: 'Unsupported format — use JPG, PNG or HEIC',
  FILE_TOO_SMALL: 'File is too small',
  RESOLUTION_TOO_LOW: 'Resolution is too low',
  BLURRY: 'Photo is blurry',
  NO_FACE: 'No face detected',
  FACE_TOO_SMALL: 'Face is too far away',
  MULTIPLE_FACES: 'Multiple faces detected',
  TOO_SIMILAR: 'Too similar to another upload',
  PROCESSING_FAILED: 'Could not process this image',
} as const;

export type ReasonCode = keyof typeof REASONS;
// type (not interface) so it stays assignable to Prisma's Json input.
export type Reason = { code: ReasonCode; message: string };

export const reason = (code: ReasonCode, detail?: string): Reason => ({
  code,
  message: detail ? `${REASONS[code]} (${detail})` : REASONS[code],
});

type BasicRules = Pick<Rules, 'minFileBytes' | 'minWidth' | 'minHeight'>;
type ContentRules = Pick<Rules, 'minFaceRatio' | 'blurThreshold' | 'similarityMaxDistance'>;

/** Cheap checks that run before any ML; failing these short-circuits the pipeline. */
export function evaluateBasics(
  { sizeBytes, width, height }: { sizeBytes: number; width: number; height: number },
  r: BasicRules = defaultRules,
): Reason[] {
  const out: Reason[] = [];
  if (sizeBytes < r.minFileBytes) out.push(reason('FILE_TOO_SMALL', `min ${Math.round(r.minFileBytes / 1024)} KB`));
  if (width < r.minWidth || height < r.minHeight) {
    out.push(reason('RESOLUTION_TOO_LOW', `${width}×${height}, min ${r.minWidth}×${r.minHeight}`));
  }
  return out;
}

export interface ContentMetrics {
  width: number;
  height: number;
  faces: { width: number; height: number }[];
  blurScore: number;
  nearestDistance: number | null;
}

/**
 * Content checks. Returns every failing reason (not just the first) so the user
 * can fix everything in one go.
 */
export function evaluateContent(m: ContentMetrics, r: ContentRules = defaultRules): Reason[] {
  const out: Reason[] = [];
  const [face] = m.faces;
  if (m.faces.length === 0) out.push(reason('NO_FACE'));
  if (m.faces.length > 1) out.push(reason('MULTIPLE_FACES', `${m.faces.length} found`));
  if (m.faces.length === 1 && face) {
    const ratio = Math.max(face.width, face.height) / Math.min(m.width, m.height);
    if (ratio < r.minFaceRatio) out.push(reason('FACE_TOO_SMALL'));
  }
  if (m.blurScore < r.blurThreshold) out.push(reason('BLURRY'));
  if (m.nearestDistance !== null && m.nearestDistance <= r.similarityMaxDistance) out.push(reason('TOO_SIMILAR'));
  return out;
}
