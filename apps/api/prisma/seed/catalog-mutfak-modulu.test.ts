import { readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { CONFIG_MODULE_CATEGORY_SLUG } from '@keyif/scene-schema';
import { RECESS_WALL_NON_HOSTS } from '@keyif/scene-engine';
import { describe, expect, it } from 'vitest';

const repo = resolve(__dirname, '../../../..');
const migrations = resolve(__dirname, '../migrations');
const directory = readdirSync(migrations).find((name) => name.endsWith('_cv3_kitchen_module_leaf'))!;
const sql = readFileSync(resolve(migrations, directory, 'migration.sql'), 'utf8');
const json = (path: string) => JSON.parse(readFileSync(resolve(repo, path), 'utf8'));

/** CV3-01b §3.4: the exclusive, HIDDEN configurable-module leaf (pattern: catalog-kirlent.test.ts). */
describe('additive mutfak-modulu migration SQL contract (no database)', () => {
  it('runs after the template tables, inserts one HIDDEN leaf and one rule, preserving conflicts', () => {
    expect(directory).toBeDefined();
    const templates = readdirSync(migrations).find((name) => name.endsWith('_cv3_config_templates'))!;
    expect(directory > templates).toBe(true);
    expect(sql.match(/INSERT INTO categories/g)).toHaveLength(1);
    expect(sql.match(/INSERT INTO category_placement_rules/g)).toHaveLength(1);
    expect(sql.match(/ON CONFLICT \(slug\) DO NOTHING/g)).toHaveLength(1);
    expect(sql.match(/ON CONFLICT \(category_id\) DO NOTHING/g)).toHaveLength(1);
    expect(sql).toContain(`'Mutfak Modülü', 'Kitchen Modules', '${CONFIG_MODULE_CATEGORY_SLUG}'`);
    expect(sql).toContain(`ARRAY['KITCHEN']::"RoomType"[], 'HIDDEN')`);
    expect(sql).not.toMatch(/\b(?:UPDATE|DELETE|TRUNCATE)\b/i);
    expect(sql).not.toMatch(/^\s*(?:BEGIN|COMMIT);/m);
  });

  it('gives the leaf no category anchors (the product decides), carried items and recessed guests', () => {
    expect(sql).toMatch(/VALUES \(leaf_id, 'FLOOR', 'NONE', ARRAY\[\]::"AnchorType"\[\], true, true, NULL, CURRENT_TIMESTAMP\)/);
    // The only change to an existing rule: an empty allowed-anchor list becomes valid; everything else is unchanged.
    expect(sql.match(/ALTER TABLE/g)).toHaveLength(2);
    expect(sql).toContain('CHECK (default_anchor = ANY (allowed_anchors) OR cardinality(allowed_anchors) = 0)');
    expect(RECESS_WALL_NON_HOSTS.has(CONFIG_MODULE_CATEGORY_SLUG)).toBe(true);
  });

  it('fails closed on topology drift: missing or non-root mutfak, a different parent, a non-leaf', () => {
    expect(sql).toMatch(/IF NOT FOUND THEN\s+RAISE EXCEPTION 'cv3_kitchen_module_leaf: mutfak parent missing'/);
    const root = sql.indexOf('IF kitchen_depth IS DISTINCT FROM 0 OR kitchen_parent_id IS NOT NULL THEN');
    expect(root).toBeGreaterThan(-1);
    expect(root).toBeLessThan(sql.indexOf('INSERT INTO categories'));
    const parent = sql.indexOf("SELECT id INTO leaf_id FROM categories WHERE slug = 'mutfak-modulu' AND parent_id IS NOT DISTINCT FROM kitchen_id");
    expect(parent).toBeGreaterThan(sql.indexOf('ON CONFLICT (slug) DO NOTHING'));
    expect(sql.slice(parent)).toMatch(/RAISE EXCEPTION 'cv3_kitchen_module_leaf: existing mutfak-modulu has a different parent'/);
    expect(sql.slice(parent)).toMatch(/RAISE EXCEPTION 'cv3_kitchen_module_leaf: mutfak-modulu must be a leaf'/);
    // Review C3: a pre-existing leaf must be HIDDEN and empty (read-only preflight, before the rule insert).
    const rule = sql.indexOf('INSERT INTO category_placement_rules');
    for (const message of ['existing mutfak-modulu is not HIDDEN', 'existing mutfak-modulu already holds products']) {
      expect(sql.indexOf(message)).toBeGreaterThan(parent);
      expect(sql.indexOf(message)).toBeLessThan(rule);
    }
    expect(sql).toContain("SET LOCAL statement_timeout = '120s';");
  });

  it('is protected afterwards by the reserved-guards migration (review C1/S1)', () => {
    const guards = readdirSync(migrations).find((name) => name.endsWith('_cv3_reserved_guards'))!;
    expect(guards > directory).toBe(true);
    const guard = readFileSync(resolve(migrations, guards, 'migration.sql'), 'utf8');
    expect(guard).toContain("CONSTRAINT = 'config_module_category_reserved'");
    expect(guard).toMatch(/BEFORE INSERT OR UPDATE OF "slug", "parent_id", "status" OR DELETE ON "categories"/);
    expect(guard).toMatch(/BEFORE UPDATE OR DELETE ON "category_placement_rules"/);
  });

  it('keeps the leaf out of every importable or vendor-pickable source (exclusive to template products)', () => {
    const slug = CONFIG_MODULE_CATEGORY_SLUG;
    expect(json('seed/catalog.json').categories.some((c: { slug: string }) => c.slug === slug)).toBe(false);
    expect(json('apps/api/prisma/seed/catalog-v2-tree.json').some((c: { slug: string }) => c.slug === slug)).toBe(false);
    expect(Object.hasOwn(json('packages/catalog-manifest/data/category-roles.json'), slug)).toBe(false);
    expect(json('packages/catalog-manifest/data/canonical-leaves.json')).not.toContain(slug);
    expect(json('seed/catalog.json').categories.find((c: { slug: string }) => c.slug === 'mutfak')).toMatchObject({ parentSlug: null });
  });
});
