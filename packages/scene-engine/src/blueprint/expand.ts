/**
 * OC-01 — blueprint parts → primitive instances. `fronts` grids become door and drawer boxes with their handles,
 * `repeat` and `mirror` become copies. Order is stable: boxes, cylinders, fronts, each in authored order.
 */
import type { Blueprint, BlueprintFronts, Mirror, BlueprintRole } from './contracts';
import type { Point3 } from './primitives';

export type Instance =
  | {
      kind: 'box';
      part: string;
      role: BlueprintRole;
      min: Point3;
      max: Point3;
      bevel: number;
      material: string;
      photo: boolean;
    }
  | {
      kind: 'frustum';
      part: string;
      role: BlueprintRole;
      from: Point3;
      to: Point3;
      radiusFrom: number;
      radiusTo: number;
      sides: number;
      section: 'round' | 'square';
      material: string;
    };

/** Handle geometry in metres. */
export const HANDLE = {
  barRadius: 0.005,
  standoffRadius: 0.004,
  standoff: 0.03,
  defaultLength: 0.16,
  /** Distance of a door handle from the door's opening edge. */
  edgeInset: 0.04,
  /** A tall door carries its handle at this height above the floor instead of at mid-height. */
  tallDoor: 1.4,
  tallDoorHeight: 1.05,
  knobLength: 0.022,
  knobNeck: 0.008,
  knobHead: 0.014,
  sides: 8,
} as const;

const CYLINDER_SIDES = 20;

const offset = (p: Point3, step: Point3, times: number): Point3 => [p[0] + step[0] * times, p[1] + step[1] * times, p[2] + step[2] * times];

/** The sign patterns a mirror adds on top of the original, as [x, z] factors. */
function mirrorFactors(mirror: Mirror): (readonly [1 | -1, 1 | -1])[] {
  const out: (readonly [1 | -1, 1 | -1])[] = [[1, 1]];
  if (mirror === 'x' || mirror === 'xz') out.push([-1, 1]);
  if (mirror === 'z' || mirror === 'xz') out.push([1, -1]);
  if (mirror === 'xz') out.push([-1, -1]);
  return out;
}

function mirrorBox(min: Point3, max: Point3, sx: 1 | -1, sz: 1 | -1): { min: Point3; max: Point3 } {
  const x = sx > 0 ? ([min[0], max[0]] as const) : ([-max[0], -min[0]] as const);
  const z = sz > 0 ? ([min[2], max[2]] as const) : ([-max[2], -min[2]] as const);
  return { min: [x[0], min[1], z[0]], max: [x[1], max[1], z[1]] };
}

const sameV3 = (a: Point3, b: Point3) => Math.abs(a[0] - b[0]) < 1e-6 && Math.abs(a[1] - b[1]) < 1e-6 && Math.abs(a[2] - b[2]) < 1e-6;

/** Columns or rows of a `fronts` region: `[start, end]` of each cell, with `gap` between neighbours. */
export function frontsGridLines(start: number, end: number, weightList: readonly number[], gap: number): [number, number][] {
  const total = end - start;
  const usable = Math.max(0, total - gap * (weightList.length - 1));
  const sum = weightList.reduce((n, w) => n + w, 0);
  const out: [number, number][] = [];
  let cursor = start;
  for (const weight of weightList) {
    const size = (usable * weight) / sum;
    out.push([cursor, cursor + size]);
    cursor += size + gap;
  }
  return out;
}

/** Which edge of a door carries the handle when the blueprint says `auto`: doors pair up from the left. */
export function autoHandleSide(kind: 'door' | 'drawer', column: number, columns: number): 'left' | 'right' | 'center' {
  if (kind === 'drawer') return 'center';
  if (columns === 1) return 'right';
  if (column === columns - 1 && column % 2 === 0) return 'left';
  return column % 2 === 0 ? 'right' : 'left';
}

function frontsInstances(fronts: BlueprintFronts): Instance[] {
  const out: Instance[] = [];
  const [x0, x1] = fronts.x[0] <= fronts.x[1] ? fronts.x : [fronts.x[1], fronts.x[0]];
  const [y0, y1] = fronts.y[0] <= fronts.y[1] ? fronts.y : [fronts.y[1], fronts.y[0]];
  const columns = frontsGridLines(x0, x1, fronts.columns, fronts.gap);
  const rows = frontsGridLines(y0, y1, fronts.rows, fronts.gap);
  const handles: Instance[] = [];
  rows.forEach(([cy0, cy1], row) => {
    columns.forEach(([cx0, cx1], column) => {
      const cell = fronts.cells.find((c) => c.column === column && c.row === row);
      const kind = cell?.kind ?? fronts.kind;
      if (kind === 'open') return;
      const part = `${fronts.id}.${column}.${row}`;
      out.push({
        kind: 'box',
        part,
        role: kind,
        min: [cx0, cy0, fronts.zFront - fronts.thickness],
        max: [cx1, cy1, fronts.zFront],
        bevel: 0,
        material: cell?.material ?? fronts.material,
        photo: fronts.photo,
      });
      if (fronts.handle.kind === 'none') return;
      const side =
        cell?.handleSide ?? (fronts.handle.side === 'auto' ? autoHandleSide(kind, column, columns.length) : fronts.handle.side);
      const width = cx1 - cx0;
      const height = cy1 - cy0;
      const inset = Math.min(HANDLE.edgeInset, width / 2);
      const edge = side === 'left' ? cx0 + inset : side === 'right' ? cx1 - inset : (cx0 + cx1) / 2;
      const mid = (cy0 + cy1) / 2;
      const grip = kind === 'door' && height > HANDLE.tallDoor && HANDLE.tallDoorHeight > cy0 && HANDLE.tallDoorHeight < cy1 ? HANDLE.tallDoorHeight : mid;
      const handle = { part: `${part}.handle`, role: 'handle' as const, section: 'round' as const, material: fronts.handle.material };
      if (fronts.handle.kind === 'knob') {
        handles.push({
          kind: 'frustum',
          ...handle,
          from: [edge, grip, fronts.zFront],
          to: [edge, grip, fronts.zFront + HANDLE.knobLength],
          radiusFrom: HANDLE.knobNeck,
          radiusTo: HANDLE.knobHead,
          sides: HANDLE.sides,
        });
        return;
      }
      // A bar stands off the front on two posts: vertical on a door, horizontal on a drawer.
      const vertical = kind === 'door';
      const span = vertical ? height : width;
      const length = Math.min(fronts.handle.length > 0 ? fronts.handle.length : HANDLE.defaultLength, span * 0.8);
      const z = fronts.zFront + HANDLE.standoff;
      // The whole bar stays on its own front: a drawer bar at an edge starts at the inset, it is not centred on it.
      const within = (centre: number, low: number, high: number) => (high - low < length ? (low + high) / 2 : Math.max(low + length / 2, Math.min(high - length / 2, centre)));
      const x = vertical ? edge : within(side === 'left' ? edge + length / 2 : side === 'right' ? edge - length / 2 : edge, cx0, cx1);
      const y = vertical ? within(grip, cy0, cy1) : grip;
      const along = (t: number, depth: number): Point3 => (vertical ? [x, y + t, depth] : [x + t, y, depth]);
      handles.push({
        kind: 'frustum',
        ...handle,
        from: along(-length / 2, z),
        to: along(length / 2, z),
        radiusFrom: HANDLE.barRadius,
        radiusTo: HANDLE.barRadius,
        sides: HANDLE.sides,
      });
      for (const t of [-1, 1]) {
        const post = t * Math.max(0, length / 2 - 0.015);
        handles.push({
          kind: 'frustum',
          ...handle,
          from: along(post, fronts.zFront),
          to: along(post, z),
          radiusFrom: HANDLE.standoffRadius,
          radiusTo: HANDLE.standoffRadius,
          sides: HANDLE.sides,
        });
      }
    });
  });
  return [...out, ...handles];
}

/** Every primitive instance of a blueprint, before clamping and limits. */
export function expandBlueprint(blueprint: Blueprint): Instance[] {
  const out: Instance[] = [];
  for (const box of blueprint.boxes) {
    // Corners may arrive in any order; a box is its extent.
    const lo: Point3 = [Math.min(box.min[0], box.max[0]), Math.min(box.min[1], box.max[1]), Math.min(box.min[2], box.max[2])];
    const hi: Point3 = [Math.max(box.min[0], box.max[0]), Math.max(box.min[1], box.max[1]), Math.max(box.min[2], box.max[2])];
    for (let i = 0; i < box.repeat.count; i++) {
      const min = offset(lo, box.repeat.step, i);
      const max = offset(hi, box.repeat.step, i);
      const seen: { min: Point3; max: Point3 }[] = [];
      for (const [sx, sz] of mirrorFactors(box.mirror)) {
        const copy = mirrorBox(min, max, sx, sz);
        // A part that straddles a mirror plane symmetrically is its own mirror image.
        if (seen.some((other) => sameV3(other.min, copy.min) && sameV3(other.max, copy.max))) continue;
        seen.push(copy);
        out.push({
          kind: 'box',
          part: box.id,
          role: box.role,
          ...copy,
          bevel: box.bevel,
          material: box.material,
          photo: box.photo,
        });
      }
    }
  }
  for (const cylinder of blueprint.cylinders) {
    for (let i = 0; i < cylinder.repeat.count; i++) {
      const from = offset(cylinder.from, cylinder.repeat.step, i);
      const to = offset(cylinder.to, cylinder.repeat.step, i);
      const seen: { from: Point3; to: Point3 }[] = [];
      for (const [sx, sz] of mirrorFactors(cylinder.mirror)) {
        const copy = {
          from: [from[0] * sx, from[1], from[2] * sz] as Point3,
          to: [to[0] * sx, to[1], to[2] * sz] as Point3,
        };
        if (seen.some((other) => sameV3(other.from, copy.from) && sameV3(other.to, copy.to))) continue;
        seen.push(copy);
        out.push({
          kind: 'frustum',
          part: cylinder.id,
          role: cylinder.role,
          ...copy,
          radiusFrom: cylinder.radiusFrom,
          radiusTo: cylinder.radiusTo,
          sides: CYLINDER_SIDES,
          section: cylinder.section,
          material: cylinder.material,
        });
      }
    }
  }
  for (const fronts of blueprint.fronts) out.push(...frontsInstances(fronts));
  return out;
}
