import pg from 'pg';
import { config } from './config.js';
import type { HeightMap } from './glb.js';

/** The worker touches exactly one table; plain SQL keeps it free of the API's Prisma client. */
export const pool = new pg.Pool({ connectionString: config.DATABASE_URL, max: 4 });

export interface AssetUpdate {
  status: 'CONVERTING' | 'VALIDATING' | 'ADMIN_REVIEW' | 'VALIDATED' | 'REJECTED' | 'FAILED';
  rejectionReason?: string | null;
  glbObjectKey?: string | null;
  glbUrl?: string | null;
  mobileGlbUrl?: string | null;
  usdzUrl?: string | null;
  thumbnailUrl?: string | null;
  triangleCount?: number | null;
  fileSize?: number | null;
  bounds?: { width: number; depth: number; height: number } | null;
  heightMap?: HeightMap | null;
  processingMs?: number | null;
  isCurrent?: boolean;
}

export async function updateAsset(assetId: string, u: AssetUpdate): Promise<void> {
  const sets: string[] = ['status = $2', 'updated_at = now()'];
  const values: unknown[] = [assetId, u.status];
  const add = (col: string, v: unknown) => {
    values.push(v);
    sets.push(`${col} = $${values.length}`);
  };
  if (u.rejectionReason !== undefined) add('rejection_reason', u.rejectionReason);
  if (u.glbObjectKey !== undefined) add('glb_object_key', u.glbObjectKey);
  if (u.glbUrl !== undefined) add('glb_url', u.glbUrl);
  if (u.mobileGlbUrl !== undefined) add('mobile_glb_url', u.mobileGlbUrl);
  if (u.usdzUrl !== undefined) add('usdz_url', u.usdzUrl);
  if (u.thumbnailUrl !== undefined) add('thumbnail_url', u.thumbnailUrl);
  if (u.triangleCount !== undefined) add('triangle_count', u.triangleCount);
  if (u.fileSize !== undefined) add('file_size', u.fileSize);
  if (u.bounds !== undefined) {
    add('bounds_width', u.bounds?.width ?? null);
    add('bounds_depth', u.bounds?.depth ?? null);
    add('bounds_height', u.bounds?.height ?? null);
  }
  if (u.heightMap !== undefined) add('height_map', u.heightMap === null ? null : JSON.stringify(u.heightMap));
  if (u.processingMs !== undefined) add('processing_ms', u.processingMs);
  if (u.isCurrent !== undefined) add('is_current', u.isCurrent);
  await pool.query(`UPDATE assets_3d SET ${sets.join(', ')} WHERE id = $1`, values);
}

/** Makes this asset the product's current one (FR-AST-07: older versions stay for existing designs). */
export async function promoteAsset(assetId: string, productId: string): Promise<void> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('UPDATE assets_3d SET is_current = false WHERE product_id = $1 AND id <> $2', [productId, assetId]);
    await client.query('UPDATE assets_3d SET is_current = true WHERE id = $1', [assetId]);
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}
