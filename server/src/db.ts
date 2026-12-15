import { PrismaPg } from '@prisma/adapter-pg';
// Generated TS client; Node runs it directly via built-in type stripping (no build step).
import { PrismaClient } from './generated/prisma/client.ts';
import { config } from './config.ts';

export const prisma = new PrismaClient({
  adapter: new PrismaPg({ connectionString: config.databaseUrl, max: config.dbPoolMax }),
});
