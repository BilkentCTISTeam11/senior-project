/**
 * OC-10a part 6 — the built primitives of a model as solids that can be measured: a signed distance to each, the box
 * each fills and points on its surface. Everything here reads the builder's own instances (`BlueprintBuild.instances`),
 * the geometry as it was built, never the draft and never a claim of the model that wrote it.
 *
 * Coordinates are the builder's: metres, the floor centre of the declared box at the origin, +Y up, +Z the front.
 */
import { roundExtent, type Blueprint, type Instance } from '@keyif/scene-engine/blueprint';

export type V3 = readonly [number, number, number];

export const sub = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
export const add = (a: V3, b: V3): V3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
export const scale = (a: V3, k: number): V3 => [a[0] * k, a[1] * k, a[2] * k];
export const dot = (a: V3, b: V3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
export const cross = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
export const norm = (a: V3): number => Math.hypot(a[0], a[1], a[2]);
export const unit = (a: V3): V3 => scale(a, 1 / (norm(a) || 1));
/** Any unit vector square to `a` (a unit vector). */
const square = (a: V3): V3 => unit(cross(a, Math.abs(a[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0]));

/**
 * A frame bar, a tube or a cord is at most this thick (radius, metres); thicker round parts are solids (a pedestal, a
 * cushion's rounded edge). From the spec's own frame condition (D4: "bar radius ≤ 15 mm"); not measured on products.
 */
export const BAR_RADIUS_MAX = 0.015;

/** Rods a whole ring's centre line is cut into; a part ring gets its share. The chord of 1/64 turn leaves the line by 0.12 % of the radius. */
const RING_RODS = 64;

/** A convex piece of a solid. */
export type Piece =
  | { kind: 'box'; min: V3; max: V3 }
  /** A straight round bar; `round` ends in half spheres (a stretch of a ring's tube), otherwise in flat caps. */
  | { kind: 'rod'; from: V3; to: V3; radiusFrom: number; radiusTo: number; round: boolean }
  /** A flat round or oval slab in a plane, each face bulging by `dome` at the centre. */
  | { kind: 'lens'; centre: V3; u: V3; v: V3; n: V3; radiusU: number; radiusV: number; half: number; dome: number };

export interface Solid {
  /** Its place in the builder's list of instances. */
  index: number;
  part: string;
  role: Instance['role'];
  kind: Instance['kind'];
  /** A thin round bar, tube or cord (`BAR_RADIUS_MAX`). */
  bar: boolean;
  /** The two ends of a round part's centre line; null for a whole ring (it has none), a box and a slab. */
  ends: readonly [V3, V3] | null;
  pieces: Piece[];
  min: V3;
  max: V3;
  volume: number;
  centre: V3;
}

export interface Distance {
  /** Metres to the surface: negative inside. Exact for a box and a straight bar, a close estimate for a cone and a lens. */
  d: number;
  /** Whether the nearest surface is a flat face (a box's face, a bar's cap, a slab's face without a dome). */
  flat: boolean;
}

export function pieceDistance(piece: Piece, p: V3): Distance {
  if (piece.kind === 'box') {
    const q = [0, 1, 2].map((i) => Math.max(piece.min[i]! - p[i]!, p[i]! - piece.max[i]!));
    const outside = q.filter((value) => value > 0);
    if (outside.length === 0) return { d: Math.max(q[0]!, q[1]!, q[2]!), flat: true };
    return { d: Math.hypot(...outside), flat: outside.length === 1 };
  }
  if (piece.kind === 'rod') {
    const axis = sub(piece.to, piece.from);
    const length = norm(axis);
    const w = scale(axis, 1 / (length || 1));
    const rel = sub(p, piece.from);
    const t = dot(rel, w);
    if (piece.round) {
      const k = Math.max(0, Math.min(length, t));
      return { d: norm(sub(rel, scale(w, k))) - piece.radiusFrom, flat: false };
    }
    const radial = Math.sqrt(Math.max(0, dot(rel, rel) - t * t));
    const radius = piece.radiusFrom + (piece.radiusTo - piece.radiusFrom) * Math.max(0, Math.min(1, length > 0 ? t / length : 0));
    const side = radial - radius;
    const cap = Math.max(-t, t - length);
    if (side <= 0 && cap <= 0) return { d: Math.max(side, cap), flat: cap >= side };
    return { d: Math.hypot(Math.max(side, 0), Math.max(cap, 0)), flat: side <= 0 };
  }
  const rel = sub(p, piece.centre);
  const [x, y, h] = [dot(rel, piece.u), dot(rel, piece.v), dot(rel, piece.n)];
  const k = Math.hypot(x / piece.radiusU, y / piece.radiusV);
  const least = Math.min(piece.radiusU, piece.radiusV);
  // To the rim, to first order: (k − 1) over the slope of k. Exact for a circle.
  const slope = k > 1e-9 ? Math.hypot(x / piece.radiusU ** 2, y / piece.radiusV ** 2) / k : 0;
  const side = slope > 0 ? Math.max((k - 1) / slope, -least) : -least;
  const face = Math.abs(h) - (piece.half + piece.dome * Math.max(0, 1 - k * k));
  if (side <= 0 && face <= 0) return { d: Math.max(side, face), flat: face >= side && piece.dome === 0 };
  return { d: Math.hypot(Math.max(side, 0), Math.max(face, 0)), flat: side <= 0 && piece.dome === 0 };
}

/** The signed distance to a solid: the nearest of its pieces. */
export function solidDistance(solid: Solid, p: V3): Distance {
  let best: Distance = { d: Infinity, flat: false };
  for (const piece of solid.pieces) {
    const next = pieceDistance(piece, p);
    if (next.d < best.d) best = next;
  }
  return best;
}

export function pieceBounds(piece: Piece): { min: V3; max: V3 } {
  if (piece.kind === 'box') return { min: piece.min, max: piece.max };
  if (piece.kind === 'rod') {
    const w = unit(sub(piece.to, piece.from));
    const reach = (radius: number, i: number) => (piece.round ? radius : radius * Math.sqrt(Math.max(0, 1 - w[i]! ** 2)));
    const min = [0, 1, 2].map((i) => Math.min(piece.from[i]! - reach(piece.radiusFrom, i), piece.to[i]! - reach(piece.radiusTo, i)));
    const max = [0, 1, 2].map((i) => Math.max(piece.from[i]! + reach(piece.radiusFrom, i), piece.to[i]! + reach(piece.radiusTo, i)));
    return { min: [min[0]!, min[1]!, min[2]!], max: [max[0]!, max[1]!, max[2]!] };
  }
  return roundExtent({ centre: piece.centre, u: piece.u, v: piece.v }, piece.radiusU, piece.radiusV, 0, 2 * Math.PI, { tube: 0, halfThickness: piece.half + piece.dome });
}

const pieceVolume = (piece: Piece): number => {
  if (piece.kind === 'box') return (piece.max[0] - piece.min[0]) * (piece.max[1] - piece.min[1]) * (piece.max[2] - piece.min[2]);
  if (piece.kind === 'rod') return Math.PI * ((piece.radiusFrom + piece.radiusTo) / 2) ** 2 * norm(sub(piece.to, piece.from));
  return Math.PI * piece.radiusU * piece.radiusV * (2 * piece.half + piece.dome);
};
const pieceCentre = (piece: Piece): V3 =>
  piece.kind === 'box' ? scale(add(piece.min, piece.max), 0.5) : piece.kind === 'rod' ? scale(add(piece.from, piece.to), 0.5) : piece.centre;

function piecesOf(instance: Instance): { pieces: Piece[]; ends: readonly [V3, V3] | null } {
  if (instance.kind === 'box') return { pieces: [{ kind: 'box', min: instance.min, max: instance.max }], ends: null };
  if (instance.kind === 'frustum') {
    const ends = [instance.from, instance.to] as const;
    const upright = Math.abs(instance.from[0] - instance.to[0]) < 1e-6 && Math.abs(instance.from[2] - instance.to[2]) < 1e-6;
    // An upright square bar that does not taper is a box (its flats face the axes); any other square bar is measured
    // as the round bar inside it, so its corners (up to 0.41 of the half side) are not seen.
    if (instance.section === 'square' && upright && Math.abs(instance.radiusFrom - instance.radiusTo) < 1e-6) {
      const half = instance.radiusFrom;
      const [low, high] = [Math.min(instance.from[1], instance.to[1]), Math.max(instance.from[1], instance.to[1])];
      return { pieces: [{ kind: 'box', min: [instance.from[0] - half, low, instance.from[2] - half], max: [instance.from[0] + half, high, instance.from[2] + half] }], ends };
    }
    return { pieces: [{ kind: 'rod', from: instance.from, to: instance.to, radiusFrom: instance.radiusFrom, radiusTo: instance.radiusTo, round: false }], ends };
  }
  if (instance.kind === 'ring') {
    const { centre, u, v } = instance.frame;
    const radiusV = instance.radiusV ?? instance.radius;
    const at = (angle: number): V3 => [0, 1, 2].map((i) => centre[i]! + instance.radius * Math.cos(angle) * u[i]! + radiusV * Math.sin(angle) * v[i]!) as unknown as V3;
    const whole = instance.arc >= 2 * Math.PI - 1e-9;
    const count = Math.max(2, Math.min(RING_RODS, Math.ceil((RING_RODS * instance.arc) / (2 * Math.PI))));
    const pieces: Piece[] = [];
    for (let k = 0; k < count; k++) {
      pieces.push({ kind: 'rod', from: at(instance.start + (instance.arc * k) / count), to: at(instance.start + (instance.arc * (k + 1)) / count), radiusFrom: instance.tube, radiusTo: instance.tube, round: true });
    }
    return { pieces, ends: whole ? null : [at(instance.start), at(instance.start + instance.arc)] };
  }
  const { centre, u, v } = instance.frame;
  return { pieces: [{ kind: 'lens', centre, u, v, n: unit(cross(u, v)), radiusU: instance.radiusU, radiusV: instance.radiusV, half: instance.thickness / 2, dome: instance.dome ?? 0 }], ends: null };
}

/** The builder's instances as solids, in the builder's order. */
export function solidsOf(instances: readonly Instance[]): Solid[] {
  return instances.map((instance, index) => {
    const { pieces, ends } = piecesOf(instance);
    const min = [Infinity, Infinity, Infinity];
    const max = [-Infinity, -Infinity, -Infinity];
    let volume = 0;
    const weighted = [0, 0, 0];
    for (const piece of pieces) {
      const bounds = pieceBounds(piece);
      const own = Math.max(pieceVolume(piece), 1e-12);
      const middle = pieceCentre(piece);
      volume += own;
      for (let i = 0; i < 3; i++) {
        min[i] = Math.min(min[i]!, bounds.min[i]!);
        max[i] = Math.max(max[i]!, bounds.max[i]!);
        weighted[i] = weighted[i]! + own * middle[i]!;
      }
    }
    const thin = instance.kind === 'frustum' ? Math.max(instance.radiusFrom, instance.radiusTo) <= BAR_RADIUS_MAX + 1e-9 : instance.kind === 'ring' ? instance.tube <= BAR_RADIUS_MAX + 1e-9 : false;
    return {
      index,
      part: instance.part,
      role: instance.role,
      kind: instance.kind,
      bar: thin,
      ends,
      pieces,
      min: [min[0]!, min[1]!, min[2]!],
      max: [max[0]!, max[1]!, max[2]!],
      volume,
      centre: [weighted[0]! / volume, weighted[1]! / volume, weighted[2]! / volume],
    };
  });
}

export interface SurfacePoint {
  p: V3;
  /** Whether the surface is a flat face here. */
  flat: boolean;
}

/** Points on a surface are at most this far apart, up to `SURFACE_MAX` a side. Sampling, not a tolerance. */
export const SURFACE_STEP = 0.03;
const SURFACE_MAX = 12;
const AROUND = 8;

/**
 * Points on the surface of a solid: every face, cap and side, no further apart than `step` where the count allows
 * (`fine` multiplies the most points a side may hold, for a closer look at one body).
 */
export function surfacePoints(solid: Solid, step = SURFACE_STEP, fine = 1): SurfacePoint[] {
  const steps = (length: number, most = SURFACE_MAX) => Math.max(1, Math.min(most * fine, Math.ceil(length / step)));
  const out: SurfacePoint[] = [];
  for (const piece of solid.pieces) {
    if (piece.kind === 'box') {
      for (let axis = 0; axis < 3; axis++) {
        const [a, b] = [(axis + 1) % 3, (axis + 2) % 3];
        const [na, nb] = [steps(piece.max[a]! - piece.min[a]!), steps(piece.max[b]! - piece.min[b]!)];
        for (const face of [piece.min[axis]!, piece.max[axis]!]) {
          for (let i = 0; i <= na; i++) {
            for (let j = 0; j <= nb; j++) {
              const p = [0, 0, 0];
              p[axis] = face;
              p[a] = piece.min[a]! + ((piece.max[a]! - piece.min[a]!) * i) / na;
              p[b] = piece.min[b]! + ((piece.max[b]! - piece.min[b]!) * j) / nb;
              out.push({ p: [p[0]!, p[1]!, p[2]!], flat: true });
            }
          }
        }
      }
      continue;
    }
    if (piece.kind === 'rod') {
      const axis = sub(piece.to, piece.from);
      const length = norm(axis);
      const w = unit(axis);
      const e1 = square(w);
      const e2 = cross(w, e1);
      const along = steps(length, 24);
      const ring = (t: number, radius: number, flat: boolean) => {
        const centre = add(piece.from, scale(w, t * length));
        for (let k = 0; k < AROUND; k++) {
          const phi = (2 * Math.PI * k) / AROUND;
          out.push({ p: add(centre, add(scale(e1, radius * Math.cos(phi)), scale(e2, radius * Math.sin(phi)))), flat });
        }
      };
      for (let i = 0; i <= along; i++) ring(i / along, piece.radiusFrom + ((piece.radiusTo - piece.radiusFrom) * i) / along, false);
      if (piece.round) {
        out.push({ p: add(piece.from, scale(w, -piece.radiusFrom)), flat: false }, { p: add(piece.to, scale(w, piece.radiusTo)), flat: false });
      } else {
        out.push({ p: piece.from, flat: true }, { p: piece.to, flat: true });
        ring(0, piece.radiusFrom * 0.6, true);
        ring(1, piece.radiusTo * 0.6, true);
      }
      continue;
    }
    const angles = Math.max(16, Math.min(48 * fine, Math.ceil((2 * Math.PI * Math.max(piece.radiusU, piece.radiusV)) / step)));
    const rows = steps(Math.max(piece.radiusU, piece.radiusV), 8);
    const at = (x: number, y: number, h: number): V3 => add(piece.centre, add(add(scale(piece.u, x), scale(piece.v, y)), scale(piece.n, h)));
    for (const face of [1, -1]) out.push({ p: at(0, 0, face * (piece.half + piece.dome)), flat: piece.dome === 0 });
    for (let k = 0; k < angles; k++) {
      const phi = (2 * Math.PI * k) / angles;
      const [c, s] = [Math.cos(phi), Math.sin(phi)];
      for (let r = 1; r <= rows; r++) {
        const rho = r / rows;
        const h = piece.half + piece.dome * (1 - rho * rho);
        for (const face of [1, -1]) out.push({ p: at(rho * piece.radiusU * c, rho * piece.radiusV * s, face * h), flat: piece.dome === 0 });
      }
      out.push({ p: at(piece.radiusU * c, piece.radiusV * s, 0), flat: false });
    }
  }
  return out;
}

/**
 * Which parts are one rigid body: the pieces of one part, and a panel with the ring it fills (the builder makes the
 * panel inside that ring and moves the two together). Returns, per solid, the number of its body.
 */
export function bodiesOf(solids: readonly Solid[], blueprint: Pick<Blueprint, 'panels'>): number[] {
  const parent = new Map<string, string>();
  const find = (part: string): string => {
    const up = parent.get(part);
    if (up === undefined || up === part) return part;
    const root = find(up);
    parent.set(part, root);
    return root;
  };
  for (const solid of solids) if (!parent.has(solid.part)) parent.set(solid.part, solid.part);
  for (const panel of blueprint.panels ?? []) {
    if (panel.ring !== null && parent.has(panel.ring) && parent.has(panel.id)) parent.set(find(panel.id), find(panel.ring));
  }
  const number = new Map<string, number>();
  return solids.map((solid) => {
    const root = find(solid.part);
    if (!number.has(root)) number.set(root, number.size);
    return number.get(root)!;
  });
}

export const mm = (metres: number): number => Math.round(metres * 10000) / 10;
export const mm3 = (p: V3): [number, number, number] => [Math.round(p[0] * 1000), Math.round(p[1] * 1000), Math.round(p[2] * 1000)];
