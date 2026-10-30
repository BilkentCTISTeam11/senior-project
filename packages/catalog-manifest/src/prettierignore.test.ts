import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

// The committed seed data files use a compact serialiser and are pinned by sha256; prettier (lint-staged) would
// rewrap them at commit and break the pins, so both must stay excluded.
describe('.prettierignore', () => {
  it('excludes both pinned seed data files', () => {
    const lines = readFileSync(resolve(__dirname, '../../../.prettierignore'), 'utf8')
      .split('\n')
      .map((l) => l.trim());
    expect(lines).toContain('packages/catalog-manifest/data/seed-v2-metadata.json');
    expect(lines).toContain('packages/catalog-manifest/data/seed-v2-heightmaps.json');
  });

  it('excludes the pinned bulk role table (compact serialiser, byte-identical to the server file)', () => {
    const lines = readFileSync(resolve(__dirname, '../../../.prettierignore'), 'utf8')
      .split('\n')
      .map((l) => l.trim());
    expect(lines).toContain('packages/catalog-manifest/data/category-roles-bulk-r1.json');
  });
});
