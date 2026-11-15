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

const DRAPE_REFUSAL = 'This product carries drape metadata (a duvet or bedspread model written by the catalogue importer); a model without it would silently turn it flat. Ask the catalogue team to re-import the product instead.';

/**
 * CV2-24 4c: the drape columns and the folded model describe one specific mesh, so they are never carried to another asset version
 * (a copy would describe the wrong geometry). A promotion that would replace a current drape asset with one that has no drape metadata
 * is refused with 409 ASSET_DRAPE_METADATA; the product never turns flat silently. Called in the caller's transaction, after the
 * product lock and before `setCurrent`. A promotion between two drape assets (a catalogue re-import) is allowed.
 */
export async function assertDrapePreserved(tx: Prisma.TransactionClient, productId: string, assetId: string): Promise<void> {
  const [row] = await tx.$queryRaw<{ current_has_drape: boolean; target_has_drape: boolean }[]>`
    SELECT
      EXISTS (SELECT 1 FROM assets_3d WHERE product_id = ${productId} AND is_current AND id <> ${assetId} AND drape_version IS NOT NULL) AS current_has_drape,
      EXISTS (SELECT 1 FROM assets_3d WHERE product_id = ${productId} AND id = ${assetId} AND drape_version IS NOT NULL) AS target_has_drape`;
  if (row?.current_has_drape && !row.target_has_drape) {
    throw new ConflictException({ code: 'ASSET_DRAPE_METADATA', message: DRAPE_REFUSAL });
  }
}

/** CV2-24 4c: early 409 before a vendor upload, a parametric placeholder or a team delivery creates a version that could never be promoted. */
export async function assertNotDrapeProduct(client: { asset3D: { count(args: { where: { productId: string; isCurrent: boolean; drapeVersion: { not: null } } }): Promise<number> } }, productId: string): Promise<void> {
  if (await client.asset3D.count({ where: { productId, isCurrent: true, drapeVersion: { not: null } } }) > 0) {
    throw new ConflictException({ code: 'ASSET_DRAPE_METADATA', message: DRAPE_REFUSAL });
  }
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
