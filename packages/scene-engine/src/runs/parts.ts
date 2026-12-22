/**
 * CV3-04 §4 — run parts: the worktop, the plinth with its returns and the cornice of every attached run, derived from the
 * members' own reserved zones (never stored). Pure and deterministic; the server (`validateScene`) and the editor read
 * the same result, and `inRun` is exactly the set of members whose zones the run draws (M2), so a zone is never drawn
 * twice and never missing.
 *
 * Frame: `u` along the run's wall `dir` from the wall start, `w` along the inward normal from the wall face, world `y`.
 * Every part is a convex prism: a plan quad (two edges parallel to `u`, the other two straight cut lines `u = a + b·w`)
 * and a `y` band. Corners are butt joints (ADR-04-2): the owner run's corner piece runs through to the joiner wall, the
 * joiner's piece butts into it.
 */
import type { KitchenRun, RoomDocument, SceneDocument, Vec2 } from '@keyif/scene-schema';
import { minCeilingOverFootprint, type CeilingMembersField } from '../ceilingSurface';
import {
  FRONT_DEFAULT_MATERIAL_KEY,
  GRAIN_MATERIAL_KEYS,
  WALL_LEG_DEPTH,
  WORKTOP_DEFAULT_MATERIAL_KEY,
  type LineCarcass,
} from '../carcass/constants';
import { PART_LENGTH_AXIS, PART_UNITS_PER_METRE, PART_WIDTH_AXIS, carcassLayout, type Part, type PartAxis } from '../carcass/parts';
import { moduleCarcassInput } from '../carcass/plan';
import { convexPolygonsOverlap, distancePointToSegment, footprintCorners } from '../geometry';
import { ensureCounterClockwise, signedArea, wallsOf } from '../polygon';
import { recessCutoutsByHost } from '../recessPlacement';
import { wallAttachmentOf } from '../structures';
import type { TemplateCatalog, TemplateCatalogEntry } from '../templateCatalog';
import type { PlacementIssue, ProductDims } from '../validation';
import {
  CORNER_ANGLE_TOL,
  CORNER_GAP_TOL,
  CORNICE_MIN_H,
  CUTOUT_ALIGN_TOL_DEG,
  CUTOUT_JOINT_CLEAR,
  FILLER_RANGE,
  RUN_EPS,
  WORKTOP_CORNER_REACH,
  WORKTOP_FRONT_OVERHANG,
  WORKTOP_MAX_PIECE,
  WORKTOP_SIDE_OVERHANG,
} from './constants';
import { alongInterval } from './frame';
import { wallEndClearance } from './corners';
import { runObstacleIndex, runObstaclesIn } from './obstacles';
import type { CornerResolution, RunLayout, RunMember, RunsLayout } from './types';

export type RunPartRole = 'WORKTOP' | 'PLINTH' | 'PLINTH_RETURN' | 'CORNICE' | 'CORNICE_RETURN';

/**
 * A run part, ready for the mesh and a cut list. Lengths in metres; `sizeMm` and the cutouts in 0.1 mm units (even
 * sizes). `frame` is the piece-local plan frame: its origin is the piece's bounding-box corner (lowest `u` and `w` in its
 * run's frame), `u`/`w` the run frame's unit axes in the world, `lengthAxis` the piece's length (grain and UV) axis.
 */
export interface RunPart {
  /** `${runId}:${role}:${n}`, numbered per role by `u`. */
  key: string;
  runId: string;
  role: RunPartRole;
  kind: 'PANEL';
  /** The physical piece (cut list, cost): the part's own key, except L leg B, which shares the joiner piece's slab. */
  slab: string;
  /** World plan quad (convex, counter-clockwise) and the vertical band, metres. */
  quad: [Vec2, Vec2, Vec2, Vec2];
  y: [number, number];
  /** Bounding length × width × thickness, even 0.1 mm units. */
  sizeMm: [number, number, number];
  /** End cut angles in 0.1° at the low-u and high-u end (0 = square). */
  endCutsDeci: [number, number];
  /** WORKTOP holes, piece-local (from `frame.origin` along `frame.u` / `frame.w`), 0.1 mm units. */
  cutouts: { guestId: string; uMm: [number, number]; wMm: [number, number] }[];
  materialKey: string;
  finishId: string | null;
  grainAlongLength: boolean | null;
  edges: { lengthA?: true; widthA?: true; widthB?: true };
  frame: { origin: Vec2; u: Vec2; w: Vec2; lengthAxis: 'u' | 'w' };
}

/**
 * An exposed end where 05a proposes an END_PANEL (O3). `start` / `end`: a piece's low-u / high-u end at `u`. `legB`
 * (04a review mn1): the far end of an L corner's leg B, at `w` across the run, the leg running from its module's back
 * at `u`; `memberId` names the L module.
 */
export type RunOpenEnd = { side: 'start' | 'end'; u: number } | { side: 'legB'; u: number; w: number; memberId: string };

export interface RunPartsResult {
  runs: Map<string, { parts: RunPart[]; openEnds: RunOpenEnd[] }>;
  /** §4.2 (M2): the members whose plinth and worktop zones the run draws (they render with `inRun: true`). */
  inRun: Set<string>;
  /** `WORKTOP_CUTOUT_UNCUT` and `WORKTOP_CORNER_OPEN` (WARNINGs). */
  issues: PlacementIssue[];
}

type PartsRoom = Pick<RoomDocument, 'floorPolygon' | 'structures' | 'ceilingAreas' | 'ceilingHeight' | 'ceilingFrame'> &
  Partial<Pick<RoomDocument, 'openings' | 'structureOpenings'>> &
  CeilingMembersField;
type PartsScene = Pick<SceneDocument, 'items' | 'kitchenRuns'>;
type ZoneRole = 'WORKTOP' | 'PLINTH' | 'CORNICE';
type Side = 'lo' | 'hi';
/**
 * How a piece end is finished. `open`: exposed (worktop banding, a plinth return, an `openEnds` entry). `panel` (review
 * MJ1): capped by an END_PANEL module of the run, so only the worktop edge over it is banded. `step` (review mn6): the
 * higher worktop at a floor or depth step, banded only. `closed` / `corner`: against a wall, a module or a corner joint.
 */
type EndClass = 'open' | 'panel' | 'step' | 'closed' | 'corner';
/** A straight cut `u = a + b·w` in a run's frame. */
interface Cut { a: number; b: number }
interface WorldLine { p: Vec2; v: Vec2 }

const U = PART_UNITS_PER_METRE;
const evenMm = (metres: number) => 2 * Math.round((metres * U) / 2) + 0;
const snapEven = (metres: number) => evenMm(metres) / U;
const dot = (a: Vec2, b: Vec2) => a[0] * b[0] + a[1] * b[1];

interface Ctx {
  layout: RunLayout;
  run: KitchenRun;
  S: Vec2;
  d: Vec2;
  n: Vec2;
  L: number;
  entry: TemplateCatalogEntry | undefined;
  members: { m: RunMember; a0: number; a1: number }[];
  strips: Strip[];
  pieces: Piece[];
}

/** One member's zone in its run frame. Leg B of an L corner runs along `w` (`legB`). */
interface Cell {
  role: ZoneRole;
  memberId: string;
  u0: number;
  u1: number;
  w0: number;
  w1: number;
  y0: number;
  y1: number;
  legB: boolean;
  /** Leg B: the module's back (the `u` of the module side on the corner wall). */
  backU?: number;
}

interface Strip {
  ctx: Ctx;
  role: ZoneRole;
  axis: 'u' | 'w';
  u0: number;
  u1: number;
  w0: number;
  w1: number;
  y0: number;
  y1: number;
  cells: Cell[];
  /** Cut lines replacing the low-u / high-u edge. */
  lo: Cut | null;
  hi: Cut | null;
  /** End classes: for `axis: 'u'` the low-u / high-u ends, for leg B the low-w / high-w ends. */
  ends: { lo?: EndClass; hi?: EndClass };
  backU?: number;
  /** The worktop pieces made from it (slab sharing at an L). */
  pieces?: Piece[];
}

const toWorld = (c: Pick<Ctx, 'S' | 'd' | 'n'>, u: number, w: number): Vec2 => [c.S[0] + c.d[0] * u + c.n[0] * w, c.S[1] + c.d[1] * u + c.n[1] * w];
const toFrame = (c: Pick<Ctx, 'S' | 'd' | 'n'>, p: Vec2): [number, number] => {
  const rel: Vec2 = [p[0] - c.S[0], p[1] - c.S[1]];
  return [dot(rel, c.d), dot(rel, c.n)];
};
/** A world line as a cut in `c`'s frame; null when it runs along `u` (it cannot cut a `u` end). */
function cutIn(c: Ctx, line: WorldLine): Cut | null {
  const [pu, pw] = toFrame(c, line.p);
  const vu = dot(line.v, c.d);
  const vw = dot(line.v, c.n);
  if (Math.abs(vw) < 1e-9) return null;
  const b = vu / vw;
  return { a: pu - b * pw, b };
}
/** The line `w = const` of a run frame, in the world. */
const frameLine = (c: Ctx, w: number): WorldLine => ({ p: toWorld(c, 0, w), v: c.d });
const cutAt = (cut: Cut, w: number) => cut.a + cut.b * w;
const stripLo = (s: Pick<Strip, 'lo' | 'u0'>, w: number) => (s.lo ? cutAt(s.lo, w) : s.u0);
const stripHi = (s: Pick<Strip, 'hi' | 'u1'>, w: number) => (s.hi ? cutAt(s.hi, w) : s.u1);

// ───────────────────────────── cells ─────────────────────────────

/** A Part's local box in metres: [min, max] per module axis. */
function partBox(p: Part): { min: [number, number, number]; max: [number, number, number] } {
  const ext: [number, number, number] = [0, 0, 0];
  const index: Record<PartAxis, 0 | 1 | 2> = { x: 0, y: 1, z: 2 };
  ext[index[PART_LENGTH_AXIS[p.thicknessAxis]]] = p.sizeMm[0];
  ext[index[PART_WIDTH_AXIS[p.thicknessAxis]]] = p.sizeMm[1];
  ext[index[p.thicknessAxis]] = p.sizeMm[2];
  return {
    min: p.positionMm.map((c, i) => (c - ext[i]! / 2) / U) as [number, number, number],
    max: p.positionMm.map((c, i) => (c + ext[i]! / 2) / U) as [number, number, number],
  };
}

/** A module-local plan box `[x0, x1] × [z0, z1]` of member `m` in its run frame. */
function localToFrame(c: Ctx, m: RunMember, x0: number, x1: number, z0: number, z1: number): { u: [number, number]; w: [number, number] } {
  const pose = m.pose!;
  const t = pose.rotationY;
  const ex: Vec2 = [Math.cos(t), -Math.sin(t)];
  const ez: Vec2 = [Math.sin(t), Math.cos(t)];
  const us: number[] = [];
  const ws: number[] = [];
  for (const x of [x0, x1])
    for (const z of [z0, z1]) {
      const [u, w] = toFrame(c, [pose.position.x + ex[0] * x + ez[0] * z, pose.position.z + ex[1] * x + ez[1] * z]);
      us.push(u);
      ws.push(w);
    }
  return { u: [Math.min(...us), Math.max(...us)], w: [Math.min(...ws), Math.max(...ws)] };
}

const LEG_B_KEYS = new Set(['worktop-b', 'plinth-b']);

function zoneCells(c: Ctx, m: RunMember, parts: readonly Part[]): Cell[] {
  const cells: Cell[] = [];
  const y = m.pose!.position.y;
  // CV3-09 R10: a storage run (its line's kind) never draws a worktop, whatever the members' parts or the run's fields say.
  const storage = c.layout.lineKind === 'STORAGE';
  for (const p of parts) {
    if (p.role !== 'PLINTH' && p.role !== 'WORKTOP_STUB') continue;
    if (storage && p.role === 'WORKTOP_STUB') continue;
    const { min, max } = partBox(p);
    const legB = LEG_B_KEYS.has(p.key);
    if (p.role === 'WORKTOP_STUB') {
      // The worktop's front edge stands proud of the fronts; on leg B its front is the local +X side, and it starts at
      // leg A's (overhung) front edge.
      if (legB) {
        max[0] += WORKTOP_FRONT_OVERHANG;
        min[2] += WORKTOP_FRONT_OVERHANG;
      } else max[2] += WORKTOP_FRONT_OVERHANG;
    }
    const box = localToFrame(c, m, min[0], max[0], min[2], max[2]);
    const cell: Cell = {
      role: p.role === 'PLINTH' ? 'PLINTH' : 'WORKTOP', memberId: m.item.id,
      u0: box.u[0], u1: box.u[1], w0: box.w[0], w1: box.w[1], y0: y + min[1], y1: y + max[1], legB,
    };
    if (legB) cell.backU = localToFrame(c, m, -m.width / 2, -m.width / 2, 0, 0).u[0];
    cells.push(cell);
  }
  return cells;
}

/** §4.2: the fascia of a wall unit (or both legs of a wall corner), clipped to the lowest ceiling over it. */
function corniceCells(c: Ctx, room: PartsRoom, m: RunMember, line: LineCarcass, height: number): Cell[] {
  const pT = line.panelT;
  const W = m.width, D = m.depth;
  const top = m.pose!.position.y + m.height;
  const boxes: [number, number, number, number, boolean][] =
    m.moduleType === 'WALL_CORNER'
      ? [
          [-W / 2 + WALL_LEG_DEPTH - pT, W / 2, -D / 2 + WALL_LEG_DEPTH - pT, -D / 2 + WALL_LEG_DEPTH, false],
          [-W / 2 + WALL_LEG_DEPTH - pT, -W / 2 + WALL_LEG_DEPTH, -D / 2 + WALL_LEG_DEPTH, D / 2, true],
        ]
      : [[-W / 2, W / 2, D / 2 - pT, D / 2, false]];
  // O7 review 1: the fascia and its returns share one clip, the lowest ceiling over the whole module footprint (the
  // returns reach back to the wall, where a ceiling frame or a dropped area may be lower than over the fascia).
  const module = localToFrame(c, m, -W / 2, W / 2, -D / 2, D / 2);
  // CV2-23 C0c: `minCeilingOverFootprint` of the module box, and one per return box below.
  const over = (u: readonly [number, number], w: readonly [number, number]) =>
    minCeilingOverFootprint(room, [toWorld(c, u[0], w[0]), toWorld(c, u[1], w[0]), toWorld(c, u[1], w[1]), toWorld(c, u[0], w[1])]);
  const moduleCeiling = over(module.u, module.w);
  const cells: Cell[] = [];
  for (const [x0, x1, z0, z1, legB] of boxes) {
    const box = localToFrame(c, m, x0, x1, z0, z1);
    const ceiling = Math.min(moduleCeiling, over(box.u, box.w));
    const y1 = Math.min(top + height, ceiling);
    if (!(y1 - top >= CORNICE_MIN_H - 1e-9)) continue;
    const cell: Cell = { role: 'CORNICE', memberId: m.item.id, u0: box.u[0], u1: box.u[1], w0: box.w[0], w1: box.w[1], y0: top, y1, legB };
    if (legB) cell.backU = localToFrame(c, m, -W / 2, -W / 2, 0, 0).u[0];
    cells.push(cell);
  }
  return cells;
}

// ───────────────────────────── strips (merge, gaps) ─────────────────────────────

const near = (a: number, b: number) => Math.abs(a - b) <= RUN_EPS;

function stripOf(c: Ctx, cell: Cell): Strip {
  return {
    ctx: c, role: cell.role, axis: cell.legB ? 'w' : 'u', u0: cell.u0, u1: cell.u1, w0: cell.w0, w1: cell.w1, y0: cell.y0, y1: cell.y1,
    cells: [cell], lo: null, hi: null, ends: {}, ...(cell.backU !== undefined ? { backU: cell.backU } : {}),
  };
}

/** §4.3: cells of one role merge along `u` when they share the `w` range and `y` band and touch (or a small empty gap). */
function mergeCells(c: Ctx, cells: readonly Cell[]): Strip[] {
  const strips: Strip[] = [];
  for (const role of ['WORKTOP', 'PLINTH', 'CORNICE'] as const) strips.push(...mergeRole(c, cells.filter((cell) => cell.role === role && !cell.legB)));
  for (const cell of cells) if (cell.legB) strips.push(stripOf(c, cell));
  return strips;
}

function mergeRole(c: Ctx, cells: readonly Cell[]): Strip[] {
  const strips: Strip[] = [];
  const sorted = [...cells].sort((a, b) => a.u0 - b.u0 || a.w0 - b.w0 || (a.memberId < b.memberId ? -1 : 1));
  for (const cell of sorted) {
    const last = strips.length ? strips[strips.length - 1]! : undefined;
    const same = last && near(last.w0, cell.w0) && near(last.w1, cell.w1) && near(last.y0, cell.y0) && near(last.y1, cell.y1);
    const gap = last ? cell.u0 - last.u1 : Infinity;
    // m9: a gap below FILLER_RANGE[0] with nothing in it is bridged by the worktop and the plinth; O7: by the cornice too,
    // which now returns at its open ends (two returns in a 2 cm slot would be worse than the bridge).
    const bridged = gap < FILLER_RANGE[0] && !c.members.some((x) => x.a0 < cell.u0 - RUN_EPS && x.a1 > last!.u1 + RUN_EPS);
    if (last && same && (gap <= RUN_EPS || bridged)) {
      last.u1 = Math.max(last.u1, cell.u1);
      last.cells.push(cell);
    } else strips.push(stripOf(c, cell));
  }
  return strips;
}

// ───────────────────────────── corners (§4.4) ─────────────────────────────

const endCell = (s: Strip, side: Side) => (side === 'lo' ? s.cells[0]! : s.cells[s.cells.length - 1]!);

function cornerStrip(c: Ctx, role: ZoneRole, memberId: string, side: Side): Strip | undefined {
  let best: Strip | undefined;
  for (const s of c.strips) {
    if (s.role !== role || s.axis !== 'u' || endCell(s, side).memberId !== memberId) continue;
    if (!best || (side === 'lo' ? s.u0 < best.u0 : s.u1 > best.u1)) best = s;
  }
  return best;
}

/** How far a cut end reaches beyond the strip's square end (the member face), at most over the strip's `w` range. */
function extension(s: Strip, side: Side, cut: Cut): number {
  return Math.max(...[s.w0, s.w1].map((w) => (side === 'lo' ? s.u0 - cutAt(cut, w) : cutAt(cut, w) - s.u1)));
}

/** The piece stays a convex quad: the cut never reaches the other end. */
function cutValid(s: Strip, side: Side, cut: Cut): boolean {
  return [s.w0, s.w1].every((w) => (side === 'lo' ? cutAt(cut, w) < stripHi(s, w) - RUN_EPS : cutAt(cut, w) > stripLo(s, w) + RUN_EPS));
}

interface CornerPlan {
  corner: CornerResolution;
  role: ZoneRole;
  cuts: { strip: Strip; side: Side; cut: Cut }[];
  /** L leg B: its back edge scribed to the joiner wall, its far end closed by the joiner piece. */
  legB?: { strip: Strip; cut: Cut | null; joiner: Strip; joinerSide: Side };
  open?: 'angle' | 'gap';
  /** An open worktop corner: the joiner piece is shortened square just enough not to overlap the owner's piece. */
  trim?: { strip: Strip; side: Side; owner: Strip };
}

function planCorner(ctxs: ReadonlyMap<string, Ctx>, corner: CornerResolution, role: ZoneRole): CornerPlan | null {
  const O = ctxs.get(corner.owner);
  const J = ctxs.get(corner.joiner);
  if (!O || !J || corner.ownerItemId === undefined || corner.joinerItemId === undefined) return null;
  const oSide: Side = corner.runs[1] === corner.owner ? 'lo' : 'hi';
  const jSide: Side = corner.runs[1] === corner.joiner ? 'lo' : 'hi';
  const oStrip = cornerStrip(O, role, corner.ownerItemId, oSide);
  const jStrip = cornerStrip(J, role, corner.joinerItemId, jSide);
  if (!oStrip || !jStrip) return null;
  const legB = corner.type === 'L' ? O.strips.find((s) => s.role === role && s.axis === 'w' && s.cells[0]!.memberId === corner.ownerItemId) : undefined;
  if (corner.type === 'L' && !legB) return null;
  const joinerWall: WorldLine = { p: J.S, v: J.d };
  const plan: CornerPlan = { corner, role, cuts: [] };
  let ownerOk = true;
  let joinerOk = true;
  let oCut: Cut | null = null;
  let jCut: Cut | null;
  if (role === 'WORKTOP') {
    // The owner's corner piece (leg A of an L) is scribed to the joiner wall line.
    oCut = cutIn(O, joinerWall);
    jCut = cutIn(J, frameLine(O, legB ? legB.w1 : oStrip.w1));
  } else if (legB) jCut = cutIn(J, frameLine(O, legB.w1));
  else {
    // Plinth and cornice: the owner strip runs to the joiner strip's front face, the joiner strip to the owner's back face.
    oCut = cutIn(O, frameLine(J, jStrip.w1));
    jCut = cutIn(J, frameLine(O, oStrip.w0));
  }
  if (role === 'WORKTOP' || !legB) {
    if (!oCut || !cutValid(oStrip, oSide, oCut)) ownerOk = false;
    else {
      let reach = extension(oStrip, oSide, oCut);
      if (legB && oCut) {
        const back = cutIn(O, joinerWall);
        if (!back || !cutValid(legB, 'lo', back)) ownerOk = false;
        else reach = Math.max(reach, legB.u0 - Math.min(cutAt(back, legB.w0), cutAt(back, legB.w1)));
      }
      // M6: measured beyond the member's face, past the geometric minimum (blind pull included).
      if (reach - corner.ownerOffsetMin > WORKTOP_CORNER_REACH + 1e-9) ownerOk = false;
      if (ownerOk) plan.cuts.push({ strip: oStrip, side: oSide, cut: oCut });
    }
  }
  if (!jCut || !cutValid(jStrip, jSide, jCut) || extension(jStrip, jSide, jCut) > WORKTOP_CORNER_REACH + 1e-9) joinerOk = false;
  else plan.cuts.push({ strip: jStrip, side: jSide, cut: jCut });
  if (legB) plan.legB = { strip: legB, cut: role === 'WORKTOP' ? cutIn(O, joinerWall) : null, joiner: jStrip, joinerSide: jSide };
  if (!ownerOk || !joinerOk) {
    const ownerGap = !ownerOk && (corner.ownerOffset ?? 0) > corner.ownerOffsetMin + CORNER_GAP_TOL;
    const joinerGap = !joinerOk && (corner.joinerOffset ?? 0) > corner.joinerReserve + CORNER_GAP_TOL;
    plan.open = ownerGap || joinerGap ? 'gap' : 'angle';
    plan.cuts = [];
    delete plan.legB;
    if (role === 'WORKTOP') plan.trim = { strip: jStrip, side: jSide, owner: oStrip };
  }
  return plan;
}

/** The bisection steps of the open-corner trim (64 halvings exceed the precision of any finite span). */
const TRIM_STEPS_MAX = 64;

/** The plan quad of a strip in the world. */
function stripQuad(s: Strip): Vec2[] {
  return [toWorld(s.ctx, stripLo(s, s.w0), s.w0), toWorld(s.ctx, stripHi(s, s.w0), s.w0), toWorld(s.ctx, stripHi(s, s.w1), s.w1), toWorld(s.ctx, stripLo(s, s.w1), s.w1)];
}

/**
 * An open worktop corner: when the joiner's square corner end overlaps the owner's piece (the owner's front overhang
 * reaches over it), shorten it square, just enough (to 0.1 mm), so two slabs never overlap.
 */
function trimClear(s: Strip, side: Side, owner: Strip): void {
  if (Math.min(s.y1, owner.y1) - Math.max(s.y0, owner.y0) <= RUN_EPS) return; // different heights never collide (review n5)
  const clear = (u: number) => !convexPolygonsOverlap(stripQuad({ ...s, ...(side === 'lo' ? { u0: u } : { u1: u }) }), stripQuad(owner), 1e-6);
  const from = side === 'lo' ? s.u0 : s.u1;
  if (clear(from)) return;
  const limit = side === 'lo' ? s.u1 - RUN_EPS : s.u0 + RUN_EPS;
  if (!clear(limit)) return;
  let [bad, good] = [from, limit];
  // 04b security review (CWE-835): at most 64 halvings, and stop when the midpoint no longer moves (huge coordinates,
  // where adjacent doubles are farther apart than the 1e-5 precision).
  for (let step = 0; step < TRIM_STEPS_MAX && Math.abs(good - bad) > 1e-5; step++) {
    const mid = (bad + good) / 2;
    if (mid === bad || mid === good) break;
    if (clear(mid)) good = mid;
    else bad = mid;
  }
  if (side === 'lo') s.u0 = good;
  else s.u1 = good;
}

/**
 * m7: a piece whose low-u and high-u edges (`lo`/`hi` cut lines, or the square ends `u0`/`u1`) meet or cross inside its
 * `w` range is not a convex quad; its corner cuts fall back to square ends. Exported for its direct test (review mn3).
 */
export function cutsCross(
  lo: { a: number; b: number } | null,
  hi: { a: number; b: number } | null,
  s: { u0: number; u1: number; w0: number; w1: number },
): boolean {
  if (!lo && !hi) return false;
  return [s.w0, s.w1].some((w) => (hi ? cutAt(hi, w) : s.u1) - (lo ? cutAt(lo, w) : s.u0) <= RUN_EPS);
}
const crossing = (lo: Cut | null, hi: Cut | null, s: Strip) => !!lo && !!hi && cutsCross(lo, hi, s);

// ───────────────────────────── end classes (§4.3, M5) ─────────────────────────────

function insideConvex(p: Vec2, poly: readonly Vec2[], eps: number): boolean {
  const sign = signedArea(poly) >= 0 ? 1 : -1;
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i]!;
    const b = poly[(i + 1) % poly.length]!;
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (len < 1e-12) continue;
    const cross = ((b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0])) * sign;
    if (cross < -eps * len) return false;
  }
  return true;
}

function memberFootprint(m: RunMember): Vec2[] {
  const pose = m.pose ?? { position: m.item.position, rotationY: m.item.rotationY };
  return footprintCorners({ cx: pose.position.x, cz: pose.position.z, width: m.width, depth: m.depth, rotationY: pose.rotationY });
}

/** Points just beyond a strip end, in the world. */
function probe(s: Strip, side: Side): Vec2[] {
  const out = 2 * RUN_EPS;
  if (s.axis === 'w') {
    const w = side === 'lo' ? s.w0 - out : s.w1 + out;
    return [0.1, 0.5, 0.9].map((f) => toWorld(s.ctx, s.u0 + (s.u1 - s.u0) * f, w));
  }
  return [0.1, 0.5, 0.9].map((f) => {
    const w = s.w0 + (s.w1 - s.w0) * f;
    return toWorld(s.ctx, side === 'lo' ? stripLo(s, w) - out : stripHi(s, w) + out, w);
  });
}

function wallEndClosed(c: Ctx, room: PartsRoom, u: number): boolean {
  const frame = c.layout.frame!;
  // R2: a module kept clear of an acute wall by `wallEndClearance` still closes against it.
  const depth = Math.max(0.6, ...c.members.map(({ m }) => m.depth));
  const clear = (side: 'start' | 'end') =>
    frame.roomWallIndex === null ? 0 : wallEndClearance(room.floorPolygon, frame.roomWallIndex, side, depth);
  const atStart = u >= -RUN_EPS && u <= clear('start') + RUN_EPS;
  if (!atStart && !(u <= c.L + RUN_EPS && u >= c.L - clear('end') - RUN_EPS)) return false;
  if (frame.roomWallIndex !== null) {
    const walls = wallsOf(room.floorPolygon);
    const k = walls.length;
    const v = atStart ? frame.roomWallIndex : (frame.roomWallIndex + 1) % k;
    const a = walls[(v - 1 + k) % k]!;
    const b = walls[v]!;
    if (!(a.dir[0] * b.dir[1] - a.dir[1] * b.dir[0] > 0)) return false; // reflex (the corners.ts rule)
    // Review mn2 / arch n1: an obtuse vertex leans away, so the square end shows a wedge; only ≤ 90° + tolerance closes.
    const cos = Math.max(-1, Math.min(1, -(a.dir[0] * b.dir[0] + a.dir[1] * b.dir[1])));
    return (Math.acos(cos) * 180) / Math.PI <= 90 + CORNER_ANGLE_TOL + 1e-9;
  }
  // A face end meets a wall only at the attached end of an attached partition (03d axis rule).
  const structure = (room.structures ?? []).find((s) => s.id === frame.structureId);
  if (!structure || !wallAttachmentOf(structure, room.floorPolygon)) return false;
  const point = atStart ? frame.wall.start : frame.wall.end;
  return wallsOf(ensureCounterClockwise(room.floorPolygon)).some((wall) => distancePointToSegment(point, wall.start, wall.end) <= 0.005);
}

function classify(s: Strip, side: Side, room: PartsRoom, corners: readonly CornerResolution[], ctxs: ReadonlyMap<string, Ctx>): EndClass {
  const c = s.ctx;
  if (s.axis === 'w' && side === 'lo') return 'closed'; // leg B against leg A's front edge
  if (s.axis === 'u') {
    const end = endCell(s, side);
    const u = side === 'lo' ? s.u0 : s.u1;
    // The L's (or wall corner's) inner joint: leg A's plinth or fascia meets the leg B strip.
    if (s.role !== 'WORKTOP' && c.strips.some((b) => b.axis === 'w' && b.role === s.role && b.cells[0]!.memberId === end.memberId && u >= b.u0 - RUN_EPS && u <= b.u1 + RUN_EPS))
      return 'closed';
    // Next to a member of the run that does not merge (END_PANEL, tall, proxy, a step).
    const own = new Set(s.cells.map((x) => x.memberId));
    const reach = FILLER_RANGE[0];
    const next = c.members.filter(({ m, a0, a1 }) => !own.has(m.item.id) && (side === 'lo' ? a1 > u - reach && a0 < u + RUN_EPS : a0 < u + reach && a1 > u - RUN_EPS));
    if (next.length) {
      // Review mn6: the higher (or deeper) worktop at a floor or depth step shows its end: banded, nothing else.
      if (s.role === 'WORKTOP') {
        const ids = new Set(next.map(({ m }) => m.item.id));
        const lower = c.strips.some((o) => o !== s && o.role === 'WORKTOP' && o.cells.some((x) => ids.has(x.memberId)) && (o.y1 < s.y1 - RUN_EPS || o.w1 < s.w1 - RUN_EPS));
        if (lower) return 'step';
      }
      return 'closed';
    }
    if (wallEndClosed(c, room, u)) return 'closed';
  }
  // Against a checked corner partner's member (a tall unit or an end panel at the corner).
  const points = probe(s, side);
  for (const corner of corners) {
    if (!corner.checked || !corner.runs.includes(c.run.id)) continue;
    const at: Side = corner.runs[1] === c.run.id ? 'lo' : 'hi';
    if (s.axis === 'u' && at !== side) continue;
    const partner = ctxs.get(corner.runs[0] === c.run.id ? corner.runs[1] : corner.runs[0]);
    if (partner?.members.some(({ m }) => points.some((p) => insideConvex(p, memberFootprint(m), RUN_EPS)))) return 'closed';
  }
  // Review MJ1: the run's own END_PANEL caps this end (its worktop stub merged into the piece).
  if (s.axis === 'u') {
    const id = endCell(s, side).memberId;
    if (c.members.some(({ m }) => m.item.id === id && (m.moduleType === 'END_PANEL' || m.moduleType === 'STORAGE_END_PANEL'))) return 'panel';
  }
  return 'open';
}

// ───────────────────────────── finishes ─────────────────────────────

interface Look { finishId: string | null; materialKey: string }

function worktopLook(c: Ctx): Look {
  const options = c.entry?.lineOptions.worktop ?? [];
  const id = c.run.worktop?.finish;
  if (id !== undefined) return { finishId: id, materialKey: options.find((o) => o.id === id)?.materialKey ?? WORKTOP_DEFAULT_MATERIAL_KEY };
  const first = options.find((o) => !o.hidden);
  return first ? { finishId: first.id, materialKey: first.materialKey ?? WORKTOP_DEFAULT_MATERIAL_KEY } : { finishId: null, materialKey: WORKTOP_DEFAULT_MATERIAL_KEY };
}

function frontLook(c: Ctx, id: string | undefined): Look {
  if (id === undefined) return { finishId: null, materialKey: FRONT_DEFAULT_MATERIAL_KEY };
  return { finishId: id, materialKey: c.entry?.lineOptions.frontFinish.find((o) => o.id === id)?.materialKey ?? FRONT_DEFAULT_MATERIAL_KEY };
}

/** §3: `plinth.finish`, else the front finish of the lowest-`t0` member that has one, else the front slot default. */
const plinthLook = (c: Ctx): Look =>
  frontLook(c, c.run.plinth?.finish ?? c.layout.members.find((m) => m.item.config?.frontFinish !== undefined)?.item.config?.frontFinish);

// ───────────────────────────── main ─────────────────────────────

interface Piece {
  ctx: Ctx;
  role: RunPartRole;
  axis: 'u' | 'w';
  u0: number;
  u1: number;
  w0: number;
  w1: number;
  y0: number;
  y1: number;
  lo: Cut | null;
  hi: Cut | null;
  edges: RunPart['edges'];
  look: Look;
  cutouts: { guestId: string; u0: number; u1: number; w0: number; w1: number }[];
  /** Internal member boundaries a worktop may be split at. */
  shareWith?: Piece;
  key?: string;
}

/**
 * §4: the parts of every attached run, the members whose zones the run draws (`inRun`) and the W issues. `layout` must
 * be the layout of `scene` itself (the one `validateScene` builds; on the web the `runPartsFor` selector, never the fade
 * layout, M1). `dims` enables the recess cutouts (none without it).
 */
export function runParts(
  room: PartsRoom,
  scene: PartsScene,
  layout: RunsLayout,
  templates: TemplateCatalog | null | undefined,
  dims?: ReadonlyMap<string, ProductDims> | null,
): RunPartsResult {
  const result: RunPartsResult = { runs: new Map(), inRun: new Set(), issues: [] };
  if (!templates) return result;
  const ctxs = new Map<string, Ctx>();

  // Cells (§4.2): from each feasible member's own standalone zones, moved into the run frame.
  for (const l of layout.runs.values()) {
    const frame = l.frame;
    if (!frame) continue;
    const first = l.members.map((m) => templates.get(m.item.productId)).find((e) => e !== undefined);
    const c: Ctx = {
      layout: l, run: l.run, S: frame.wall.start, d: frame.wall.dir, n: frame.wall.inwardNormal, L: frame.wallLength, entry: first,
      members: l.members.map((m) => {
        const [a0, a1] = alongInterval(frame, m.t0, m.t1);
        return { m, a0, a1 };
      }),
      strips: [],
      pieces: [],
    };
    ctxs.set(l.run.id, c);
    const cells: Cell[] = [];
    for (const m of l.members) {
      if (!m.derived || !m.pose || !m.item.config) continue;
      const entry = templates.get(m.item.productId);
      const input = moduleCarcassInput(entry, m.item.productId, m.item.config);
      // Arch re-check n2: the member counts only when the module itself (the line's own toe recess, as it would render
      // alone) is buildable; the run's recess then only moves its plinth cell.
      if (!input || carcassLayout(input).issues.length) continue;
      if (l.run.kind === 'BASE') {
        const recess = snapEven(l.run.plinth?.recess ?? input.line.toeRecess);
        const layoutOf = carcassLayout({ ...input, line: { ...input.line, toeRecess: recess }, inRun: false });
        if (layoutOf.issues.length) continue;
        const own = zoneCells(c, m, layoutOf.parts);
        if (own.length) result.inRun.add(m.item.id);
        cells.push(...own);
      } else if (l.run.cornice && l.lineKind !== 'STORAGE' && (m.moduleType === 'WALL' || m.moduleType === 'WALL_CORNER')) {
        cells.push(...corniceCells(c, room, m, input.line, l.run.cornice.height));
      }
    }
    c.strips = mergeCells(c, cells);
  }

  // Corners (§4.4): plan every role, then drop corners whose pieces would be cut at both ends across each other (m7).
  const plans: CornerPlan[] = [];
  for (const corner of layout.corners) {
    if (!corner.checked || (corner.status !== 'ok' && corner.status !== 'angle')) continue;
    for (const role of ['WORKTOP', 'PLINTH', 'CORNICE'] as const) {
      const plan = planCorner(ctxs, corner, role);
      if (plan) plans.push(plan);
    }
  }
  // Each pass only opens corner plans (never closes one), so it ends after at most `plans.length` passes.
  for (let changed = true, pass = 0; changed && pass <= plans.length; pass++) {
    changed = false;
    const cuts = new Map<Strip, { lo: Cut | null; hi: Cut | null; plans: CornerPlan[] }>();
    for (const plan of plans)
      for (const cut of plan.cuts) {
        const entry = cuts.get(cut.strip) ?? { lo: null, hi: null, plans: [] };
        entry[cut.side] = cut.cut;
        entry.plans.push(plan);
        cuts.set(cut.strip, entry);
      }
    for (const [strip, entry] of cuts)
      if (crossing(entry.lo, entry.hi, strip))
        for (const plan of entry.plans) {
          plan.open = 'angle';
          const joiner = plan.cuts.find((x) => x.strip.ctx.run.id === plan.corner.joiner);
          const owner = plan.cuts.find((x) => x.strip.ctx.run.id === plan.corner.owner);
          if (plan.role === 'WORKTOP' && joiner && owner) plan.trim = { strip: joiner.strip, side: joiner.side, owner: owner.strip };
          plan.cuts = [];
          delete plan.legB;
          changed = true;
        }
  }
  // Note 20 (05a1a re-check): two unlinked runs with a hard obstacle (a door, a frame, a column) between one run's end
  // member and the vertex are not a corner, so the open worktop corner is not reported (W only; pairing unchanged).
  let index: ReturnType<typeof runObstacleIndex> | undefined;
  const splitByObstacle = (c: CornerResolution): boolean => {
    if (c.linked || !c.checked) return false;
    index ??= runObstacleIndex(layout, scene, dims, room);
    return c.runs.some((runId) => {
      const l = layout.runs.get(runId);
      if (!l?.frame || !l.members.length) return false;
      const atStart = c.runs[1] === runId;
      const end = Math.min(...l.members.map((m) => {
        const [a0, a1] = alongInterval(l.frame!, m.t0, m.t1);
        return atStart ? a0 : l.frame!.wallLength - a1;
      }));
      return runObstaclesIn(l, index!).some((o) => {
        if (!o.blocks || o.tallOnly) return false;
        const [a0, a1] = alongInterval(l.frame!, o.t0, o.t1);
        const [d0, d1] = atStart ? [a0, a1] : [l.frame!.wallLength - a1, l.frame!.wallLength - a0];
        return d1 > RUN_EPS && d0 < end - RUN_EPS;
      });
    });
  };
  const shares: { legB: Strip; joiner: Strip; joinerSide: Side }[] = [];
  for (const plan of plans) {
    for (const { strip, side, cut } of plan.cuts) {
      strip[side] = cut;
      strip.ends[side] = 'corner';
    }
    if (plan.legB) {
      plan.legB.strip.lo = plan.legB.cut;
      plan.legB.strip.ends.hi = 'corner';
      if (plan.role === 'WORKTOP') shares.push({ legB: plan.legB.strip, joiner: plan.legB.joiner, joinerSide: plan.legB.joinerSide });
    }
    if (plan.trim) trimClear(plan.trim.strip, plan.trim.side, plan.trim.owner);
    if (plan.open && plan.role === 'WORKTOP' && !(plan.open === 'gap' && splitByObstacle(plan.corner))) {
      const c = plan.corner;
      result.issues.push({
        code: 'WORKTOP_CORNER_OPEN', severity: 'WARNING', itemIds: [c.ownerItemId!, c.joinerItemId!],
        message: 'The worktop cannot close this kitchen corner.',
        details: { runId: c.owner, reason: plan.open, key: `${plan.open}:${c.vertex}` },
      });
    }
  }

  // Recess cutouts (§4.5): world rectangles of the hosts the run draws.
  const recess = dims ? recessCutoutsByHost(scene, dims, room.floorPolygon) : new Map();

  for (const c of ctxs.values()) {
    const runId = c.run.id;
    const pieces: Piece[] = [];
    const openEnds: RunOpenEnd[] = [];
    const looks: Record<ZoneRole, Look> = {
      WORKTOP: worktopLook(c),
      PLINTH: plinthLook(c),
      CORNICE: frontLook(c, c.run.cornice?.finish),
    };
    const panelT = c.entry?.lineCarcass.panelT ?? 0.018;
    const storageRun = c.layout.lineKind === 'STORAGE';
    const toeRecess = snapEven(c.run.plinth?.recess ?? c.entry?.lineCarcass.toeRecess ?? 0);
    const rects = alignedCutouts(c, recess, result);
    for (const s of c.strips) {
      for (const side of ['lo', 'hi'] as const) if (!s.ends[side]) s.ends[side] = classify(s, side, room, layout.corners, ctxs);
      const edges: RunPart['edges'] = s.role === 'WORKTOP' ? { lengthA: true } : {};
      const open = (side: Side) => s.ends[side] === 'open';
      const banded = (side: Side) => s.ends[side] === 'open' || s.ends[side] === 'panel' || s.ends[side] === 'step';
      if (s.role === 'WORKTOP') {
        if (banded('lo')) edges.widthB = true;
        if (banded('hi')) edges.widthA = true;
        if (s.axis === 'u') {
          if (open('lo')) s.u0 -= WORKTOP_SIDE_OVERHANG;
          if (open('hi')) s.u1 += WORKTOP_SIDE_OVERHANG;
        }
      }
      const base: Piece = {
        ctx: c, role: s.role, axis: s.axis, u0: s.u0, u1: s.u1, w0: s.w0, w1: s.w1, y0: s.y0, y1: s.y1, lo: s.lo, hi: s.hi,
        edges, look: looks[s.role], cutouts: [],
      };
      // §4.3 and owner decision O7: a plinth, and a cornice, turns back to the wall at every open end (a butt return).
      if (s.role === 'PLINTH' || s.role === 'CORNICE')
        for (const side of ['lo', 'hi'] as const) {
          if (!open(side)) continue;
          const ret = stripReturn(s, side, panelT);
          // CV3-09m feedback 3: a storage run's plinth return runs on to the front of the carcass, so the toe recess does not leave a slit
          // under the exposed side (seen from the end, the bottom looks empty). Kitchen returns stop at the plinth board, as before.
          if (ret && storageRun && s.role === 'PLINTH' && s.axis === 'u') ret.w1 = s.w1 + toeRecess;
          if (ret) pieces.push({ ...base, ...ret, role: s.role === 'PLINTH' ? 'PLINTH_RETURN' : 'CORNICE_RETURN', lo: null, hi: null, edges: {}, cutouts: [] });
        }
      if (s.axis === 'u' && s.role !== 'CORNICE')
        for (const side of ['lo', 'hi'] as const)
          if (open(side)) {
            const u = side === 'lo' ? s.u0 : s.u1;
            const entry: RunOpenEnd = { side: side === 'lo' ? 'start' : 'end', u: Math.round(u * U) / U };
            if (!openEnds.some((e) => e.side === entry.side && Math.abs(e.u - entry.u) <= RUN_EPS)) openEnds.push(entry);
          }
      // Review n-2: one entry per L module, taken from its worktop leg (the plinth leg only when it has no worktop leg).
      const legWorktop = (id: string) => c.strips.some((o) => o.axis === 'w' && o.role === 'WORKTOP' && o.cells[0]!.memberId === id);
      if (s.axis === 'w' && (s.role === 'WORKTOP' || (s.role === 'PLINTH' && !legWorktop(s.cells[0]!.memberId))) && open('hi')) {
        const memberId = s.cells[0]!.memberId;
        if (!openEnds.some((e) => e.side === 'legB' && e.memberId === memberId))
          openEnds.push({ side: 'legB', u: Math.round((s.backU ?? s.u0) * U) / U, w: Math.round(s.w1 * U) / U, memberId });
      }
      s.pieces = s.role === 'WORKTOP' && s.axis === 'u' ? splitWorktop(s, base, rects, shares) : [base];
      pieces.push(...s.pieces);
    }
    // Cutouts (§4.5): cut where a rectangle lies inside the rectangular part of one piece, else an issue.
    for (const r of rects) {
      const worktops = pieces.filter((p) => p.role === 'WORKTOP');
      const hits = worktops.filter((p) => overlaps(p, r));
      let reason: 'joint' | 'outside' | null = null;
      if (hits.length === 0) reason = 'outside';
      else if (hits.length > 1) reason = 'joint';
      else {
        const p = hits[0]!;
        const rectLo = Math.max(cutOr(p.lo, p.u0, p.w0), cutOr(p.lo, p.u0, p.w1));
        const rectHi = Math.min(cutOr(p.hi, p.u1, p.w0), cutOr(p.hi, p.u1, p.w1));
        // Review n4 (04b n-1): a hole keeps 1 mm of worktop to the piece's front and back edges (no zero-width side wall):
        // the `w` edges of a `u` piece, the `u` edges of an L leg B.
        const [wMin, uMin] = p.axis === 'u' ? [HOLE_EDGE_MIN, 1e-9] : [1e-9, HOLE_EDGE_MIN];
        if (r.w0 < p.w0 + wMin || r.w1 > p.w1 - wMin) reason = 'outside';
        else if (r.u0 < rectLo + uMin - 2e-9 || r.u1 > rectHi - uMin + 2e-9) reason = p.axis === 'u' ? 'joint' : 'outside';
        else p.cutouts.push({ guestId: r.guestId, u0: r.u0, u1: r.u1, w0: r.w0, w1: r.w1 });
      }
      if (reason) uncut(result, runId, r.guestId, r.hostId, reason);
    }
    result.runs.set(runId, { parts: [], openEnds: openEnds.sort((a, b) => a.u - b.u || (a.side < b.side ? -1 : 1)) });
    c.pieces = pieces;
  }
  for (const share of shares) shareSlab(share);

  // Keys by role then u, per run; then the slabs (leg B shares the joiner piece's).
  const ROLE_ORDER: Readonly<Record<RunPartRole, number>> = { WORKTOP: 0, PLINTH: 1, PLINTH_RETURN: 2, CORNICE: 3, CORNICE_RETURN: 4 };
  for (const c of ctxs.values()) {
    const pieces = c.pieces;
    const minU = (p: Piece) => Math.min(cutOr(p.lo, p.u0, p.w0), cutOr(p.lo, p.u0, p.w1));
    pieces.sort((a, b) => ROLE_ORDER[a.role] - ROLE_ORDER[b.role] || minU(a) - minU(b) || a.w0 - b.w0);
    const counts = new Map<RunPartRole, number>();
    for (const p of pieces) {
      const n = counts.get(p.role) ?? 0;
      counts.set(p.role, n + 1);
      p.key = `${c.run.id}:${p.role}:${n}`;
    }
  }
  for (const c of ctxs.values()) {
    const pieces = c.pieces;
    result.runs.get(c.run.id)!.parts = pieces.map(toRunPart);
  }
  result.issues.sort((a, b) => (a.code < b.code ? -1 : a.code > b.code ? 1 : 0));
  return result;
}

const cutOr = (cut: Cut | null, fallback: number, w: number) => (cut ? cutAt(cut, w) : fallback);
/** The least worktop left between a hole and the piece's front or back edge. */
const HOLE_EDGE_MIN = 0.001;

interface Rect { guestId: string; hostId: string; u0: number; u1: number; w0: number; w1: number }

function overlaps(p: Piece, r: Rect): boolean {
  const lo = Math.min(cutOr(p.lo, p.u0, p.w0), cutOr(p.lo, p.u0, p.w1));
  const hi = Math.max(cutOr(p.hi, p.u1, p.w0), cutOr(p.hi, p.u1, p.w1));
  return r.u0 < hi - 1e-9 && r.u1 > lo + 1e-9 && r.w0 < p.w1 - 1e-9 && r.w1 > p.w0 + 1e-9;
}

function uncut(result: RunPartsResult, runId: string, guestId: string, hostId: string, reason: 'skewed' | 'joint' | 'outside'): void {
  result.issues.push({
    code: 'WORKTOP_CUTOUT_UNCUT', severity: 'WARNING', itemIds: [guestId, hostId],
    message: 'The worktop cannot be cut for this built-in item here.', details: { runId, reason, key: reason },
  });
}

/** The cutouts of this run's hosts the run draws, as run-frame rectangles (skewed ones become issues). */
function alignedCutouts(
  c: Ctx,
  recess: ReadonlyMap<string, { cutouts: { guestId: string; cx: number; cz: number; hx: number; hz: number; rotationY: number }[] }>,
  result: RunPartsResult,
): Rect[] {
  const rects: Rect[] = [];
  const hosts = c.layout.members.filter((m) => result.inRun.has(m.item.id)).sort((a, b) => (a.item.id < b.item.id ? -1 : 1));
  for (const host of hosts) {
    for (const cutout of recess.get(host.item.id)?.cutouts ?? []) {
      const delta = (((cutout.rotationY - host.pose!.rotationY) * 180) / Math.PI) % 90;
      const off = Math.min(Math.abs(delta), 90 - Math.abs(delta));
      if (off > CUTOUT_ALIGN_TOL_DEG + 1e-9) {
        uncut(result, c.run.id, cutout.guestId, host.item.id, 'skewed');
        continue;
      }
      // Along the host's own axes, or across them after a quarter turn.
      const quarter = Math.round((cutout.rotationY - host.pose!.rotationY) / (Math.PI / 2));
      const [eu, ew] = quarter % 2 === 0 ? [cutout.hx, cutout.hz] : [cutout.hz, cutout.hx];
      const [u, w] = toFrame(c, [cutout.cx, cutout.cz]);
      rects.push({ guestId: cutout.guestId, hostId: host.item.id, u0: u - eu, u1: u + eu, w0: w - ew, w1: w + ew });
    }
  }
  return rects;
}

/**
 * A plinth (or, O7, cornice) return at an open end: from the strip's back face to the wall, flush with the outer side,
 * `panelT` thick and as high as the strip (§4.3). On an L leg B it runs from the leg's end back to the module's back.
 */
function stripReturn(s: Strip, side: Side, panelT: number): Pick<Piece, 'axis' | 'u0' | 'u1' | 'w0' | 'w1'> | null {
  if (s.axis === 'w') {
    if (side !== 'hi' || s.backU === undefined || s.u0 - s.backU <= RUN_EPS) return null;
    return { axis: 'u', u0: s.backU, u1: s.u0, w0: s.w1 - panelT, w1: s.w1 };
  }
  if (s.w0 <= RUN_EPS) return null;
  const [u0, u1] = side === 'lo' ? [s.u0, s.u0 + panelT] : [s.u1 - panelT, s.u1];
  return { axis: 'w', u0, u1, w0: 0, w1: s.w0 };
}

/**
 * §4.3: a worktop longer than `WORKTOP_MAX_PIECE` is split greedily from the run's fixed end at member boundaries, never
 * inside a cutout band ± `CUTOUT_JOINT_CLEAR`. A slab shared with an L's leg B counts the leg's length (§4.4).
 */
function splitWorktop(s: Strip, base: Piece, rects: readonly Rect[], shares: readonly { legB: Strip; joiner: Strip; joinerSide: Side }[]): Piece[] {
  const lo = Math.min(stripLo(s, s.w0), stripLo(s, s.w1));
  const hi = Math.max(stripHi(s, s.w0), stripHi(s, s.w1));
  const fromLo = s.ctx.layout.frame!.sigma === 1;
  const share = shares.find((x) => x.joiner === s);
  const legLen = share ? share.legB.w1 - share.legB.w0 : 0;
  const boundaries = s.cells.slice(0, -1).map((cell) => cell.u1).filter((b) => b > lo + RUN_EPS && b < hi - RUN_EPS);
  const banned = (b: number) => rects.some((r) => b > r.u0 - CUTOUT_JOINT_CLEAR - 1e-9 && b < r.u1 + CUTOUT_JOINT_CLEAR + 1e-9);
  const splits: number[] = [];
  let start = fromLo ? lo : hi;
  let budget = WORKTOP_MAX_PIECE - (share && share.joinerSide === (fromLo ? 'lo' : 'hi') ? legLen : 0);
  for (let guard = 0; guard < 64; guard++) {
    const left = fromLo ? hi - start : start - lo;
    if (left <= budget + 1e-9) break;
    // Review mn5: a joint never meets an end cut (the pieces stay convex quads).
    const reachable = boundaries.filter(
      (b) => (fromLo ? b > start + RUN_EPS && b - start <= budget + 1e-9 : b < start - RUN_EPS && start - b <= budget + 1e-9) && !cutsCross(s.lo, null, { ...s, u1: b }) && !cutsCross(null, s.hi, { ...s, u0: b }),
    );
    if (!reachable.length) break;
    const allowed = reachable.filter((b) => !banned(b));
    const pool = allowed.length ? allowed : reachable;
    const b = fromLo ? Math.max(...pool) : Math.min(...pool);
    splits.push(b);
    start = b;
    budget = WORKTOP_MAX_PIECE;
  }
  splits.sort((a, b) => a - b);
  const edgesAt = [s.u0, ...splits, s.u1];
  const pieces: Piece[] = [];
  for (let i = 0; i < edgesAt.length - 1; i++) {
    const first = i === 0;
    const last = i === edgesAt.length - 2;
    const edges: RunPart['edges'] = { lengthA: true };
    if (first && base.edges.widthB) edges.widthB = true;
    if (last && base.edges.widthA) edges.widthA = true;
    pieces.push({ ...base, u0: edgesAt[i]!, u1: edgesAt[i + 1]!, lo: first ? s.lo : null, hi: last ? s.hi : null, edges, cutouts: [] });
  }
  return pieces;
}

/** §4.4 (m6): an L's leg B shares the joiner corner piece's slab when they abut with the same look, top and depth. */
function shareSlab(share: { legB: Strip; joiner: Strip; joinerSide: Side }): void {
  const legPiece = share.legB.pieces?.[0];
  const joinerPieces = share.joiner.pieces ?? [];
  const corner = share.joinerSide === 'lo' ? joinerPieces[0] : joinerPieces[joinerPieces.length - 1];
  if (!legPiece || !corner) return;
  const length =
    Math.max(cutOr(corner.hi, corner.u1, corner.w0), cutOr(corner.hi, corner.u1, corner.w1)) -
    Math.min(cutOr(corner.lo, corner.u0, corner.w0), cutOr(corner.lo, corner.u0, corner.w1));
  const legLength = legPiece.w1 - legPiece.w0;
  const sameLook = legPiece.look.materialKey === corner.look.materialKey && legPiece.look.finishId === corner.look.finishId;
  const sameTop = near(legPiece.y1, corner.y1) && near(legPiece.y0, corner.y0);
  const sameDepth = near(legPiece.u1 - share.legB.cells[0]!.u0, corner.w1 - corner.w0);
  if (sameLook && sameTop && sameDepth && length + legLength <= WORKTOP_MAX_PIECE + 1e-9) legPiece.shareWith = corner;
}

function toRunPart(p: Piece): RunPart {
  const c = p.ctx;
  const loW0 = cutOr(p.lo, p.u0, p.w0), loW1 = cutOr(p.lo, p.u0, p.w1);
  const hiW0 = cutOr(p.hi, p.u1, p.w0), hiW1 = cutOr(p.hi, p.u1, p.w1);
  const uMin = Math.min(loW0, loW1), uMax = Math.max(hiW0, hiW1);
  const quad = ensureCounterClockwise([toWorld(c, loW0, p.w0), toWorld(c, hiW0, p.w0), toWorld(c, hiW1, p.w1), toWorld(c, loW1, p.w1)]) as [Vec2, Vec2, Vec2, Vec2];
  const lengthAxis = p.axis;
  const [len, wid] = lengthAxis === 'u' ? [uMax - uMin, p.w1 - p.w0] : [p.w1 - p.w0, uMax - uMin];
  const height = p.y1 - p.y0;
  const sizeMm: [number, number, number] = p.role === 'WORKTOP' ? [evenMm(len), evenMm(wid), evenMm(height)] : [evenMm(len), evenMm(height), evenMm(wid)];
  // Review arch n3: on L leg B (`lengthAxis: 'w'`) index 0 is the back-edge scribe to the joiner wall.
  const deci = (cut: Cut | null) => (cut ? Math.round((Math.atan(cut.b) * 1800) / Math.PI) + 0 : 0);
  const mm = (metres: number) => Math.round(metres * U) + 0;
  return {
    key: p.key!,
    runId: c.run.id,
    role: p.role,
    kind: 'PANEL',
    slab: p.shareWith?.key ?? p.key!,
    quad,
    y: [p.y0, p.y1],
    sizeMm,
    endCutsDeci: [deci(p.lo), deci(p.hi)],
    cutouts: p.cutouts
      .slice()
      .sort((a, b) => (a.guestId < b.guestId ? -1 : 1))
      .map((r) => ({ guestId: r.guestId, uMm: [mm(r.u0 - uMin), mm(r.u1 - uMin)], wMm: [mm(r.w0 - p.w0), mm(r.w1 - p.w0)] })),
    materialKey: p.look.materialKey,
    finishId: p.look.finishId,
    grainAlongLength: GRAIN_MATERIAL_KEYS.has(p.look.materialKey) ? true : null,
    edges: p.edges,
    frame: { origin: toWorld(c, uMin, p.w0), u: [c.d[0], c.d[1]], w: [c.n[0], c.n[1]], lengthAxis },
  };
}
