/**
 * CV2-04g §9.1 opt-in DB check: the picker-hide SQL against a real PostgreSQL. Runs only on a scratch database named
 * keyif_cv216_scratch_<8hex> that already has the migrations applied (it is skipped otherwise); never migrates or resets.
 * Fixtures carry this run's ids and are removed afterwards. Covers a current VALIDATED CIRCLE asset (hidden while the flag is off),
 * a non-current CIRCLE asset (never hides), a RECTANGLE asset (stays visible) and a plain product, across list, search,
 * cardsByIds, detail, family and editorBatch (default = new placement, `saved` = a saved design's ids).
 */
import { randomUUID } from 'node:crypto';
import { PrismaPg } from '@prisma/adapter-pg';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { AppConfigService } from '../src/config/app-config.service';
import { PrismaClient } from '../src/generated/prisma/client';
import { ProductsService } from '../src/catalog/products.service';
import type { PrismaService } from '../src/prisma/prisma.service';

const url = process.env.DATABASE_URL ?? '';
const onScratch =
  /\/keyif_cv216_scratch_[0-9a-f]{8}(\?|$)/.test(url) &&
  /^postgres(ql)?:\/\/[^/]*(localhost|127\.0\.0\.1)(:5432)?\//.test(url);
const run = randomUUID().replace(/-/g, '').slice(0, 10);
const id = (k: string) => `cv216-${run}-${k}`;
const KEYS = ['circle', 'old', 'rect', 'plain'] as const;

let db: pg.Client;
let prisma: PrismaClient;
const service = (recess: boolean) =>
  new ProductsService(
    prisma as unknown as PrismaService,
    {
      get: (key: string) => (key === 'RECESS_ENABLED' ? recess : false),
    } as unknown as AppConfigService,
  );
const idsOf = (rows: { id: string }[]) =>
  rows
    .map((r) => r.id)
    .filter((x) => x.startsWith(`cv216-${run}-`))
    .sort();
const ALL = KEYS.map(id).sort();
const without = (...keys: (typeof KEYS)[number][]) => ALL.filter((x) => !keys.map(id).includes(x));

describe.skipIf(!onScratch)('picker-hide against the real SQL (scratch database)', () => {
  beforeAll(async () => {
    db = new pg.Client({ connectionString: url });
    await db.connect();
    prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: url }) });
    await db.query('SET session_replication_role = replica');
    await db.query(
      "INSERT INTO users (id, email, password_hash, name, updated_at) VALUES ($1, $2, 'x', 'u', now())",
      [id('user'), `${run}@example.test`],
    );
    await db.query(
      "INSERT INTO vendor_profiles (id, user_id, company_name, slug, tax_id, plan_id, status, updated_at) VALUES ($1, $2, 'V', $3, $4, 'plan', 'APPROVED', now())",
      [id('vendor'), id('user'), `v-${run}`, run],
    );
    await db.query("INSERT INTO categories (id, name, slug) VALUES ($1, 'Spot', $2)", [
      id('cat'),
      `cat-${run}`,
    ]);
    await db.query(
      "INSERT INTO category_placement_rules (category_id, default_anchor, updated_at) VALUES ($1, 'CEILING', now())",
      [id('cat')],
    );
    for (const key of KEYS) {
      await db.query(
        `INSERT INTO products (id, vendor_id, category_id, name, slug, price, width, depth, height, anchor_type, status, updated_at)
         VALUES ($1, $2, $3, $4, $5, 250, 0.1, 0.1, 0.068, 'CEILING', 'ACTIVE', now())`,
        [id(key), id('vendor'), id('cat'), `cv216pick${run} ${key}`, `${key}-${run}`],
      );
    }
    const asset = (
      key: string,
      version: number,
      current: boolean,
      shape: string | null,
      depth: number | null,
    ) =>
      db.query(
        `INSERT INTO assets_3d (id, product_id, tier, source_format, status, is_current, version, bounds_width, bounds_depth, bounds_height, recess_depth, recess_shape, updated_at)
         VALUES ($1, $2, 'TIER3_VENDOR_SCAN', 'GLB', 'VALIDATED', $3, $4, 0.1, 0.1, 0.068, $5, $6, now())`,
        [`${id(key)}-a${version}`, id(key), current, version, depth, shape],
      );
    await asset('circle', 1, true, 'CIRCLE', 0.065);
    await asset('old', 1, true, null, null);
    await asset('old', 2, false, 'CIRCLE', 0.065); // a newer non-current row with the shape never hides the product
    await asset('rect', 1, true, 'RECTANGLE', 0.02);
    await asset('plain', 1, true, null, null);
    // Triggers were off for the FK-free inserts; re-fire the search-vector trigger now.
    await db.query('SET session_replication_role = origin');
    await db.query('UPDATE products SET name = name || $2 WHERE id = ANY($1::text[])', [ALL, '']);
  });
  afterAll(async () => {
    if (!db) return;
    await db.query('DELETE FROM assets_3d WHERE product_id = ANY($1::text[])', [ALL]);
    await db.query('DELETE FROM products WHERE id = ANY($1::text[])', [ALL]);
    await db.query('DELETE FROM category_placement_rules WHERE category_id = $1', [id('cat')]);
    await db.query('DELETE FROM categories WHERE id = $1', [id('cat')]);
    await db.query('DELETE FROM vendor_profiles WHERE id = $1', [id('vendor')]);
    await db.query('DELETE FROM users WHERE id = $1', [id('user')]);
    await db.end();
    await prisma.$disconnect();
  });

  it('list by category and search by name: the CIRCLE product is hidden only while the flag is off; RECTANGLE and a non-current CIRCLE stay', async () => {
    for (const query of [
      { category: `cat-${run}`, pageSize: 48 },
      { q: `cv216pick${run}`, pageSize: 48 },
    ]) {
      expect(idsOf((await service(false).list(query as never)).items)).toEqual(without('circle'));
      expect(idsOf((await service(true).list(query as never)).items)).toEqual(ALL);
    }
  });

  it('cardsByIds', async () => {
    expect(idsOf(await service(false).cardsByIds(ALL))).toEqual(without('circle'));
    expect(idsOf(await service(true).cardsByIds(ALL))).toEqual(ALL);
  });

  it('detail: the CIRCLE product is a 404 while off, the others resolve; on, all resolve', async () => {
    await expect(service(false).detailBySlug(`circle-${run}`)).rejects.toMatchObject({
      response: { code: 'NOT_FOUND' },
    });
    for (const key of ['old', 'rect', 'plain'] as const)
      expect((await service(false).detailBySlug(`${key}-${run}`)).id).toBe(id(key));
    expect((await service(true).detailBySlug(`circle-${run}`)).id).toBe(id('circle'));
  });

  it('family read: null for the CIRCLE product while off', async () => {
    expect(await service(false).familyById(id('circle'))).toBeNull();
  });

  it('editorBatch: new placement is the default (hides the CIRCLE product while off), saved resolves it inert; on shows it', async () => {
    expect(idsOf(await service(false).editorBatch(ALL))).toEqual(without('circle'));
    expect(idsOf(await service(false).editorBatch(ALL, { placement: 'new' }))).toEqual(
      without('circle'),
    );
    const saved = await service(false).editorBatch(ALL, { placement: 'saved' });
    expect(idsOf(saved)).toEqual(ALL);
    expect(saved.find((p) => p.id === id('circle'))).toMatchObject({
      available: true,
      resolvedRecessDepth: 0,
      recessEligible: false,
      recessPlacementReason: null,
    });
    const on = await service(true).editorBatch(ALL);
    expect(idsOf(on)).toEqual(ALL);
    expect(on.find((p) => p.id === id('circle'))).toMatchObject({
      resolvedRecessDepth: 0.065,
      recessEligible: true,
    });
  });
});
