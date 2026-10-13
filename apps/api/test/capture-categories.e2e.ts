import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { Client } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CAPTURE_CATEGORY_SLUGS } from '@keyif/scene-schema';
import { AdminProductModerationService } from '../src/admin/admin-product-moderation.service';
import { createTestApp, type TestApp, unique } from './helpers/app';
import { EXPECTED_CAPTURE_CATEGORIES, EXPECTED_CAPTURE_RULES } from './helpers/capture-categories';

const migration = readFileSync(
  resolve(__dirname, '../prisma/migrations/20261013150000_capture_categories/migration.sql'),
  'utf8',
);

describe('capture categories (isolated data migration)', () => {
  let db: Client;
  let t: TestApp;
  let databaseName: string;
  beforeAll(async () => {
    db = new Client({ connectionString: process.env.DATABASE_URL });
    await db.connect();
    databaseName = (await db.query<{ name: string }>('SELECT current_database() AS name')).rows[0]!
      .name;
    t = await createTestApp();
  });
  afterAll(async () => {
    await t?.close();
    await db?.end();
  });

  const snapshot = async () => ({
    categories: (await db.query('SELECT * FROM categories ORDER BY id')).rows,
    rules: (await db.query('SELECT * FROM category_placement_rules ORDER BY category_id')).rows,
  });
  async function rollbackTest(body: () => Promise<void>) {
    await db.query('BEGIN');
    try {
      await body();
    } finally {
      await db.query('ROLLBACK');
    }
  }

  it('has every mapped slug, expected parent/depth and placement default', async () => {
    const rows = (
      await db.query(
        'SELECT c.*, p.slug AS parent_slug FROM categories c LEFT JOIN categories p ON p.id = c.parent_id',
      )
    ).rows;
    const categories = new Map(rows.map((c) => [c.slug, c]));
    for (const slug of CAPTURE_CATEGORY_SLUGS) expect(categories.has(slug), slug).toBe(true);
    for (const c of EXPECTED_CAPTURE_CATEGORIES) {
      const actual = categories.get(c.slug)!;
      expect(actual.parent_slug, c.slug).toBe(c.parentSlug);
      expect(actual.depth, c.slug).toBe(c.parentSlug ? categories.get(c.parentSlug)!.depth + 1 : 0);
      expect(actual.depth).toBeLessThanOrEqual(2);
    }
    const rules = (
      await db.query(
        'SELECT c.slug, r.default_anchor, r.default_fixture, r.allowed_anchors::text[] AS allowed_anchors FROM category_placement_rules r JOIN categories c ON c.id = r.category_id',
      )
    ).rows;
    for (const r of EXPECTED_CAPTURE_RULES) {
      expect(rules.find((a) => a.slug === r.slug)).toEqual({
        slug: r.slug,
        default_anchor: r.defaultAnchor,
        default_fixture: r.defaultFixture,
        allowed_anchors: [...r.allowedAnchors],
      });
    }
  });

  it('is idempotent for every row, including placement timestamps', async () =>
    rollbackTest(async () => {
      const before = await snapshot();
      await db.query(migration);
      expect(await snapshot()).toEqual(before);
      await db.query(migration);
      expect(await snapshot()).toEqual(before);
    }));

  it('preserves admin category/rule edits, fills null English names and restores missing rules', async () =>
    rollbackTest(async () => {
      await db.query(
        `UPDATE categories SET name = 'Admin renamed', name_en = 'Admin English', status = 'HIDDEN', sort_order = 99 WHERE slug = 'klima'`,
      );
      await db.query(`UPDATE categories SET name_en = NULL WHERE slug = 'kuvet'`);
      await db.query(
        `UPDATE category_placement_rules SET default_anchor = 'FLOOR', allowed_anchors = ARRAY['FLOOR']::"AnchorType"[] WHERE category_id = (SELECT id FROM categories WHERE slug = 'klima')`,
      );
      await db.query(
        `DELETE FROM category_placement_rules WHERE category_id = (SELECT id FROM categories WHERE slug = 'kuvet')`,
      );
      await db.query(migration);
      expect(
        (
          await db.query(
            `SELECT name, name_en, status, sort_order FROM categories WHERE slug = 'klima'`,
          )
        ).rows[0],
      ).toEqual({
        name: 'Admin renamed',
        name_en: 'Admin English',
        status: 'HIDDEN',
        sort_order: 99,
      });
      expect(
        (await db.query(`SELECT name_en FROM categories WHERE slug = 'kuvet'`)).rows[0].name_en,
      ).toBe('Bathtubs');
      expect(
        (
          await db.query(
            `SELECT default_anchor FROM category_placement_rules WHERE category_id = (SELECT id FROM categories WHERE slug = 'klima')`,
          )
        ).rows[0].default_anchor,
      ).toBe('FLOOR');
      expect(
        (
          await db.query(
            `SELECT default_anchor FROM category_placement_rules WHERE category_id = (SELECT id FROM categories WHERE slug = 'kuvet')`,
          )
        ).rows[0].default_anchor,
      ).toBe('FLOOR');
    }));

  it('skips missing/depth-2 parents and attaches children by the existing parent slug', async (context) => {
    if (databaseName !== 'keyif_mobile_e2e') {
      context.skip(
        `TRUNCATE categories CASCADE is restricted to keyif_mobile_e2e; current_database() is ${databaseName}`,
      );
    }
    await rollbackTest(async () => {
      // Isolate the category tables transactionally; rollback restores all seeded rows and relationships.
      await db.query('TRUNCATE categories CASCADE');
      await db.query(migration);
      expect(
        (
          await db.query(
            `SELECT count(*)::int AS n FROM categories WHERE slug IN ('puf', 'spot', 'bitki')`,
          )
        ).rows[0].n,
      ).toBe(0);
      await db.query(
        `INSERT INTO categories (id, name, slug, depth, status) VALUES ('test-mobilya', 'Existing', 'mobilya', 0, 'HIDDEN'), ('test-seating', 'Existing seating', 'oturma-grubu', 2, 'ACTIVE')`,
      );
      await db.query(migration);
      expect(
        (await db.query(`SELECT count(*)::int AS n FROM categories WHERE slug = 'puf'`)).rows[0].n,
      ).toBe(0);
      expect(
        (await db.query(`SELECT parent_id FROM categories WHERE slug = 'set'`)).rows[0].parent_id,
      ).toBe('test-mobilya');
      expect(
        (
          await db.query(
            `SELECT parent_id, depth, status FROM categories WHERE slug = 'oturma-grubu'`,
          )
        ).rows[0],
      ).toEqual({ parent_id: null, depth: 2, status: 'ACTIVE' });
      const before = await snapshot();
      await db.query(migration);
      expect(await snapshot()).toEqual(before);
    });
  });

  async function insertProductInCategory(categoryId: string): Promise<void> {
    const vendor = await t.prisma.vendorProfile.findFirstOrThrow({ where: { status: 'APPROVED' } });
    await db.query(
      `INSERT INTO products (id, vendor_id, category_id, name, slug, price, width, depth, height, updated_at)
       VALUES (gen_random_uuid()::text, $1, $2, 'Review category product', $3, 100, 1, 1, 1, now())`,
      [vendor.id, categoryId, unique('capture-review')],
    );
  }

  it('does not turn a same-slug leaf holding a product into a parent or add a rule', async () =>
    rollbackTest(async () => {
      // Move the original taxonomy aside without deleting any category, rule or product.
      await db.query(
        `UPDATE categories SET slug = slug || '-m8-20-review' WHERE parent_id = (SELECT id FROM categories WHERE slug = 'banyo')`,
      );
      await db.query(`UPDATE categories SET slug = 'banyo-m8-20-review' WHERE slug = 'banyo'`);
      const category = (
        await db.query<{ id: string }>(
          `INSERT INTO categories (id, name, slug, depth, status)
         VALUES (gen_random_uuid()::text, 'Admin bathroom leaf', 'banyo', 0, 'ACTIVE') RETURNING id`,
        )
      ).rows[0]!;
      await insertProductInCategory(category.id);
      await db.query(migration);
      expect(
        (
          await db.query('SELECT count(*)::int AS n FROM categories WHERE parent_id = $1', [
            category.id,
          ])
        ).rows[0].n,
      ).toBe(0);
      expect(
        (
          await db.query(
            'SELECT count(*)::int AS n FROM category_placement_rules WHERE category_id = $1',
            [category.id],
          )
        ).rows[0].n,
      ).toBe(0);
      expect(
        (
          await db.query(`SELECT count(*)::int AS n FROM categories WHERE slug = ANY($1::text[])`, [
            EXPECTED_CAPTURE_CATEGORIES.filter((c) => c.parentSlug === 'banyo').map((c) => c.slug),
          ])
        ).rows[0].n,
      ).toBe(0);
    }));

  it('does not add a placement rule to a same-slug category holding products', async () =>
    rollbackTest(async () => {
      await db.query(`UPDATE categories SET slug = 'kuvet-m8-20-review' WHERE slug = 'kuvet'`);
      const category = (
        await db.query<{ id: string }>(
          `INSERT INTO categories (id, parent_id, name, slug, depth, status)
         SELECT gen_random_uuid()::text, id, 'Admin bathtub leaf', 'kuvet', depth + 1, 'ACTIVE'
         FROM categories WHERE slug = 'banyo' RETURNING id`,
        )
      ).rows[0]!;
      await insertProductInCategory(category.id);
      await db.query(migration);
      expect(
        (
          await db.query(
            'SELECT count(*)::int AS n FROM category_placement_rules WHERE category_id = $1',
            [category.id],
          )
        ).rows[0].n,
      ).toBe(0);
      expect(
        (
          await db.query('SELECT count(*)::int AS n FROM products WHERE category_id = $1', [
            category.id,
          ])
        ).rows[0].n,
      ).toBe(1);
      const before = await snapshot();
      await db.query(migration);
      expect(await snapshot()).toEqual(before);
    }));

  it('passes moderation category_ok for a depth-1 leaf and fails for a parent', async () => {
    const vendor = await t.prisma.vendorProfile.findFirstOrThrow({ where: { status: 'APPROVED' } });
    const category = await t.prisma.category.findUniqueOrThrow({ where: { slug: 'klima' } });
    expect(category.depth).toBe(1);
    const product = await t.prisma.product.create({
      data: {
        vendorId: vendor.id,
        categoryId: category.id,
        name: 'Capture category check',
        slug: unique('capture-category'),
        price: 100,
        width: 1,
        depth: 1,
        height: 1,
        anchorType: 'WALL',
      },
    });
    try {
      const service = t.app.get(AdminProductModerationService);
      expect((await service.checks(product.id))!.failedChecks).not.toContain('category');
      await t.prisma.product.update({
        where: { id: product.id },
        data: { categoryId: category.parentId! },
      });
      expect((await service.checks(product.id))!.failedChecks).toContain('category');
    } finally {
      await t.prisma.product.delete({ where: { id: product.id } });
    }
  });
});
