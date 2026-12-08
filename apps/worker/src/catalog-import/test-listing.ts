import type pg from 'pg';
import { isTestListingTitle } from '@keyif/catalog-manifest/display-only';

/**
 * S5: a product whose public title says "(test listing)" (a data-set test row) is flagged right after its insert, so a re-import
 * never re-exposes what migration `20261208120000_s5_test_listing_flags` hid. A separate UPDATE keeps the `INSERT_COLUMNS.products`
 * contract unchanged; `is_test_listing` is not a content column, so `content_version` does not move. No-op for any other title.
 */
export async function flagTestListing(client: Pick<pg.Client, 'query'>, productId: string, title: string): Promise<boolean> {
  if (!isTestListingTitle(title)) return false;
  await client.query('UPDATE products SET is_test_listing = true WHERE id = $1', [productId]);
  return true;
}
