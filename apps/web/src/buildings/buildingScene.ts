import {
  northDirection,
  outlineCentroid,
  type BuildingLevelInput,
  type BuildingMassing,
  type BuildingMassingInput,
  type MassingUnit,
  type MassingUnitLevel as EngineUnitLevel,
  type MultiPoly2,
} from '@keyif/scene-engine';
import { labelSize, visibleLabelIds, type LabelBox } from '../rooms/overviewLabels';
import { AZIMUTH, ELEVATION, FOV, type CameraFrame, type DollhouseFrame } from '../rooms/dollhouseView';
import type { MassingBody, MassingUnitLevel } from './buildings.api';

/**
 * P3-8a Rev 3 R3-6: the pure part of the 3D building view (no three, no DOM): the body -> engine conversion, level isolation, bounds,
 * camera frames, the ground and north arrow, and the unit labels' overlap rule. The engine (`buildingMassing`, `buildingMeshes`) does
 * the geometry; the view only draws what these helpers and the engine give it.
 */

// ───────────────────────────── the body -> engine conversion ─────────────────────────────

const finite = (...v: number[]): boolean => v.every(Number.isFinite);

/** A ring needs three finite points; an outer ring that fails drops its polygon, a hole that fails is dropped alone. */
function toMulti(raw: MassingUnitLevel['outline']): MultiPoly2 | null {
  const polys: MultiPoly2 = [];
  for (const poly of raw ?? []) {
    const rings = (poly ?? []).map((ring) => (Array.isArray(ring) && ring.length >= 3 && ring.every((p) => Array.isArray(p) && p.length >= 2 && finite(p[0]!, p[1]!)) ? ring.map((p) => [p[0]!, p[1]!] as [number, number]) : null));
    if (rings.length === 0 || rings[0] === null) continue;
    polys.push(rings.filter((r): r is [number, number][] => r !== null));
  }
  return polys.length > 0 ? polys : null;
}

/**
 * THE conversion of one unit level (tested with `by` != 0): the body's `floorY` and `topY` are BUILDING-frame heights that already
 * include `by` (`massingUnitOf`/`massingBody` in apps/api add it once), while the engine's `MassingUnitLevel.floorY` is the HOME-frame
 * floor WITHOUT `by` (the engine adds `by` again: `y0 = by + floorY`). So `floorY_engine = floorY - by` and the ceiling is the
 * difference `topY - floorY` (`by` cancels). Passing `floorY` through unchanged would lift every prism by `by`.
 * Null for a bad outline, a non-finite number or a non-positive height: that level is not drawn.
 */
export function unitLevelToEngine(by: number, level: MassingUnitLevel): EngineUnitLevel | null {
  if (!finite(by, level.floorY, level.topY)) return null;
  const maxCeiling = level.topY - level.floorY;
  const outline = toMulti(level.outline);
  if (!(maxCeiling > 0) || !outline) return null;
  return { levelId: level.levelId, outline, floorY: level.floorY - by, maxCeiling };
}

/** The engine's input of `buildingMassing` for a massing body (warnings stay in the body: the view shows the API's, it never recomputes them). */
export function massingToEngine(body: MassingBody): BuildingMassingInput {
  const levels: BuildingLevelInput[] = body.levels.map((l) => ({ id: l.id, kind: l.kind, sortOrder: l.sortOrder, elevation: l.elevation }));
  const units: MassingUnit[] = body.units.map((u) => ({
    homeId: u.homeId,
    kind: u.kind,
    unitNo: u.unitNo,
    name: u.name,
    placement: u.placement && finite(u.placement.bx, u.placement.bz, u.placement.bRotationY) ? { bx: u.placement.bx, bz: u.placement.bz, bRotationY: u.placement.bRotationY } : null,
    by: u.by,
    levels: u.levels.flatMap((l) => {
      const e = unitLevelToEngine(u.by, l);
      return e ? [e] : [];
    }),
  }));
  return { levels, units };
}

/** Prisms the view will draw; zero means the empty state (a placed unit without a usable level draws nothing). */
export const massingPrismCount = (massing: BuildingMassing): number => massing.levels.reduce((s, l) => s + l.prisms.length, 0);

// ───────────────────────────── level isolation ─────────────────────────────

/** `upTo`: the chosen level and the ones below; `only`: that level alone. `levelId: null` = all levels. */
export type LevelMode = 'upTo' | 'only';
export interface LevelFilter {
  levelId: string | null;
  mode: LevelMode;
}
export const ALL_LEVELS: LevelFilter = { levelId: null, mode: 'upTo' };

/** Indexes (into the bottom-to-top level list) of the levels to draw; a level that no longer exists falls back to all of them. */
export function shownLevelIndexes(levelIds: readonly string[], filter: LevelFilter): Set<number> {
  const at = filter.levelId === null ? -1 : levelIds.indexOf(filter.levelId);
  const out = new Set<number>();
  levelIds.forEach((_, i) => {
    if (at < 0 || (filter.mode === 'only' ? i === at : i <= at)) out.add(i);
  });
  return out;
}

// ───────────────────────────── bounds, camera, ground ─────────────────────────────

export interface Bounds3 {
  min: [number, number, number];
  max: [number, number, number];
}

/**
 * The box of the drawn prisms (their outer faces and heights) of the whole building, with the slabs and roof, or of one unit
 * (`homeId`: its own prisms only). Null when there is nothing.
 */
export function massingBounds(massing: BuildingMassing, opts: { homeId?: string } = {}): Bounds3 | null {
  const min: [number, number, number] = [Infinity, Infinity, Infinity];
  const max: [number, number, number] = [-Infinity, -Infinity, -Infinity];
  const grow = (x: number, y: number, z: number) => {
    if (x < min[0]) min[0] = x;
    if (y < min[1]) min[1] = y;
    if (z < min[2]) min[2] = z;
    if (x > max[0]) max[0] = x;
    if (y > max[1]) max[1] = y;
    if (z > max[2]) max[2] = z;
  };
  for (const level of massing.levels) {
    const prisms = opts.homeId === undefined ? level.prisms : level.prisms.filter((p) => p.homeId === opts.homeId);
    if (prisms.length === 0) continue;
    for (const p of prisms) for (const poly of p.grown) for (const [x, z] of poly[0] ?? []) { grow(x, p.y0, z); grow(x, p.y1, z); }
    if (opts.homeId === undefined) {
      for (const poly of level.shell) for (const [x, z] of poly[0] ?? []) { grow(x, level.slab.y0, z); if (level.roof) grow(x, level.roof.y1, z); }
    }
  }
  return min.every(Number.isFinite) ? { min, max } : null;
}

const centreOf = (b: Bounds3): [number, number, number] => [(b.min[0] + b.max[0]) / 2, (b.min[1] + b.max[1]) / 2, (b.min[2] + b.max[2]) / 2];
const radiusOf = (b: Bounds3): number => Math.max(1, Math.hypot(b.max[0] - b.min[0], b.max[1] - b.min[1], b.max[2] - b.min[2]) / 2);

/** The sphere around the box, the input of `isometricPosition` (the default view of the building). */
export const frameOfBounds = (b: Bounds3): DollhouseFrame => ({ target: centreOf(b), radius: radiusOf(b) });

/**
 * Where the camera goes when a unit is picked: looking at the middle of the unit's box from the direction it is looked at now, at
 * the distance where the unit fills the view (`FOV`, a little air around it). A camera on its target takes the default 45 degree view.
 */
export function unitFlyFrame(b: Bounds3, current: CameraFrame, fov: number = FOV): CameraFrame {
  const target = centreOf(b);
  const distance = Math.max(3, (radiusOf(b) / Math.sin((fov * Math.PI) / 360)) * 1.15);
  let d = [current.position[0] - current.target[0], current.position[1] - current.target[1], current.position[2] - current.target[2]];
  let len = Math.hypot(...d);
  if (!(len > 1e-6) || !d.every(Number.isFinite)) {
    d = [Math.sin(AZIMUTH) * Math.cos(ELEVATION), Math.sin(ELEVATION), Math.cos(AZIMUTH) * Math.cos(ELEVATION)];
    len = 1;
  }
  return { target, position: [target[0] + (d[0]! / len) * distance, target[1] + (d[1]! / len) * distance, target[2] + (d[2]! / len) * distance] };
}

/** The ground plane: just under the lowest slab so it never cuts a basement, and large enough that its edge is not in view. */
export function groundOf(b: Bounds3): { y: number; size: number; cx: number; cz: number } {
  const span = Math.max(b.max[0] - b.min[0], b.max[2] - b.min[2]);
  return { y: b.min[1] - 0.02, size: Math.max(40, span * 4), cx: (b.min[0] + b.max[0]) / 2, cz: (b.min[2] + b.max[2]) / 2 };
}

export interface NorthArrow {
  /** xyz triples. */
  positions: Float32Array;
  indices: Uint32Array;
  /** Middle of the arrow and its length (the tip is `centre + northDirection * length / 2`). */
  centre: [number, number, number];
  length: number;
}

/**
 * A flat arrow on the ground beside the building (clear of its box), pointing along the engine's `northDirection` (radians,
 * counter-clockwise in plan view from plan-up, -z): one shaft rectangle and one head triangle, facing up (draw it double-sided).
 */
export function northArrowMesh(b: Bounds3, angle: number): NorthArrow {
  const g = groundOf(b);
  const span = Math.max(b.max[0] - b.min[0], b.max[2] - b.min[2]);
  const length = Math.max(3, span * 0.18);
  const offset = length * 0.75 + 1;
  const centre: [number, number, number] = [b.max[0] + offset, g.y + 0.03, b.min[2] - offset];
  const [dx, dz] = northDirection(angle);
  const px = -dz, pz = dx; // perpendicular on the plan
  const at = (u: number, v: number): [number, number, number] => [centre[0] + dx * u + px * v, centre[1], centre[2] + dz * u + pz * v];
  const half = length / 2, headBase = half - length * 0.35, head = length * 0.2, shaft = length * 0.07;
  const verts = [at(half, 0), at(headBase, head), at(headBase, -head), at(headBase, shaft), at(headBase, -shaft), at(-half, shaft), at(-half, -shaft)];
  return {
    positions: Float32Array.from(verts.flat()),
    indices: Uint32Array.from([0, 1, 2, 3, 5, 6, 3, 6, 4]),
    centre,
    length,
  };
}

// ───────────────────────────── unit labels ─────────────────────────────

export interface LabelAnchor {
  homeId: string;
  text: string;
  /** Building frame, on top of the unit's prism. */
  x: number;
  y: number;
  z: number;
  /** Footprint area: the larger unit keeps its label when two overlap on screen. */
  weight: number;
}

const ringArea = (ring: readonly (readonly [number, number])[]): number => {
  let s = 0;
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i]!, b = ring[(i + 1) % ring.length]!;
    s += a[0] * b[1] - b[0] * a[1];
  }
  return Math.abs(s) / 2;
};

/** One anchor per unit of the level at `levelIndex` (bottom to top): the area centroid of its inner outline, on top of the prism. */
export function labelAnchors(massing: BuildingMassing, levelIndex: number, textOf: (homeId: string) => string): LabelAnchor[] {
  const level = massing.levels[levelIndex];
  if (!level) return [];
  return level.prisms.flatMap((p): LabelAnchor[] => {
    const c = outlineCentroid(p.outline);
    if (!c) return [];
    const weight = p.outline.reduce((s, poly) => s + poly.reduce((a, ring, i) => a + (i === 0 ? 1 : -1) * ringArea(ring), 0), 0);
    return [{ homeId: p.homeId, text: textOf(p.homeId), x: c[0], y: p.y1 + 0.05, z: c[1], weight }];
  });
}

export interface ScreenPoint {
  x: number;
  y: number;
  /** False for a point behind the camera. */
  visible: boolean;
}

/** The labels that stay on screen at one camera pose: inside the view, in front of the camera, and not covered by a larger unit's label (`visibleLabelIds`). */
export function layoutLabels(anchors: readonly LabelAnchor[], project: (a: LabelAnchor) => ScreenPoint, view: { w: number; h: number }): { homeId: string; text: string; x: number; y: number }[] {
  const boxes: (LabelBox & { text: string })[] = [];
  for (const a of anchors) {
    const p = project(a);
    if (!p.visible || p.x < 0 || p.y < 0 || p.x > view.w || p.y > view.h) continue;
    const size = labelSize(a.text.length);
    boxes.push({ id: a.homeId, text: a.text, x: p.x, y: p.y, w: size.w, h: size.h, weight: a.weight });
  }
  const keep = visibleLabelIds(boxes);
  return boxes.filter((b) => keep.has(b.id)).map((b) => ({ homeId: b.id, text: b.text, x: b.x, y: b.y }));
}
