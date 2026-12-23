import { PrismaPg } from '@prisma/adapter-pg';
import { databaseUrl } from '@wp/config/runtime';
import { PrismaClient, type Prisma } from './generated/client.js';

export interface DbOptions {
  url?: string;
  maxConnections?: number;
}

export function createDb(options: DbOptions = {}): PrismaClient {
  const adapter = new PrismaPg({
    connectionString: options.url ?? databaseUrl(),
    max: options.maxConnections ?? 10,
  });
  return new PrismaClient({ adapter });
}

export type Db = PrismaClient;
/** A client or an open transaction: accept this where a caller may compose writes. */
export type DbClient = PrismaClient | Prisma.TransactionClient;
