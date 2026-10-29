import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import {
  generateCategoryRecess,
  recessHostSlugs,
  recessMigrationPath,
  recessSnapshotPath,
} from '../scripts/genCategoryRecess';
import { seedPlacementRules } from './catalog';

const HOSTS = ['lavabo-dolabi', 'mutfak-dolabi', 'tezgah'];

describe('frozen recess metadata migration (pure, no database)', () => {
  it('regenerates the committed SQL byte for byte from its own snapshot', () => {
    expect(generateCategoryRecess()).toBe(readFileSync(recessMigrationPath, 'utf8'));
    expect(recessMigrationPath).toContain('20261027190000_catalog_recess_metadata');
    expect(recessSnapshotPath).toContain('category-recess-v1.json');
  });

  it('targets exactly tezgah, mutfak-dolabi and lavabo-dolabi, all canonical catalogue leaves', () => {
    expect([...recessHostSlugs()].sort()).toEqual(HOSTS);
    const categories = JSON.parse(readFileSync(resolve(__dirname, '../../../../seed/catalog.json'), 'utf8')).categories as {
      slug: string;
      parentSlug: string | null;
    }[];
    const parents = new Set(categories.map((c) => c.parentSlug));
    const leaves = new Set(categories.filter((c) => !parents.has(c.slug)).map((c) => c.slug));
    for (const slug of HOSTS) expect(leaves.has(slug), slug).toBe(true);
  });

  it('rejects a malformed or non-v1 snapshot', () => {
    expect(() => recessHostSlugs({ schemaVersion: 2, hosts: ['a'] })).toThrow();
    expect(() => recessHostSlugs({ schemaVersion: 1, hosts: [] })).toThrow();
    expect(() => recessHostSlugs({ schemaVersion: 1, hosts: ['a'], extra: true })).toThrow();
  });

  it('adds the four columns with explicit finite/range CHECKs and no origin column (E1)', () => {
    const sql = generateCategoryRecess();
    for (const column of [
      'ALTER TABLE assets_3d ADD COLUMN recess_depth DOUBLE PRECISION;',
      'ALTER TABLE assets_3d ADD COLUMN recess_shape TEXT;',
      'ALTER TABLE category_placement_rules ADD COLUMN default_recess_depth DOUBLE PRECISION;',
      'ALTER TABLE category_placement_rules ADD COLUMN accepts_recessed BOOLEAN NOT NULL DEFAULT false;',
    ])
      expect(sql).toContain(column);
    expect(sql).not.toMatch(/origin/i);
    expect(sql).not.toContain('IF NOT EXISTS');
    for (const column of ['recess_depth', 'default_recess_depth'])
      for (const bad of ["'NaN'::float8", "'Infinity'::float8", "'-Infinity'::float8"])
        expect(sql).toContain(`${column} <> ${bad}`);
    // F-05: exactly 0 (ordinary) or at least the 0.005 m minimum; the rule fallback is never 0.
    expect(sql).toContain('(recess_depth = 0 OR (recess_depth >= 0.005 AND recess_depth <= 1.5))');
    expect(sql).toContain('default_recess_depth >= 0.005 AND default_recess_depth <= 1.5');
    expect(sql).toContain("recess_shape IS NULL OR recess_shape = 'RECTANGLE'");
    // NULL = 'RECTANGLE' is NULL and would pass a CHECK, so the positive-depth rule must not use plain equality.
    expect(sql).toContain("recess_depth <= 0 OR recess_shape IS NOT DISTINCT FROM 'RECTANGLE'");
  });

  it('separates the one-time DDL from the repeatable host DML; no default depth, none for evye, anchors untouched', () => {
    const sql = generateCategoryRecess();
    const [ddl, commented] = sql.split('-- CV2-09a1 targeted host backfill');
    const dml = commented?.replace(/^--.*$/gm, ''); // comments may name evye; statements may not
    expect(dml).toBeDefined();
    expect(ddl).not.toMatch(/\bUPDATE\b|\bINSERT\b/);
    expect(dml).not.toMatch(/\b(?:ALTER|DELETE|DROP|TRUNCATE|INSERT)\b/);
    expect(dml).toContain('WHERE c.slug = frozen.slug AND NOT EXISTS (SELECT 1 FROM categories child WHERE child.parent_id = c.id)');
    expect(dml).toContain("RAISE NOTICE 'catalog_recess_metadata: skipped missing or non-leaf category %'");
    expect(dml).toContain("RAISE NOTICE 'catalog_recess_metadata: skipped category without a placement rule %'");
    expect(dml).toContain('UPDATE category_placement_rules SET accepts_recessed = true, updated_at = CURRENT_TIMESTAMP');
    expect(dml).not.toContain('default_recess_depth');
    expect(dml).not.toContain('evye');
    expect(dml).not.toMatch(/default_anchor|allowed_anchors|carries_items|default_fixture/);
    expect(sql.match(/^ {6}\('/gm)).toHaveLength(3);
  });
});

describe('create-only seed of the recess hosts (mock delegate, no database)', () => {
  const category = (slug: string) => ({ slug, parentSlug: null, name: slug, nameEn: slug, sortOrder: 0, roomTypes: [] });
  const role = { role: 'object', mounts: ['floor'], defaultMount: 'floor', originRules: {} };

  it('sets acceptsRecessed only on the frozen hosts and never writes a default depth', async () => {
    const createMany = vi.fn().mockResolvedValue({ count: 0 });
    const prisma = { categoryPlacementRule: { createMany } } as unknown as Parameters<typeof seedPlacementRules>[0];
    const slugs = ['tezgah', 'mutfak-dolabi', 'lavabo-dolabi', 'evye', 'sehpa'];
    await seedPlacementRules(
      prisma,
      slugs.map(category),
      new Map(slugs.map((s) => [s, s])),
      Object.fromEntries(slugs.map((s) => [s, role])),
    );
    const data = createMany.mock.calls[0]![0].data as Record<string, unknown>[];
    expect(createMany.mock.calls[0]![0].skipDuplicates).toBe(true);
    expect(data.filter((row) => row.acceptsRecessed === true).map((row) => row.categoryId).sort()).toEqual(HOSTS);
    expect(data.filter((row) => !('acceptsRecessed' in row)).map((row) => row.categoryId).sort()).toEqual(['evye', 'sehpa']);
    for (const row of data) expect(row).not.toHaveProperty('defaultRecessDepth');
  });

  it('preserves an admin-edited existing rule on repeated seed calls (skipDuplicates)', async () => {
    type Row = { categoryId: string; acceptsRecessed?: boolean; defaultRecessDepth?: number | null };
    const existing: Row = { categoryId: 'tezgah', acceptsRecessed: false, defaultRecessDepth: 0.2 };
    const stored = new Map<string, Row>([['tezgah', existing]]);
    const createMany = vi.fn(async ({ data, skipDuplicates }: { data: Row[]; skipDuplicates: boolean }) => {
      expect(skipDuplicates).toBe(true);
      for (const row of data) if (!stored.has(row.categoryId)) stored.set(row.categoryId, row);
      return { count: 0 };
    });
    const prisma = { categoryPlacementRule: { createMany } } as unknown as Parameters<typeof seedPlacementRules>[0];
    for (let i = 0; i < 2; i++)
      await seedPlacementRules(prisma, [category('tezgah')], new Map([['tezgah', 'tezgah']]), { tezgah: role });
    expect(stored.get('tezgah')).toBe(existing);
    expect(existing).toEqual({ categoryId: 'tezgah', acceptsRecessed: false, defaultRecessDepth: 0.2 });
  });
});

describe('reviewed rollback runbook (F-03)', () => {
  const rollbackPath = resolve(__dirname, '../rollbacks/20261027190000_catalog_recess_metadata.sql');
  const rollback = readFileSync(rollbackPath, 'utf8');
  const migration = readFileSync(recessMigrationPath, 'utf8');
  it('lives outside prisma/migrations so Prisma never applies it', () => {
    expect(rollbackPath).not.toContain('/migrations/');
  });
  it('drops every column and constraint the migration adds, and nothing else', () => {
    const added = [...migration.matchAll(/ADD COLUMN (\w+)/g)].map((m) => m[1]).sort();
    const dropped = [...rollback.matchAll(/DROP COLUMN (\w+)/g)].map((m) => m[1]).sort();
    expect(dropped).toEqual(added);
    const constraints = [...migration.matchAll(/ADD CONSTRAINT (\w+)/g)].map((m) => m[1]).sort();
    expect([...rollback.matchAll(/DROP CONSTRAINT (\w+)/g)].map((m) => m[1]).sort()).toEqual(constraints);
    expect(rollback).not.toMatch(/\b(?:DELETE FROM (?!_prisma_migrations)|TRUNCATE|DROP TABLE|UPDATE)\b/);
  });
  it('exports first, refuses to destroy unexported data, and forgets the migration row in the same transaction', () => {
    expect(rollback).toContain('Step 0');
    expect(rollback).toContain('\\copy');
    expect(rollback).toContain("current_setting('keyif.recess_exported', true)");
    expect(rollback).toContain('RAISE EXCEPTION');
    expect(rollback).toContain("DELETE FROM _prisma_migrations WHERE migration_name = '20261027190000_catalog_recess_metadata';");
    expect(rollback.indexOf('BEGIN;')).toBeLessThan(rollback.indexOf('DROP COLUMN'));
    expect(rollback.indexOf('DELETE FROM _prisma_migrations')).toBeLessThan(rollback.indexOf('COMMIT;'));
    expect(rollback.indexOf('RAISE EXCEPTION')).toBeLessThan(rollback.indexOf('ALTER TABLE'));
  });
});
