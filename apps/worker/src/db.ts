import pg from 'pg';
import { config } from './config.js';
import type { HeightMap } from './glb.js';

/** Plain pg reads authoritative product identity and writes assets; no API Prisma dependency. */
export const pool = new pg.Pool({ connectionString: config.DATABASE_URL, max: 4 });

/** Invalid queued identity is rejected without exposing storage keys or mutating asset state. */
export class AssetTargetError extends Error {
  readonly code = 'ASSET_TARGET_INVALID';

  constructor() {
    super('Asset target must belong to the supplied OBJECT product');
    this.name = 'AssetTargetError';
  }
}

interface AssetTarget { product_id: string; kind: string }

function requireObjectTarget(target: AssetTarget | undefined, productId: string): void {
  if (!target || target.product_id !== productId || target.kind !== 'OBJECT') {
    throw new AssetTargetError();
  }
}

/** assetId, not the separately supplied productId/kind, determines the authoritative parent. */
export async function assertObjectAssetTarget(assetId: string, productId: string): Promise<void> {
  const { rows } = await pool.query<AssetTarget>(`
    SELECT a.product_id, p.kind FROM assets_3d a
    JOIN products p ON p.id = a.product_id WHERE a.id = $1
  `, [assetId]);
  requireObjectTarget(rows[0], productId);
}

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
    // Serialize worker promotions of the same product before taking any target-asset lock.
    const product = await client.query<{ kind: string }>(
      'SELECT kind FROM products WHERE id = $1 FOR UPDATE', [productId],
    );
    if (product.rows[0]?.kind !== 'OBJECT') throw new AssetTargetError();
    const target = await client.query<AssetTarget>(`
      SELECT a.product_id, p.kind FROM assets_3d a
      JOIN products p ON p.id = a.product_id WHERE a.id = $1 FOR UPDATE OF a
    `, [assetId]);
    requireObjectTarget(target.rows[0], productId);
    await client.query('UPDATE assets_3d SET is_current = false WHERE product_id = $1 AND id <> $2', [productId, assetId]);
    const promoted = await client.query(
      'UPDATE assets_3d SET is_current = true WHERE id = $1 AND product_id = $2', [assetId, productId],
    );
    if (promoted.rowCount !== 1) throw new AssetTargetError();
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}
