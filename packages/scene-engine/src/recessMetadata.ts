/**
 * CV2-09a1 — recess metadata resolution. Pure and flag-free: the API applies the `RECESS_ENABLED`
 * gate around it. Nothing here reads a scene; 09a2 wires the result into validation.
 *
 * Depth is metres from the normalised bottom-centre base of the guest model to the underside of
 * its rim. `null` inherits the category fallback, `0` is explicitly ordinary, positive recesses.
 */

/** Largest admitted raw depth and category fallback, metres. */
export const RECESS_MAX_DEPTH = 1.5;

/** Smallest admitted positive depth, metres: a smaller value cuts a hole for a guest that does not sink (also a DB CHECK). */
export const RECESS_MIN_DEPTH = 0.005;

/**
 * The authored flange shapes that can be recessed (a bounding box alone proves nothing). CV2-04g adds `CIRCLE`, used
 * only by ceiling spots; the category fallback never opts a CIRCLE asset in (ceiling depth is per asset).
 */
export const RECESS_SHAPES = ['RECTANGLE', 'CIRCLE'] as const;
export type RecessShape = (typeof RECESS_SHAPES)[number];

/** Why a requested recess is unusable; `null` means ordinary (no request, or a valid resolution). */
export const RECESS_PLACEMENT_REASONS = ['recess-depth', 'recess-shape'] as const;
export type RecessPlacementReason = (typeof RECESS_PLACEMENT_REASONS)[number];

/** Rows carrying the two fields every asset read must select before it may be passed here. */
export interface CurrentValidatedCandidate {
  readonly isCurrent: boolean;
  readonly status: string;
}

/**
 * The one strict asset pick for recess: the row that is current AND VALIDATED, else `null`. A newest
 * validated but non-current row is never a source, not even for diagnosis; no legacy fallback.
 * Every consumer (design validation, cards, editor batch incl. bundle members, detail) uses this.
 */
export function pickCurrentValidated<T extends CurrentValidatedCandidate>(
  assets: readonly T[] | null | undefined,
): T | null {
  return assets?.find((asset) => asset.isCurrent && asset.status === 'VALIDATED') ?? null;
}

export interface RecessRuleInput {
  readonly defaultRecessDepth?: number | null;
}

export interface RecessAssetInput {
  readonly recessDepth?: number | null;
  readonly recessShape?: string | null;
  readonly boundsHeight?: number | null;
}

export interface RecessResolution {
  /** 0 = ordinary. Positive only when `recessEligible`. */
  resolvedRecessDepth: number;
  recessEligible: boolean;
  recessPlacementReason: RecessPlacementReason | null;
}

/** The inert result: what every consumer sees while the activation gate is off. */
export const ORDINARY_RECESS: Readonly<RecessResolution> = Object.freeze({
  resolvedRecessDepth: 0,
  recessEligible: false,
  recessPlacementReason: null,
});

/** Raw asset depth: finite, exactly 0 (ordinary) or {@link RECESS_MIN_DEPTH}..{@link RECESS_MAX_DEPTH} inclusive. */
export function isValidRecessDepth(value: unknown): value is number {
  return (
    typeof value === 'number' &&
    Number.isFinite(value) &&
    (value === 0 || (value >= RECESS_MIN_DEPTH && value <= RECESS_MAX_DEPTH))
  );
}

/** Category fallback: finite {@link RECESS_MIN_DEPTH}..{@link RECESS_MAX_DEPTH} inclusive (0 is not a fallback). */
export function isValidRecessDefault(value: unknown): value is number {
  return isValidRecessDepth(value) && value > 0;
}

export function isRecessShape(value: unknown): value is RecessShape {
  return value === 'RECTANGLE' || value === 'CIRCLE';
}

/**
 * Admission of one positive depth against its asset: authored RECTANGLE, measured finite bounds and
 * `depth < boundsHeight`. Shared by resolution and by every write/promotion path.
 */
export function recessAdmission(
  depth: number,
  asset: Pick<RecessAssetInput, 'recessShape' | 'boundsHeight'>,
): RecessPlacementReason | null {
  if (!isRecessShape(asset.recessShape)) return 'recess-shape';
  const height = asset.boundsHeight;
  if (typeof height !== 'number' || !Number.isFinite(height) || !(depth < height)) return 'recess-depth';
  return null;
}

/**
 * Whether the stored raw metadata of one asset may be promoted or kept live: raw depth in range,
 * a stored shape that is RECTANGLE (or none), and a positive depth admitted against the measured
 * bounds. `null` raw depth (inherit) and 0 (ordinary) never block. Used by approve, PATCH and
 * make-current. It looks at the raw asset metadata only: {@link resolveRecessMetadata} also weighs the
 * category fallback, so a RECTANGLE asset that inherits a default taller than its `boundsHeight` passes
 * here but resolves to `recess-depth` (the enable-step preflight must list such assets).
 */
export function recessMetadataIssue(asset: RecessAssetInput): RecessPlacementReason | null {
  const shape = asset.recessShape ?? null;
  if (shape !== null && !isRecessShape(shape)) return 'recess-shape';
  const raw = asset.recessDepth ?? null;
  if (raw === null) return null;
  if (!isValidRecessDepth(raw)) return 'recess-depth';
  return raw === 0 ? null : recessAdmission(raw, asset);
}

const failure = (reason: RecessPlacementReason): RecessResolution => ({
  resolvedRecessDepth: 0,
  recessEligible: false,
  recessPlacementReason: reason,
});

const eligible = (depth: number): RecessResolution => ({
  resolvedRecessDepth: depth,
  recessEligible: true,
  recessPlacementReason: null,
});

/**
 * Resolve the effective recess of a product from its category rule and its isCurrent && VALIDATED
 * asset (`pickCurrentValidated`; `null` when none). Raw 0 wins over the default, otherwise raw asset
 * depth, then the category fallback, then 0.
 *
 * - No current asset: depth 0; reason `recess-depth` only when the rule default requests a recess.
 * - Invalid raw depth/shape/bounds: a failure reason, never a usable depth.
 * - The category fallback only opts in an authored RECTANGLE asset; any other shape (CIRCLE included) stays ordinary.
 */
export function resolveRecessMetadata(
  rule: RecessRuleInput | null | undefined,
  asset: RecessAssetInput | null | undefined,
): RecessResolution {
  const fallback = rule?.defaultRecessDepth ?? null;
  const fallbackRequested = fallback !== null && fallback !== 0;
  const fallbackValid = isValidRecessDefault(fallback);

  if (!asset) return fallbackRequested ? failure('recess-depth') : { ...ORDINARY_RECESS };

  const raw = asset.recessDepth ?? null;
  if (raw !== null) {
    if (!isValidRecessDepth(raw)) return failure('recess-depth');
    if (raw === 0) return { ...ORDINARY_RECESS };
    const reason = recessAdmission(raw, asset);
    return reason ? failure(reason) : eligible(raw);
  }

  if (!fallbackRequested) return { ...ORDINARY_RECESS };
  if (!fallbackValid) return failure('recess-depth');
  // CV2-04g: the fallback is a category-wide default, so only a RECTANGLE asset opts in; a CIRCLE asset needs its own depth.
  if (asset.recessShape !== 'RECTANGLE') return { ...ORDINARY_RECESS };
  const reason = recessAdmission(fallback, asset);
  return reason ? failure(reason) : eligible(fallback);
}
