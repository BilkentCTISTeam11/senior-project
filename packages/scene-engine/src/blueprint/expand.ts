/**
 * OC-01 — blueprint parts → primitive instances. `fronts` grids become door and drawer boxes with their handles,
 * `repeat` and `mirror` become copies. Order is stable: boxes, cylinders, fronts, each in authored order.
 *
 * A front is one slab unless it has a frame or recesses: then it is cut into rectangles that share the slab's back and
 * differ in how far their face stands back and in material (a frame around a glass panel, a routed band, a grip).
 */
import {
  BLUEPRINT_LIMITS,
  type Blueprint,
  type BlueprintFill,
  type BlueprintFronts,
  type BlueprintIssue,
  type BlueprintRole,
  type Mirror,
} from './contracts';
import { discSides, planeAxes, ringSegments, roundExtent, type PlaneFrame, type Point3 } from './primitives';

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
      /** A cord of a panel fill whose panel was moved or shrunk to fit the declared box. */
      fitted?: boolean;
      /** UVs with U along the axis and V round it, as on a ring (cords of a panel fill). */
      alongU?: boolean;
    }
  | {
      kind: 'ring';
      part: string;
      role: BlueprintRole;
      frame: PlaneFrame;
      radius: number;
      /** Half extent along `frame.v` of an oval ring; a circle when absent. */
      radiusV?: number;
      tube: number;
      /** Radians from `frame.u` towards `frame.v`. */
      start: number;
      arc: number;
      segments: number;
      sides: number;
      material: string;
      /** Moved or shrunk to fit the declared box. */
      fitted?: boolean;
    }
  | {
      kind: 'disc';
      part: string;
      role: BlueprintRole;
      frame: PlaneFrame;
      radiusU: number;
      radiusV: number;
      thickness: number;
      /** How far each face bulges out at the centre (a lens); flat when absent. */
      dome?: number;
      sides: number;
      material: string;
      fitted?: boolean;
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

/** Sides of a cord of a panel fill: thin, so six reads round. */
export const CORD_SIDES = 6;

const reflect = (p: Point3, sx: 1 | -1, sz: 1 | -1): Point3 => [p[0] * sx, p[1], p[2] * sz];
const unitDot = (a: Point3, b: Point3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const normalOf = (frame: PlaneFrame): Point3 => [
  frame.u[1] * frame.v[2] - frame.u[2] * frame.v[1],
  frame.u[2] * frame.v[0] - frame.u[0] * frame.v[2],
  frame.u[0] * frame.v[1] - frame.u[1] * frame.v[0],
];
/** Two round parts in one place, in one plane and of one size: one of them is the other's mirror image. */
const sameRound = (a: PlaneFrame, b: PlaneFrame) => sameV3(a.centre, b.centre) && Math.abs(Math.abs(unitDot(normalOf(a), normalOf(b))) - 1) < 1e-6;

/** A round part this little outside the box is moved in without a report. */
const FIT_SLACK = 0.001;

interface RoundCopy {
  frame: PlaneFrame;
  radiusU: number;
  radiusV: number;
  fitted: boolean;
}

/**
 * Moves and, if it must, shrinks a round part so that it lies in `box`: its radii shrink (the tube, a cord and a slab's
 * thickness keep their size), then its centre moves in. Null when even a point of it would not fit.
 */
function fitRound(
  copy: RoundCopy,
  start: number,
  arc: number,
  reach: { tube: number; halfThickness: number },
  box: { min: Point3; max: Point3 } | undefined,
): RoundCopy | null {
  if (!box) return copy;
  const extent = (c: RoundCopy) => roundExtent(c.frame, c.radiusU, c.radiusV, start, arc, reach);
  const zero = roundExtent(copy.frame, 0, 0, start, arc, reach);
  let scale = 1;
  const first = extent(copy);
  for (let i = 0; i < 3; i++) {
    const extra = zero.max[i]! - zero.min[i]!;
    const room = box.max[i]! - box.min[i]! - extra;
    if (room < BLUEPRINT_LIMITS.minSize) return null;
    const span = first.max[i]! - first.min[i]! - extra;
    if (span > room) scale = Math.min(scale, room / span);
  }
  let next: RoundCopy = { ...copy, radiusU: copy.radiusU * scale, radiusV: copy.radiusV * scale, fitted: copy.fitted || scale < 1 - 1e-9 };
  const fitted = extent(next);
  const shift = [0, 1, 2].map((i) =>
    fitted.min[i]! < box.min[i]! ? box.min[i]! - fitted.min[i]! : fitted.max[i]! > box.max[i]! ? box.max[i]! - fitted.max[i]! : 0,
  );
  if (shift.some((value) => Math.abs(value) > 1e-9)) {
    const c = next.frame.centre;
    // A direction written in whole numbers is not exactly the one meant: an overshoot under 1 mm is moved in silently.
    const far = shift.some((value) => Math.abs(value) > FIT_SLACK);
    next = { ...next, frame: { ...next.frame, centre: [c[0] + shift[0]!, c[1] + shift[1]!, c[2] + shift[2]!] }, fitted: next.fitted || far };
  }
  return next;
}

/** The highest dome (up to `dome`) with which a slab of `thickness` in `copy` stays inside `box`. */
function fitDome(copy: RoundCopy, thickness: number, dome: number, box: { min: Point3; max: Point3 } | undefined): number {
  if (!box || !(dome > 0)) return dome;
  const flat = roundExtent(copy.frame, copy.radiusU, copy.radiusV, 0, 2 * Math.PI, { tube: 0, halfThickness: thickness / 2 });
  const n = normalOf(copy.frame);
  let fitted = dome;
  for (let i = 0; i < 3; i++) {
    const across = Math.abs(n[i]!);
    if (across < 1e-9) continue;
    const room = Math.min(flat.min[i]! - box.min[i]!, box.max[i]! - flat.max[i]!);
    fitted = Math.min(fitted, Math.max(0, room / across));
  }
  return fitted;
}

/** Segments a sagging parallel or woven cord is built from, before the cap per panel below. */
const SAG_SEGMENTS = 8;
/** Sagging cords of one panel are built from at most this many segments together. */
const SAG_PANEL_SEGMENTS = 384;

/**
 * A straight cord of a fill in its plane, with how deep each end and its middle hang as a share of `sag`: radial spokes
 * run straight from the hub (1) to the rim (0); a chord hangs in the bowl, a parabola that is 0 at both ends.
 */
interface FlatCord {
  from: Point3;
  to: Point3;
  /** Depth share at `from`, at `to`, and how far the middle hangs below the straight line between them. */
  depthFrom: number;
  depthTo: number;
  bow: number;
}

/**
 * Hangs the cords of a fill `sag` below their plane, along -normal, as straight segments; a sag that would reach out of
 * `box` is made shallower (then `fitted`). A flat fill comes back as one segment per cord, as before.
 */
function hangCords(
  frame: PlaneFrame,
  cords: FlatCord[],
  fill: BlueprintFill,
  box: { min: Point3; max: Point3 } | undefined,
  /** Points of other parts that hang with the cords (the hub), each with how far it reaches round itself. */
  probes: { flat: Point3; depth: number; reach: number }[] = [],
): { segments: [Point3, Point3][]; fitted: boolean; sag: number } {
  const wanted = fill.sag ?? 0;
  if (!(wanted > 0) || cords.length === 0) return { segments: cords.map((c) => [c.from, c.to]), fitted: false, sag: 0 };
  const n = normalOf(frame);
  const pieces = cords.some((c) => c.bow > 0) ? Math.max(2, Math.min(SAG_SEGMENTS, Math.floor(SAG_PANEL_SEGMENTS / cords.length))) : 1;
  // Every point of every cord: where it lies in the plane and its depth share.
  const lines = cords.map((c) =>
    Array.from({ length: pieces + 1 }, (_, k) => {
      const t = k / pieces;
      const flat = [0, 1, 2].map((i) => c.from[i]! + t * (c.to[i]! - c.from[i]!)) as unknown as Point3;
      return { flat, depth: c.depthFrom + t * (c.depthTo - c.depthFrom) + 4 * c.bow * t * (1 - t) };
    }),
  );
  // The deepest sag that keeps every point (and the cord round it) inside the box: each point is flat − depth·sag·n.
  let sag = wanted;
  if (box) {
    const points = [...lines.flat().map((p) => ({ ...p, reach: fill.cordRadius })), ...probes];
    for (const { flat, depth, reach: r } of points) {
      for (let i = 0; i < 3; i++) {
        const step = depth * n[i]!;
        if (step > 1e-12) sag = Math.min(sag, Math.max(0, (flat[i]! - r - box.min[i]!) / step));
        else if (step < -1e-12) sag = Math.min(sag, Math.max(0, (flat[i]! + r - box.max[i]!) / step));
      }
    }
  }
  const hang = (p: { flat: Point3; depth: number }): Point3 => [0, 1, 2].map((i) => p.flat[i]! - p.depth * sag * n[i]!) as unknown as Point3;
  const segments: [Point3, Point3][] = [];
  for (const line of lines) for (let k = 0; k < line.length - 1; k++) segments.push([hang(line[k]!), hang(line[k + 1]!)]);
  return { segments, fitted: sag < wanted - 1e-4, sag };
}

/** The tube of a radial fill's hub ring, as a share of the cord radius: a little thicker than a cord, as a knot is. */
export const HUB_TUBE = 1.5;

/**
 * Where the spokes of a radial fill meet: `hy` along the panel's top from its centre (the hub point, kept well inside
 * the shape) and the radius of the round hub they end on (0 for none), kept small next to the shape.
 */
function radialHub(radiusU: number, radiusV: number, fill: BlueprintFill): { hy: number; radius: number } {
  const radius = Math.max(0, Math.min(fill.hubRadius ?? 0, 0.25 * Math.min(radiusU, radiusV)));
  const room = 0.9 * radiusV - radius;
  return { hy: -Math.max(-room, Math.min(room, fill.hub)), radius };
}

/** The cords of a fill in a plane: chords of the ellipse in one direction, or spokes from its centre. */
function fillCords(frame: PlaneFrame, radiusU: number, radiusV: number, fill: BlueprintFill): FlatCord[] {
  const at = (x: number, y: number): Point3 => [0, 1, 2].map((i) => frame.centre[i]! + x * frame.u[i]! + y * frame.v[i]!) as unknown as Point3;
  // Depth share of the bowl at a point of the plane: 1 at the centre, 0 on the rim.
  const bowl = (x: number, y: number) => Math.max(0, 1 - (x / radiusU) ** 2 - (y / radiusV) ** 2);
  const out: FlatCord[] = [];
  const first = (fill.angle * Math.PI) / 180;
  if (fill.kind === 'cords' && fill.pattern === 'radial') {
    // The spokes meet at the hub, kept well inside the shape, and run out to the edge at equal angles. With a round hub
    // they start on its rim.
    const { hy, radius: hub } = radialHub(radiusU, radiusV, fill);
    for (let k = 0; k < fill.count; k++) {
      const phi = first + (2 * Math.PI * k) / fill.count;
      const [dx, dy] = [Math.cos(phi), Math.sin(phi)];
      // Where hub + t·d leaves the ellipse: the positive root of (t·dx/ru)² + ((hy + t·dy)/rv)² = 1.
      const a = (dx / radiusU) ** 2 + (dy / radiusV) ** 2;
      const b = (2 * hy * dy) / radiusV ** 2;
      const c = (hy / radiusV) ** 2 - 1;
      const t = (-b + Math.sqrt(Math.max(0, b * b - 4 * a * c))) / (2 * a);
      out.push({ from: at(hub * dx, hy + hub * dy), to: at(t * dx, hy + t * dy), depthFrom: 1, depthTo: 0, bow: 0 });
    }
    return out;
  }
  const families = fill.kind === 'woven' ? [first, first + Math.PI / 2] : [first];
  for (const angle of families) {
    const d = [Math.cos(angle), Math.sin(angle)] as const;
    const w = [-Math.sin(angle), Math.cos(angle)] as const;
    const half = Math.hypot(radiusU * w[0], radiusV * w[1]);
    for (let k = 0; k < fill.count; k++) {
      const s = -half + ((k + 0.5) * 2 * half) / fill.count;
      // Where the line s·w + t·d crosses the ellipse (x/ru)² + (y/rv)² = 1.
      const a = (d[0] / radiusU) ** 2 + (d[1] / radiusV) ** 2;
      const b = 2 * s * ((w[0] * d[0]) / radiusU ** 2 + (w[1] * d[1]) / radiusV ** 2);
      const c = (s * w[0] / radiusU) ** 2 + (s * w[1] / radiusV) ** 2 - 1;
      const disc = b * b - 4 * a * c;
      if (!(disc > 0)) continue;
      const root = Math.sqrt(disc);
      const [t0, t1] = [(-b - root) / (2 * a), (-b + root) / (2 * a)];
      // Along the chord the bowl's depth is a parabola, 0 at both ends; its middle hangs as deep as the bowl there.
      const [mx, my] = [s * w[0] + ((t0 + t1) / 2) * d[0], s * w[1] + ((t0 + t1) / 2) * d[1]];
      out.push({
        from: at(s * w[0] + t0 * d[0], s * w[1] + t0 * d[1]),
        to: at(s * w[0] + t1 * d[0], s * w[1] + t1 * d[1]),
        depthFrom: 0,
        depthTo: 0,
        bow: bowl(mx, my),
      });
    }
  }
  return out;
}

/** The bowl a panel of cords hangs in, as it was built: what a panel that rests on it needs to know. */
interface Bowl {
  frame: PlaneFrame;
  radiusU: number;
  radiusV: number;
  /** The sag the cords were built with (after fitting into the box). */
  sag: number;
  cordRadius: number;
  /** Radial cords: where they meet and the round hub they end on (radius 0 for none). Null for a parallel or woven bowl. */
  hub: { hy: number; radius: number; tube: number } | null;
}

/** A gap left between a resting panel and the cords under it, so the two never share a surface. */
const REST_GAP = 0.0005;

/**
 * How deep the cords of `bowl` hang (a share of its sag) under the point (x, y) of its plane, how thick what is there
 * is (a cord or the hub's ring), and whether the point lies outside the rim. Radial spokes run straight from the hub
 * (1) to the rim (0); parallel and woven cords hang in the paraboloid 1 − (x/ru)² − (y/rv)².
 */
function bowlDepth(bowl: Bowl, x: number, y: number): { depth: number; reach: number; outside: boolean } {
  const { radiusU: ru, radiusV: rv } = bowl;
  const outside = (x / ru) ** 2 + (y / rv) ** 2 > 1 + 1e-9;
  // A sloping cord reaches further up than its radius: 1/cos of its slope, the slope being sag times the depth's gradient.
  const tilted = (gradient: number) => bowl.cordRadius * Math.hypot(1, bowl.sag * gradient);
  if (!bowl.hub) {
    const depth = 1 - (x / ru) ** 2 - (y / rv) ** 2;
    return depth > 0 ? { depth, reach: tilted(Math.hypot((2 * x) / ru ** 2, (2 * y) / rv ** 2)), outside } : { depth: 0, reach: bowl.cordRadius, outside };
  }
  const { hy, radius: hub, tube } = bowl.hub;
  const [dx, dy] = [x, y - hy];
  const s = Math.hypot(dx, dy);
  // On or near the hub its ring is what lies under the point.
  const nearHub = hub > 0 && s <= hub + tube;
  if (s <= hub || s < 1e-12) return { depth: 1, reach: nearHub ? tube : bowl.cordRadius, outside };
  const [ux, uy] = [dx / s, dy / s];
  // Where the spoke through this point meets the rim, as in `fillCords`.
  const a = (ux / ru) ** 2 + (uy / rv) ** 2;
  const b = (2 * hy * uy) / rv ** 2;
  const c = (hy / rv) ** 2 - 1;
  const t = (-b + Math.sqrt(Math.max(0, b * b - 4 * a * c))) / (2 * a);
  const run = Math.max(1e-9, t - hub);
  const depth = Math.max(0, Math.min(1, 1 - (s - hub) / run));
  return { depth, reach: Math.max(nearHub ? tube : 0, depth > 0 ? tilted(1 / run) : bowl.cordRadius), outside };
}

/** Points of a domed disc (both faces, the rim included) and, when it fills a ring, of that ring's tube, each with how far it reaches round itself. */
function restingPoints(frame: PlaneFrame, radiusU: number, radiusV: number, halfThickness: number, dome: number, tube: number): { point: Point3; reach: number }[] {
  const m = normalOf(frame);
  const at = (x: number, y: number, h: number): Point3 => [0, 1, 2].map((i) => frame.centre[i]! + x * frame.u[i]! + y * frame.v[i]! + h * m[i]!) as unknown as Point3;
  const out: { point: Point3; reach: number }[] = [];
  const ANGLES = 48;
  const ROWS = 8;
  for (let k = 0; k < ANGLES; k++) {
    const phi = (2 * Math.PI * k) / ANGLES;
    const [c, s] = [Math.cos(phi), Math.sin(phi)];
    for (let r = 0; r <= ROWS; r++) {
      const rho = r / ROWS;
      const h = halfThickness + dome * (1 - rho * rho);
      for (const face of [1, -1]) out.push({ point: at(rho * radiusU * c, rho * radiusV * s, face * h), reach: 0 });
    }
    // The tube round the rim: points round its section, in the plane of the rim's outward direction and the normal.
    if (tube > 0) {
      const [ex, ey] = [radiusV * c, radiusU * s];
      const length = Math.hypot(ex, ey) || 1;
      for (let j = 0; j < 16; j++) {
        const psi = (2 * Math.PI * j) / 16;
        const out_ = tube * Math.cos(psi);
        out.push({ point: at(radiusU * c + (out_ * ex) / length, radiusV * s + (out_ * ey) / length, tube * Math.sin(psi)), reach: 0 });
      }
    }
  }
  return out;
}

/**
 * How far a part made of `points` must move along `bowl`'s normal to rest on its cords: every point stays at least its
 * own reach, the reach of what is under it and a small gap above them. Negative moves it down onto them.
 */
function restOffset(bowl: Bowl, points: { point: Point3; reach: number }[]): { offset: number; pastRim: boolean } {
  const n = normalOf(bowl.frame);
  let offset = -Infinity;
  let pastRim = false;
  for (const { point, reach } of points) {
    const rel = [0, 1, 2].map((i) => point[i]! - bowl.frame.centre[i]!);
    const [x, y, h] = [unitDot(rel as unknown as Point3, bowl.frame.u), unitDot(rel as unknown as Point3, bowl.frame.v), unitDot(rel as unknown as Point3, n)];
    const under = bowlDepth(bowl, x, y);
    if (under.outside) pastRim = true;
    offset = Math.max(offset, -under.depth * bowl.sag + under.reach + reach + REST_GAP - h);
  }
  return { offset, pastRim };
}

/**
 * The turn that lays a round part flat on the cords under its rim: a plane is fitted (least squares) to the height of
 * `bowl`'s cords under the part's rim and the part's normal is turned onto that plane's. In a bowl whose cords meet off
 * centre the cords are steep on the short side and shallow on the long one, and a cushion lies tilted across them; kept
 * parallel to the rim it would touch on one edge and float everywhere else. Null when it already lies flat.
 */
function restTurn(bowl: Bowl, frame: PlaneFrame, radiusU: number, radiusV: number): ((p: Point3) => Point3) | null {
  const n = normalOf(bowl.frame);
  const SAMPLES = 48;
  const rows: [number, number, number][] = [];
  for (let k = 0; k < SAMPLES; k++) {
    const phi = (2 * Math.PI * k) / SAMPLES;
    const rel = [0, 1, 2].map((i) => frame.centre[i]! + radiusU * Math.cos(phi) * frame.u[i]! + radiusV * Math.sin(phi) * frame.v[i]! - bowl.frame.centre[i]!) as unknown as Point3;
    const [x, y] = [unitDot(rel, bowl.frame.u), unitDot(rel, bowl.frame.v)];
    rows.push([x, y, -bowlDepth(bowl, x, y).depth * bowl.sag]);
  }
  const mean = [0, 1, 2].map((i) => rows.reduce((sum, row) => sum + row[i]!, 0) / SAMPLES);
  let [sxx, sxy, syy, sxh, syh] = [0, 0, 0, 0, 0];
  for (const row of rows) {
    const [x, y, h] = [row[0] - mean[0]!, row[1] - mean[1]!, row[2] - mean[2]!];
    sxx += x * x;
    sxy += x * y;
    syy += y * y;
    sxh += x * h;
    syh += y * h;
  }
  const det = sxx * syy - sxy * sxy;
  if (!(Math.abs(det) > 1e-18)) return null;
  const [b, c] = [(sxh * syy - syh * sxy) / det, (syh * sxx - sxh * sxy) / det];
  const m = normalOf(frame);
  const side = unitDot(m, n) < 0 ? -1 : 1;
  const raw = [0, 1, 2].map((i) => side * (n[i]! - b * bowl.frame.u[i]! - c * bowl.frame.v[i]!));
  const length = Math.hypot(...raw);
  const to = raw.map((value) => value / length) as unknown as Point3;
  const axis: Point3 = [m[1] * to[2] - m[2] * to[1], m[2] * to[0] - m[0] * to[2], m[0] * to[1] - m[1] * to[0]];
  const sin = Math.hypot(...axis);
  const cos = unitDot(m, to);
  if (sin < 1e-6) return null;
  const k = axis.map((value) => value / sin) as unknown as Point3;
  // Rodrigues' rotation about k by the angle between the two normals.
  return (p) => {
    const kxp: Point3 = [k[1] * p[2] - k[2] * p[1], k[2] * p[0] - k[0] * p[2], k[0] * p[1] - k[1] * p[0]];
    const kp = unitDot(k, p);
    return [0, 1, 2].map((i) => p[i]! * cos + kxp[i]! * sin + k[i]! * kp * (1 - cos)) as unknown as Point3;
  };
}

/** The arc of a ring in radians: from `arcStart` over the positive turn to `arcEnd`; an empty or reversed one is whole. */
export function ringArc(arcStart: number, arcEnd: number): { start: number; arc: number } {
  let sweep = arcEnd - arcStart;
  if (!(sweep > 0)) sweep += 360;
  return { start: (arcStart * Math.PI) / 180, arc: (Math.min(360, Math.max(0, sweep)) * Math.PI) / 180 };
}

export interface ExpandOptions {
  /** When given, rings and panels are moved and shrunk into this box (they cannot be cut back like a box). */
  box?: { min: Point3; max: Point3 };
  /** Where a part that cannot be expanded at all is reported. */
  report?: (issue: BlueprintIssue) => void;
}

/** Every primitive instance of a blueprint, before clamping and limits. */
export function expandBlueprint(blueprint: Blueprint, options: ExpandOptions = {}): Instance[] {
  const out: Instance[] = [];
  const report = options.report ?? (() => undefined);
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

  // Rings: a frame per copy, mirrored and repeated as a whole, then fitted into the box.
  const ringCopies = new Map<string, { copy: RoundCopy; ring: Blueprint['rings'][number] }[]>();
  for (const ring of blueprint.rings ?? []) {
    const axes = planeAxes(ring.normal);
    const { start, arc } = ringArc(ring.arcStart, ring.arcEnd);
    const ellipse = ring.ellipse ?? 1;
    const radiusV = ring.radius * ellipse;
    const tube = Math.min(ring.tube, radiusV * 0.95);
    const copies: { copy: RoundCopy; ring: typeof ring }[] = [];
    ringCopies.set(ring.id, copies);
    if (!axes) {
      report({ code: 'PART_DROPPED', part: ring.id, detail: 'the ring has no direction (its normal is zero)' });
      continue;
    }
    for (let i = 0; i < ring.repeat.count; i++) {
      const centre = offset(ring.centre, ring.repeat.step, i);
      for (const [sx, sz] of mirrorFactors(ring.mirror)) {
        const frame: PlaneFrame = { centre: reflect(centre, sx, sz), u: reflect(axes.u, sx, sz), v: reflect(axes.v, sx, sz) };
        // A whole ring on its own mirror plane is its own image; a part ring only when its ends map onto each other.
        if (copies.some((other) => sameRound(other.copy.frame, frame) && (arc >= 2 * Math.PI - 1e-9 || sameArc(other.copy.frame, frame, ring.radius, radiusV, start, arc)))) continue;
        const fitted = fitRound({ frame, radiusU: ring.radius, radiusV, fitted: false }, start, arc, { tube, halfThickness: 0 }, options.box);
        if (!fitted) {
          report({ code: 'PART_DROPPED', part: ring.id, detail: 'the ring is too thick to fit the declared box' });
          continue;
        }
        copies.push({ copy: fitted, ring });
        const { segments, sides } = ringSegments(Math.max(fitted.radiusU, fitted.radiusV), tube, arc);
        out.push({
          kind: 'ring',
          part: ring.id,
          role: ring.role,
          frame: fitted.frame,
          radius: fitted.radiusU,
          ...(ellipse !== 1 ? { radiusV: fitted.radiusV } : {}),
          tube,
          start,
          arc,
          segments,
          sides,
          material: ring.material,
          ...(fitted.fitted ? { fitted: true } : {}),
        });
      }
    }
  }

  // Bowls of cords panels by id, for the panels that rest on them; those are expanded last, whatever their order.
  const bowls = new Map<string, Bowl[]>();
  const allPanels = blueprint.panels ?? [];
  const rests = (panel: (typeof allPanels)[number]) => panel.fill.kind === 'solid' && typeof panel.restsOn === 'string';
  for (const panel of [...allPanels.filter((p) => !rests(p)), ...allPanels.filter(rests)]) {
    const fill = panel.fill;
    const dome = fill.kind === 'solid' ? Math.max(0, fill.dome ?? 0) : 0;
    // A round hub's ring is a little thicker than a cord: the panel is fitted with room for it.
    const hubbed = fill.kind === 'cords' && fill.pattern === 'radial' && (fill.hubRadius ?? 0) > 0;
    const reach =
      fill.kind === 'solid' ? { tube: 0, halfThickness: panel.thickness / 2 + dome } : { tube: fill.cordRadius * (hubbed ? HUB_TUBE : 1), halfThickness: 0 };
    let copies: RoundCopy[] = [];
    const inside = panel.ring === null ? undefined : ringCopies.get(panel.ring);
    if (inside) {
      // The area inside a ring, out to the centre line of its tube: cords end inside the tube, a slab's rim is hidden in it.
      copies = inside.map(({ copy }) => ({ ...copy }));
      if (copies.length === 0) {
        report({ code: 'PART_DROPPED', part: panel.id, detail: `the ring "${panel.ring}" it fills was not built` });
        continue;
      }
    } else {
      if (panel.ring !== null) report({ code: 'PART_DROPPED', part: panel.id, detail: `there is no ring "${panel.ring}"; its own shape is used` });
      const axes = planeAxes(panel.normal);
      if (!axes || !(panel.radii[0] >= BLUEPRINT_LIMITS.minSize && panel.radii[1] >= BLUEPRINT_LIMITS.minSize)) {
        report({ code: 'PART_DROPPED', part: panel.id, detail: 'the panel has no size or no direction' });
        continue;
      }
      for (let i = 0; i < panel.repeat.count; i++) {
        const centre = offset(panel.centre, panel.repeat.step, i);
        for (const [sx, sz] of mirrorFactors(panel.mirror)) {
          const frame: PlaneFrame = { centre: reflect(centre, sx, sz), u: reflect(axes.u, sx, sz), v: reflect(axes.v, sx, sz) };
          if (copies.some((other) => sameRound(other.frame, frame))) continue;
          const fitted = fitRound({ frame, radiusU: panel.radii[0], radiusV: panel.radii[1], fitted: false }, 0, 2 * Math.PI, reach, options.box);
          if (!fitted) {
            report({ code: 'PART_DROPPED', part: panel.id, detail: 'the panel is too thick to fit the declared box' });
            continue;
          }
          copies.push(fitted);
        }
      }
    }
    /**
     * Lays a copy of a solid panel (and the copy of the ring it fills) on the bowl it rests on, the nearest copy of that
     * panel's bowl: it is turned flat onto the cords under its rim (`restTurn`) and moved along the bowl's normal until
     * its lowest surface lies on them. When that would leave the box it
     * stays as given; either way a footprint past the bowl's rim, or a move that cannot be made, is reported.
     */
    const restOnBowl = (copy: RoundCopy, domed: number): void => {
      const under = bowls.get(panel.restsOn!) ?? [];
      if (under.length === 0) {
        report({ code: 'PART_CLAMPED', part: panel.id, detail: `it rests on "${panel.restsOn}", which is no panel of cords that was built: it stays where it was given` });
        return;
      }
      const distance = (b: Bowl) => Math.hypot(...[0, 1, 2].map((i) => b.frame.centre[i]! - copy.frame.centre[i]!));
      const bowl = under.reduce((best, b) => (distance(b) < distance(best) ? b : best));
      const rings = inside ? out.filter((i): i is Extract<Instance, { kind: 'ring' }> => i.kind === 'ring' && i.part === panel.ring && sameV3(i.frame.centre, copy.frame.centre)) : [];
      const tube = rings.reduce((most, ring) => Math.max(most, ring.tube), 0);
      const turn = restTurn(bowl, copy.frame, copy.radiusU + tube, copy.radiusV + tube) ?? ((p: Point3) => p);
      const turned: PlaneFrame = { ...copy.frame, u: turn(copy.frame.u), v: turn(copy.frame.v) };
      const { offset, pastRim } = restOffset(bowl, restingPoints(turned, copy.radiusU, copy.radiusV, panel.thickness / 2, domed, tube));
      const n = normalOf(bowl.frame);
      const centre = [0, 1, 2].map((i) => copy.frame.centre[i]! + offset * n[i]!) as unknown as Point3;
      const moved: PlaneFrame = { ...turned, centre };
      if (options.box) {
        const reach = { tube: 0, halfThickness: panel.thickness / 2 + domed };
        const extents = [roundExtent(moved, copy.radiusU, copy.radiusV, 0, 2 * Math.PI, reach), ...rings.map((ring) => roundExtent({ centre, u: turn(ring.frame.u), v: turn(ring.frame.v) }, ring.radius, ring.radiusV ?? ring.radius, ring.start, ring.arc, { tube: ring.tube, halfThickness: 0 }))];
        const box = options.box;
        const leaves = extents.some((e) => [0, 1, 2].some((i) => e.min[i]! < box.min[i]! - FIT_SLACK || e.max[i]! > box.max[i]! + FIT_SLACK));
        if (leaves) {
          report({ code: 'PART_CLAMPED', part: panel.id, detail: `resting on "${panel.restsOn}" it would leave the declared box: it stays where it was given` });
          return;
        }
      }
      if (pastRim) report({ code: 'PART_CLAMPED', part: panel.id, detail: `it reaches past the rim of "${panel.restsOn}": it rests on the cords at the rim` });
      copy.frame = moved;
      for (const ring of rings) ring.frame = { centre, u: turn(ring.frame.u), v: turn(ring.frame.v) };
    };
    for (const copy of copies) {
      if (copy.radiusU < BLUEPRINT_LIMITS.minSize || copy.radiusV < BLUEPRINT_LIMITS.minSize) continue;
      let mark = copy.fitted && !inside ? { fitted: true } : {};
      if (fill.kind === 'solid') {
        // A panel inside a ring sits where the ring was fitted; a dome that would bulge out of the box is made lower.
        const domed = inside ? fitDome(copy, panel.thickness, dome, options.box) : dome;
        if (domed < dome - 1e-6) mark = { fitted: true };
        if (typeof panel.restsOn === 'string') restOnBowl(copy, domed);
        out.push({
          kind: 'disc',
          part: panel.id,
          role: panel.role,
          frame: copy.frame,
          radiusU: copy.radiusU,
          radiusV: copy.radiusV,
          thickness: panel.thickness,
          ...(domed > 0 ? { dome: domed } : {}),
          sides: discSides(copy.radiusU, copy.radiusV),
          material: panel.material,
          ...mark,
        });
        continue;
      }
      // A round hub at the meeting point of radial spokes hangs as deep as the spokes' ends: it is fitted with them.
      const hub = fill.kind === 'cords' && fill.pattern === 'radial' ? radialHub(copy.radiusU, copy.radiusV, fill) : { hy: 0, radius: 0 };
      const hubAt = (x: number, y: number): Point3 => [0, 1, 2].map((i) => copy.frame.centre[i]! + x * copy.frame.u[i]! + y * copy.frame.v[i]!) as unknown as Point3;
      const hubTube = fill.cordRadius * HUB_TUBE;
      const probes =
        hub.radius > 0
          ? Array.from({ length: 16 }, (_, k) => {
              const phi = (2 * Math.PI * k) / 16;
              return { flat: hubAt(hub.radius * Math.cos(phi), hub.hy + hub.radius * Math.sin(phi)), depth: 1, reach: hubTube };
            })
          : [];
      const hung = hangCords(copy.frame, fillCords(copy.frame, copy.radiusU, copy.radiusV, fill), fill, options.box, probes);
      if (hung.fitted) mark = { fitted: true };
      const bowl: Bowl = {
        frame: copy.frame,
        radiusU: copy.radiusU,
        radiusV: copy.radiusV,
        sag: hung.sag,
        cordRadius: fill.cordRadius,
        hub: fill.kind === 'cords' && fill.pattern === 'radial' ? { hy: hub.hy, radius: hub.radius, tube: hub.radius > 0 ? hubTube : 0 } : null,
      };
      bowls.set(panel.id, [...(bowls.get(panel.id) ?? []), bowl]);
      if (hub.radius > 0) {
        // A closed ring the spokes end on, round a thin disc, in the plane of the panel at the bottom of the cone.
        const n = normalOf(copy.frame);
        const flat = hubAt(0, hub.hy);
        const frame: PlaneFrame = { centre: [0, 1, 2].map((i) => flat[i]! - hung.sag * n[i]!) as unknown as Point3, u: copy.frame.u, v: copy.frame.v };
        const { segments, sides } = ringSegments(hub.radius, hubTube, 2 * Math.PI);
        out.push({ kind: 'ring', part: panel.id, role: panel.role, frame, radius: hub.radius, tube: hubTube, start: 0, arc: 2 * Math.PI, segments, sides, material: panel.material, ...mark });
        // An open hub is the ring alone: the centre stays open and the floor shows through it.
        if (fill.hubOpen !== true)
          out.push({ kind: 'disc', part: panel.id, role: panel.role, frame, radiusU: hub.radius, radiusV: hub.radius, thickness: 2 * fill.cordRadius, sides: discSides(hub.radius, hub.radius), material: panel.material, ...mark });
      }
      for (const [from, to] of hung.segments) {
        out.push({
          kind: 'frustum',
          part: panel.id,
          role: panel.role,
          from,
          to,
          radiusFrom: fill.cordRadius,
          radiusTo: fill.cordRadius,
          sides: CORD_SIDES,
          section: 'round',
          material: panel.material,
          alongU: true,
          ...mark,
        });
      }
    }
  }
  return out;
}

/** Whether two copies of a part ring cover the same points: their ends and their middles coincide. */
function sameArc(a: PlaneFrame, b: PlaneFrame, radius: number, radiusV: number, start: number, arc: number): boolean {
  const point = (f: PlaneFrame, angle: number): Point3 =>
    [0, 1, 2].map((i) => f.centre[i]! + radius * Math.cos(angle) * f.u[i]! + radiusV * Math.sin(angle) * f.v[i]!) as unknown as Point3;
  const [a0, a1, am] = [point(a, start), point(a, start + arc), point(a, start + arc / 2)];
  const [b0, b1, bm] = [point(b, start), point(b, start + arc), point(b, start + arc / 2)];
  return sameV3(am, bm) && ((sameV3(a0, b0) && sameV3(a1, b1)) || (sameV3(a0, b1) && sameV3(a1, b0)));
}
