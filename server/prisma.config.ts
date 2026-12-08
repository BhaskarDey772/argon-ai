import fs from 'node:fs';
import { defineConfig } from 'prisma/config';

// Prisma 7's CLI doesn't read .env itself. Load the repo-root .env like `node --env-file-if-exists` does
// (existing variables win, so platform env vars on Render still take precedence).
const ROOT_ENV = '../.env';
if (fs.existsSync(ROOT_ENV)) process.loadEnvFile(ROOT_ENV);

/**
 * Migrations take a session-level advisory lock. Through Neon's pooled (PgBouncer) endpoint that lock can stay held
 * on a reused backend, and the next deploy fails with P1002. So migrations use DIRECT_URL when set, otherwise the
 * same Neon URL with "-pooler" removed (Neon's direct host). The app itself keeps using DATABASE_URL.
 */
function migrationUrl(): string {
  if (process.env.DIRECT_URL) return process.env.DIRECT_URL;
  const url = process.env.DATABASE_URL ?? 'postgres://app:app@localhost:5433/images';
  return url.replace(/-pooler(\.[^/@]*neon\.tech)/, '$1');
}

export default defineConfig({
  schema: 'prisma/schema.prisma',
  migrations: { path: 'prisma/migrations' },
  datasource: { url: migrationUrl() },
});
