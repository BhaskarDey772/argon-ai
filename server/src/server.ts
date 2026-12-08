import { config } from './config.ts';
import { createApp } from './app.ts';
import { startQueue } from './queue.ts';
import { ensureBucket } from './storage/s3.ts';
import { startWorker } from './worker.ts';

await Promise.all([startQueue(), ensureBucket()]);
if (config.runWorker) await startWorker();

createApp().listen(config.port, () => console.log(`[api] http://localhost:${config.port}`));
