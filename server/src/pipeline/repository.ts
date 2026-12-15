import { prisma } from '../db.ts';
import type { ImageJob } from '../queue.ts';
import type { Image, Prisma } from '../generated/prisma/client.ts';
import type { PipelineStatus } from '../generated/prisma/enums.ts';
import type { Failure } from './errors.ts';

export type Stage = 'convert' | 'compress' | 'variants';

const RUNNING: Record<Stage, PipelineStatus> = { convert: 'converting', compress: 'compressing', variants: 'generating' };
const NEXT_STATUS: Record<Stage, PipelineStatus> = { convert: 'compressing', compress: 'generating', variants: 'completed' };
const STUCK_AFTER_MS = 10 * 60_000;

export interface VariantRow {
  name: string;
  key: string;
  url: string;
  format: string;
  width: number;
  height: number;
  bytes: number;
}

export interface StageResult {
  inputBytes: number;
  outputBytes: number;
  compressionRatio?: number;
  variants?: VariantRow[];
}

/**
 * Every write goes through this: it locks the image row and only matches while the job's run is current
 * and unfinished. A duplicate or outdated job therefore changes nothing.
 */
async function claim(tx: Prisma.TransactionClient, { imageId, run }: ImageJob, pipelineStatus: PipelineStatus): Promise<boolean> {
  const { count } = await tx.image.updateMany({
    where: { id: imageId, pipelineRun: run, pipelineStatus: { notIn: ['completed', 'failed'] } },
    data: { pipelineStatus },
  });
  return count === 1;
}

export type Begin = { kind: 'work'; image: Image } | { kind: 'already-done' } | { kind: 'stale' };

export function beginStage(job: ImageJob, stage: Stage, attempts: number): Promise<Begin> {
  return prisma.$transaction(async (tx): Promise<Begin> => {
    const image = await tx.image.findFirst({
      where: { id: job.imageId, pipelineRun: job.run },
      include: { stages: { where: { stage } } },
    });
    if (!image) return { kind: 'stale' };
    if (image.stages[0]?.status === 'done') return { kind: 'already-done' };
    if (!(await claim(tx, job, RUNNING[stage]))) return { kind: 'stale' };
    const running = { status: 'running', attempts, startedAt: new Date(), finishedAt: null, errorCode: null, errorMessage: null } as const;
    await tx.imageStage.upsert({
      where: { imageId_stage: { imageId: job.imageId, stage } },
      create: { imageId: job.imageId, stage, ...running },
      update: running,
    });
    return { kind: 'work', image };
  });
}

export function finishStage(job: ImageJob, stage: Stage, { variants = [], ...sizes }: StageResult): Promise<boolean> {
  const { imageId } = job;
  return prisma.$transaction(async (tx) => {
    if (!(await claim(tx, job, NEXT_STATUS[stage]))) return false;
    for (const variant of variants) {
      await tx.imageVariant.upsert({
        where: { imageId_name: { imageId, name: variant.name } },
        create: { imageId, ...variant },
        update: variant,
      });
    }
    await tx.imageStage.update({
      where: { imageId_stage: { imageId, stage } },
      data: { ...sizes, status: 'done', finishedAt: new Date() },
    });
    return true;
  });
}

export function failStage(job: ImageJob, stage: Stage, attempts: number, { code, message }: Failure): Promise<boolean> {
  const { imageId } = job;
  const now = new Date();
  const failed = { status: 'failed', attempts, errorCode: code, errorMessage: message, finishedAt: now } as const;
  return prisma.$transaction(async (tx) => {
    if (!(await claim(tx, job, 'failed'))) return false;
    await tx.imageStage.upsert({
      where: { imageId_stage: { imageId, stage } },
      create: { imageId, stage, startedAt: now, ...failed },
      update: failed,
    });
    return true;
  });
}

/**
 * Starts a new run from the first stage. Returns its number, or null when the image isn't reprocessable
 * (never accepted, or a run is still in progress). Two simultaneous calls: the row lock lets only one through.
 * A run with no progress for a while counts as dead (e.g. Redis lost its data) and may be restarted too.
 */
export function startNewRun(imageId: string): Promise<number | null> {
  return prisma.$transaction(async (tx) => {
    const { count } = await tx.image.updateMany({
      where: {
        id: imageId,
        status: 'accepted',
        OR: [
          { pipelineStatus: { in: ['completed', 'failed'] } },
          { pipelineStatus: null }, // accepted before the pipeline existed
          { updatedAt: { lt: new Date(Date.now() - STUCK_AFTER_MS) } },
        ],
      },
      data: { pipelineStatus: 'queued', pipelineRun: { increment: 1 } },
    });
    if (count === 0) return null;
    await tx.imageStage.deleteMany({ where: { imageId } });
    const { pipelineRun } = await tx.image.findUniqueOrThrow({ where: { id: imageId }, select: { pipelineRun: true } });
    return pipelineRun;
  });
}
