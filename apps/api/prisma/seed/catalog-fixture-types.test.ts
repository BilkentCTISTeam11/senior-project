import { readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  fixtureTypesMigrationPath,
  fixtureTypesSnapshot,
  generateCatalogFixtureTypes,
} from '../scripts/genCatalogFixtureTypes';

const dataDir = resolve(__dirname, '../../../../packages/catalog-manifest/data');
interface SeedRecord {
  ids: { productId: string };
  categorySlug: string;
  fixtureType: string;
  price: number;
}
const records = (): SeedRecord[] =>
  (
    JSON.parse(readFileSync(resolve(dataDir, 'seed-v2-metadata.json'), 'utf8')) as {
      records: SeedRecord[];
    }
  ).records;
const defaults = () =>
  JSON.parse(readFileSync(resolve(dataDir, 'seed-import-defaults.json'), 'utf8')) as {
    leaves: Record<string, { priceTry: { min: number; max: number } }>;
  };

describe('CV2-14 14a catalog fixture types (no database)', () => {
  it('regenerates the committed migration byte for byte', () => {
    expect(generateCatalogFixtureTypes()).toBe(readFileSync(fixtureTypesMigrationPath, 'utf8'));
  });

  it('the frozen fixture list equals the pinned metadata records of the retyped categories', () => {
    const { fixtureTypes } = fixtureTypesSnapshot();
    const categories = new Set(fixtureTypes.map((f) => f.category));
    expect([...categories].sort()).toEqual(['plafonyer', 'tavan-vantilatoru']);
    const pinned = records().filter((r) => categories.has(r.categorySlug));
    expect(fixtureTypes.map((f) => f.id).sort()).toEqual(pinned.map((r) => r.ids.productId).sort());
    expect(fixtureTypes).toHaveLength(5);
    for (const f of fixtureTypes) {
      const record = pinned.find((r) => r.ids.productId === f.id)!;
      expect(record.categorySlug).toBe(f.category);
      expect(record.fixtureType).toBe(f.to);
      expect(f.to).toBe('PENDANT');
    }
  });

  it('the frozen bed prices equal the pinned metadata and sit inside the new category band', () => {
    const { beds } = fixtureTypesSnapshot();
    const band = defaults().leaves[beds.category]!.priceTry;
    expect(beds.products).toHaveLength(5);
    for (const bed of beds.products) {
      const record = records().find((r) => r.ids.productId === bed.id)!;
      expect(record.categorySlug).toBe(beds.category);
      expect(record.price).toBe(bed.toPrice);
      expect(bed.toPrice).toBeGreaterThanOrEqual(band.min);
      expect(bed.toPrice).toBeLessThanOrEqual(band.max);
      // The seeded value is the old headboard-band price.
      const old = defaults().leaves['yatak-basligi']!.priceTry;
      expect(bed.fromPrice).toBeGreaterThanOrEqual(old.min);
      expect(bed.fromPrice).toBeLessThanOrEqual(old.max);
    }
  });

  it('is a state-guarded data migration with the moderation rule and the inverse documented', () => {
    const sql = generateCatalogFixtureTypes();
    expect(sql).toContain("AND p.fixture_type = 'NONE'");
    expect(sql).toContain('AND p.price = v.old_price');
    expect(sql).toContain('AND p.category_id = c.id');
    const keep =
      'moderated_version = CASE WHEN p.moderated_version = p.content_version THEN p.content_version + 1 ELSE p.moderated_version END';
    // Two UPDATEs and their two inverse lines.
    expect(sql.split(keep).length - 1).toBe(4);
    expect(sql).not.toMatch(/^\s*(DELETE|DROP|ALTER|TRUNCATE|INSERT)\b/m);
    expect(sql).not.toMatch(/(UPDATE|FROM|INTO)\s+catalog_import_batches/);
    expect(sql).toMatch(/INVERSE/);
    expect((sql.match(/^--\| UPDATE/gm) ?? []).length).toBe(2);
    expect((sql.match(/^ {2}UPDATE products p$/gm) ?? []).length).toBe(2);
    // Ordered after the CV2-12a migration (which moves the beds into the category the price guard requires).
    const migrations = readdirSync(resolve(__dirname, '../migrations')).filter((name) =>
      /^\d/.test(name),
    );
    expect(migrations).toContain('20261028160000_catalog_fixture_types');
    expect('20261028160000_catalog_fixture_types' > '20261028150000_catalog_mount_narrowing').toBe(
      true,
    );
  });
});
