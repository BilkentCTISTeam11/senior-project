/**
 * OC-30 step 6b (B2): which way the wood grain of a build runs. Pure geometry and words; the streaks themselves are read by
 * `grainOf` (`swatch-grain.ts`) in `material-pick.ts`, and the finish turns the texture (`library-apply.ts`).
 *
 * A part is a member (a leg, a rail, a slat: sawn along its grain, never turned), a board (upright or flat) or a body (a carcass, a
 * column). A direction is kept per facing: a cabinet's fronts may run up, its sides too or not, its top along the width. What was measured
 * on one facing says nothing of another; only words speak for every upright face.
 */
import type { Document, Node } from '@gltf-transform/core';
import { Primitive } from '@gltf-transform/core';
import { wordsOfName } from './material-families';
import { partFrameOf, surfaceCovariance, type PartFrame } from './part-frame';

/** `front`: boards that face the front or back; `side`: those that face left or right; `body`: a carcass's or column's upright faces; `flat`: tops and shelves. */
export type GrainFacing = 'front' | 'side' | 'body' | 'flat';
export const GRAIN_FACINGS: readonly GrainFacing[] = ['front', 'side', 'body', 'flat'];
export type UprightGrain = 'vertical' | 'horizontal';
/** `depth`: front to back. */
export type FlatGrain = 'width' | 'depth';
/** The known directions by facing. Absent: not known, the longer side as before. */
export interface GrainDirection { front?: UprightGrain; side?: UprightGrain; body?: UprightGrain; flat?: FlatGrain }
export type GrainSource = 'measured' | 'said';
/** What a pick keeps of it, and where each came from. */
export interface GrainPick extends GrainDirection { from: Partial<Record<GrainFacing, GrainSource>> }

/** A part whose second extent is at most this is a member (mm): sawn rails and slats are cut up to about this wide. */
export const GRAIN_MEMBER_MAX_MM = 120;
/** A longer part of a compact section (a post), or a longer strip of a board (a bed rail), than this is a member too, however thick. */
export const GRAIN_POST_RATIO = 4;
export const GRAIN_STRIP_RATIO = 8;
/** A board's thickness is at most this share of its second extent. */
export const GRAIN_BOARD_THICKNESS = 0.25;
/** Members under this share of a material's surface do not leave open which face a region is on. */
export const GRAIN_MEMBER_AREA = 0.05;
/** A body's top is covered when one part lies on at least this share of it, at most `GRAIN_COVER_GAP_MM` above. */
export const GRAIN_COVERED = 0.9;
export const GRAIN_COVER_GAP_MM = 5;
/** Streaks this near the image's vertical (or, on a flat face, its horizontal) run that way; on an upright face past `GRAIN_LEVEL_DEG` they are level. */
export const GRAIN_NEAR_DEG = 30;
export const GRAIN_LEVEL_DEG = 45;
/** On other than FRONT photos the level edges of a turned face may stand steep: nearer the vertical is asked. */
export const GRAIN_NEAR_TURNED_DEG = 20;
/**
 * A face seen at an angle is squeezed, and any figure on it then looks drawn out across the squeeze: flat faces side to side, turned upright
 * ones up and down. Squeezed by 2 (60 degrees off), a figure without a direction reads a coherence of (4 - 1) / (4 + 1) at most, so a reading that way must have more.
 */
export const GRAIN_SQUEEZED_COHERENCE = 0.6;

export type WoodPartKind = 'member' | 'front' | 'side' | 'flat' | 'body';
export interface WoodPart {
  name: string;
  kind: WoodPartKind;
  /** Where one can see its grain; null: a member, or a body whose top shows as well as its sides. */
  facing: GrainFacing | null;
  area: number;
}

/** What a part is, from its extents (mm) along its own frame's x, y, z axes (y the one nearest to up, z the one nearest to front to back). */
export function partKindOf(extents: readonly number[]): WoodPartKind {
  const [first, second, third] = [...extents].sort((a, b) => b - a) as [number, number, number];
  const compact = third > GRAIN_BOARD_THICKNESS * second;
  if (!(second > GRAIN_MEMBER_MAX_MM) || first >= (compact ? GRAIN_POST_RATIO : GRAIN_STRIP_RATIO) * second) return 'member';
  return compact ? 'body' : extents[1] === third ? 'flat' : extents[2] === third ? 'front' : 'side';
}

interface Shape { positions: number[]; order: number[]; low: number[]; high: number[]; area: number; frame: PartFrame }

/** A node's triangles in world millimetres, their box, area and frame. Null without triangles. */
function shapeOf(node: Node): Shape | null {
  const m = node.getWorldMatrix();
  const positions: number[] = [], order: number[] = [];
  for (const prim of node.getMesh()?.listPrimitives() ?? []) {
    const array = prim.getAttribute('POSITION')?.getArray();
    if (!array || prim.getMode() !== Primitive.Mode.TRIANGLES) continue;
    const offset = positions.length / 3;
    for (let i = 0; i + 2 < array.length; i += 3) for (let c = 0; c < 3; c++) positions.push((m[c]! * array[i]! + m[4 + c]! * array[i + 1]! + m[8 + c]! * array[i + 2]! + m[12 + c]!) * 1000);
    const indices = prim.getIndices()?.getArray();
    for (let i = 0; i < (indices ? indices.length : array.length / 3); i++) order.push(offset + (indices ? Number(indices[i]) : i));
  }
  if (order.length < 3) return null;
  const low = [Infinity, Infinity, Infinity], high = [-Infinity, -Infinity, -Infinity];
  positions.forEach((v, i) => { low[i % 3] = Math.min(low[i % 3]!, v); high[i % 3] = Math.max(high[i % 3]!, v); });
  let area = 0;
  for (let t = 0; t + 2 < order.length; t += 3) {
    const p = (k: number): number[] => positions.slice(order[t + k]! * 3, order[t + k]! * 3 + 3);
    const a = p(0), b = p(1), c = p(2), u = b.map((v, i) => v - a[i]!), w = c.map((v, i) => v - a[i]!);
    area += Math.hypot(u[1]! * w[2]! - u[2]! * w[1]!, u[2]! * w[0]! - u[0]! * w[2]!, u[0]! * w[1]! - u[1]! * w[0]!) / 2;
  }
  return { positions, order, low, high, area, frame: partFrameOf(surfaceCovariance(positions, order)) };
}

/** A part's extents (mm) along its own frame's axes. */
export function frameExtents(positions: ArrayLike<number>, frame: PartFrame): [number, number, number] {
  return frame.axes.map((axis) => {
    let low = Infinity, high = -Infinity;
    for (let i = 0; i + 2 < positions.length; i += 3) {
      const d = positions[i]! * axis[0] + positions[i + 1]! * axis[1] + positions[i + 2]! * axis[2];
      if (d < low) low = d;
      if (d > high) high = d;
    }
    return high > low ? high - low : 0;
  }) as [number, number, number];
}

/** The parts of the build that carry one of these materials, by material. */
export function woodPartsOf(doc: Document, materials: ReadonlySet<string>): Map<string, WoodPart[]> {
  const shapes = doc.getRoot().listNodes().flatMap((node) => { const shape = shapeOf(node); return shape ? [{ node, shape }] : []; });
  const out = new Map<string, WoodPart[]>();
  for (const { node, shape } of shapes) {
    const names = new Set((node.getMesh()?.listPrimitives() ?? []).map((prim) => prim.getMaterial()?.getName() ?? '').filter((name) => materials.has(name)));
    if (names.size === 0) continue;
    const kind = partKindOf(frameExtents(shape.positions, shape.frame));
    const top = (shape.high[0]! - shape.low[0]!) * (shape.high[2]! - shape.low[2]!);
    const covered = kind === 'body' && shapes.some(({ node: other, shape: over }) => other !== node && Math.abs(over.low[1]! - shape.high[1]!) <= GRAIN_COVER_GAP_MM
      && Math.max(0, Math.min(shape.high[0]!, over.high[0]!) - Math.max(shape.low[0]!, over.low[0]!)) * Math.max(0, Math.min(shape.high[2]!, over.high[2]!) - Math.max(shape.low[2]!, over.low[2]!)) >= GRAIN_COVERED * top);
    const part: WoodPart = { name: node.getName(), kind, facing: kind === 'member' || (kind === 'body' && !covered) ? null : kind, area: shape.area };
    for (const name of names) out.set(name, [...(out.get(name) ?? []), part]);
  }
  return out;
}

/** The facing a region of this material lies on: the part's it names, else when the material leaves no choice. Null: not known. */
export function facingOfRegion(parts: readonly WoodPart[], part: string | undefined): GrainFacing | null {
  const one = (list: readonly WoodPart[]): GrainFacing | null => { const seen = new Set(list.map((entry) => entry.facing)); return seen.size === 1 ? [...seen][0]! : null; };
  // A part may be built in pieces (`top_1`, `top_2`). A name no part of this material answers to leaves the face unknown.
  if (part !== undefined) return one(parts.filter((entry) => entry.name === part || (entry.name.startsWith(`${part}_`) && /^\d+$/.test(entry.name.slice(part.length + 1)))));
  const total = parts.reduce((sum, entry) => sum + entry.area, 0);
  const members = parts.filter((entry) => entry.kind === 'member').reduce((sum, entry) => sum + entry.area, 0);
  return total > 0 && members <= GRAIN_MEMBER_AREA * total ? one(parts.filter((entry) => entry.kind !== 'member')) : null;
}

/** What streaks (`grainOf`) in the photo say on a facing; null when they say nothing. `angle`: degrees from right towards down; `front`: a FRONT photo. */
export function directionOnFacing(facing: GrainFacing, streaks: { angle: number; coherence: number }, front: boolean): GrainDirection | null {
  const offVertical = Math.abs((((streaks.angle % 180) + 180) % 180) - 90);
  const strong = streaks.coherence > GRAIN_SQUEEZED_COHERENCE;
  if (facing === 'flat') {
    if (!front) return null;
    return offVertical <= GRAIN_NEAR_DEG ? { flat: 'depth' } : offVertical >= 90 - GRAIN_NEAR_DEG && strong ? { flat: 'width' } : null;
  }
  // A front board on a FRONT photo is seen straight on; every other upright face may be turned.
  const straight = front && facing === 'front';
  if (offVertical <= (straight ? GRAIN_NEAR_DEG : GRAIN_NEAR_TURNED_DEG)) return straight || strong ? { [facing]: 'vertical' } : null;
  return offVertical > GRAIN_LEVEL_DEG ? { [facing]: 'horizontal' } : null;
}

const GRAIN: ReadonlySet<string> = new Set(['grain', 'grained', 'damar', 'damarli', 'damarlar']);
/** What a name or an answer says of the grain ("knotty oak, vertical grain", "dikey damarlı meşe"). Two opposite words say nothing. */
export function saidDirection(name: string): GrainDirection {
  const words = wordsOfName(name);
  if (!words.some((word) => GRAIN.has(word))) return {};
  const has = (word: string): boolean => words.includes(word);
  const run = (...sequence: string[]): boolean => words.some((_, i) => sequence.every((word, k) => words[i + k] === word));
  const vertical = has('vertical') || has('dikey'), horizontal = has('horizontal') || has('yatay');
  const depth = run('front', 'to', 'back') || run('onden', 'arkaya'), width = run('side', 'to', 'side') || run('left', 'to', 'right') || run('soldan', 'saga');
  const upright = vertical ? 'vertical' as const : 'horizontal' as const;
  return {
    ...(vertical !== horizontal ? { front: upright, side: upright, body: upright } : {}),
    ...(depth !== width ? { flat: depth ? 'depth' as const : 'width' as const } : {}),
  };
}

/** The readings of one material and what was said: a clear reading wins on its facing; readings that contradict each other are none. Null: nothing known. */
export function settleGrain(readings: readonly GrainDirection[], said: GrainDirection): GrainPick | null {
  const out: GrainPick = { from: {} };
  for (const facing of GRAIN_FACINGS) {
    const seen = new Set(readings.flatMap((entry) => (entry[facing] ? [entry[facing]] : [])));
    const value = seen.size === 1 ? [...seen][0]! : said[facing];
    if (!value) continue;
    Object.assign(out, { [facing]: value });
    out.from[facing] = seen.size === 1 ? 'measured' : 'said';
  }
  return Object.keys(out.from).length > 0 ? out : null;
}

/** A pick's directions without where they came from. */
export const directionOf = ({ from: _from, ...direction }: GrainPick): GrainDirection => direction;

/** A stored grain read back into its closed shape. */
export function grainPickOf(value: unknown): GrainPick | null {
  if (typeof value !== 'object' || value === null) return null;
  const raw = value as Record<string, unknown>;
  const from = (typeof raw.from === 'object' && raw.from !== null ? raw.from : {}) as Record<string, unknown>;
  const out: GrainPick = { from: {} };
  for (const facing of GRAIN_FACINGS) {
    const v = raw[facing];
    if (facing === 'flat' ? v !== 'width' && v !== 'depth' : v !== 'vertical' && v !== 'horizontal') continue;
    Object.assign(out, { [facing]: v });
    out.from[facing] = from[facing] === 'measured' ? 'measured' : 'said';
  }
  return Object.keys(out.from).length > 0 ? out : null;
}

/** The streak targets (0 across, 90 down, by face axis) of a part of this kind; null: the rule's. A board's narrow edges keep the rule's. */
export function grainTargets(kind: WoodPartKind, grain: GrainDirection): Partial<Record<0 | 1 | 2, number>> | null {
  const up = (value: UprightGrain): number => (value === 'vertical' ? 90 : 0);
  if (kind === 'front' && grain.front) return { 2: up(grain.front) };
  if (kind === 'side' && grain.side) return { 0: up(grain.side) };
  const flat = (kind === 'flat' || kind === 'body') && grain.flat ? { 1: grain.flat === 'depth' ? 90 : 0 } : {};
  const body = kind === 'body' && grain.body ? { 0: up(grain.body), 2: up(grain.body) } : {};
  const out = { ...flat, ...body };
  return Object.keys(out).length > 0 ? out : null;
}
