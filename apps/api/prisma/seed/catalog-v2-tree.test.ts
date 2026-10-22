import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { generateCatalogV2Tree, migrationPath } from '../scripts/genCatalogV2Tree';

describe('frozen catalog v2 migration', () => {
  it('regenerates committed SQL byte for byte', () => {
    expect(generateCatalogV2Tree()).toBe(readFileSync(migrationPath, 'utf8'));
  });
  it('keeps every frozen slug in the evolving seed', () => {
    const frozen = JSON.parse(readFileSync(resolve(__dirname, 'catalog-v2-tree.json'), 'utf8')) as {
      slug: string;
    }[];
    const seed = JSON.parse(
      readFileSync(resolve(__dirname, '../../../../seed/catalog.json'), 'utf8'),
    ) as { categories: { slug: string }[] };
    expect(frozen).toHaveLength(113);
    const slugs = new Set(seed.categories.map((c) => c.slug));
    for (const row of frozen) expect(slugs.has(row.slug), row.slug).toBe(true);
  });
});
