import { readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  CV216_PARENT_ROOTS,
  cv216LeavesPath,
  cv216RolesPath,
  cv216Tree,
  cv216TreeMigrationPath,
  generateCatalogCv216Tree,
  generateCv216Leaves,
  generateCv216Roles,
} from '../scripts/genCatalogCv216Tree';

const manifestData = resolve(__dirname, '../../../../packages/catalog-manifest/data');
const v2Tree = () =>
  JSON.parse(readFileSync(resolve(__dirname, 'catalog-v2-tree.json'), 'utf8')) as {
    slug: string;
    parentSlug: string | null;
    sortOrder: number;
  }[];

describe('CV2-16a M2 catalog_cv216_tree (no database)', () => {
  it('regenerates the committed migration and both overlay files byte for byte', () => {
    expect(generateCatalogCv216Tree()).toBe(readFileSync(cv216TreeMigrationPath, 'utf8'));
    expect(generateCv216Roles()).toBe(readFileSync(cv216RolesPath, 'utf8'));
    expect(generateCv216Leaves()).toBe(readFileSync(cv216LeavesPath, 'utf8'));
  });

  it('freezes 15 categories (1 root, 14 leaves) and 18 rules; the default anchor is the first allowed one', () => {
    const frozen = cv216Tree();
    expect(frozen.categories).toHaveLength(15);
    expect(frozen.categories.filter((c) => c.parentSlug === null).map((c) => c.slug)).toEqual([
      'tasarim-uygulamalari',
    ]);
    const leaves = frozen.categories.filter((c) => c.leaf);
    expect(leaves).toHaveLength(14);
    expect(leaves.length + frozen.existingLeafRules.length).toBe(18);
    expect(frozen.existingLeafRules).toEqual([
      { slug: 'parke', anchors: ['FLOOR'] },
      { slug: 'fayans', anchors: ['FLOOR', 'WALL'] },
      { slug: 'boya', anchors: ['WALL', 'CEILING'] },
      { slug: 'duvar-kagidi', anchors: ['WALL'] },
    ]);
    const children = (parent: string) =>
      frozen.categories.filter((c) => c.parentSlug === parent).map((c) => c.slug);
    expect(children('tasarim-uygulamalari')).toHaveLength(6);
    expect(children('aydinlatma')).toEqual(['lineer-armatur']);
    expect(children('yapi-elemanlari')).toEqual(['cam-bolme']);
    expect(children('yuzey-malzemeleri')).toEqual([
      'hali-kaplama',
      'tas',
      'beton-mikrocement',
      'duvar-kaplama',
      'tavan-kaplama',
      'zemin-kaplama',
    ]);
    const sql = generateCatalogCv216Tree();
    for (const leaf of leaves) {
      const anchors = leaf.leaf!.anchors;
      expect(sql).toContain(
        `('${leaf.slug}', '${anchors[0]}'::"AnchorType", ARRAY[${anchors.map((a) => `'${a}'`).join(', ')}]::"AnchorType"[])`,
      );
    }
    expect(leaves.find((c) => c.slug === 'lineer-armatur')!.leaf!.defaultFixture).toBe('LINEAR');
    expect(leaves.find((c) => c.slug === 'led-profil')!.leaf!.defaultFixture).toBe('LINEAR');
    expect(leaves.find((c) => c.slug === 'gizli-aydinlatma')!.leaf!.defaultFixture).toBe(
      'LED_STRIP',
    );
  });

  it('fits the live v2 tree: the parents are frozen roots, no slug collides, sort orders continue after the existing siblings', () => {
    const tree = v2Tree();
    const frozen = cv216Tree();
    for (const root of CV216_PARENT_ROOTS)
      expect(tree.find((c) => c.slug === root)?.parentSlug).toBeNull();
    const existing = new Set(tree.map((c) => c.slug));
    // hali-kaplama and tas exist only in the dev seed, never in the frozen v2 tree.
    for (const c of frozen.categories) expect(existing.has(c.slug), c.slug).toBe(false);
    for (const rule of frozen.existingLeafRules)
      expect(tree.find((c) => c.slug === rule.slug)?.parentSlug).toBe('yuzey-malzemeleri');
    const maxSort = (parent: string | null) =>
      Math.max(...tree.filter((c) => c.parentSlug === parent).map((c) => c.sortOrder));
    expect(frozen.categories.find((c) => c.slug === 'tasarim-uygulamalari')!.sortOrder).toBe(
      maxSort(null) + 1,
    );
    expect(frozen.categories.find((c) => c.slug === 'lineer-armatur')!.sortOrder).toBe(
      maxSort('aydinlatma') + 1,
    );
    expect(frozen.categories.find((c) => c.slug === 'cam-bolme')!.sortOrder).toBe(
      maxSort('yapi-elemanlari') + 1,
    );
    const surface = frozen.categories
      .filter((c) => c.parentSlug === 'yuzey-malzemeleri')
      .map((c) => c.sortOrder);
    expect(Math.min(...surface)).toBe(maxSort('yuzey-malzemeleri') + 1);
  });

  it('keeps the dev-seed names of hali-kaplama and tas, and the importer defaults equal the frozen leaves', () => {
    const frozen = cv216Tree();
    expect(frozen.devSeedNames).toEqual({
      'hali-kaplama': { name: 'Halı Kaplama', nameEn: 'Carpet Flooring' },
      tas: { name: 'Taş', nameEn: 'Stone' },
    });
    const defaults = JSON.parse(
      readFileSync(resolve(manifestData, 'seed-import-defaults-cv216.json'), 'utf8'),
    ) as {
      leaves: Record<string, unknown>;
    };
    expect(defaults.leaves).toEqual(
      Object.fromEntries(
        frozen.categories
          .filter((c) => c.leaf)
          .map((c) => [
            c.slug,
            {
              fixtureType: c.leaf!.defaultFixture,
              priceUnit: c.leaf!.priceUnit,
              priceTry: c.leaf!.priceTry,
            },
          ]),
      ),
    );
  });

  it('is guarded, idempotent and documented: preflight, ON CONFLICT inserts, one dev-seed UPDATE, postcondition, inverse', () => {
    const sql = generateCatalogCv216Tree();
    expect(sql.startsWith('-- Generated by prisma/scripts/genCatalogCv216Tree.ts')).toBe(true);
    expect(sql).toContain("SET LOCAL lock_timeout = '10s';");
    const body = sql
      .split('\n')
      .filter((l) => !l.startsWith('--'))
      .join('\n');
    expect((body.match(/RAISE EXCEPTION 'catalog_cv216_tree: /g) ?? []).length).toBe(6);
    expect((body.match(/ON CONFLICT \(slug\) DO NOTHING;/g) ?? []).length).toBe(15);
    expect((body.match(/ON CONFLICT \(category_id\) DO NOTHING;/g) ?? []).length).toBe(1);
    // The only UPDATEs are the two dev-seed room-type fills, each guarded by empty room types and the dev-seed names.
    const updates = sql.split('\n').filter((l) => /^\s*UPDATE /.test(l));
    expect(updates).toHaveLength(2);
    for (const line of updates)
      expect(line).toMatch(/^ {4}UPDATE categories SET room_types = ARRAY\[/);
    expect(sql).toContain(
      `room_types = '{}'::"RoomType"[] AND name = 'Halı Kaplama' AND name_en IS NOT DISTINCT FROM 'Carpet Flooring'`,
    );
    expect(sql).not.toMatch(/^\s*(DELETE|DROP|ALTER|TRUNCATE)\b/m);
    expect(sql).not.toMatch(/\bproducts\s+SET\b/);
    expect((sql.match(/^--\| DELETE/gm) ?? []).length).toBe(4);
    const migrations = readdirSync(resolve(__dirname, '../migrations'))
      .filter((name) => /^\d/.test(name))
      .sort();
    // M1 and M2 are adjacent; the provenance migrations (CV2-16b1a M4, CV2-16c1 M5; no category row) follow them, and any later
    // migration (CV2-17 product_slug_redirects onward) writes no category row either.
    const m1 = migrations.indexOf('20261102120000_catalog_cv216_fixture_enum');
    expect(migrations.slice(m1, m1 + 2)).toEqual([
      '20261102120000_catalog_cv216_fixture_enum',
      '20261102120100_catalog_cv216_tree',
    ]);
    // Other branches may add unrelated migrations between them (AI-12 `ai_quota_update` is dated 2026-11-02); the provenance
    // pair stays in this order and no migration after M2 writes a category row.
    const provenance = ['20261102130000_catalog_surface_provenance', '20261103120000_catalog_object_provenance'];
    const afterM2 = migrations.slice(m1 + 2);
    expect(afterM2.filter((name) => provenance.includes(name))).toEqual(provenance);
    for (const later of afterM2) {
      // CV2-22 M2 (W0b, spec 4.2) is the one later migration that creates category rows (its own tests pin it byte for byte).
      if (later === '20261110120100_catalog_cv222_tree') continue;
      // CV3-09f (spec 6, R4): the reserved `dolap-modulu` template leaf, the second one after `mutfak-modulu` (20261030120100). It is HIDDEN, childless
      // and exclusive to template products, so it adds no browsable category; its own tests (migration chain S3 `s3StorageLeaf`, the storage e2e) pin it.
      if (later === '20261123120000_cv3_storage_module_leaf') continue;
      const body = readFileSync(resolve(__dirname, '../migrations', later, 'migration.sql'), 'utf8')
        .split('\n')
        .filter((line) => !line.startsWith('--'))
        .join('\n');
      expect(body, later).not.toMatch(/\b(INSERT INTO|UPDATE|DELETE FROM)\s+"?(categories|category_(?!placement_rules))/i); // task 63: a later migration may adjust placement rules, never the tree
    }
    // W0b (M3 retype) is a separate release: it is not in this migration chain.
    expect(migrations.some((m) => m.includes('cv216_fixture_retype'))).toBe(false);
  });

  it('M1 adds PANEL and LINEAR and nothing else', () => {
    const m1 = readFileSync(
      resolve(__dirname, '../migrations/20261102120000_catalog_cv216_fixture_enum/migration.sql'),
      'utf8',
    );
    const statements = m1.split('\n').filter((l) => l.trim() && !l.startsWith('--'));
    expect(statements).toEqual([
      "SET LOCAL lock_timeout = '10s';",
      `ALTER TYPE "FixtureType" ADD VALUE IF NOT EXISTS 'PANEL';`,
      `ALTER TYPE "FixtureType" ADD VALUE IF NOT EXISTS 'LINEAR';`,
    ]);
    const schema = readFileSync(resolve(__dirname, '../schema.prisma'), 'utf8');
    const values = schema
      .match(/enum FixtureType\s*\{([^}]+)\}/)![1]!
      .trim()
      .split(/\s+/);
    expect(values.slice(-2)).toEqual(['PANEL', 'LINEAR']);
  });
});
