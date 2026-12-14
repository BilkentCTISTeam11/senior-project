import type { PlanEntity, PlanPoint } from './planDrawing';
import { planTextWidth } from './planTextMetrics';

/**
 * PRO-V1-4 (docs/tasks/pro/PRO-V1-4-pdf-sheet.md D7, R4, R8): the drawn parts of a dimension and the box of a text, shared by the DXF
 * writer, the paper sheet and its extents so the three never disagree. Pure; drawing frame (mm, y down).
 */

/** Descender below the baseline as a share of the cap height: Liberation Sans / Arial descend 434 units (0.21 em) and the cap
 *  height is 1409 units, so 434 / 1409 ≈ 0.31 of a plan text height (which is read as the cap height, see planTextMetrics). */
export const PLAN_TEXT_DESCENDER = 434 / 1409;
/** Extension lines run this far past the dimension line, as a share of the dimension text height (50 mm at 1/50). */
export const PLAN_DIM_OVERSHOOT = 0.4;
/** Full length of the 45° architectural tick, as a share of the dimension text height (100 mm at 1/50, 2 mm plotted). */
export const PLAN_DIM_TICK = 0.8;

/** A text to measure: `size` is the cap height (the plan's TEXT height), `rotation` radians in the y-down frame. */
export interface PlanTextBoxInput {
  at: PlanPoint;
  size: number;
  text: string;
  anchor: 'start' | 'middle';
  rotation: number;
}

/**
 * The four corners of a text's box: advance width from `planTextWidth`, from the cap top down to `PLAN_TEXT_DESCENDER` below the
 * baseline, turned about the anchor point (the baseline's start or middle).
 */
export function planTextBox(t: PlanTextBoxInput): PlanPoint[] {
  const w = planTextWidth(t.text, t.size);
  const x0 = t.anchor === 'middle' ? -w / 2 : 0;
  const c = Math.cos(t.rotation), s = Math.sin(t.rotation);
  // Local frame: x along the baseline, y DOWN the glyphs (cap top at -size), so the y-down rotation matrix applies unchanged.
  return ([[x0, PLAN_TEXT_DESCENDER * t.size], [x0 + w, PLAN_TEXT_DESCENDER * t.size], [x0 + w, -t.size], [x0, -t.size]] as PlanPoint[])
    .map(([x, y]) => [t.at[0] + x * c - y * s, t.at[1] + x * s + y * c] as PlanPoint);
}

/** Readable from the bottom or the right of the sheet (ISO 129): the baseline points right, or up the page for a vertical edge. */
export function dimensionTextAngle(angle: number): number {
  let a = angle;
  while (a >= Math.PI / 2 - 1e-9) a -= Math.PI;
  while (a < -Math.PI / 2 - 1e-9) a += Math.PI;
  return a;
}

type PlanDimension = Extract<PlanEntity, { kind: 'dimension' }>;
export interface PlanDimensionGeometry {
  /** From each measured point (on the face) to `PLAN_DIM_OVERSHOOT`·height past the dimension line. */
  extension: [[PlanPoint, PlanPoint], [PlanPoint, PlanPoint]];
  line: [PlanPoint, PlanPoint];
  /** 45° slashes centred on the two ends of the dimension line. */
  ticks: [[PlanPoint, PlanPoint], [PlanPoint, PlanPoint]];
  text: PlanTextBoxInput;
}

/**
 * The drawn parts of a dimension. With u = (b − a)/|b − a| and n = (−u.y, u.x), the dimension line runs from a + offset·n to
 * b + offset·n. The text is centred on the edge and its whole box (cap height plus descender) is centred halfway between the face
 * and the dimension line, so at 200 mm and 125 mm it spans about 24–176 mm from the face whichever way it reads (R4).
 */
export function dimensionGeometry(e: PlanDimension): PlanDimensionGeometry {
  const dx = e.b[0] - e.a[0], dy = e.b[1] - e.a[1];
  const L = Math.hypot(dx, dy) || 1;
  const u: PlanPoint = [dx / L, dy / L];
  const n: PlanPoint = [-u[1], u[0]];
  const side = e.offset < 0 ? -1 : 1;
  const nn: PlanPoint = [n[0] * side, n[1] * side];
  const off = Math.abs(e.offset);
  const at = (p: PlanPoint, along: PlanPoint, k: number): PlanPoint => [p[0] + along[0] * k, p[1] + along[1] * k];
  const l0 = at(e.a, nn, off), l1 = at(e.b, nn, off);
  const reach = off + PLAN_DIM_OVERSHOOT * e.height;
  const diag: PlanPoint = [(u[0] + nn[0]) / Math.SQRT2, (u[1] + nn[1]) / Math.SQRT2];
  const half = (PLAN_DIM_TICK * e.height) / 2;
  const tick = (p: PlanPoint): [PlanPoint, PlanPoint] => [at(p, diag, -half), at(p, diag, half)];
  const rotation = dimensionTextAngle(Math.atan2(u[1], u[0]));
  const up: PlanPoint = [Math.sin(rotation), -Math.cos(rotation)];
  const mid: PlanPoint = [(e.a[0] + e.b[0]) / 2, (e.a[1] + e.b[1]) / 2];
  const centre = at(mid, nn, off / 2);
  // The box runs from DESCENDER below the baseline to the cap top: its middle is (1 − DESCENDER)/2 of the height above the baseline.
  const baseline = at(centre, up, (-(1 - PLAN_TEXT_DESCENDER) / 2) * e.height);
  return {
    extension: [[e.a, at(e.a, nn, reach)], [e.b, at(e.b, nn, reach)]],
    line: [l0, l1],
    ticks: [tick(l0), tick(l1)],
    text: { at: baseline, size: e.height, text: e.text, anchor: 'middle', rotation },
  };
}
