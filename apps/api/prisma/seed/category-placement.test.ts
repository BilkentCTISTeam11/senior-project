import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  generateCategoryPlacement,
  placementMigrationPath,
  placementRows,
} from '../scripts/genCategoryPlacement';

const MATERIAL_LEAVES = ['boya', 'parke', 'fayans', 'duvar-kagidi'];

describe('frozen category placement migration (CV2-07a)', () => {
  const rows = placementRows();
  const bySlug = new Map(rows.map((row) => [row.slug, row]));

  it('regenerates committed SQL byte for byte', () => {
    expect(generateCategoryPlacement()).toBe(readFileSync(placementMigrationPath, 'utf8'));
  });

  it('inserts one rule per non-material leaf and reports that count', () => {
    expect(rows).toHaveLength(93);
    expect(new Set(rows.map((row) => row.slug)).size).toBe(rows.length);
    const sql = generateCategoryPlacement();
    expect(sql.match(/^ {6}\('/gm)).toHaveLength(93);
    expect(sql).toContain(
      "RAISE NOTICE 'catalog_placement_rules: inserted % of 93 rules', inserted;",
    );
    for (const slug of MATERIAL_LEAVES) expect(bySlug.has(slug), slug).toBe(false);
  });

  it('respects the default-in-allowed CHECK for every leaf', () => {
    for (const row of rows) {
      expect(row.allowedAnchors, row.slug).toContain(row.defaultAnchor);
      expect(new Set(row.allowedAnchors).size, row.slug).toBe(row.allowedAnchors.length);
    }
  });

  it('keeps admin rules, timestamps the insert and skips missing leaves with a notice', () => {
    const sql = generateCategoryPlacement();
    expect(sql).toContain('ON CONFLICT (category_id) DO NOTHING;');
    expect(sql).toContain('CURRENT_TIMESTAMP');
    expect(sql).toContain(
      "RAISE NOTICE 'catalog_placement_rules: skipped missing or non-leaf category %'",
    );
    expect(sql).toContain(
      "RAISE NOTICE 'catalog_placement_rules: kept the differing admin rule of %'",
    );
  });

  it('carries the S10 surface decisions and single-anchor openings', () => {
    expect(bySlug.get('televizyon')).toEqual({
      slug: 'televizyon',
      defaultAnchor: 'FLOOR',
      allowedAnchors: ['FLOOR', 'WALL', 'SURFACE'],
    });
    for (const slug of ['bitki', 'kutu-sepet', 'ses-sistemi'])
      expect(bySlug.get(slug)?.allowedAnchors, slug).toEqual(['FLOOR', 'SURFACE']);
    for (const slug of ['perde', 'stor', 'kapi', 'pencere', 'kornis'])
      expect(bySlug.get(slug)?.allowedAnchors, slug).toEqual(['WALL']);
  });

  it('only names leaves of the evolving seed', () => {
    const seed = JSON.parse(
      readFileSync(resolve(__dirname, '../../../../seed/catalog.json'), 'utf8'),
    ) as { categories: { slug: string; parentSlug: string | null }[] };
    const parents = new Set(seed.categories.map((c) => c.parentSlug));
    const leaves = new Set(seed.categories.filter((c) => !parents.has(c.slug)).map((c) => c.slug));
    for (const row of rows) expect(leaves.has(row.slug), row.slug).toBe(true);
  });
});
