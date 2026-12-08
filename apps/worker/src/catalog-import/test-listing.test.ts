import { describe, expect, it, vi } from 'vitest';
import { flagTestListing } from './test-listing.js';

describe('S5 flagTestListing', () => {
  it('flags a "(test listing)" product with one UPDATE', async () => {
    const query = vi.fn().mockResolvedValue({ rowCount: 1 });
    expect(await flagTestListing({ query } as never, 'p1', 'Modern Sofa (test listing), Grey')).toBe(true);
    expect(query).toHaveBeenCalledExactlyOnceWith('UPDATE products SET is_test_listing = true WHERE id = $1', ['p1']);
  });

  it('leaves any other product untouched (no query)', async () => {
    const query = vi.fn();
    expect(await flagTestListing({ query } as never, 'p1', 'Modern Sofa, Grey')).toBe(false);
    expect(query).not.toHaveBeenCalled();
  });
});
