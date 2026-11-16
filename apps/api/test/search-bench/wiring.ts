import 'reflect-metadata';
import { resolve } from 'node:path';
import { config as loadEnv } from 'dotenv';
import { ConfigService } from '@nestjs/config';
import { AppConfigService } from '../../src/config/app-config.service';
import { validateEnv } from '../../src/config/env.schema';
import { PrismaService } from '../../src/prisma/prisma.service';
import { ProductsService } from '../../src/catalog/products.service';
import { ChatTools } from '../../src/ai/chat/tools';
import { assertCurrentDatabase, parseSearchDatabaseUrl } from './db-guard';
export async function withSearchRuntime<T>(run: (runtime: { prisma: PrismaService; tools: ChatTools; config: AppConfigService; dbName: string }) => Promise<T>): Promise<T> {
  loadEnv({ path: resolve(process.cwd(), '.env'), quiet: true });
  loadEnv({ path: resolve(process.cwd(), '../../.env'), quiet: true });
  process.env.NODE_ENV = 'test';
  const db = parseSearchDatabaseUrl(process.env.DATABASE_URL);
  const config = new AppConfigService(new ConfigService(validateEnv(process.env)));
  if (config.get('DATABASE_URL') !== db.url) throw new Error('Configured database changed');
  const prisma = new PrismaService(config);
  try {
    await prisma.$connect();
    assertCurrentDatabase((await prisma.$queryRaw<{ current_database: string }[]>`SELECT current_database() AS current_database`)[0]?.current_database, db.name);
    const products = new ProductsService(prisma, config);
    return await run({ prisma, tools: new ChatTools(products, prisma), config, dbName: db.name });
  } finally { await prisma.$disconnect(); }
}
