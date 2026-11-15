/**
 * OC-01 — blueprint parts → primitive instances. `fronts` grids become door and drawer boxes with their handles,
 * `repeat` and `mirror` become copies. Order is stable: boxes, cylinders, fronts, each in authored order.
 *
 * A front is one slab unless it has a frame or recesses: then it is cut into rectangles that share the slab's back and
 * differ in how far their face stands back and in material (a frame around a glass panel, a routed band, a grip).
 */
import { BLUEPRINT_LIMITS, type Blueprint, type BlueprintFronts, type Mirror, type BlueprintRole } from './contracts';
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
      /** One of the pieces a front is cut into. Pieces of one front tile it, so two of them are never one part written twice. */
      cut?: boolean;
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
  /** An edge profile: a flat pull that stands off the opening edge of a door. */
  profileWidth: 0.012,
  profileDepth: 0.025,
  profileInset: 0.008,
  profileDefaultLength: 0.3,
} as const;

/** How far the panel of a framed front stands back from its frame. */
export const FRAME_RECESS = 0.003;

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

interface FrontPiece {
  x: [number, number];
  y: [number, number];
  /** How far the face of this piece stands back from the front plane. */
  setback: number;
  material: string;
}

const GRID_EPSILON = 1e-6;

/**
 * One front as the rectangles its frame and recesses cut it into. A recess is measured from the surface it is cut into:
 * the frame's face on the frame, the panel's face on the panel. Where recesses overlap the deepest wins, and the last
 * material named at a spot is the one seen there. Neighbours that are alike are merged, so a plain front is one piece,
 * a framed one five.
 *
 * No piece is thinner than `minSize`: an edge that close to a line already cut lies on that line, and one within
 * `frontEdgeSnap` of the front's own edge lies on the edge (fronts are sized by the grid, so their edges are rarely on
 * the millimetre a recess was written at).
 */
export function frontPieces(
  cell: { x: [number, number]; y: [number, number] },
  material: string,
  thickness: number,
  frame: BlueprintFronts['frame'],
  recesses: BlueprintFronts['recesses'],
): FrontPiece[] {
  const [cx0, cx1] = cell.x;
  const [cy0, cy1] = cell.y;
  const deepest = Math.max(0, thickness - BLUEPRINT_LIMITS.minFrontThickness);
  interface Region {
    x: [number, number];
    y: [number, number];
    /** The frame's panel sets its area back; a recess adds its depth to what is there. */
    panel: boolean;
    depth: number;
    material: string | null;
  }
  const regions: Region[] = [];
  const framed = frame !== null && frame.width * 2 <= Math.min(cx1 - cx0, cy1 - cy0) - BLUEPRINT_LIMITS.minSize;
  if (framed) {
    regions.push({ x: [cx0 + frame.width, cx1 - frame.width], y: [cy0 + frame.width, cy1 - frame.width], panel: true, depth: FRAME_RECESS, material });
  }
  for (const recess of recesses) {
    const x: [number, number] = [Math.max(cx0, Math.min(recess.x[0], recess.x[1])), Math.min(cx1, Math.max(recess.x[0], recess.x[1]))];
    const y: [number, number] = [Math.max(cy0, Math.min(recess.y[0], recess.y[1])), Math.min(cy1, Math.max(recess.y[0], recess.y[1]))];
    if (x[1] - x[0] < BLUEPRINT_LIMITS.minSize || y[1] - y[0] < BLUEPRINT_LIMITS.minSize) continue;
    regions.push({ x, y, panel: false, depth: recess.depth, material: recess.material });
  }
  const base = framed ? frame.material : material;

  // The cut lines along one axis. Region edges are moved onto the line they are meant to share, so that no sliver is cut.
  const lines = (low: number, high: number, pick: (r: Region) => [number, number]): number[] => {
    const kept = [low, high];
    const place = (value: number): number => {
      if (value - low < BLUEPRINT_LIMITS.frontEdgeSnap) return low;
      if (high - value < BLUEPRINT_LIMITS.frontEdgeSnap) return high;
      const near = kept.find((line) => Math.abs(line - value) < BLUEPRINT_LIMITS.minSize);
      if (near !== undefined) return near;
      kept.push(value);
      return value;
    };
    for (const region of regions) {
      const span = pick(region);
      span[0] = place(span[0]);
      span[1] = place(span[1]);
    }
    return kept.sort((a, b) => a - b);
  };
  const xs = lines(cx0, cx1, (r) => r.x);
  const ys = lines(cy0, cy1, (r) => r.y);
  if (xs.length === 2 && ys.length === 2 && !regions.some((r) => r.x[1] > r.x[0] && r.y[1] > r.y[0])) {
    return [{ x: [cx0, cx1], y: [cy0, cy1], setback: 0, material: base }];
  }
  // Rows of runs: alike neighbours in a row become one run, alike runs in consecutive rows one piece.
  let open: FrontPiece[] = [];
  const done: FrontPiece[] = [];
  for (let j = 0; j + 1 < ys.length; j++) {
    const row: FrontPiece[] = [];
    for (let i = 0; i + 1 < xs.length; i++) {
      const mx = (xs[i]! + xs[i + 1]!) / 2;
      const my = (ys[j]! + ys[j + 1]!) / 2;
      let panel = 0;
      let sunk = 0;
      let surface = base;
      for (const region of regions) {
        if (mx < region.x[0] || mx > region.x[1] || my < region.y[0] || my > region.y[1]) continue;
        if (region.panel) panel = region.depth;
        else sunk = Math.max(sunk, region.depth);
        if (region.material !== null) surface = region.material;
      }
      const setback = Math.min(panel + sunk, deepest);
      const last = row[row.length - 1];
      if (last && last.setback === setback && last.material === surface) last.x[1] = xs[i + 1]!;
      else row.push({ x: [xs[i]!, xs[i + 1]!], y: [ys[j]!, ys[j + 1]!], setback, material: surface });
    }
    const next: FrontPiece[] = [];
    for (const run of row) {
      const above = open.find(
        (piece) => piece.setback === run.setback && piece.material === run.material && Math.abs(piece.x[0] - run.x[0]) < GRID_EPSILON && Math.abs(piece.x[1] - run.x[1]) < GRID_EPSILON,
      );
      if (above) {
        above.y[1] = run.y[1];
        next.push(above);
      } else {
        next.push(run);
      }
    }
    for (const piece of open) if (!next.includes(piece)) done.push(piece);
    open = next;
  }
  return [...done, ...open];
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
      // The pieces of one front share its part id: they are one part to every later check.
      const surface = cell?.material ?? fronts.material;
      const pieces = frontPieces({ x: [cx0, cx1], y: [cy0, cy1] }, surface, fronts.thickness, fronts.frame, fronts.recesses);
      for (const piece of pieces) {
        out.push({
          kind: 'box',
          part,
          role: kind,
          min: [piece.x[0], piece.y[0], fronts.zFront - fronts.thickness],
          max: [piece.x[1], piece.y[1], fronts.zFront - piece.setback],
          bevel: 0,
          material: piece.material,
          // The photo belongs to the front's own surface: a frame or a grip cup in another material never shows it.
          photo: fronts.photo && piece.material === surface,
          ...(pieces.length > 1 ? { cut: true } : {}),
        });
      }
      if (fronts.handle.kind === 'none') return;
      const side =
        cell?.handleSide ?? (fronts.handle.side === 'auto' ? autoHandleSide(kind, column, columns.length) : fronts.handle.side);
      const width = cx1 - cx0;
      const height = cy1 - cy0;
      const inset = Math.min(HANDLE.edgeInset, width / 2);
      const edge = side === 'left' ? cx0 + inset : side === 'right' ? cx1 - inset : (cx0 + cx1) / 2;
      const mid = (cy0 + cy1) / 2;
      const asked = fronts.handle.height;
      const grip =
        kind === 'door' && asked > 0 && asked > cy0 && asked < cy1
          ? asked
          : kind === 'door' && height > HANDLE.tallDoor && HANDLE.tallDoorHeight > cy0 && HANDLE.tallDoorHeight < cy1
            ? HANDLE.tallDoorHeight
            : mid;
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
      const profile = fronts.handle.kind === 'edge';
      const length = Math.min(fronts.handle.length > 0 ? fronts.handle.length : profile ? HANDLE.profileDefaultLength : HANDLE.defaultLength, span * 0.8);
      const z = fronts.zFront + HANDLE.standoff;
      // The whole bar stays on its own front: a drawer bar at an edge starts at the inset, it is not centred on it.
      const within = (centre: number, low: number, high: number) => (high - low < length ? (low + high) / 2 : Math.max(low + length / 2, Math.min(high - length / 2, centre)));
      if (profile) {
        // A flat pull on the opening edge of a door, or along the top edge of a drawer front. It is rooted inside the
        // front, just clear of its back, so it never hovers over a panel that stands back from its frame.
        const root = fronts.zFront - fronts.thickness + BLUEPRINT_LIMITS.minSize;
        const half = HANDLE.profileWidth / 2;
        const inset = Math.min(HANDLE.profileInset + half, (vertical ? width : height) / 2);
        const box = (min: Point3, max: Point3) =>
          handles.push({ kind: 'box', part: `${part}.handle`, role: 'handle', min, max, bevel: 0, material: fronts.handle.material, photo: false });
        if (vertical) {
          const x = side === 'left' ? cx0 + inset : side === 'right' ? cx1 - inset : (cx0 + cx1) / 2;
          const y = within(grip, cy0, cy1);
          box([x - half, y - length / 2, root], [x + half, y + length / 2, fronts.zFront + HANDLE.profileDepth]);
        } else {
          const x = within(side === 'left' ? cx0 + HANDLE.profileInset + length / 2 : side === 'right' ? cx1 - HANDLE.profileInset - length / 2 : (cx0 + cx1) / 2, cx0, cx1);
          const y = cy1 - inset;
          box([x - length / 2, y - half, root], [x + length / 2, y + half, fronts.zFront + HANDLE.profileDepth]);
        }
        return;
      }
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
