import { Prisma } from '../generated/prisma/client';

/**
 * OC-05: one definition of "due" (the sweep deletes it) and "live" (a reader may return it), so readers never return a set the
 * sweep would take. Both expect `capture_evidence e LEFT JOIN products p ON p.id = e.product_id`.
 *
 * Due: expired; or its vendor, product or asset gone; or its product soft-deleted; or an upload that never finished (frames
 * incomplete) and whose upload lease has lapsed. The sweep additionally skips rows under a live lease.
 *
 * OC-10a (review B1): a missing asset counts only for SCAN_FRAMES. A PRODUCT_PHOTOS set never has an asset (database CHECK),
 * so it is neither due nor dead for that reason; everything else is the same for both purposes.
 */
export const DUE_EVIDENCE = Prisma.sql`(
  e.expires_at <= now() OR e.vendor_id IS NULL OR e.product_id IS NULL OR (e.asset_id IS NULL AND e.purpose = 'SCAN_FRAMES')
  OR p.deleted_at IS NOT NULL
  OR jsonb_array_length(e.frames) <> e.frame_count)`;

/** Live: not purged and not due, with every frame written. */
export const LIVE_EVIDENCE = Prisma.sql`(
  e.purged_at IS NULL AND e.expires_at > now() AND e.vendor_id IS NOT NULL AND e.product_id IS NOT NULL
  AND (e.asset_id IS NOT NULL OR e.purpose = 'PRODUCT_PHOTOS')
  AND p.id IS NOT NULL AND p.deleted_at IS NULL AND jsonb_array_length(e.frames) = e.frame_count)`;
