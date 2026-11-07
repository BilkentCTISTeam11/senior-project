import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import { type RecessPlacementReason, type RecessShape, recessMetadataIssue } from '@keyif/scene-engine';
import type { Prisma } from '../generated/prisma/client';

/** Caller holds this product lock until commit, before locking any asset/request row. */
export async function lockObjectProduct(tx: Prisma.TransactionClient, productId: string): Promise<boolean> {
  const [product] = await tx.$queryRaw<{ kind: string }[]>`
    SELECT kind FROM products WHERE id = ${productId} FOR UPDATE`;
  return product?.kind === 'OBJECT';
}

export class PromotionTargetError extends Error {
  constructor() { super('Promotion target tuple no longer exists'); }
}

/** Eligibility and the target lock belong to the caller; all writes use its transaction. */
export async function setCurrent(tx: Prisma.TransactionClient, productId: string, assetId: string): Promise<void> {
  await tx.asset3D.updateMany({ where: { productId, id: { not: assetId } }, data: { isCurrent: false } });
  const target = await tx.asset3D.updateMany({ where: { id: assetId, productId }, data: { isCurrent: true } });
  if (target.count !== 1) throw new PromotionTargetError();
}

/** CV2-09a1 raw recess fields of a locked asset row, read under the product + asset locks. */
export interface LockedAsset {
  id: string;
  status: string;
  updatedAt: Date;
  recessDepth: number | null;
  recessShape: string | null;
  boundsHeight: number | null;
}

/** Second lock of the fixed order (product first, then asset); `null` when the product/asset tuple does not exist. */
export async function lockAsset(tx: Prisma.TransactionClient, productId: string, assetId: string): Promise<LockedAsset | null> {
  const [row] = await tx.$queryRaw<{ id: string; status: string; updated_at: Date; recess_depth: number | null; recess_shape: string | null; bounds_height: number | null }[]>`
    SELECT id, status, updated_at, recess_depth, recess_shape, bounds_height FROM assets_3d
    WHERE id = ${assetId} AND product_id = ${productId} FOR UPDATE`;
  return row
    ? { id: row.id, status: row.status, updatedAt: row.updated_at, recessDepth: row.recess_depth, recessShape: row.recess_shape, boundsHeight: row.bounds_height }
    : null;
}

/** Thrown inside the caller's transaction; promotion and PATCH both map it to 400 RECESS_INVALID. */
export class RecessMetadataError extends Error {
  constructor(readonly reason: RecessPlacementReason) { super(`Recess metadata is not admissible: ${reason}`); }
}

/**
 * Re-validates a locked asset's stored positive depth/shape against its measured bounds before it is
 * promoted (approve, make-current) or kept after an edit. Inherit (null) and 0 never block.
 */
export function assertRecessPromotable(asset: { recessDepth?: number | null; recessShape?: string | null; boundsHeight?: number | null }): void {
  const reason = recessMetadataIssue(asset);
  if (reason) throw new RecessMetadataError(reason);
}

/** The moderated edit of one asset's recess metadata (CV2-09a1 §4). Depth null inherits, 0 is ordinary. */
export interface AssetRecessEdit {
  recessDepth: number | null;
  /** Omitted preserves the stored shape. */
  recessShape?: RecessShape | null;
  expectedUpdatedAt: string;
}

/**
 * One transactional, stale-checked edit. Lock order is fixed: product, then asset. Rechecks the
 * product/asset tuple, the editable status, the revision and the resulting depth/shape against the
 * measured bounds before any write; every refusal leaves the row untouched.
 */
export async function editAssetRecess(
  tx: Prisma.TransactionClient,
  productId: string,
  assetId: string,
  edit: AssetRecessEdit,
  editable: readonly string[],
) {
  const notFound = () => new NotFoundException({ code: 'NOT_FOUND', message: 'Asset not found.' });
  if (!(await lockObjectProduct(tx, productId))) throw notFound();
  const locked = await lockAsset(tx, productId, assetId);
  if (!locked) throw notFound();
  if (!editable.includes(locked.status)) {
    throw new ConflictException({ code: 'ASSET_NOT_EDITABLE', message: 'The recess depth of this version can no longer be edited.' });
  }
  if (Date.parse(edit.expectedUpdatedAt) !== locked.updatedAt.getTime()) {
    throw new ConflictException({ code: 'ASSET_REVISION_STALE', message: 'This version changed since it was loaded. Reload and try again.', details: { currentUpdatedAt: locked.updatedAt.toISOString() } });
  }
  const next = { recessDepth: edit.recessDepth, recessShape: edit.recessShape === undefined ? locked.recessShape : edit.recessShape };
  const reason = recessMetadataIssue({ ...next, boundsHeight: locked.boundsHeight });
  if (reason) throw new BadRequestException({ code: 'RECESS_INVALID', message: 'The recess depth does not fit this model (rectangular shape and measured height required).', details: { reason } });
  const asset = await tx.asset3D.update({ where: { id: assetId }, data: next, select: { id: true, productId: true, version: true, status: true, updatedAt: true, recessDepth: true, recessShape: true } });
  return { asset, before: { recessDepth: locked.recessDepth, recessShape: locked.recessShape } };
}
