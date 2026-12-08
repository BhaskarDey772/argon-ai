import fs from 'node:fs';
import { defineConfig } from 'prisma/config';

// Prisma 7's CLI doesn't read .env itself. Load it like `node --env-file-if-exists` does
// (existing variables win, so platform env vars on Render still take precedence).
if (fs.existsSync('.env')) process.loadEnvFile('.env');

export default defineConfig({
  schema: 'prisma/schema.prisma',
  migrations: { path: 'prisma/migrations' },
  datasource: { url: process.env.DATABASE_URL ?? 'postgres://app:app@localhost:5433/images' },
});
