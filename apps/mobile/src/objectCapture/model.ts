import type { ObjectCaptureSupport, StoredObjectCapture } from './objectCapture';

export type ScanAssetStatus = 'PENDING' | 'CONVERTING' | 'VALIDATING' | 'ADMIN_REVIEW' | 'VALIDATED' | 'REJECTED' | 'FAILED';
// `aiReview` (OC-08 vendor projection, one asset's route only): read through `vendorAiReviewOf`, never directly.
// `repairedAssetId` (OC-07 D1): the repair child the worker made from this root, or null; `repair`: whether one follows
// ('CHILD' | 'CHECKING' | 'NONE' | null, `repairFollowState` in the API). Both read only by `repairFollowOf`.
// `usdzUrl` (OC-00 rule 28 a): the server's USDZ of this version, read only by `scanPreviewOf`.
// `repairReview` (OC-07 07e): read only by `closedSideAdviceOf`, for the closed-side flag's advice entries.
// `refinement` (OC-11 slice 2b): a refined child's state, read only through `refinementOf` (`./refinement`).
export type ScanAsset = { id: string; status: ScanAssetStatus; rejectionReason: string | null; aiReview?: unknown; repairedAssetId?: unknown; repair?: unknown; usdzUrl?: unknown; repairReview?: unknown; refinement?: unknown };
// `kind`: only OBJECT products take a 3D model (surface finishes are rejected by the vendor upload gate).
// `width`, `depth`, `height`: the listed size in metres (rule 28 b); absent from an older server.
export type ScanProduct = { id: string; name: string; kind?: string; thumbnailUrl: string | null; asset: ScanAsset | null; width?: unknown; depth?: unknown; height?: unknown };

/** The listed size in centimetres, as the web panel's size fields show it, or null when the server sent no usable size. */
export function listedSizeCm(product: Pick<ScanProduct, 'width' | 'depth' | 'height'> | undefined): { width: number; depth: number; height: number } | null {
  if (!product) return null;
  const cm = (metres: unknown) => typeof metres === 'number' && Number.isFinite(metres) && metres > 0 ? Math.round(metres * 1000) / 10 : null;
  const width = cm(product.width), depth = cm(product.depth), height = cm(product.height);
  return width !== null && depth !== null && height !== null ? { width, depth, height } : null;
}
export function isScannableProduct(product: Pick<ScanProduct, 'kind'>): boolean {
  return product.kind === undefined || product.kind === 'OBJECT';
}
export type ScanProductPage = { items: ScanProduct[]; page: number; pageSize: number; total: number };

export function canScanVendorProduct(platform: string, support: ObjectCaptureSupport, status: string | undefined): boolean {
  return platform === 'ios' && support === 'supported' && status === 'APPROVED';
}
export function canResumeCapture(capture: StoredObjectCapture, vendorId: string): boolean {
  return capture.meta.vendorId === vendorId;
}
export function currentModelState(asset: ScanAsset | null): 'none' | 'inReview' | 'live' | 'rejected' {
  if (!asset) return 'none';
  if (asset.status === 'VALIDATED') return 'live';
  if (asset.status === 'REJECTED' || asset.status === 'FAILED') return 'rejected';
  return 'inReview';
}
export function isProcessingAsset(status: ScanAssetStatus): boolean {
  return status === 'PENDING' || status === 'CONVERTING' || status === 'VALIDATING';
}
export function isScanId(value: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);
}
