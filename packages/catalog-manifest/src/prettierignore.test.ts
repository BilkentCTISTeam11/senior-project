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

  it('excludes the frozen r4 files and the twin fixture (stableJson bytes are pinned; prettier would rewrap them)', () => {
    const lines = readFileSync(resolve(__dirname, '../../../.prettierignore'), 'utf8')
      .split('\n')
      .map((l) => l.trim());
    expect(lines).toContain('packages/catalog-manifest/data/selection-r4-bulk.json');
    expect(lines).toContain('packages/catalog-manifest/data/selection-r4-families.json');
    expect(lines).toContain('tools/catalog-cv2/fixtures/r4-golden/');
  });

  it('excludes the CV2-16a overlay files (canonical stableJson bytes are pinned by CV216_OVERLAY_PINS)', () => {
    const lines = readFileSync(resolve(__dirname, '../../../.prettierignore'), 'utf8')
      .split('\n')
      .map((l) => l.trim());
    for (const name of [
      'category-roles-cv216.json',
      'canonical-leaves-cv216.json',
      'seed-import-defaults-cv216.json',
      'sources-cv216.json',
    ])
      expect(lines).toContain(`packages/catalog-manifest/data/${name}`);
  });

  it('excludes the CV2-22 overlay files (canonical stableJson bytes are pinned by CV222_OVERLAY_PINS)', () => {
    const lines = readFileSync(resolve(__dirname, '../../../.prettierignore'), 'utf8')
      .split('\n')
      .map((l) => l.trim());
    for (const name of [
      'category-roles-cv222.json',
      'canonical-leaves-cv222.json',
      'catalog-gated-cv222.json',
    ])
      expect(lines).toContain(`packages/catalog-manifest/data/${name}`);
  });

  it('excludes the CV2-24 overlay files (canonical stableJson bytes are pinned by CV224_OVERLAY_PINS)', () => {
    const lines = readFileSync(resolve(__dirname, '../../../.prettierignore'), 'utf8')
      .split('\n')
      .map((l) => l.trim());
    for (const name of [
      'category-roles-cv224.json',
      'canonical-leaves-cv224.json',
      'catalog-gated-cv224.json',
    ])
      expect(lines).toContain(`packages/catalog-manifest/data/${name}`);
  });
});
