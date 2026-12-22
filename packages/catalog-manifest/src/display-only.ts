/**
 * S5: the catalogue's licence and test-listing constants, shared by the importer and the API. Zero imports on purpose: the API
 * loads this subpath without any catalogue data (like `tr-fold`).
 */

/** The one vendor of the bulk ABO import (owner decision 2026-10-30): Renoda Açık Katalog. Every product it lists is display-only. */
export const ACIK_KATALOG_VENDOR_SLUG = 'renoda-acik-katalog';

/**
 * Sources the catalogue treats as display-only. ABO (Amazon Berkeley Objects) is CC BY 4.0 since the June 2023
 * re-release (the original paper, arXiv 2110.06199, said CC BY-NC 4.0): attribution is required, commercial use is
 * allowed. The products stay display-only by catalogue rule (no vendor stands behind them). The licence follows the
 * asset, so a product with this source is display-only under any vendor.
 */
export const NON_COMMERCIAL_SOURCES: readonly string[] = Object.freeze(['abo']);

/**
 * The single attribution line shown wherever an ABO product is displayed (product page, credits). One constant so the
 * wording changes in one place; the licence link and changes note ride with the credit row itself.
 */
export const ABO_ATTRIBUTION = 'Amazon.com — CC BY 4.0';

/**
 * S5: a listing whose title says "(test listing)" is a data-set test row, hidden from every public surface (`products.is_test_listing`).
 * One pattern for the importer (JS, case-insensitive) and migration `20261208120000_s5_test_listing_flags` (Postgres `~*`); a test
 * pins the migration to this exact string. Only `\(`, `\s`, `+`, `*` are used, which mean the same in both regex dialects.
 */
export const TEST_LISTING_PATTERN = String.raw`\(\s*test\s+listing\s*\)`;

const TEST_LISTING = new RegExp(TEST_LISTING_PATTERN, 'i');

export const isTestListingTitle = (title: string): boolean => TEST_LISTING.test(title);
