import { readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * CV2-05v-6a, static review of 20261030090000_catalog_family_provenance (the DB proofs live in
 * test/run-catalog-family-provenance.cjs): the safety properties of the SQL text that a reviewer would otherwise re-read.
 */
const root = resolve(__dirname, '../../prisma/migrations');
const NAME = '20261030090000_catalog_family_provenance';
const sql = readFileSync(resolve(root, NAME, 'migration.sql'), 'utf8');
const code = sql
  .split('\n')
  .filter((l) => !l.trim().startsWith('--'))
  .join('\n');

describe('catalog family provenance migration (static)', () => {
  it("sorts after main's latest migration and every earlier one", () => {
    const names = readdirSync(root, { withFileTypes: true })
      .filter((e) => e.isDirectory() && /^\d/.test(e.name))
      .map((e) => e.name)
      .sort();
    expect(names).toContain('20261029110000_product_families');
    expect(names.indexOf(NAME)).toBeGreaterThan(names.indexOf('20261029110000_product_families'));
  });

  it('bounds its lock waits before touching any table', () => {
    const first = code.split('\n').find((l) => l.trim());
    expect(first).toMatch(/^SET LOCAL lock_timeout = '10s';/);
    expect(code.indexOf('lock_timeout')).toBeLessThan(code.indexOf('ALTER TABLE'));
  });

  it('states the full batch kind union and asserts that exactly one kind CHECK remains', () => {
    expect(code).toContain(
      "CHECK (kind IN ('SEED','BULK_ABO','FAMILY_ATTACH','DEACTIVATE','REACTIVATE'))",
    );
    expect(code).toMatch(/DROP CONSTRAINT IF EXISTS catalog_import_batches_kind_check/);
    expect(code).toMatch(
      /pg_get_constraintdef\(oid\) ILIKE '%kind%'\) <> 1 THEN\s+RAISE EXCEPTION/,
    );
  });

  it('backfills product_id from the asset, guards it, and only then makes it NOT NULL, UNIQUE and a RESTRICT FK', () => {
    const order = [
      'ADD COLUMN product_id TEXT',
      'SET product_id = a.product_id FROM assets_3d a WHERE a.id = m.asset_id',
      'backfill incomplete',
      'a pre-existing model is not the model of its source product',
      'ALTER COLUMN product_id SET NOT NULL',
      'catalog_source_models_product_id_key UNIQUE (product_id)',
      'catalog_source_models_product_id_fkey',
    ].map((needle) => {
      const at = code.indexOf(needle);
      expect(at, needle).toBeGreaterThan(-1);
      return at;
    });
    expect(order).toEqual([...order].sort((a, b) => a - b));
    expect(code).toMatch(
      /product_id_fkey\s+FOREIGN KEY \(product_id\) REFERENCES products\(id\) ON DELETE RESTRICT/,
    );
  });

  it('adds the indexes and the composite key/anchor FK, and rewrites no application table', () => {
    expect(code).toContain(
      'CREATE INDEX catalog_source_models_source_product_idx ON catalog_source_models(source_product_id)',
    );
    expect(code).toContain(
      'CREATE UNIQUE INDEX catalog_source_products_key_product_idx ON catalog_source_products(source, product_key, product_id)',
    );
    expect(code).toMatch(
      /FOREIGN KEY \(source, product_key, anchor_product_id\)\s+REFERENCES catalog_source_products\(source, product_key, product_id\) ON DELETE RESTRICT/,
    );
    // only provenance tables are altered / updated; the one UPDATE touches catalog_source_models
    const touched = [
      ...code.matchAll(/(?:ALTER TABLE|(?<!ON )UPDATE|DROP TABLE|DELETE FROM)\s+(\w+)/g),
    ].map((m) => m[1]);
    expect([...new Set(touched)].sort()).toEqual([
      'catalog_import_batches',
      'catalog_source_models',
    ]);
    expect(code).not.toMatch(
      /\b(products|assets_3d|product_images|designs|product_families|product_family_members)\s+SET\b/,
    );
  });

  it('has no ON DELETE CASCADE anywhere (provenance is never removed implicitly)', () => {
    expect(code).not.toMatch(/ON DELETE (CASCADE|SET NULL)/i);
  });
});
