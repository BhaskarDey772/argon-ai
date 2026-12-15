// Runs one service: `node src/worker.ts <validate|convert|compress|variants>`.
// Same image for every container, only the argument differs; each can be scaled on its own.
import { QUEUES, type QueueName } from './queue.ts';

// Imported on demand so that, for example, the compression service never loads the face-detection model.
const SERVICES: Record<QueueName, () => Promise<{ start: () => void | Promise<void> }>> = {
  validate: () => import('./services/validation.ts'),
  convert: () => import('./services/conversion.ts'),
  compress: () => import('./services/compression.ts'),
  variants: () => import('./services/variants.ts'),
};

export async function startService(name: QueueName): Promise<void> {
  const service = await SERVICES[name]();
  await service.start();
}

if (import.meta.main) {
  const name = QUEUES.find((q) => q === process.argv[2]);
  if (!name) {
    console.error(`Usage: node src/worker.ts <${QUEUES.join('|')}>`);
    process.exit(1);
  }
  await startService(name);
}
