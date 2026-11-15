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
  const ranked = templates.flatMap((template) => {
    if (template.anchorType !== effectiveAnchor(object)) return [];
    const { ranges: r, bounds: b } = template;
    const limits = [
      [r.widthMinCm, r.widthMaxCm],
      [r.depthMinCm, r.depthMaxCm],
      [r.heightMinCm, r.heightMaxCm],
    ];
    if (
      !cm.every(
        (axis, i) =>
          Number.isFinite(axis) && axis >= limits[i]![0]! * 0.75 && axis <= limits[i]![1]! * 1.25,
      )
    )
      return [];
    const bounds = [b.w, b.d, b.h];
    if (
      !axes.every(
        (axis, i) =>
          Number.isFinite(axis) && axis > 0 && Number.isFinite(bounds[i]) && bounds[i]! > 0,
      )
    )
      return [];
    const ratios = axes.flatMap((axis, i) =>
      axis < 0.05 && bounds[i]! < 0.05 ? [] : [axis / bounds[i]!],
    );
    if (!ratios.every((ratio) => Number.isFinite(ratio) && ratio >= 0.6 && ratio <= 1.67))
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
