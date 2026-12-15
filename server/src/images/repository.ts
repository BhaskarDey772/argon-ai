import { prisma } from '../db.ts';
import type { ImageStatus } from '../generated/prisma/enums.ts';
import type { ImageUncheckedCreateInput, ImageUpdateInput } from '../generated/prisma/models/Image.ts';
import type { Reason } from '../validation/evaluate.ts';

// Never ship storage internals or the hash to clients; select only what the API needs.
const PUBLIC_FIELDS = {
  id: true,
  originalName: true,
  mimeType: true,
  sizeBytes: true,
  status: true,
  rejectionReasons: true,
  originalKey: true,
  processedKey: true,
  thumbKey: true,
  width: true,
  height: true,
  faceCount: true,
  blurScore: true,
  createdAt: true,
  updatedAt: true,
  pipelineStatus: true,
  pipelineRun: true,
  stages: true,
  variants: { select: { name: true, key: true, url: true, format: true, width: true, height: true, bytes: true } },
} as const;

/** Typed patch: rejectionReasons is Json in Prisma, narrowed here to our Reason shape. */
export type ImagePatch = Omit<ImageUpdateInput, 'rejectionReasons'> & { rejectionReasons?: Reason[] };
type ImageCreate = Omit<ImageUncheckedCreateInput, 'rejectionReasons'> & { rejectionReasons?: Reason[] };

export interface Cursor {
  createdAt: string;
  id: string;
}

export const insertImage = (data: ImageCreate) => prisma.image.create({ data, select: PUBLIC_FIELDS });

export const findImage = (id: string) => prisma.image.findUnique({ where: { id }, select: PUBLIC_FIELDS });

export const findImages = (ids: string[]) => prisma.image.findMany({ where: { id: { in: ids } }, select: PUBLIC_FIELDS });

export type PublicImage = NonNullable<Awaited<ReturnType<typeof findImage>>>;

export const findImageForProcessing = (id: string) => prisma.image.findUnique({ where: { id } });

export const updateImage = (id: string, data: ImagePatch) => prisma.image.update({ where: { id }, data });

export async function rejectIfProcessing(id: string, rejectionReasons: Reason[]): Promise<void> {
  await prisma.image.updateMany({ where: { id, status: 'processing' }, data: { status: 'rejected', rejectionReasons } });
}

export const deleteImage = (id: string) => prisma.image.delete({ where: { id } });

/** Keyset pagination on (createdAt, id): O(limit) at any depth, unlike OFFSET. */
export function listImages(q: { status?: ImageStatus; ids?: string[]; limit: number; cursor?: Cursor }) {
  const { status, ids, limit, cursor } = q;
  const after = cursor && {
    OR: [
      { createdAt: { lt: new Date(cursor.createdAt) } },
      { createdAt: new Date(cursor.createdAt), id: { lt: cursor.id } },
    ],
  };
  return prisma.image.findMany({
    select: PUBLIC_FIELDS,
    where: { status, id: ids ? { in: ids } : undefined, ...after },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    take: limit,
  });
}

export async function statusCounts(): Promise<Partial<Record<ImageStatus, number>>> {
  const groups = await prisma.image.groupBy({ by: ['status'], _count: { _all: true } });
  return Object.fromEntries(groups.map((g) => [g.status, g._count._all]));
}

/**
 * Accept/reject must be atomic with the similarity lookup, otherwise two near-identical
 * photos processed concurrently would both pass. A transaction-scoped advisory lock serializes
 * just this short critical section.
 * ponytail: one global lock key — key it per user/album once uploads are user-scoped.
 * ponytail: linear Hamming scan over accepted hashes (fine to ~1e6 rows with bit_count);
 *           move to a BK-tree / pgvector bit index if the accepted set grows past that.
 * @param decide  returns the row patch given the nearest accepted neighbour's distance
 */
export function finalizeWithSimilarityCheck(
  id: string,
  phash: bigint,
  decide: (nearestDistance: number | null) => ImagePatch,
): Promise<ImagePatch> {
  return prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('image-similarity'))`;
    // Prisma has no bitwise ops, so the Hamming distance (XOR + popcount) is raw SQL.
    const [nearest] = await tx.$queryRaw<{ distance: number }[]>`
      SELECT bit_count((phash # ${phash})::bit(64))::int AS distance
      FROM images
      WHERE status = 'accepted' AND phash IS NOT NULL AND id <> ${id}::uuid
      ORDER BY distance
      LIMIT 1`;
    const data = decide(nearest ? nearest.distance : null);
    await tx.image.update({ where: { id }, data: { ...data, phash } });
    return data;
  });
}
