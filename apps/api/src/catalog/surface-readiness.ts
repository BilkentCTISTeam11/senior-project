/**
 * CV2-03c conditional readiness of a SURFACE metadata draft. Pure: callers supply the projected metadata, the category
 * eligibility judged in the same database snapshot and the vendor's account status. It never claims that the draft can
 * be rendered or published, and the object dimension/placement/GLB checks are not applicable (not failing booleans).
 */
export const SURFACE_TARGET_ORDER = ['FLOOR', 'WALL', 'CEILING'] as const;
export type SurfaceTargetValue = (typeof SURFACE_TARGET_ORDER)[number];

export type SurfaceBlocker =
  | 'SURFACE_PUBLICATION_CLOSED'
  | 'SURFACE_APPEARANCE_DEFERRED'
  | 'SURFACE_METADATA_INCOMPLETE'
  | 'VENDOR_NOT_APPROVED';

export interface SurfaceReadinessInput {
  /** Selected category is an ACTIVE leaf under an ACTIVE `yuzey-malzemeleri` chain, evaluated by the caller's snapshot. */
  categoryEligible: boolean;
  targets: readonly string[];
  /** TRY per square metre. */
  price: number;
  vendorStatus: string;
}

export interface SurfaceReadiness {
  checks: { category: boolean; targets: boolean; price: boolean };
  /** Conjunction of `checks`: metadata complete, not "ready to render/publish". */
  metadataReady: boolean;
  vendorApproved: boolean;
  /** Always false in 03c: publication is closed in the database as well. */
  publicationReady: false;
  blockers: SurfaceBlocker[];
}

/** Canonical FLOOR/WALL/CEILING order, no duplicates, nothing else. Null when the input is not a valid subset. */
export function canonicalSurfaceTargets(targets: readonly unknown[]): SurfaceTargetValue[] | null {
  if (targets.length === 0 || targets.length > SURFACE_TARGET_ORDER.length) return null;
  const known = targets.filter((t): t is SurfaceTargetValue => SURFACE_TARGET_ORDER.includes(t as SurfaceTargetValue));
  if (known.length !== targets.length || new Set(known).size !== known.length) return null;
  return SURFACE_TARGET_ORDER.filter((t) => known.includes(t));
}

export function surfaceDraftReadiness(input: SurfaceReadinessInput): SurfaceReadiness {
  const checks = {
    category: input.categoryEligible === true,
    targets: canonicalSurfaceTargets(input.targets) !== null,
    // A zero price is admitted as a draft value but is a placeholder, not commercial data.
    price: Number.isFinite(input.price) && input.price > 0,
  };
  const metadataReady = checks.category && checks.targets && checks.price;
  const vendorApproved = input.vendorStatus === 'APPROVED';
  const blockers: SurfaceBlocker[] = ['SURFACE_PUBLICATION_CLOSED', 'SURFACE_APPEARANCE_DEFERRED'];
  if (!metadataReady) blockers.push('SURFACE_METADATA_INCOMPLETE');
  if (!vendorApproved) blockers.push('VENDOR_NOT_APPROVED');
  return { checks, metadataReady, vendorApproved, publicationReady: false, blockers };
}
