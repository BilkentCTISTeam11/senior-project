import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { BULK_VENDOR_SLUG } from './bulk-import';
import { ABO_ATTRIBUTION, ABO_UNCHANGED_PHOTOS, ACIK_KATALOG_VENDOR_SLUG, isTestListingTitle, DISPLAY_ONLY_SOURCES, TEST_LISTING_PATTERN } from './display-only';

describe('S5 display-only constants', () => {
  it('the bulk vendor is the Açık Katalog vendor and ABO is display-only', () => {
    expect(BULK_VENDOR_SLUG).toBe(ACIK_KATALOG_VENDOR_SLUG);
    expect(ACIK_KATALOG_VENDOR_SLUG).toBe('renoda-acik-katalog');
    expect(DISPLAY_ONLY_SOURCES).toEqual(['abo']);
  });

  it('pins the single ABO attribution line (CC BY 4.0)', () => {
    expect(ABO_ATTRIBUTION).toBe('Amazon.com — CC BY 4.0');
  });

  it('GENEL-16: every photo listed as unchanged is a seed photo', () => {
    const seed = readFileSync(fileURLToPath(new URL('../data/seed-v2-metadata.json', import.meta.url)), 'utf8');
    expect(ABO_UNCHANGED_PHOTOS.size).toBe(25);
    for (const url of ABO_UNCHANGED_PHOTOS) expect(seed).toContain(`"${url}"`);
  });

  it.each([
    'Modern Sofa (test listing)',
    'Modern Sofa (Test Listing), Grey',
    'Lamp ( TEST  listing )',
    '(test listing) Chair',
  ])('matches a test listing title: %s', (title) => {
    expect(isTestListingTitle(title)).toBe(true);
  });

  it.each(['Modern Sofa', 'Testing bench', 'Listing table (test)', 'test listing without parentheses'])(
    'leaves an ordinary title alone: %s',
    (title) => {
      expect(isTestListingTitle(title)).toBe(false);
    },
  );

  it('migration 20261208120000_s5_test_listing_flags uses the same pattern string', () => {
    const sql = readFileSync(
      fileURLToPath(
        new URL('../../../apps/api/prisma/migrations/20261208120000_s5_test_listing_flags/migration.sql', import.meta.url),
      ),
      'utf8',
    );
    expect(sql).toContain(`~* '${TEST_LISTING_PATTERN}'`);
  });
});
