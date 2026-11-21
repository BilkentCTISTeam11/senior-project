import {
  captureKeyAncestors,
  catalogCategoryForCaptureKey,
  effectiveAnchor,
  getCaptureKeyDef,
  toCaptureKey,
  type AnchorType,
  type CapturedObject,
} from '@keyif/scene-schema';

export interface ProxyTemplate {
  id: string;
  code: string;
  categorySlug: string | null;
  captureKeys: string[];
  anchorType: AnchorType;
  fixtureType: string;
  bounds: { w: number; d: number; h: number };
  ranges: {
    widthMinCm: number;
    widthMaxCm: number;
    depthMinCm: number;
    depthMaxCm: number;
    heightMinCm: number;
    heightMaxCm: number;
  };
  glbUrl: string;
}

/**
 * Captured yaw and product/proxy +Z fronts use the same convention, so this is the identity (the base of the frame mapping). Which of the four
 * quarter-turn yaws a matched product takes, and the front-less footprint swap, are decided by `resolveMatchYaw` (matchYaw.ts).
 */
export function capturedYawToGlbFront(rotationY: number): number {
  return rotationY;
}

const THIN_M = 0.05;
/** Ranged (vendor/team) templates: scan/bounds per axis, unchanged since M8-13. */
const RANGED_RATIO = [0.6, 1.67] as const;
/** Point-range templates (M9 N9): per axis 0.5–2.0 inclusive and Σ|ln r| ≤ 1.2 over the non-thin axes. */
const POINT_RATIO = [0.5, 2.0] as const;
const POINT_TOTAL_DISTORTION = 1.2;
/** Stored cm ranges may carry rounding noise; within 0.5 cm counts as one size. */
const isPointRange = (min: number, max: number) =>
  Number.isFinite(min) && Number.isFinite(max) && Math.abs(max - min) <= 0.5;

/**
 * Template for a captured object: capture key, ancestor key, then category tiers; anchor must match. Ranged templates
 * must fit their cm range ±25 % and a 0.6–1.67 ratio per axis; point-range templates (all three axes) skip the range
 * gate on non-thin axes and use the wider point ratio plus a total distortion cap. Ranking: tier, distortion, code.
 */
export function pickProxyTemplate<T extends ProxyTemplate>(
  object: CapturedObject,
  templates: readonly T[],
): T | undefined {
  const key = toCaptureKey(object.category, undefined, object.rawCategory);
  const role = getCaptureKeyDef(key)?.role;
  if (key === 'unknown' || (role !== 'item' && role !== 'fixture')) return undefined;
  const ancestors = captureKeyAncestors(key);
  const slug = catalogCategoryForCaptureKey(key);
  const ancestorSlugs = ancestors.map(catalogCategoryForCaptureKey).filter(Boolean);
  const axes = [object.width, object.depth, object.height];
  const cm = axes.map((axis) => axis * 100);
  if (!axes.every((axis) => Number.isFinite(axis) && axis > 0)) return undefined;
  const ranked = templates.flatMap((template) => {
    if (template.anchorType !== effectiveAnchor(object)) return [];
    const { ranges: r, bounds: b } = template;
    const limits = [
      [r.widthMinCm, r.widthMaxCm],
      [r.depthMinCm, r.depthMaxCm],
      [r.heightMinCm, r.heightMaxCm],
    ];
    const bounds = [b.w, b.d, b.h];
    if (!bounds.every((bound) => Number.isFinite(bound) && bound > 0)) return [];
    // M9 N9: a template sized at one point on every axis (the Kenney seed) is stretched to the scanned size anyway,
    // so the shape cap decides; thin axes (< 5 cm: rug height, mirror depth) keep the range gate.
    const point = limits.every(([min, max]) => isPointRange(min!, max!));
    // `thin` (either side < 5 cm) keeps the range gate; the ratio below is skipped only when both sides are thin.
    const thin = (i: number) => axes[i]! < THIN_M || bounds[i]! < THIN_M;
    if (
      !cm.every(
        (axis, i) =>
          (point && !thin(i)) ||
          (axis >= limits[i]![0]! * 0.75 && axis <= limits[i]![1]! * 1.25),
      )
    )
      return [];
    const ratios = axes.flatMap((axis, i) =>
      axis < THIN_M && bounds[i]! < THIN_M ? [] : [axis / bounds[i]!],
    );
    const [low, high] = point ? POINT_RATIO : RANGED_RATIO;
    if (!ratios.every((ratio) => Number.isFinite(ratio) && ratio >= low && ratio <= high)) return [];
    if (
      point &&
      ratios.reduce((sum, ratio) => sum + Math.abs(Math.log(ratio)), 0) > POINT_TOTAL_DISTORTION + 1e-9
    )
      return [];
    const tier = template.captureKeys.includes(key)
      ? 0
      : ancestors.some((parent) => template.captureKeys.includes(parent))
        ? 1
        : template.captureKeys.length
          ? -1
          : slug && template.categorySlug === slug
            ? 2
            : template.categorySlug && ancestorSlugs.includes(template.categorySlug)
              ? 3
              : -1;
    return tier < 0
      ? []
      : [
          {
            template,
            tier,
            distortion: ratios.reduce((sum, ratio) => sum + Math.abs(Math.log(ratio)), 0),
          },
        ];
  });
  ranked.sort(
    (a, b) =>
      a.tier - b.tier ||
      a.distortion - b.distortion ||
      (a.template.code < b.template.code ? -1 : a.template.code > b.template.code ? 1 : 0),
  );
  return ranked[0]?.template;
}
