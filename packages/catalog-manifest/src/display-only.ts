/**
 * S5: the catalogue's licence and test-listing constants, shared by the importer and the API. Zero imports on purpose: the API
 * loads this subpath without any catalogue data (like `tr-fold`).
 */

/** The one vendor of the bulk ABO import (owner decision 2026-10-30): Renoda Açık Katalog. Every product it lists is display-only. */
export const ACIK_KATALOG_VENDOR_SLUG = 'renoda-acik-katalog';

/**
 * Sources the catalogue treats as display-only. ABO (Amazon Berkeley Objects) is CC BY 4.0 since the June 2023
 * re-release (the original paper, arXiv 2110.06199, said CC BY-NC 4.0): attribution is required, commercial use is
 * allowed. The products stay display-only by catalogue rule (no vendor stands behind them), not by licence. The rule follows
 * the asset, so a product with this source is display-only under any vendor. Rights per file kind: docs/legal/abo-display-only.md.
 */
export const DISPLAY_ONLY_SOURCES: readonly string[] = Object.freeze(['abo']);

/**
 * The single attribution line shown wherever an ABO product is displayed (product page, credits). One constant so the
 * wording changes in one place; the licence link and changes note ride with the credit row itself.
 */
export const ABO_ATTRIBUTION = 'Amazon.com — CC BY 4.0';

/**
 * What the importer did to every ABO photo (CC BY 4.0 section 3(a)(1)(B): say that the work was changed). The seed records say
 * "unmodified", which is wrong; the credits show this text instead.
 */
export const ABO_PHOTO_CHANGES = 'resized to at most 1200 px and re-encoded as JPEG';

/** The people the dataset's site asks to credit for building it (index.html, read 2026-12-24). The credits pages name them. */
export const ABO_DATASET_BUILDERS: readonly string[] = Object.freeze([
  'Matthieu Guillaumin',
  'Thomas Dideriksen',
  'Kenan Deng',
  'Himanshu Arora',
  'Arnab Dhua',
  'Xi (Brian) Zhang',
  'Tomas Yago-Vicente',
  'Jasmine Collins',
  'Shubham Goel',
  'Jitendra Malik',
]);

/**
 * S5: a listing whose title says "(test listing)" is a data-set test row, hidden from every public surface (`products.is_test_listing`).
 * One pattern for the importer (JS, case-insensitive) and migration `20261208120000_s5_test_listing_flags` (Postgres `~*`); a test
 * pins the migration to this exact string. Only `\(`, `\s`, `+`, `*` are used, which mean the same in both regex dialects.
 */
export const TEST_LISTING_PATTERN = String.raw`\(\s*test\s+listing\s*\)`;

const TEST_LISTING = new RegExp(TEST_LISTING_PATTERN, 'i');

export const isTestListingTitle = (title: string): boolean => TEST_LISTING.test(title);
