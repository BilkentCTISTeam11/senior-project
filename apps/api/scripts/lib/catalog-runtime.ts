import 'reflect-metadata';
import { resolve } from 'node:path';
import { config as loadEnv } from 'dotenv';
import { ConfigService } from '@nestjs/config';
import { AppConfigService } from '../../src/config/app-config.service';
import { validateEnv } from '../../src/config/env.schema';
import { PrismaService } from '../../src/prisma/prisma.service';
import { ProductsService } from '../../src/catalog/products.service';
import { assertCurrentDatabase, parseSearchDatabaseUrl } from '../../test/search-bench/db-guard';
export interface CatalogRuntime { config: AppConfigService; prisma: PrismaService; products: ProductsService; dbName: string }
/** No Nest context or Redis. Validate the final URL before connecting; always disconnect. */
export async function withCatalogRuntime<T>(run: (runtime: CatalogRuntime) => Promise<T>, options: { label?: string; database?: string } = {}): Promise<T> {
  const label = options.label ?? 'search bench';
  loadEnv({ path: resolve(__dirname, '../../.env'), quiet: true });
  loadEnv({ path: resolve(__dirname, '../../../../.env'), quiet: true });
  process.env.NODE_ENV = 'test';
  const db = parseSearchDatabaseUrl(process.env.DATABASE_URL, options.database ?? process.env.SEARCH_BENCH_DB, label);
  const config = new AppConfigService(new ConfigService(validateEnv(process.env)));
  if (config.get('DATABASE_URL') !== db.url) throw new Error(`${label}: configured database changed`);
  const prisma = new PrismaService(config);
  try {
    await prisma.$connect();
    assertCurrentDatabase((await prisma.$queryRaw<{ current_database: string }[]>`SELECT current_database() AS current_database`)[0]?.current_database, db.name, label);
    return await run({ config, prisma, products: new ProductsService(prisma, config), dbName: db.name });
  } finally { await prisma.$disconnect(); }
}
