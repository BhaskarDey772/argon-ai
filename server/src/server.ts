import { config } from './config.ts';
import { createApp } from './app.ts';
import { startEventStream } from './images/events.ts';
import { QUEUES } from './queue.ts';
import { ensureBucket } from './storage/s3.ts';
import { startService } from './worker.ts';

await Promise.all([startEventStream(), ensureBucket()]);
if (config.runWorker) await Promise.all(QUEUES.map(startService));

createApp().listen(config.port, () => console.log(`[api] http://localhost:${config.port}`));
