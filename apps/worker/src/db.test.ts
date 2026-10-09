import { expect, it, vi } from 'vitest';
const { query } = vi.hoisted(() => ({ query: vi.fn() }));
vi.mock('pg', () => ({ default: { Pool: class { query = query; } } }));
vi.mock('./config.js', () => ({ config: { DATABASE_URL: 'unused' } }));
import { updateAsset } from './db.js';
it('clears mobile and stale USDZ URLs in the same source status update', async () => {
  await updateAsset('asset', { status: 'ADMIN_REVIEW', mobileGlbUrl: null, usdzUrl: null });
  expect(query).toHaveBeenCalledWith(
    'UPDATE assets_3d SET status = $2, updated_at = now(), mobile_glb_url = $3, usdz_url = $4 WHERE id = $1',
    ['asset', 'ADMIN_REVIEW', null, null],
  );
});
