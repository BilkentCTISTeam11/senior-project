import { readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
const migrations = resolve(__dirname, '../migrations');
const directory = readdirSync(migrations).find((name) => name.endsWith('_catalog_kirlent_leaf'))!;
const sql = readFileSync(resolve(migrations, directory, 'migration.sql'), 'utf8');
describe('additive kirlent migration SQL contract (no database)', () => {
  it('runs after the catalogue tree migration and only inserts one leaf, preserving conflicts', () => {
    expect(directory).toBeDefined();
    expect(directory.split('_')[0]! > '20261022101000').toBe(true);
    expect(sql.match(/INSERT INTO categories/g)).toHaveLength(1);
    expect(sql).toMatch(/ON CONFLICT \(slug\) DO NOTHING/);
    expect(sql).not.toMatch(/\b(?:UPDATE|DELETE|ALTER|DROP|TRUNCATE)\b/i);
    expect(sql).not.toMatch(/^\s*(?:BEGIN|COMMIT);/m);
  });
  it('fails closed for missing dekorasyon and checks parent after conflict resolution', () => {
    expect(sql).toMatch(
      /SELECT id, depth, parent_id INTO decor_id, decor_depth, decor_parent_id FROM categories WHERE slug = 'dekorasyon'/,
    );
    expect(sql).toMatch(
      /IF NOT FOUND THEN\s+RAISE EXCEPTION 'catalog_kirlent_leaf: dekorasyon parent missing'/,
    );
    const guard = sql.indexOf(
      "IF EXISTS (SELECT 1 FROM categories WHERE slug = 'kirlent' AND parent_id IS DISTINCT FROM decor_id)",
    );
    expect(guard).toBeGreaterThan(sql.indexOf('ON CONFLICT (slug) DO NOTHING'));
    expect(sql.slice(guard)).toMatch(
      /RAISE EXCEPTION 'catalog_kirlent_leaf: existing kirlent has a different parent'/,
    );
  });
  it('raises for non-root dekorasyon before any insert, including missing depth', () => {
    const guard = sql.indexOf(
      'IF decor_depth IS DISTINCT FROM 0 OR decor_parent_id IS NOT NULL THEN',
    );
    expect(guard).toBeGreaterThan(-1);
    expect(guard).toBeLessThan(sql.indexOf('INSERT INTO categories'));
    expect(sql.slice(guard)).toContain(
      "RAISE EXCEPTION 'catalog_kirlent_leaf: dekorasyon must be a root'",
    );
  });
  it('uses the seed parent/depth, names, sort and room tags without changing the frozen tree', () => {
    const catalog = JSON.parse(
      readFileSync(resolve(__dirname, '../../../../seed/catalog.json'), 'utf8'),
    );
    const leaf = catalog.categories.find((c: { slug: string }) => c.slug === 'kirlent');
    expect(leaf.parentSlug).toBe('dekorasyon');
    expect(leaf.sortOrder).toBe(9);
    expect(sql).toContain(`'${leaf.name}', '${leaf.nameEn}', '${leaf.slug}'`);
    expect(sql).toContain('decor_depth + 1, 9');
    expect(sql).toContain(
      `ARRAY[${leaf.roomTypes.map((t: string) => `'${t}'`).join(', ')}]::"RoomType"[]`,
    );
    const frozen = JSON.parse(readFileSync(resolve(__dirname, 'catalog-v2-tree.json'), 'utf8'));
    expect(frozen).toHaveLength(113);
    expect(frozen.some((c: { slug: string }) => c.slug === 'kirlent')).toBe(false);
  });
});
