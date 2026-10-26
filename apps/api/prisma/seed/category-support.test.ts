import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { CategoryRolesSchema } from '@keyif/catalog-manifest';
import { describe, expect, it } from 'vitest';
import {
  generateCategorySupport,
  supportMigrationPath,
  supportRows,
  supportSnapshotPath,
} from '../scripts/genCategorySupport';

const HOSTS = [
  'tezgah',
  'mutfak-dolabi',
  'yemek-masasi',
  'sehpa',
  'yan-sehpa',
  'calisma-masasi',
  'toplanti-masasi',
  'konsol-dresuar',
  'makyaj-masasi',
  'bar-arabasi',
  'komodin',
  'sifonyer',
  'tv-unitesi',
  'dolap',
  'vitrin',
  'kitaplik',
  'duvar-rafi',
  'ayakkabilik-portmanto',
  'lavabo-dolabi',
].sort();

describe('frozen support capability migration (pure, no database)', () => {
  it('regenerates committed SQL byte for byte from its own snapshot', () => {
    expect(generateCategorySupport()).toBe(readFileSync(supportMigrationPath, 'utf8'));
    expect(supportSnapshotPath).not.toContain('category-placement-v1.json');
    expect(supportMigrationPath).toContain('20261025190000_catalog_support_capability');
  });

  it('targets exactly the approved hosts, with valid frozen anchors and canonical leaf lookup', () => {
    const rows = supportRows();
    expect(rows.map((r) => r.slug).sort()).toEqual(HOSTS);
    const categories = JSON.parse(
      readFileSync(resolve(__dirname, '../../../../seed/catalog.json'), 'utf8'),
    ).categories as { slug: string; parentSlug: string | null }[];
    const parents = new Set(categories.map((c) => c.parentSlug));
    const leaves = new Set(categories.filter((c) => !parents.has(c.slug)).map((c) => c.slug));
    for (const row of rows) {
      expect(leaves.has(row.slug), row.slug).toBe(true);
      expect(row.allowedAnchors, row.slug).toContain(row.defaultAnchor);
    }
    expect(rows.find((r) => r.slug === 'duvar-rafi')).toMatchObject({ defaultAnchor: 'WALL' });
    expect(rows.find((r) => r.slug === 'mutfak-dolabi')?.allowedAnchors).toEqual(['FLOOR', 'WALL']);
  });

  it('ignores legacy/false and all non-object roles even if flagged true', () => {
    const role = { mounts: ['floor'], defaultMount: 'floor', originRules: {} };
    const roles = CategoryRolesSchema.parse({
      host: { ...role, role: 'object', carriesItems: true },
      legacy: { ...role, role: 'object' },
      disabled: { ...role, role: 'object', carriesItems: false },
      material: { ...role, role: 'material', carriesItems: true },
      opening: { ...role, role: 'opening', carriesItems: true },
      other: { ...role, role: 'other', carriesItems: true },
    });
    expect(supportRows(roles).map((r) => r.slug)).toEqual(['host']);
  });

  it('keeps legacy snapshot rows unchanged and freezes explicit capability separately', () => {
    const old = JSON.parse(
      readFileSync(resolve(__dirname, 'category-placement-v1.json'), 'utf8'),
    ).roles;
    const frozen = CategoryRolesSchema.parse(
      JSON.parse(readFileSync(supportSnapshotPath, 'utf8')).roles,
    );
    expect(Object.keys(frozen)).toEqual(Object.keys(old));
    for (const [slug, role] of Object.entries(frozen)) {
      const { carriesItems, ...legacy } = role;
      expect(legacy, slug).toEqual(old[slug]);
      expect(carriesItems, slug).toBe(HOSTS.includes(slug));
    }
  });

  it('separates one-time ALTER from repeatable host DML and only changes flag/timestamp on conflict', () => {
    const sql = generateCategorySupport();
    const [ddl, dml] = sql.split('-- CV2-08a1 targeted host backfill');
    expect(ddl).toContain(
      'ALTER TABLE category_placement_rules ADD COLUMN carries_items BOOLEAN NOT NULL DEFAULT false;',
    );
    expect(ddl).not.toContain('IF NOT EXISTS');
    expect(dml).toBeDefined();
    expect(dml).toContain(
      'WHERE c.slug = frozen.slug AND NOT EXISTS (SELECT 1 FROM categories child WHERE child.parent_id = c.id)',
    );
    expect(dml).toContain(
      "RAISE NOTICE 'catalog_support_capability: skipped missing or non-leaf category %'",
    );
    expect(dml).toContain(
      'VALUES (leaf_id, frozen.default_anchor, \'NONE\'::"FixtureType", frozen.allowed_anchors, true, CURRENT_TIMESTAMP)',
    );
    expect(dml!.split('ON CONFLICT (category_id) DO UPDATE')[1]!.split(';')[0]!.trim()).toBe(
      'SET carries_items = true, updated_at = CURRENT_TIMESTAMP',
    );
    expect(dml).not.toMatch(/\b(?:ALTER|DELETE|DROP|TRUNCATE)\b/);
    expect(sql.match(/^ {6}\('/gm)).toHaveLength(19);
  });
});
