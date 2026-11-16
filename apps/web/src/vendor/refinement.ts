import type { VendorAsset } from './products.api';

/**
 * OC-11 slice 2b (OC-00 rule 32 c; OC-11 R8): what the vendor's pages make of the refinement layer. The API gives a
 * refined child `refinement` in codes only (`apps/api/src/capture-ai/refine-projection.ts`); absent on every other version,
 * from an older API and whenever the layer is off, and then nothing here changes a page.
 */
export type VendorRefinement = { state: 'RUNNING' } | { state: 'REFINED'; by: 'AI' | 'CLEANUP' } | { state: 'RAW'; reason: string };

export function refinementOf(value: unknown): VendorRefinement | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const { state, by, reason } = value as { state?: unknown; by?: unknown; reason?: unknown };
  if (state === 'RUNNING') return { state };
  if (state === 'REFINED') return { state, by: by === 'AI' ? 'AI' : 'CLEANUP' };
  if (state === 'RAW') return { state, reason: typeof reason === 'string' ? reason : '' };
  return null;
}

type Version = Pick<VendorAsset, 'id' | 'status' | 'refinement' | 'repairSourceAssetId'>;

/**
 * The versions a vendor is shown: a refined child that ended with the uploaded scan unchanged (RAW) is left out, so that a
 * run that changed nothing never reads as a rejected version; its root, the uploaded scan, is shown with the raw state.
 */
export function vendorVisibleAssets<T extends Version>(assets: readonly T[]): T[] {
  return assets.filter((asset) => refinementOf(asset.refinement)?.state !== 'RAW');
}

/** The newest refined child of a root (the worker makes one per root), or null. */
function refinedChildOf<T extends Version>(root: T, all: readonly T[]): { child: T; refinement: VendorRefinement } | null {
  for (const candidate of all) {
    const refinement = candidate.repairSourceAssetId === root.id ? refinementOf(candidate.refinement) : null;
    if (refinement) return { child: candidate, refinement };
  }
  return null;
}

export interface RefineView {
  /** The version's own 3D view is not offered: it is the raw scan while its run lasts or while its refined model is in review or live. */
  hideModel: boolean;
  /** The version is being refined (the refined child running, or the root whose child runs). */
  running: boolean;
  /** The root is labelled "raw scan" in the history (`vendorModel.version.raw`). */
  rawRoot: boolean;
  /** The line under the preview, chosen by code (R8); null for none. */
  noteKey: string | null;
}

const NONE: RefineView = { hideModel: false, running: false, rawRoot: false, noteKey: null };
const LIVE_OR_REVIEW = ['ADMIN_REVIEW', 'VALIDATED'];

/** What the model page shows of a version, given every version of the product (`all`, before `vendorVisibleAssets`). */
export function refineViewOf<T extends Version>(asset: T, all: readonly T[]): RefineView {
  const own = refinementOf(asset.refinement);
  // A running child carries no model of its own; whatever a response might link, nothing is shown until it is refined.
  if (own?.state === 'RUNNING') return { ...NONE, hideModel: true, running: true };
  if (own?.state === 'REFINED') return { ...NONE, noteKey: own.by === 'AI' && LIVE_OR_REVIEW.includes(asset.status) ? 'vendorModel.refine.done' : null };
  if (own) return NONE;
  const found = refinedChildOf(asset, all);
  if (!found) return NONE;
  const { child, refinement } = found;
  if (refinement.state === 'RUNNING') return { hideModel: true, running: true, rawRoot: true, noteKey: null };
  if (refinement.state === 'REFINED') {
    const shown = LIVE_OR_REVIEW.includes(child.status);
    return { ...NONE, hideModel: shown, rawRoot: shown };
  }
  // RAW (RQ3): the uploaded scan is the model; its sentence says so, unless an admin's decision ended the run.
  if (refinement.reason === 'ADMIN_DECIDED') return NONE;
  return { ...NONE, noteKey: refinement.reason === 'NOTHING_TO_FIX' ? 'vendorModel.refine.nothing' : 'vendorModel.refine.raw' };
}
