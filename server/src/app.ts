import fs from 'node:fs';
import path from 'node:path';
import express, { type Express } from 'express';
import helmet from 'helmet';
import cors from 'cors';
import { config } from './config.ts';
import { queueCounts } from './queue.ts';
import { imagesRouter, errorHandler } from './images/routes.ts';

// Built frontend (`npm run build` in web/). When present, the API also serves the SPA on the same port.
const WEB_DIST = path.resolve(import.meta.dirname, '../../web/dist');

/** Thumbnails come from presigned S3 URLs on another origin, so img-src must allow it. */
function imageSources(): string[] {
  const sources = ["'self'", 'data:', 'blob:', 'https:'];
  if (config.s3.endpoint) sources.push(new URL(config.s3.endpoint).origin); // local S3-compatible server (http)
  return sources;
}

function serveFrontend(app: Express): void {
  const indexHtml = path.join(WEB_DIST, 'index.html');
  if (!fs.existsSync(indexHtml)) return; // dev: Vite serves the frontend and proxies /api here
  app.use(
    express.static(WEB_DIST, {
      index: false,
      // Vite fingerprints everything under /assets, so it can be cached forever.
      setHeaders: (res, filePath) => {
        if (filePath.includes(`${path.sep}assets${path.sep}`)) res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
      },
    }),
  );
  // SPA fallback: any other GET outside /api gets index.html (never cached, so deploys show up immediately).
  app.use((req, res, next) => {
    if (req.method !== 'GET' || req.path.startsWith('/api')) return next();
    res.setHeader('Cache-Control', 'no-cache');
    res.sendFile(indexHtml);
  });
}

export function createApp(): Express {
  const app = express();
  app.disable('x-powered-by');
  // Behind Render's proxy: needed so rate limiting sees the real client IP.
  app.set('trust proxy', config.trustProxy);
  app.use(
    helmet({
      contentSecurityPolicy: {
        directives: { imgSrc: imageSources(), upgradeInsecureRequests: null },
      },
    }),
  );
  app.use(cors({ origin: config.webOrigin }));
  app.use(express.json({ limit: '100kb' }));
  app.get('/api/health', (_req, res) => res.json({ ok: true }));
  app.get('/api/queues', async (_req, res) => void res.json({ data: await queueCounts() })); // backlog per service
  app.use('/api/images', imagesRouter); // Express 5 forwards async handler errors to errorHandler
  serveFrontend(app);
  app.use((_req, res) => res.status(404).json({ error: 'Not found' }));
  app.use(errorHandler);
  return app;
}
