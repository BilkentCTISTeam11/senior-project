import type { ProductCaptureSize, ProductCaptureTemplateId } from './depthCapture';

/**
 * OC-40 (docs/tasks/capture/OC-40-free-capture.md): what is left of the shot plan (OC-12 S4R-3). There is no plan any
 * more: the vendor photographs in any order. The template's part roles stay for the AI's calls, and the two geometry
 * helpers for the guidance.
 */

/**
 * A close-up is taken between these distances from the surface of the product's box (m; `surfaceDistance`). *Assumption* (D6).
 */
export const CLOSEUP_DISTANCE_M: readonly [number, number] = [0.15, 0.5];

/** OC-12 §20.2: the parts of each template by role (as the fit templates' in packages/photo-model/src/fit/templates.ts). */
const TEMPLATE_ROLES: Readonly<Record<ProductCaptureTemplateId, readonly string[]>> = {
  cantilever_chair: ['runner', 'bend', 'upright', 'arm', 'seat', 'back'],
  four_leg_chair: ['leg', 'seat', 'back'],
  box_cabinet: ['body', 'plinth', 'door'],
  armchair: ['leg', 'seat', 'cushion', 'back', 'arm'],
};

/** The roles of a template's parts, in the order above. */
export function templateRoles(templateId: ProductCaptureTemplateId): string[] {
  return [...TEMPLATE_ROLES[templateId]];
}

/** The camera's distance to the surface of the product's box (m), 0 inside it; the pose is in the box's own frame. */
export function surfaceDistance(pose: { azimuth: number; elevation: number; distance: number }, size: ProductCaptureSize): number {
  const r = Math.PI / 180, flat = pose.distance * Math.cos(pose.elevation * r);
  const out = (at: number, extent: number) => Math.max(0, Math.abs(at) - extent / 2);
  return Math.hypot(out(flat * Math.sin(pose.azimuth * r), size.width), out(pose.distance * Math.sin(pose.elevation * r), size.height),
    out(flat * Math.cos(pose.azimuth * r), size.depth));
}

/** The signed difference a − b of two angles in degrees, in (−180, 180]. */
export function angleDelta(a: number, b: number): number {
  const d = (((a - b) % 360) + 360) % 360;
  return d > 180 ? d - 360 : d;
}
