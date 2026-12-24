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
 * What was done to the ABO photos of the seed (CC BY 4.0 section 3(a)(1)(B): say that the work was changed). Their records all say
 * "unmodified". Compared with the official files on 2026-12-24: 353 of 424 are smaller, 46 have the same size but were encoded
 * again, 25 are the same file. The text is true for the first two groups; the third is listed below and stays "unmodified".
 */
export const ABO_PHOTO_CHANGES = 're-encoded as JPEG, at most 1200 px';

const ABO_ORIGINALS = 'https://amazon-berkeley-objects.s3.amazonaws.com/images/original/';

/** Official addresses of the seed photos that we keep byte for byte (same sha256). */
export const ABO_UNCHANGED_PHOTOS: ReadonlySet<string> = new Set(
  [
    '04/04d0aeab',
    '14/14ec3ce9',
    '15/15c949ef',
    '1c/1c3df967',
    '2e/2e9c15f6',
    '32/32678adc',
    '35/35c09fc5',
    '3e/3ee3f616',
    '49/49179ec7',
    '65/65401ce8',
    '7f/7ff43f66',
    '87/87cb63a3',
    '97/9754586a',
    '9f/9f4de309',
    'a5/a5ae04f9',
    'a9/a9b3771b',
    'c3/c314317f',
    'c9/c9750190',
    'cb/cb58daf4',
    'ce/ce871193',
    'dd/ddb210d0',
    'ed/ed763419',
    'ee/eeb68f78',
    'f7/f74c09f8',
    'f8/f86b17f2',
  ].map((id) => `${ABO_ORIGINALS}${id}.jpg`),
);

/** The change note of an ABO photo: the record's own, except a seed photo that is wrongly recorded as "unmodified". */
export const aboPhotoChanges = (recorded: string, sourceUrl: string | null): string =>
  recorded.trim().toLowerCase() !== 'unmodified' || (sourceUrl !== null && ABO_UNCHANGED_PHOTOS.has(sourceUrl))
    ? recorded
    : ABO_PHOTO_CHANGES;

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
