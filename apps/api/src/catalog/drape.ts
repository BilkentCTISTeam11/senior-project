/**
 * CV2-24 step 4c: the per-asset drape metadata and the folded model of a duvet or bedspread, as the asset DTOs expose them. Both are
 * `null` for every ordinary asset (the columns are null: DB CHECK all-or-none). The importer is the only writer (spec §5a.1).
 */
export interface AssetDrapeColumns {
  drapeVersion?: number | null;
  drapeSide?: number | null;
  drapeFoot?: number | null;
  drapeDown?: number | null;
  drapeRefW?: number | null;
  drapeRefL?: number | null;
  foldGlbUrl?: string | null;
  foldMobileGlbUrl?: string | null;
  foldBoundsWidth?: number | null;
  foldBoundsDepth?: number | null;
  foldBoundsHeight?: number | null;
  foldTriangleCount?: number | null;
  foldFileSize?: number | null;
}

export interface AssetDrape {
  version: number;
  side: number;
  foot: number;
  down: number;
  refW: number;
  refL: number;
}
export interface AssetFold {
  glbUrl: string;
  mobileGlbUrl: string;
  boundsWidth: number;
  boundsDepth: number;
  boundsHeight: number;
  triangleCount: number;
  fileSize: number;
}

/** The drape of a row; null unless the whole set is present (the DB guarantees all or none, a partial read is treated as flat). */
export function drapeOf(asset: AssetDrapeColumns | null | undefined): AssetDrape | null {
  if (!asset) return null;
  const { drapeVersion: version, drapeSide: side, drapeFoot: foot, drapeDown: down, drapeRefW: refW, drapeRefL: refL } = asset;
  if (version == null || side == null || foot == null || down == null || refW == null || refL == null) return null;
  return { version, side, foot, down, refW, refL };
}

/** The folded model of a row; null unless the drape and the whole fold set are present. */
export function foldOf(asset: AssetDrapeColumns | null | undefined): AssetFold | null {
  if (!asset || !drapeOf(asset)) return null;
  const { foldGlbUrl: glbUrl, foldMobileGlbUrl: mobileGlbUrl, foldBoundsWidth: boundsWidth, foldBoundsDepth: boundsDepth, foldBoundsHeight: boundsHeight, foldTriangleCount: triangleCount, foldFileSize: fileSize } = asset;
  if (glbUrl == null || mobileGlbUrl == null || boundsWidth == null || boundsDepth == null || boundsHeight == null || triangleCount == null || fileSize == null) return null;
  return { glbUrl, mobileGlbUrl, boundsWidth, boundsDepth, boundsHeight, triangleCount, fileSize };
}

/** The two optional DTO fields of an asset row (spread into the asset response objects). */
export const drapeFieldsOf = (asset: AssetDrapeColumns | null | undefined) => ({ drape: drapeOf(asset), fold: foldOf(asset) });
