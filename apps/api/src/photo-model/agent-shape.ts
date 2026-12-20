/**
 * OC-27 §5.0c (`sc-4c`, architect review of 5.0b/5.0c items 2-5): each part's shape in the measurement table, product-neutral.
 * A row of `measure` held a part's widths, height and taper only, so a cushion's crown, a rolled edge or a C-shaped leg had no
 * place to be written down and was never built. `sc-4c` adds, on every part row:
 *
 *  - `axis`: 3 to 8 centreline points [x_mm, y_mm, z_mm] on the build's axes (x width, y depth with the front at -y, z up from
 *    the floor), read in a front and a side photo: a part that bends or leans;
 *  - `section`: rect, round or superellipse (`traced` later);
 *  - `crown_mm` with `crown_face` (top unless named): how far that face rises at its middle above its edges;
 *  - `edges`: the radii in mm of its rounded edges, `front`, `back`, `sides`, `top` (each optional; one not given is not read).
 *
 * "Straight", "flat" and "sharp" are answers (a straight vertical axis, rect, crown 0, radius 0). No field is required. A value
 * that does not read is dropped with a line and never refuses the table (item 3). Profiles may name their `part` and `z_mm`,
 * and their points are kept (at most `PROFILE_STORED_POINTS`, resampled). `update: true` merges a partial table into the
 * accepted one (`mergeByKey`). Stored values are read back with the same caps (`shapeOfStored`). Pure: no I/O.
 */
import { mm } from './agent-prompts';

export const PART_SECTIONS = ['rect', 'round', 'superellipse'] as const;
export type PartSection = (typeof PART_SECTIONS)[number];
export const CROWN_FACES = ['top', 'front', 'back', 'sides'] as const;
export type CrownFace = (typeof CROWN_FACES)[number];
export const EDGE_KEYS = ['front', 'back', 'sides', 'top'] as const;
export type EdgeKey = (typeof EDGE_KEYS)[number];
export const AXIS_MIN_POINTS = 3;
export const AXIS_MAX_POINTS = 8;
/** A profile's points are stored resampled to at most this many (item 2). */
export const PROFILE_STORED_POINTS = 64;
/** An axis whose points stray from its chord by more than this, or whose chord leans more than `AXIS_LEAN_DEG` off x, y and z, declares a form. */
export const AXIS_BEND_MM = 5;
export const AXIS_LEAN_DEG = 3;

export type Point3 = [number, number, number];
export interface PartShape {
  axis?: Point3[];
  section?: PartSection;
  crownMm?: number;
  crownFace?: CrownFace;
  edges?: Partial<Record<EdgeKey, number>>;
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const finite = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);
const tenth = (value: number): number => Math.round(value * 10) / 10;
const isSection = (value: unknown): value is PartSection => typeof value === 'string' && (PART_SECTIONS as readonly string[]).includes(value);
const isCrownFace = (value: unknown): value is CrownFace => typeof value === 'string' && (CROWN_FACES as readonly string[]).includes(value);
const isPoint3 = (value: unknown): value is Point3 => Array.isArray(value) && value.length === 3 && value.every(finite);

/** What a shape value is checked against: the declared size (mm) and the row's own widths and height. */
export interface ShapeLimits {
  size: { W: number; D: number; H: number };
  row: { topMm: number; bottomMm: number; heightMm: number };
}
const slack = (value: number): number => Math.max(10, 0.02 * value);

/** The lines of a dropped value (`sc-4c`'s measure answer). */
export const SHAPE_DROPPED = {
  axis: (size: ShapeLimits['size']): string => `axis not read: give ${AXIS_MIN_POINTS} to ${AXIS_MAX_POINTS} centreline points [x_mm, y_mm, z_mm] inside the product's box `
    + `(x ${mm(-size.W / 2)}..${mm(size.W / 2)}, y ${mm(-size.D / 2)}..${mm(size.D / 2)}, z 0..${mm(size.H)})`,
  section: `section not read: rect, round or superellipse`,
  crown: (most: number): string => `crown_mm not read: a number from 0 (flat) to ${mm(most)} mm`,
  crownFace: 'crown_face not read: top, front, back or sides; read as top',
  edges: 'edges not read: {front, back, sides, top} radii in mm',
  edge: (key: string, most: number): string => (EDGE_KEYS as readonly string[]).includes(key)
    ? `edges.${key} not read: a radius from 0 (sharp) to ${mm(most)} mm` : `edges.${key.slice(0, 16)} not read: the edges are front, back, sides and top`,
  profilePart: (edge: string, part: string): string => `profile ${edge}: its part ${part} is not a part of the table; read without a part`,
  profileZ: (edge: string, h: number): string => `profile ${edge}: z_mm not read: a height from 0 to ${mm(h)} mm`,
} as const;

/** The most a radius or a crown of the row may be: half its largest extent (a round section's radius is half its width). */
const mostOf = (row: ShapeLimits['row']): number => Math.max(row.topMm, row.bottomMm, row.heightMm) / 2;

/**
 * A part row's shape as `measure` sent it (snake case); every value that does not read is left out with a line (`part:
 * what`), never a refusal. Nothing given: an empty shape and no line.
 */
export function shapeOfInput(raw: Record<string, unknown>, part: string, limits: ShapeLimits): { shape: PartShape; dropped: string[] } {
  const shape: PartShape = {};
  const dropped: string[] = [];
  const drop = (line: string) => dropped.push(`${part}: ${line}`);
  const { W, D, H } = limits.size;
  if (raw.axis !== undefined) {
    const points = Array.isArray(raw.axis) ? raw.axis : [];
    const inBox = (p: Point3) => Math.abs(p[0]) <= W / 2 + slack(W) && Math.abs(p[1]) <= D / 2 + slack(D) && p[2] >= -slack(H) && p[2] <= H + slack(H);
    if (points.length >= AXIS_MIN_POINTS && points.length <= AXIS_MAX_POINTS && points.every(isPoint3) && (points as Point3[]).every(inBox)) {
      shape.axis = (points as Point3[]).map((p) => [tenth(p[0]), tenth(p[1]), tenth(p[2])] as Point3);
    } else drop(SHAPE_DROPPED.axis(limits.size));
  }
  if (raw.section !== undefined) {
    if (isSection(raw.section)) shape.section = raw.section;
    else drop(SHAPE_DROPPED.section);
  }
  const most = mostOf(limits.row);
  if (raw.crown_mm !== undefined) {
    if (finite(raw.crown_mm) && raw.crown_mm >= 0 && raw.crown_mm <= most) {
      shape.crownMm = tenth(raw.crown_mm);
      if (raw.crown_face !== undefined && !isCrownFace(raw.crown_face)) drop(SHAPE_DROPPED.crownFace);
      shape.crownFace = isCrownFace(raw.crown_face) ? raw.crown_face : 'top';
    } else drop(SHAPE_DROPPED.crown(most));
  }
  if (raw.edges !== undefined) {
    if (!isRecord(raw.edges)) drop(SHAPE_DROPPED.edges);
    else {
      const edges: Partial<Record<EdgeKey, number>> = {};
      for (const [key, value] of Object.entries(raw.edges).slice(0, 8)) {
        if ((EDGE_KEYS as readonly string[]).includes(key) && finite(value) && value >= 0 && value <= most) edges[key as EdgeKey] = tenth(value);
        else drop(SHAPE_DROPPED.edge(key, most));
      }
      if (Object.keys(edges).length > 0) shape.edges = edges;
    }
  }
  return { shape, dropped };
}

/** A stored row's shape (camel case, as `shapeOfInput` made it), read back with the same caps; what does not read is left out. */
export function shapeOfStored(raw: Record<string, unknown>): PartShape {
  const shape: PartShape = {};
  if (Array.isArray(raw.axis) && raw.axis.length >= AXIS_MIN_POINTS && raw.axis.length <= AXIS_MAX_POINTS && raw.axis.every(isPoint3)) shape.axis = (raw.axis as Point3[]).map((p) => [p[0], p[1], p[2]] as Point3);
  if (isSection(raw.section)) shape.section = raw.section;
  if (finite(raw.crownMm) && raw.crownMm >= 0) {
    shape.crownMm = raw.crownMm;
    shape.crownFace = isCrownFace(raw.crownFace) ? raw.crownFace : 'top';
  }
  if (isRecord(raw.edges)) {
    const edges: Partial<Record<EdgeKey, number>> = {};
    for (const key of EDGE_KEYS) if (finite(raw.edges[key]) && (raw.edges[key] as number) >= 0) edges[key] = raw.edges[key] as number;
    if (Object.keys(edges).length > 0) shape.edges = edges;
  }
  return shape;
}

const sub = (a: Point3, b: Point3): Point3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const length = (a: Point3): number => Math.hypot(a[0], a[1], a[2]);

/** How far the axis's inner points stray from its chord (mm), and how far its chord leans off the nearest of x, y and z (degrees). */
export function axisForm(axis: readonly Point3[]): { bendMm: number; leanDeg: number } {
  const first = axis[0]!, last = axis[axis.length - 1]!;
  const chord = sub(last, first);
  const span = length(chord);
  if (span === 0) return { bendMm: Math.max(0, ...axis.map((p) => length(sub(p, first)))), leanDeg: 0 };
  const unit: Point3 = [chord[0] / span, chord[1] / span, chord[2] / span];
  let bend = 0;
  for (const p of axis) {
    const v = sub(p, first);
    const along = v[0] * unit[0] + v[1] * unit[1] + v[2] * unit[2];
    bend = Math.max(bend, length([v[0] - along * unit[0], v[1] - along * unit[1], v[2] - along * unit[2]]));
  }
  const lean = Math.acos(Math.min(1, Math.max(...unit.map(Math.abs)))) * (180 / Math.PI);
  return { bendMm: tenth(bend), leanDeg: tenth(lean) };
}

/**
 * Whether the row declares a curved or soft part, which `agent-form.ts` then reads on every build: an axis that bends or
 * leans, a round or superellipse section, a crown above 0 or a rounded edge. A straight upright axis, rect, crown 0 and sharp
 * edges declare nothing (a box product's rows stay as they were).
 */
export function declaresForm(shape: PartShape): boolean {
  const axis = shape.axis ? axisForm(shape.axis) : null;
  return (axis !== null && (axis.bendMm > AXIS_BEND_MM || axis.leanDeg > AXIS_LEAN_DEG))
    || shape.section === 'round' || shape.section === 'superellipse'
    || (shape.crownMm ?? 0) > 0 || Object.values(shape.edges ?? {}).some((radius) => radius > 0);
}

/** A traced edge's points resampled evenly along its length to at most `max` (its ends kept), 0.1 mm; fewer are kept as they are. */
export function resamplePoints(points: readonly (readonly [number, number])[], max = PROFILE_STORED_POINTS): [number, number][] {
  const round = (p: readonly [number, number]): [number, number] => [tenth(p[0]), tenth(p[1])];
  if (points.length <= max) return points.map(round);
  const cumulative = [0];
  for (let i = 1; i < points.length; i++) cumulative.push(cumulative[i - 1]! + Math.hypot(points[i]![0] - points[i - 1]![0], points[i]![1] - points[i - 1]![1]));
  const total = cumulative[cumulative.length - 1]!;
  if (total === 0) return Array.from({ length: max }, (_v, i) => round(points[Math.round((i * (points.length - 1)) / (max - 1))]!));
  const out: [number, number][] = [];
  let at = 0;
  for (let k = 0; k < max; k++) {
    const target = (k * total) / (max - 1);
    while (at < points.length - 2 && cumulative[at + 1]! < target) at++;
    const span = cumulative[at + 1]! - cumulative[at]!;
    const t = span === 0 ? 0 : Math.min(1, Math.max(0, (target - cumulative[at]!) / span));
    out.push(round([points[at]![0] + t * (points[at + 1]![0] - points[at]![0]), points[at]![1] + t * (points[at + 1]![1] - points[at]![1])]));
  }
  return out;
}

/** Stored profile points read back: at most `PROFILE_STORED_POINTS` pairs of numbers; none when they do not read. */
export function storedPointsOf(value: unknown): [number, number][] | undefined {
  if (!Array.isArray(value) || value.length === 0 || value.length > PROFILE_STORED_POINTS) return undefined;
  return value.every((p) => Array.isArray(p) && p.length === 2 && p.every(finite)) ? (value as [number, number][]).map((p) => [p[0], p[1]]) : undefined;
}

/**
 * Item 4: an update's entries merged into the accepted ones by their key: an entry of the update replaces the one of the same
 * key in place, a new key is added at the end. Applying the same update twice gives the same list (the loop reads a turn's
 * measure twice, once as the state and once for its answer).
 */
export function mergeByKey<T>(previous: readonly T[], update: readonly T[], key: (entry: T) => string): T[] {
  const out = [...previous];
  for (const entry of update) {
    const at = out.findIndex((old) => key(old) === key(entry));
    if (at >= 0) out[at] = entry;
    else out.push(entry);
  }
  return out;
}

/**
 * Review of step 2: an update's entries put in place of EVERY accepted entry of their key (at the first one's place), a new
 * key's entries added at the end: for rows whose key may repeat in a table (a part's thickness rows), so no stale row of the
 * key is left beside the new one. Applying the same update twice gives the same list.
 */
export function replaceByKey<T>(previous: readonly T[], update: readonly T[], key: (entry: T) => string): T[] {
  const keys = new Set(update.map(key));
  const placed = new Set<string>();
  const out: T[] = [];
  for (const old of previous) {
    const k = key(old);
    if (!keys.has(k)) out.push(old);
    else if (!placed.has(k)) {
      placed.add(k);
      out.push(...update.filter((entry) => key(entry) === k));
    }
  }
  out.push(...update.filter((entry) => !placed.has(key(entry))));
  return out;
}

/** A row's shape as the reviewer reads it in the table (nothing for a row without one, so older tables read as before). */
export function shapeText(shape: PartShape): string {
  const parts: string[] = [];
  if (shape.section) parts.push(`section ${shape.section}`);
  if (shape.crownMm !== undefined) parts.push(`crown ${mm(shape.crownMm)} (${shape.crownFace ?? 'top'})`);
  const edges = EDGE_KEYS.filter((key) => shape.edges?.[key] !== undefined).map((key) => `${key} ${mm(shape.edges![key]!)}`);
  if (edges.length > 0) parts.push(`edge radii ${edges.join(', ')}`);
  if (shape.axis) parts.push(`axis ${shape.axis.map((p) => `(${p.map(mm).join(', ')})`).join(' ')}`);
  return parts.length > 0 ? `; shape: ${parts.join('; ')} mm` : '';
}
