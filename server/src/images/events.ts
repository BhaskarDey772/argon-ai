import type { RequestHandler, Response } from 'express';
import { subscribeToChanges } from '../queue.ts';
import { findImages } from './repository.ts';
import { toDto } from './dto.ts';

const FLUSH_MS = 200; // groups bursts (load tests) into one query and one message
const HEARTBEAT_MS = 20_000; // keeps proxies from closing an idle stream

const clients = new Set<Response>();
const changed = new Set<string>();

const broadcast = (chunk: string): void => clients.forEach((res) => res.write(chunk));

async function flush(): Promise<void> {
  const ids = [...changed];
  changed.clear();
  if (ids.length === 0 || clients.size === 0) return;
  const rows = await findImages(ids);
  const found = new Set(rows.map((row) => row.id));
  const deletedIds = ids.filter((id) => !found.has(id)); // changed, but no longer in the database
  broadcast(`data: ${JSON.stringify({ images: await Promise.all(rows.map(toDto)), deletedIds })}\n\n`);
}

/** Workers announce changes over Redis pub/sub; every API instance relays them to its own browsers. */
export async function startEventStream(): Promise<void> {
  await subscribeToChanges((imageId) => changed.add(imageId));
  setInterval(() => void flush().catch((err: unknown) => console.error('[events]', err)), FLUSH_MS).unref();
  setInterval(() => broadcast(': ping\n\n'), HEARTBEAT_MS).unref();
}

/**
 * GET /api/images/events. Nothing is replayed after a disconnect: the client reloads the list whenever
 * the stream (re)opens, so a missed message can't leave it out of date.
 */
export const streamEvents: RequestHandler = (_req, res) => {
  res.set({ 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', 'X-Accel-Buffering': 'no' });
  res.flushHeaders();
  clients.add(res);
  res.on('close', () => clients.delete(res));
};
