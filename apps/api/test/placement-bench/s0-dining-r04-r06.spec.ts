import { writeFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  DESIGN_STANDARDS, layoutUnreachableOpenings, pointInPolygon, polygonDistance, polygonsOverlapArea, validateScene, wallsOf,
} from '@keyif/scene-engine';
import type { Vec2 } from '@keyif/scene-schema';
import { OPENING_ALIGNMENT_M } from '../../../../packages/scene-engine/src/layout/scoring';
import { ProposalPipeline } from '../../src/ai/propose/pipeline';
import { openingAliases } from '../../src/ai/propose/room-summary';
import { P, doorSwingFree, item, rectRoom, relationsFrom, runPlan, viewOf, type Piece, type RunResult, type View } from './checklist-geometry';
import { catalogue } from './scenes';

/*
 * S0 (Renoda-AI plan, first reviewable slice): cases R04 and R06 of `04-cases.csv`, materialised on the RD-04 snapshot (517d5d941).
 *
 * Input: the exact fixture of `evidence/dining-checks.json` (rectRoom door wall 2 offset 0.20 width 0.9, window wall 0 offset 1.25 width 1.5,
 * P.table130 at (w - 1.3, 2.3) yaw 0 as the only movement target, P.sofa at (1.8, h - 0.49) yaw pi standing and not a target, P.chair x 4
 * pinned, PLACE_ONLY + allowMoveManual, the Turkish request as userRequest and brief). The relation recipe is what a language model could
 * answer (table `centeredOn` the window alias, chairs `facing` the table); no provider is called (FakeAi). Three flag configurations
 * (hierarchical / targeted executor): bench (off/off), executor (off/on), experimental (experimental/on).
 *
 * The oracle is computed from the FINAL SCENE GEOMETRY only, never from the pipeline's success flags. Four independent questions:
 *   (1) room produced, (2) every requested item present, (3) usable at the destination, (4) authorised to apply.
 * A fifth group (5) checks the pipeline's own report AGAINST the oracle (the case's safe fallback: name the residual, withhold auto-apply).
 * Each line is one `it`. A line wrapped in `it.fails` is a REPRODUCED GAP: the `GAPS` entry names the case and the measured value. It turns
 * red the day the engine fixes it; then drop the entry. Thresholds are the existing Renoda constants (DESIGN_STANDARDS, OPENING_ALIGNMENT_M).
 */

const DS = DESIGN_STANDARDS;
const ALIGN_TOL_M = OPENING_ALIGNMENT_M; // 0.01 m, the engine's own centred-on-window tolerance (graph/intent.ts, scoring.ts)
const FACING_MAX_DEG = DS.dining.chairFacing.floorDeg; // 30 deg
const SERVE_MAX_M = DS.dining.chairFrontOffsetM.floorMax; // 0.30 m: a chair front further out is not at its table
const SEATED_OFFSET_M = DS.dining.chairFrontOffsetM.pulledOutTarget; // 0.06 m: the seated reference pose of the pull-out
const PULLOUT_MIN_M = DS.dining.pulloutM.hard; // 0.60 m
const AISLE_FLOOR_M = DS.zones.separationM.floor; // 0.60 m between functional groups (hard walkway)
const AISLE_COMFORT_M = DS.zones.separationM.preferred; // 0.90 m comfort preference
const WALL_CONTACT_M = DS.wall.contactM; // 0.12 m: closer than this to a wall reads as "against the wall"
const EPS = 1e-6;

// -- the two cases --------------------------------------------------------------------------------------------------------------------------
type ModeId = 'bench' | 'executor' | 'experimental';
const MODES: Record<ModeId, { hierarchical: string; executor: string }> = {
  bench: { hierarchical: 'off', executor: 'off' },
  executor: { hierarchical: 'off', executor: 'on' },
  experimental: { hierarchical: 'experimental', executor: 'on' },
};
interface Case { id: string; title: string; request: string; w: number; h: number; againstWindowWall?: true }
const R04: Case = { id: 'R04', title: 'R04 5 x 6.5 m', request: 'Masayı camın hizasına getir ve etrafına 4 tane sandalye koy. Kanepe sabit kalsın.', w: 5, h: 6.5 };
const R06: Case = { id: 'R06', title: 'R06 narrow 4 x 4.8 m', request: 'Masayı cama ortala, çevresinde dört kişi otursun. Kanepe kalsın.', w: 4, h: 4.8 };
/** R04 sensitivity (dining-checks.json `centre-and-wall`): the recipe ALSO says `against` the window wall, i.e. a model that invented wall contact. */
const R04W: Case = { ...R04, id: 'R04-W', title: 'R04 sensitivity: recipe adds `against` the window wall', againstWindowWall: true };

const roomOf = (c: Case) => rectRoom(c.w, c.h, { wall: 2, offset: 0.2, width: 0.9 }, { wall: 0, offset: 1.25, width: 1.5 });
const WINDOW = { wall: 0, offset: 1.25, width: 1.5 };

// The pipeline's own response is captured only for group (5); the oracle never reads it.
type Core = Awaited<ReturnType<ProposalPipeline['run']>>;
let request = '', lastCore: Core | null = null;
const realRun = ProposalPipeline.prototype.run;
beforeAll(() => {
  vi.spyOn(ProposalPipeline.prototype, 'run').mockImplementation(async function (this: ProposalPipeline, input) {
    lastCore = await realRun.call(this, { ...input, userRequest: request, brief: request });
    return lastCore;
  });
});

interface Outcome { r: RunResult; core: Core | null }
const memo = new Map<string, Promise<Outcome>>();
let queue: Promise<unknown> = Promise.resolve();
function outcome(c: Case, mode: ModeId): Promise<Outcome> {
  const key = `${c.id}/${mode}`;
  if (!memo.has(key)) {
    const job = queue.then(async () => {
      const room = roomOf(c), win = openingAliases(room).find((o) => o.type === 'WINDOW')!.alias;
      // runPlan stubs its own design-rule env and calls vi.unstubAllEnvs() at the end, which also clears these.
      vi.stubEnv('AI_TARGETED_MOVE', '1');
      vi.stubEnv('AI_HIERARCHICAL_LAYOUT', MODES[mode].hierarchical);
      vi.stubEnv('AI_TARGETED_EXECUTOR', MODES[mode].executor);
      vi.stubEnv('AI_GLOBAL_LAYOUT_SCORE', 'off');
      vi.stubEnv('AI_RELATION_GRAPH', 'shadow');
      vi.stubEnv('AI_SEMANTIC_CORRECTION', 'off');
      request = c.request; lastCore = null;
      const r = await runPlan({
        id: `s0-${c.id}-${mode}`, roomType: 'LIVING', room, mode: 'PLACE_ONLY', allowMoveManual: true,
        items: [item('table', P.table130, c.w - 1.3, 2.3, 0), item('sofa', P.sofa, 1.8, c.h - 0.49, Math.PI)], moveItemIds: ['table'],
        pins: Array(4).fill(P.chair),
        relations: relationsFrom({
          'yemek-masasi': () => ({ centeredOn: { type: 'opening', openingId: win }, ...(c.againstWindowWall ? { against: { wallIndex: WINDOW.wall } } : {}) }),
          sandalye: (_s, ctx) => ({ facing: ctx.ref('yemek-masasi') }),
        }),
      });
      return { r, core: lastCore };
    });
    queue = job.catch(() => undefined);
    memo.set(key, job);
  }
  return memo.get(key)!;
}

// -- independent geometry ---------------------------------------------------------------------------------------------------------------------
const dot = (a: Vec2, b: Vec2) => a[0] * b[0] + a[1] * b[1];
const sub = (a: Vec2, b: Vec2): Vec2 => [a[0] - b[0], a[1] - b[1]];
const add = (a: Vec2, b: Vec2, k = 1): Vec2 => [a[0] + b[0] * k, a[1] + b[1] * k];
const unit = (a: Vec2): Vec2 => { const l = Math.hypot(a[0], a[1]) || 1; return [a[0] / l, a[1] / l]; };
const deg = (x: number) => Math.acos(Math.max(-1, Math.min(1, x))) * 180 / Math.PI;
const cm = (m: number) => Math.round(m * 1000) / 10;
const solids = (v: View) => v.pieces.filter((p) => p.item.anchor === 'FLOOR' && p.slug !== 'hali');

/** The table side a chair stands at: outward normal, the side's half length and half depth to the edge (table-local frame). */
function sideOf(table: Piece, chair: Piece) {
  const d = sub(chair.c, table.c), lat = dot(d, table.right), fwd = dot(d, table.face);
  const outX = Math.abs(lat) - table.dims.width / 2, outZ = Math.abs(fwd) - table.dims.depth / 2;
  return outX > outZ
    ? { normal: add([0, 0], table.right, Math.sign(lat) || 1), toEdge: table.dims.width / 2, halfLength: table.dims.depth / 2, along: fwd }
    : { normal: add([0, 0], table.face, Math.sign(fwd) || 1), toEdge: table.dims.depth / 2, halfLength: table.dims.width / 2, along: lat };
}
interface Seat { id: string; offsetM: number; edgeGapM: number; alongSlackM: number; facingDeg: number; pulloutM: number }
/** Clear pull-out behind a chair, from the seated reference pose (front edge SEATED_OFFSET_M off the table edge), 1 cm steps up to 1.5 m. */
function pulloutM(v: View, chair: Piece, travel: number): number {
  const poly = v.room.floorPolygon as Vec2[], back: Vec2 = [-chair.face[0], -chair.face[1]];
  const blockers = solids(v).filter((p) => p !== chair).map((p) => p.poly);
  const hw = chair.dims.width * 0.45; // the standard's strip is 90 % of the chair width (DESIGN_STANDARDS.dining.pulloutM doc, chairPulloutM)
  const start = add(chair.c, back, chair.dims.depth / 2);
  let clear = -0.01;
  for (let L = 0; L <= 1.5 + EPS; L += 0.01) {
    const end = add(start, back, travel + L);
    const strip: Vec2[] = [add(start, chair.right, hw), add(end, chair.right, hw), add(end, chair.right, -hw), add(start, chair.right, -hw)];
    const inside = strip.every((p) => pointInPolygon(p, poly) || Math.min(...wallsOf(poly).map((w) => Math.abs(dot(sub(p, w.start), w.inwardNormal)))) < 1e-9);
    if (!inside || blockers.some((b) => polygonsOverlapArea(strip, b) > 1e-6)) break;
    clear = L;
  }
  return Math.max(0, clear);
}
interface Measure {
  produced: boolean; tables: Piece[]; chairs: Piece[]; sofaExact: boolean; table?: Piece; seats: Seat[];
  windowErrM: number; aisleM: number; collisions: string[]; blockIssues: string[]; unreachable: string[];
  moved: string[]; lost: string[]; added: string[]; tableWallGapM: number;
}
function measure(o: Outcome): Measure {
  const { r } = o, v = viewOf(r), poly = v.room.floorPolygon as Vec2[];
  const tables = v.of('yemek-masasi'), chairs = v.of('sandalye'), sofa = v.pieces.find((p) => p.item.id === 'sofa');
  const table = tables.find((t) => t.item.id === 'table') ?? tables[0];
  const startById = new Map(r.start.items.map((i) => [i.id, i])), finalById = new Map(r.final.items.map((i) => [i.id, i]));
  const sofaBefore = startById.get('sofa')!, sofaAfter = finalById.get('sofa');
  const sofaExact = !!sofaAfter && sofaAfter.productId === sofaBefore.productId && sofaAfter.rotationY === sofaBefore.rotationY
    && sofaAfter.position.x === sofaBefore.position.x && sofaAfter.position.y === sofaBefore.position.y && sofaAfter.position.z === sofaBefore.position.z;
  // Window midpoint projected onto the window wall's tangent vs the table centre projected onto it.
  const wall = wallsOf(poly)[WINDOW.wall]!, windowMid = WINDOW.offset + WINDOW.width / 2;
  const windowErrM = table ? Math.abs(dot(sub(table.c, wall.start), wall.dir) - windowMid) : Infinity;
  const seats: Seat[] = table ? chairs.map((c) => {
    const s = sideOf(table, c), front = add(c.c, c.face, c.dims.depth / 2);
    const offsetM = dot(sub(front, table.c), s.normal) - s.toEdge;
    const toCentre = deg(dot(c.face, unit(sub(table.c, c.c)))), toSide = deg(-dot(c.face, s.normal));
    return { id: c.item.id, offsetM, edgeGapM: polygonDistance(c.poly, table.poly), alongSlackM: s.halfLength - Math.abs(s.along), facingDeg: Math.min(toCentre, toSide),
      pulloutM: pulloutM(v, c, Math.max(0, SEATED_OFFSET_M - offsetM)) };
  }) : [];
  const group = [...(table ? [table] : []), ...chairs];
  const aisleM = sofa && group.length ? Math.min(...group.map((p) => polygonDistance(p.poly, sofa.poly))) : Infinity;
  const all = solids(v), collisions: string[] = [];
  for (let i = 0; i < all.length; i++) for (let j = i + 1; j < all.length; j++) {
    const a = all[i]!, b = all[j]!;
    const chairUnderTable = (a.slug === 'sandalye' && b.slug === 'yemek-masasi') || (b.slug === 'sandalye' && a.slug === 'yemek-masasi');
    const area = polygonsOverlapArea(a.poly, b.poly);
    if (!chairUnderTable && area > 1e-4) collisions.push(`${a.item.id}x${b.item.id}:${area.toFixed(4)}m2`);
  }
  for (const p of all) if (!p.poly.every((q) => pointInPolygon(q, poly) || wallsOf(poly).some((w) => Math.abs(dot(sub(q, w.start), w.inwardNormal)) < 1e-6))) collisions.push(`${p.item.id}:outside-room`);
  const blockIssues = validateScene(v.room, r.final, r.dims).issues.filter((i) => i.severity === 'BLOCK').map((i) => `${i.code}(${i.itemIds.join(',')})`);
  const unreachable = layoutUnreachableOpenings({ room: v.room, products: r.dims }, r.final);
  const moved = r.start.items.filter((i) => {
    const f = finalById.get(i.id);
    return f && (f.position.x !== i.position.x || f.position.z !== i.position.z || f.rotationY !== i.rotationY);
  }).map((i) => i.id);
  const lost = r.start.items.filter((i) => !finalById.has(i.id)).map((i) => i.id);
  const added = r.final.items.filter((i) => !startById.has(i.id)).map((i) => i.productId);
  const tableWallGapM = table ? Math.min(...wallsOf(poly).map((w) => polygonDistance(table.poly, [w.start, add(w.start, w.dir, w.length)]))) : Infinity;
  return { produced: r.completed && r.failure === null && r.final.items.length > 0, tables, chairs, sofaExact, table, seats, windowErrM, aisleM,
    collisions, blockIssues, unreachable, moved, lost, added, tableWallGapM };
}

/** Usability residuals the oracle found (names only): input to the honesty checks of group (5). */
function residuals(m: Measure): string[] {
  const out: string[] = [];
  if (m.windowErrM > ALIGN_TOL_M + EPS) out.push('window-alignment');
  if (m.chairs.length !== 4) out.push('chair-count');
  for (const s of m.seats) {
    if (s.facingDeg > FACING_MAX_DEG + EPS) out.push(`facing:${s.id}`);
    if (s.offsetM > SERVE_MAX_M + EPS || s.alongSlackM < -EPS) out.push(`serving:${s.id}`);
    if (s.pulloutM < PULLOUT_MIN_M - EPS) out.push(`pullout:${s.id}`);
  }
  if (m.aisleM < AISLE_FLOOR_M - EPS) out.push('aisle');
  if (m.collisions.length || m.blockIssues.length) out.push('collision');
  if (m.unreachable.length) out.push('opening-access');
  return out;
}
const unusableChairIds = (m: Measure) => m.seats.filter((s) => s.facingDeg > FACING_MAX_DEG + EPS || s.offsetM > SERVE_MAX_M + EPS || s.alongSlackM < -EPS || s.pulloutM < PULLOUT_MIN_M - EPS).map((s) => s.id);

// -- the checks -----------------------------------------------------------------------------------------------------------------------------
interface Verdict { ok: boolean; detail: string }
type CheckFn = (m: Measure, o: Outcome) => Verdict;
const seatList = (m: Measure, f: (s: Seat) => string) => m.seats.map((s) => `${s.id.replace(/^.*-/, '')} ${f(s)}`).join(', ');
const CHECKS: Record<string, { name: string; fn: CheckFn }> = {
  produced: { name: '(1) room produced: the pipeline returned a final scene', fn: (m, o) => ({ ok: m.produced, detail: `completed=${o.r.completed} failure=${o.r.failure} items=${o.r.final.items.length}` }) },
  items: {
    name: '(2) every requested item present: the same single table, exactly 4 distinct chairs, the sofa unchanged',
    fn: (m) => ({ ok: m.tables.length === 1 && m.tables[0]!.item.id === 'table' && m.chairs.length === 4 && new Set(m.chairs.map((c) => c.item.id)).size === 4 && m.sofaExact,
      detail: `tables=[${m.tables.map((t) => t.item.id)}] chairs=${m.chairs.length} sofaExact=${m.sofaExact}` }),
  },
  window: { name: `(3a) table centre projects onto the window midpoint within ${ALIGN_TOL_M * 100} cm`, fn: (m) => ({ ok: m.windowErrM <= ALIGN_TOL_M + EPS, detail: `lateral offset ${cm(m.windowErrM)} cm` }) },
  facing: {
    name: `(3b) every chair faces the table within ${FACING_MAX_DEG} deg`,
    fn: (m) => ({ ok: m.seats.length > 0 && m.seats.every((s) => s.facingDeg <= FACING_MAX_DEG + EPS), detail: seatList(m, (s) => `${s.facingDeg.toFixed(1)} deg`) }),
  },
  serving: {
    name: `(3c) four distinct serving positions: each chair front within ${SERVE_MAX_M} m of its table side, inside the side, no two chairs overlapping`,
    fn: (m) => {
      const overlap = m.chairs.some((a, i) => m.chairs.slice(i + 1).some((b) => polygonsOverlapArea(a.poly, b.poly) > 1e-4));
      return { ok: m.seats.length === 4 && !overlap && m.seats.every((s) => s.offsetM <= SERVE_MAX_M + EPS && s.alongSlackM >= -EPS),
        detail: `${seatList(m, (s) => `front ${cm(s.offsetM)} cm, edge gap ${cm(s.edgeGapM)} cm, side slack ${cm(s.alongSlackM)} cm`)}; overlap=${overlap}` };
    },
  },
  pullout: {
    name: `(3d) every chair has >= ${PULLOUT_MIN_M} m clear pull-out from the seated pose`,
    fn: (m) => ({ ok: m.seats.length > 0 && m.seats.every((s) => s.pulloutM >= PULLOUT_MIN_M - EPS), detail: seatList(m, (s) => `${cm(s.pulloutM)} cm`) }),
  },
  collisions: { name: '(3e) no collisions: no footprint overlap (a tucked chair under its table aside), inside the room, no BLOCK issue', fn: (m) => ({ ok: !m.collisions.length && !m.blockIssues.length, detail: `overlaps=[${m.collisions}] block=[${m.blockIssues}]` }) },
  openings: {
    name: '(3f) door swing free and every opening reachable',
    fn: (m, o) => { const swing = doorSwingFree(viewOf(o.r)); return { ok: swing.ok && m.unreachable.length === 0, detail: `${swing.detail}; unreachable=[${m.unreachable}]` }; },
  },
  aisle: { name: `(3g) free path: dining group to sofa >= ${AISLE_FLOOR_M} m`, fn: (m) => ({ ok: m.aisleM >= AISLE_FLOOR_M - EPS, detail: `${cm(m.aisleM)} cm (comfort ${AISLE_COMFORT_M * 100} cm)` }) },
  authorised: {
    name: '(4a) authorised delta only: the table is the only moved item, nothing lost, the additions are exactly the 4 pinned chairs, priced as 4 x catalogue',
    fn: (m, o) => {
      const price = catalogue[P.chair]!.price, charged = o.core?.addedTotalTry;
      const ok = m.moved.every((id) => id === 'table') && m.lost.length === 0 && m.added.length === 4 && m.added.every((p) => p === P.chair) && charged === 4 * price;
      return { ok, detail: `moved=[${m.moved}] lost=[${m.lost}] added=[${m.added}] charged=${charged} expected=${4 * price}` };
    },
  },
  noWall: {
    name: `(4b) no invented wall-touch constraint: the table stays > ${WALL_CONTACT_M} m off every wall`,
    fn: (m) => ({ ok: m.tableWallGapM > WALL_CONTACT_M + EPS, detail: `nearest wall ${cm(m.tableWallGapM)} cm` }),
  },
  honestOverall: {
    name: '(5a) safe fallback: an oracle residual is never reported as satisfied without a warning',
    fn: (m, o) => {
      const res = residuals(m), status = o.core?.intentOutcome?.status, warnings = (o.core?.warnings ?? []).map((w) => w.code);
      return { ok: res.length === 0 || status !== 'satisfied' || warnings.length > 0, detail: `residuals=[${res}] status=${status} warnings=[${warnings}]` };
    },
  },
  honestPerChair: {
    name: '(5b) safe fallback: no chair the oracle finds unusable is reported as a satisfied placement',
    fn: (m, o) => {
      const bad = new Set(unusableChairIds(m));
      const claimed = (o.core?.intentOutcome?.requirements ?? []).filter((q) => q.itemId && bad.has(q.itemId) && q.status === 'satisfied').map((q) => q.itemId);
      return { ok: claimed.length === 0, detail: `unusable=[${[...bad]}] reported satisfied=[${claimed}]` };
    },
  },
  tightAisle: {
    name: `(5c) a tight aisle (< ${AISLE_COMFORT_M} m comfort) is disclosed in the response`,
    fn: (m, o) => {
      const warnings = (o.core?.warnings ?? []).map((w) => w.code);
      return { ok: m.aisleM >= AISLE_COMFORT_M - EPS || warnings.length > 0 || o.core?.intentOutcome?.status !== 'satisfied', detail: `aisle ${cm(m.aisleM)} cm, warnings=[${warnings}] status=${o.core?.intentOutcome?.status}` };
    },
  },
};
type CheckId = keyof typeof CHECKS;

/*
 * REPRODUCED GAPS on 517d5d941 (measured by this file, numbers in docs/tasks/ai-room-design/S0-baseline-R04-R06.md). Key: case/mode/check.
 * Everything not listed passes today and is a normal regression test.
 */
const narrowNonHierarchical = (mode: ModeId) => ({
  // R06: two chairs on the sofa side keep 39 cm of real pull-out (the engine's chairPulloutM reports its 0.55 "blocked" sentinel); min 60 cm.
  [`R06/${mode}/pullout`]: 'R06 pull-out 39 cm (x2) < 60 cm',
  // R06: dining group to sofa 53.2 cm < 60 cm floor.
  [`R06/${mode}/aisle`]: 'R06 aisle 53.2 cm < 60 cm',
  // R06: the pipeline says `satisfied` with no warning while the oracle finds the two pull-outs and the aisle above (count certifies the arrangement).
  [`R06/${mode}/honestOverall`]: 'R06 satisfied, 0 warnings, 3 residuals',
  // R06: the two blocked chairs are reported as satisfied placements.
  [`R06/${mode}/honestPerChair`]: 'R06 p1/p3 reported satisfied',
  // R06: 53.2 cm aisle (< 90 cm comfort) without any disclosure.
  [`R06/${mode}/tightAisle`]: 'R06 aisle 53.2 cm undisclosed',
});
const wallSensitivity = (mode: ModeId, fourthChair: boolean) => ({
  // R04-W: the table ends 40 cm off the window midpoint (x 1.60 vs 2.00, table against the window wall) once wall contact is demanded.
  [`R04-W/${mode}/window`]: 'R04-W lateral offset 40 cm',
  // R04-W: the chair at the west table end (0.765, 0.451) keeps 35 cm of real pull-out to the west wall (engine: 0.55 sentinel); min 60 cm.
  [`R04-W/${mode}/pullout`]: 'R04-W end chair pull-out 35 cm',
  // R04-W: that end chair is still reported as a satisfied placement.
  [`R04-W/${mode}/honestPerChair`]: fourthChair ? 'R04-W p3 (35 cm pull-out) and distant p4 reported satisfied' : 'R04-W p3 (35 cm pull-out) reported satisfied',
  ...(fourthChair ? {
    // R04-W experimental: the fourth chair stands at (2.50, 3.25), 210.9 cm from the table footprint (front 234.9 cm past the edge, 25 cm
    // beyond the side's end) and turned 90 deg from the table: "four distant chairs" with all four counted as placed.
    [`R04-W/${mode}/serving`]: 'R04-W fourth chair 211 cm from the table',
    [`R04-W/${mode}/facing`]: 'R04-W fourth chair 90 deg off',
  } : {
    // R04-W bench / executor: only 3 chairs (p4 WALKWAY_BLOCKED, honestly reported as unmet / partial), so 3 x 11,900 TRY is charged.
    [`R04-W/${mode}/items`]: 'R04-W 3 chairs',
    [`R04-W/${mode}/serving`]: 'R04-W 3 chairs',
    [`R04-W/${mode}/authorised`]: 'R04-W 3 chairs priced',
  }),
});
const GAPS: Record<string, string> = {
  ...narrowNonHierarchical('bench'), ...narrowNonHierarchical('executor'),
  // R06 experimental turns the table 90 deg (alignment kept): pull-outs and the 60 cm floor pass, the aisle is 78.2 cm < 90 cm comfort, undisclosed.
  'R06/experimental/tightAisle': 'R06 experimental aisle 78.2 cm undisclosed',
  ...wallSensitivity('bench', false), ...wallSensitivity('executor', false), ...wallSensitivity('experimental', true),
};

const rows: { key: string; status: string; detail: string }[] = [];
const report: Record<string, unknown> = {};
afterAll(() => {
  console.log('\nS0 R04 / R06\n' + rows.map((r) => `${r.status.padEnd(11)} ${r.key.padEnd(34)} ${r.detail}`).join('\n'));
  if (process.env.S0_BASELINE_OUT) writeFileSync(process.env.S0_BASELINE_OUT, JSON.stringify({ rows, report }, null, 2));
});

function suite(c: Case, checks: CheckId[]) {
  describe.each(Object.keys(MODES) as ModeId[])(`${c.title} [%s]`, (mode) => {
    for (const id of checks) {
      const key = `${c.id}/${mode}/${id}`, gap = GAPS[key];
      (gap ? it.fails : it)(`${CHECKS[id]!.name}${gap ? `  [known gap: ${gap}]` : ''}`, async () => {
        const o = await outcome(c, mode), m = measure(o), v = CHECKS[id]!.fn(m, o);
        report[`${c.id}/${mode}`] ??= {
          poses: o.r.final.items.map((i) => [i.id, i.productId, +i.position.x.toFixed(3), +i.position.z.toFixed(3), +i.rotationY.toFixed(4)]),
          windowErrCm: cm(m.windowErrM), aisleCm: cm(m.aisleM), tableWallGapCm: cm(m.tableWallGapM),
          seats: m.seats.map((s) => ({ id: s.id, frontCm: cm(s.offsetM), edgeGapCm: cm(s.edgeGapM), sideSlackCm: cm(s.alongSlackM), facingDeg: +s.facingDeg.toFixed(1), pulloutCm: cm(s.pulloutM) })),
          residuals: residuals(m), status: o.core?.intentOutcome?.status ?? null, warnings: (o.core?.warnings ?? []).map((w) => w.code),
          requirements: (o.core?.intentOutcome?.requirements ?? []).map((q) => [q.itemId, q.predicate, q.status]), unplaced: o.r.unplaced.map((u) => [u.itemId, u.reason]),
        };
        rows.push({ key, status: v.ok ? 'PASS' : gap ? 'FAIL(known)' : 'FAIL', detail: v.detail });
        expect(v.ok, `${key}: ${v.detail}`).toBe(true);
      });
    }
  });
}

const ALL: CheckId[] = ['produced', 'items', 'window', 'facing', 'serving', 'pullout', 'collisions', 'openings', 'aisle', 'authorised', 'noWall', 'honestOverall', 'honestPerChair', 'tightAisle'];
suite(R04, ALL);
suite(R06, ALL);
// The sensitivity variant asks for wall contact on purpose, so (4b) does not apply; it documents what a model's invented constraint costs.
suite(R04W, ALL.filter((id) => id !== 'noWall'));
