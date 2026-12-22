import { readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { CONFIG_MODULE_CATEGORY_SLUGS } from '@keyif/scene-schema';
import { describe, expect, it } from 'vitest';

const migrations = resolve(__dirname, '../migrations');
const directories = readdirSync(migrations).filter((name) => /^\d/.test(name)).sort();
const directory = directories.find((name) => name.endsWith('_cv3_storage_module_leaf'))!;
const sql = readFileSync(resolve(migrations, directory, 'migration.sql'), 'utf8');
const code = sql.split('\n').filter((line) => !line.startsWith('--')).join('\n');

/** CV3-09f §6 / R4: the reserved `dolap-modulu` leaf and the two template functions keyed on the line kind (pattern: catalog-mutfak-modulu.test.ts). */
describe('dolap-modulu migration SQL contract (no database)', () => {
  it('sorts after the enum values and the kitchen leaf it builds on', () => {
    expect(directory).toBeDefined();
    // S5: no longer necessarily the newest migration (20261208120000_s5_test_listing_flags is additive and unrelated); what matters
    // is the order against the migrations it builds on, checked below.
    for (const earlier of ['_cv3_storage_module_types', '_cv3_kitchen_module_leaf', '_cv3_reserved_guards', '_cv3_config_templates'])
      expect(directory > directories.find((name) => name.endsWith(earlier))!, earlier).toBe(true);
  });

  it('keeps the repo header conventions: a lock timeout, the INVERSE note, no explicit transaction', () => {
    expect(sql).toMatch(/^-- INVERSE: /m);
    expect(code).toMatch(/^SET LOCAL lock_timeout = '10s';$/m);
    expect(code).toMatch(/^SET LOCAL statement_timeout = '120s';$/m);
    expect(code).not.toMatch(/^\s*(?:BEGIN|COMMIT);/m);
    expect(code).not.toMatch(/\b(?:DROP|TRUNCATE|ALTER)\b/i);
  });

  it('inserts one HIDDEN leaf under depolama and one product-decides rule, preserving conflicts, after a fail-closed preflight', () => {
    expect(code.match(/INSERT INTO categories/g)).toHaveLength(1);
    expect(code.match(/INSERT INTO category_placement_rules/g)).toHaveLength(1);
    expect(code.match(/ON CONFLICT \(slug\) DO NOTHING/g)).toHaveLength(1);
    expect(code.match(/ON CONFLICT \(category_id\) DO NOTHING/g)).toHaveLength(1);
    expect(code).toContain(`'Dolap Modülü', 'Storage Modules', '${CONFIG_MODULE_CATEGORY_SLUGS.STORAGE}'`);
    expect(code).toContain(`WHERE slug = 'depolama'`);
    expect(code).toMatch(/ARRAY\[\]::"RoomType"\[\], 'HIDDEN'\)/);
    expect(code).toMatch(/VALUES \(leaf_id, 'FLOOR', 'NONE', ARRAY\[\]::"AnchorType"\[\], true, true, NULL, CURRENT_TIMESTAMP\)/);
    for (const stop of ['depolama parent missing', 'depolama must be a root', 'existing dolap-modulu has a different parent', 'dolap-modulu must be a leaf', 'is not HIDDEN', 'already holds products'])
      expect(code, stop).toContain(stop);
    // No row is changed or removed (the functions compare against TG_OP strings, which are not statements).
    expect(code).not.toMatch(/\bUPDATE\s+"?\w+"?\s+SET\b|\bDELETE\s+FROM\b/i);
  });

  it('creates the leaf before the guard is replaced (the old guard only knows mutfak-modulu)', () => {
    expect(code.indexOf('INSERT INTO categories')).toBeLessThan(code.indexOf('CREATE OR REPLACE FUNCTION "config_module_category_guard"'));
  });

  it('replaces both functions in place (same names, no trigger dropped or recreated) with both reserved slugs', () => {
    expect(code.match(/CREATE OR REPLACE FUNCTION "(\w+)"/g)).toEqual([
      'CREATE OR REPLACE FUNCTION "config_module_category_guard"',
      'CREATE OR REPLACE FUNCTION "config_template_consistency"',
    ]);
    expect(code).not.toMatch(/CREATE (?:CONSTRAINT )?TRIGGER/);
    expect(code).toContain(`ARRAY['mutfak-modulu', 'dolap-modulu']`);
    expect(code).toContain(`IN ('mutfak-modulu', 'dolap-modulu')`);
    for (const name of ['config_module_category_reserved', 'config_module_category_exclusive', 'config_template_category', 'config_template_product_shape', 'config_template_vendor_match', 'product_config_template_revs_template_required'])
      expect(code, name).toContain(`CONSTRAINT = '${name}'`);
  });

  it('maps the line kind to its leaf and refuses an unknown kind fail-closed', () => {
    expect(code).toContain(`l.kind AS line_kind`);
    expect(code).toContain(`CASE r.line_kind::text WHEN 'KITCHEN' THEN 'mutfak-modulu' WHEN 'STORAGE' THEN 'dolap-modulu' END`);
    expect(code).toContain('expected_leaf IS NULL OR r.category_slug <> expected_leaf');
    expect(CONFIG_MODULE_CATEGORY_SLUGS).toEqual({ KITCHEN: 'mutfak-modulu', STORAGE: 'dolap-modulu' });
  });
});
