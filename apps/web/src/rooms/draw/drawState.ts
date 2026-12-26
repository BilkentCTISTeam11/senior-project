import { cornerFrom, headingTo, mmOf, parseLength, resolvePoint, segmentsIntersect, sharpCorners, type DraftPoint, type LengthRefusal, type LengthUnit } from '@keyif/scene-engine';
import { type Vec2 } from '@keyif/scene-schema';
import { MAX_CORNERS, MAX_WALL_M, MIN_WALL_M } from './limits';

/** PRO-V2-14 section 6: the rules of drawing an outline, without a screen. The page owns the outline; everything here is given it and gives the next one. */

/**
 * Why a corner or a wall was not taken. Walls are 0-based. `RANGE` is about a typed length; `SHORT` and `LONG` about a corner, `LONG_CLOSE` about
 * the wall that closes the room. `DIRECTION` and `EMPTY`: something is still missing.
 */
export type DrawRefusal =
  | { kind: 'RANGE' | 'SHORT' | 'LONG' | 'LONG_CLOSE' | 'DOUBLED' | 'FULL' | 'FEW' | 'DIRECTION' | 'EMPTY' | 'ANGLE' }
  /** Beside the first corner without being on it. `close`: the room can be closed as it is. */
  | { kind: 'NEAR'; close: boolean; stands?: true }
  /** `stands`: closing was refused for a corner that is there already, so it has to be taken back first. */
  | { kind: 'SPIKE'; walls: [number, number]; stands?: true }
  | { kind: 'LENGTH'; reason: LengthRefusal };

/** Where the pointer is, in metres, and what holds for it now (Shift and Alt are worked in). */
export interface Aim {
  pointer: Vec2;
  radius: number;
  ortho: boolean;
  snap: boolean;
}
/** Metres and degrees. An arrow is an angle too. */
export interface Typed {
  length?: number;
  angle?: number;
}
/** Nothing in it: the pointer was no place, and nothing happens. */
export interface Placed {
  outline?: Vec2[];
  closed?: Vec2[];
  /** With `closed`: the length its last wall has got, in metres, when it is not the one that was typed or drawn. */
  lastWall?: number;
  refusal?: DrawRefusal;
}

const distance = (a: Vec2, b: Vec2) => Math.hypot(a[0] - b[0], a[1] - b[1]);
const isSame = (a: Vec2, b: Vec2) => mmOf(a[0]) === mmOf(b[0]) && mmOf(a[1]) === mmOf(b[1]);
const isShort = (a: Vec2, b: Vec2) => mmOf(distance(a, b)) < mmOf(MIN_WALL_M);
const isLong = (a: Vec2, b: Vec2) => mmOf(distance(a, b)) > mmOf(MAX_WALL_M);

/**
 * How near to the first corner a typed wall has to end to close the room. Every slanted wall ends up to 0.71 mm beside its exact place, and that
 * adds up; the walls along the grid add nothing. Between 2 and 5 mm: far under the 100 mm in which no other corner may stand anyway.
 */
function meets(outline: readonly Vec2[], heading: number): number {
  const isSlanted = (to: Vec2, i: number) => mmOf(to[0]) !== mmOf(outline[i]![0]) && mmOf(to[1]) !== mmOf(outline[i]![1]);
  const slanted = outline.slice(1).filter(isSlanted).length + (heading % 90 === 0 ? 0 : 1);
  return slanted === 0 ? 0 : Math.min(0.005, Math.max(0.002, slanted * 0.00075));
}

/** The angle of the guide through the last corner that the pointer is caught on: a wall at 90 degrees to a slanted one is then exact. */
function guideHeading(goal: DraftPoint, last: Vec2, pointer: Vec2): { heading: number; goal: DraftPoint } | null {
  const guide = goal.guides.find((g) => Math.abs((last[0] - g.through[0]) * g.dir[1] - (last[1] - g.through[1]) * g.dir[0]) < 1e-6);
  if (!guide) return null;
  const side = (pointer[0] - last[0]) * guide.dir[0] + (pointer[1] - last[1]) * guide.dir[1] < 0 ? -1 : 1;
  const heading = headingTo([0, 0], [guide.dir[0] * side, guide.dir[1] * side]);
  return heading === null ? null : { heading, goal: { ...goal, guides: [guide] } };
}

/**
 * Where the next corner would go. Null when the pointer is no place. `DIRECTION`: a length was typed, but nothing says where to. `EMPTY`: there is
 * neither a length nor a pointer.
 */
export function goalOf(outline: readonly Vec2[], typed: Typed, aim: Aim | null): DraftPoint | 'DIRECTION' | 'EMPTY' | null {
  const last = outline[outline.length - 1];
  const { length, angle } = typed;
  const caught = (withAngle?: number) => (aim ? resolvePoint(outline, aim.pointer, { ortho: aim.ortho, snap: aim.snap, radius: aim.radius, angle: withAngle }) : null);
  if (!last || length === undefined) return aim ? caught(last && angle) : 'EMPTY';

  let heading = angle ?? null;
  let guides: DraftPoint['guides'] = [];
  if (heading === null) {
    if (!aim) return 'DIRECTION';
    const goal = caught();
    if (!goal) return null;
    const guided = aim.ortho ? null : guideHeading(goal, last, aim.pointer);
    heading = guided?.heading ?? (aim.ortho ? headingTo(last, aim.pointer, { ortho: true }) : headingTo(last, goal.point));
    guides = guided?.goal.guides ?? [];
    if (heading === null) return 'DIRECTION';
  }
  const end = cornerFrom(last, length, heading);
  if (!end) return null;
  const closes = outline.length >= 3 && (isSame(end, outline[0]!) || distance(end, outline[0]!) <= meets(outline, heading));
  return { point: closes ? outline[0]! : end, snap: closes ? 'end' : 'none', guides, closes };
}

/**
 * Whether the outline may be closed as it is. Walls that cross may: they are shown in red and the save says so. `typed` is the length that was
 * meant for the last wall. A kept outline that ends beside its first corner is closed on that corner.
 */
export function closeOutline(drawn: readonly Vec2[], typed?: number): Placed {
  if (drawn.length < 3) return { refusal: { kind: 'FEW' } };
  let outline = drawn;
  while (outline.length > 1 && isShort(outline[outline.length - 1]!, outline[0]!)) outline = outline.slice(0, -1);
  const n = outline.length;
  if (n < 3) return { refusal: { kind: 'NEAR', close: false, stands: true } };
  if (isLong(outline[n - 1]!, outline[0]!)) return { refusal: { kind: 'LONG_CLOSE' } };
  const sharp = sharpCorners(outline, { closed: true });
  // The closing wall makes two corners; one that was sharp before stays its own matter.
  if (sharp.includes(n - 1)) return { refusal: { kind: 'SPIKE', walls: [n - 2, n - 1], stands: true } };
  if (sharp.includes(0)) return { refusal: { kind: 'SPIKE', walls: [n - 1, 0], stands: true } };
  const last = distance(outline[n - 1]!, outline[0]!);
  const meant = n < drawn.length ? distance(outline[n - 1]!, drawn[n]!) : typed;
  // A length that is further away was typed for another wall.
  const isChanged = meant !== undefined && mmOf(meant) !== mmOf(last) && Math.abs(meant - last) < MIN_WALL_M;
  return { closed: [...outline], ...(isChanged && { lastWall: last }) };
}

/** Why the corner is not taken, or null. Doubled corner, length, beside the first corner, spike, 40 corners: the first that applies. */
export function wrongWith(outline: readonly Vec2[], goal: DraftPoint): DrawRefusal | null {
  const n = outline.length;
  if (n === 0) return null;
  if (goal.closes) return closeOutline(outline).refusal ?? null;
  if (outline.some((corner) => isSame(corner, goal.point))) return { kind: 'DOUBLED' };
  if (isShort(outline[n - 1]!, goal.point)) return { kind: 'SHORT' };
  if (isLong(outline[n - 1]!, goal.point)) return { kind: 'LONG' };
  // It would leave a last wall that is too short, so the room could never be closed.
  if (n > 1 && isShort(goal.point, outline[0]!)) return { kind: 'NEAR', close: closeOutline(outline).closed !== undefined };
  if (sharpCorners([...outline, goal.point], { closed: false }).includes(n - 1)) return { kind: 'SPIKE', walls: [n - 2, n - 1] };
  return n >= MAX_CORNERS ? { kind: 'FULL' } : null;
}

/** One step: from the pointer, the fields or the keys to the next outline, or to the first reason against it. */
export function place(outline: readonly Vec2[], typed: Typed, aim: Aim | null): Placed {
  const goal = goalOf(outline, typed, aim);
  if (goal === null) return {};
  if (typeof goal === 'string') return { refusal: { kind: goal } };
  const refusal = wrongWith(outline, goal);
  if (refusal) return { refusal };
  if (goal.closes) return closeOutline(outline, typed.length);
  const next = [...outline, goal.point];
  // The first corner of a typed wall comes with its wall.
  if (outline.length === 0 && typed.length !== undefined && typed.angle !== undefined) return place(next, typed, null);
  return { outline: next };
}

/** The walls of an outline that cross another one. While it is open the wall that would close it is not there yet. */
export function crossingWalls(outline: readonly Vec2[], closed = false): number[] {
  const crossing = new Set<number>();
  const n = outline.length;
  const walls = closed ? n : n - 1;
  for (let i = 0; i < walls; i++)
    for (let j = i + 2; j < walls; j++)
      // The first and the last wall of a closed outline share a corner.
      if (!(closed && i === 0 && j === n - 1) && segmentsIntersect(outline[i]!, outline[i + 1]!, outline[j]!, outline[(j + 1) % n]!)) crossing.add(i).add(j);
  return [...crossing].sort((a, b) => a - b);
}

/** What stands in the fields and switches of the bar. */
export interface DrawInput {
  length: string;
  /** The unit the length was begun in: a number never changes its meaning under the hand. Null while the field is empty. */
  unit: LengthUnit | null;
  angle: string;
  /** The arrow that was pressed, in degrees. */
  arrow: number | null;
  ortho: boolean;
  snap: boolean;
  refusal: DrawRefusal | null;
}
export const FIRST_INPUT: DrawInput = { length: '', unit: null, angle: '', arrow: null, ortho: true, snap: true, refusal: null };

export type DrawAction =
  | { type: 'length'; text: string; unit: LengthUnit }
  | { type: 'angle'; text: string }
  | { type: 'arrow'; angle: number | null }
  | { type: 'ortho' | 'snap' }
  /** A corner was placed or taken back, or Escape: what was typed is done with. */
  | { type: 'placed' }
  | { type: 'refused'; refusal: DrawRefusal }
  | { type: 'calm' };

export function input(state: DrawInput, action: DrawAction): DrawInput {
  switch (action.type) {
    case 'length':
      return { ...state, length: action.text, unit: action.text === '' ? null : (state.unit ?? action.unit), refusal: null };
    case 'angle':
      return { ...state, angle: action.text, arrow: null, refusal: null };
    case 'arrow':
      return { ...state, arrow: action.angle, angle: '', refusal: null };
    case 'ortho':
      return { ...state, ortho: !state.ortho };
    case 'snap':
      return { ...state, snap: !state.snap };
    case 'placed':
      return { ...FIRST_INPUT, ortho: state.ortho, snap: state.snap };
    case 'refused':
      return { ...state, refusal: action.refusal };
    case 'calm':
      return state.refusal ? { ...state, refusal: null } : state;
  }
}

export const isTyping = (state: DrawInput) => state.length !== '' || state.angle !== '' || state.arrow !== null;

/** The fields as numbers, or the first text that cannot be read. */
export function typedOf(state: DrawInput): { typed: Typed } | { refusal: DrawRefusal } {
  const typed: Typed = {};
  if (state.length.trim() !== '') {
    const read = parseLength(state.length, state.unit ?? 'cm');
    if (!read.ok) return { refusal: read.reason === 'TOO_LARGE' ? { kind: 'RANGE' } : { kind: 'LENGTH', reason: read.reason } };
    if (read.metres < MIN_WALL_M || read.metres > MAX_WALL_M) return { refusal: { kind: 'RANGE' } };
    typed.length = read.metres;
  }
  if (state.arrow !== null) typed.angle = state.arrow;
  if (state.angle.trim() !== '') {
    const text = state.angle.trim();
    const angle = /^\d{1,3}([.,]\d{0,3})?$/.test(text) ? Number(text.replace(',', '.')) : Number.NaN;
    if (!(angle <= 360)) return { refusal: { kind: 'ANGLE' } };
    typed.angle = angle;
  }
  return { typed };
}
