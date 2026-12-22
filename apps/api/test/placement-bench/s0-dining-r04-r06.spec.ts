import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  DESIGN_STANDARDS, clearanceToWalls, diningTuckLimitM, footprintInsidePolygon, layoutUnreachableOpenings, pointInPolygon, polygonDistance,
  polygonsOverlapArea, validateScene, wallsOf,
} from '@keyif/scene-engine';
import type { Vec2 } from '@keyif/scene-schema';
// Mirrors packages/scene-engine/src/layout/scoring.ts OPENING_ALIGNMENT_M (not part of the package's public API; importing the
// source path breaks the api tsconfig rootDir). The guard test below fails if the engine value changes.
const OPENING_ALIGNMENT_M = 0.01;
const ENGINE_OPENING_ALIGNMENT_M = Number(/export const OPENING_ALIGNMENT_M = ([0-9.]+);/.exec(
  readFileSync(resolve(__dirname, '../../../../packages/scene-engine/src/layout/scoring.ts'), 'utf8'))?.[1]);
import { ProposalPipeline } from '../../src/ai/propose/pipeline';
import { openingAliases } from '../../src/ai/propose/room-summary';
import { P, doorSwingFree, item, rectRoom, relationsFrom, runPlan, viewOf, type Piece, type RunResult, type View } from './checklist-geometry';
import { catalogue } from './scenes';

/*
 * S0 (Renoda-AI plan, first reviewable slice): cases R04 and R06 of `04-cases.csv`, materialised on the RD-04 snapshot (517d5d941).
 *
 * Input: the exact fixture of `evidence/dining-checks.json` (rectRoom door wall 2 offset 0.20 width 0.9, window wall 0 offset 1.25 width 1.5,
 * P.table130 at (w - 1.3, 2.3) yaw 0 as the only movement target, P.sofa at (1.8, h - 0.49) yaw pi standing and not a target, P.chair x 4
 * pinned, PLACE_ONLY + allowMoveManual). The case prompt (Turkish AND English, verbatim from 04-cases.csv) is the userRequest and the brief.
 * The relation recipe is what a language model could answer (table `centeredOn` the window alias, chairs `facing` the table); no provider is
 * called (FakeAi). Three flag configurations (hierarchical / targeted executor): bench (off/off), executor (off/on), experimental
 * (experimental/on). Plan and item ids do not depend on the language, so a tr / en difference can only come from the prompt.
 *
 * The oracle is computed from the FINAL SCENE GEOMETRY only, never from the pipeline's success flags. Four independent questions:
 *   (1) room produced, (2) every requested item present, (3) usable at the destination, (4) authorised to apply.
 * A fifth group (5) checks the pipeline's own report AGAINST the oracle (the case's safe fallback: name the specific residual, withhold
 * auto-apply). Each line is one `it`. A line wrapped in `it.fails` is a REPRODUCED GAP: the `GAPS` entry names the case and the measured
 * value; it turns red the day the engine fixes it, then drop the entry. Thresholds are the existing Renoda constants.
 */

const DS = DESIGN_STANDARDS;
const ALIGN_TOL_M = OPENING_ALIGNMENT_M; // 0.01 m, the engine's own centred-on-window tolerance (graph/intent.ts, scoring.ts)
const FACING_MAX_DEG = DS.dining.chairFacing.floorDeg; // 30 deg
const SERVE_MAX_M = DS.dining.chairFrontOffsetM.floorMax; // 0.30 m: a chair front further out is not at its table
const SEATED_OFFSET_M = DS.dining.chairFrontOffsetM.pulledOutTarget; // 0.06 m: the seated reference pose of the pull-out
const OVER_TUCK_TOL_M = DS.dining.tuck.overTuckToleranceM; // 0.02 m
const PULLOUT_MIN_M = DS.dining.pulloutM.hard; // 0.60 m
const SEPARATION_FLOOR_M = DS.zones.separationM.floor; // 0.60 m between functional groups
const SEPARATION_COMFORT_M = DS.zones.separationM.preferred; // 0.90 m comfort preference
const WALKWAY_M = DS.circulation.walkwayM.hard; // 0.60 m walking path width
const WALL_CONTACT_M = DS.wall.contactM; // 0.12 m: closer than this to a wall reads as "against the wall"
const GRID_M = 0.05;
const EPS = 1e-6;

// -- the cases ------------------------------------------------------------------------------------------------------------------------------
type ModeId = 'bench' | 'executor' | 'experimental';
const MODES: Record<ModeId, { hierarchical: string; executor: string }> = {
  bench: { hierarchical: 'off', executor: 'off' },
  executor: { hierarchical: 'off', executor: 'on' },
  experimental: { hierarchical: 'experimental', executor: 'on' },
};
type Lang = 'tr' | 'en';
interface Case { id: string; title: string; prompts: Record<Lang, string>; w: number; h: number; againstWindowWall?: true }
const R04: Case = {
  id: 'R04', title: 'R04 5 x 6.5 m', w: 5, h: 6.5,
  prompts: { tr: 'Masayı camın hizasına getir ve etrafına 4 tane sandalye koy. Kanepe sabit kalsın.', en: 'Align the table with the window and add four chairs around it. Keep the sofa fixed.' },
};
const R06: Case = {
  id: 'R06', title: 'R06 narrow 4 x 4.8 m', w: 4, h: 4.8,
  prompts: { tr: 'Masayı cama ortala, çevresinde dört kişi otursun. Kanepe kalsın.', en: 'Center the table on the window and seat four people around it. Leave the sofa alone.' },
};
/** R04 sensitivity (dining-checks.json `centre-and-wall`): the recipe ALSO says `against` the window wall, i.e. a model that invented wall contact. */
const R04W: Case = { ...R04, id: 'R04-W', title: 'R04 sensitivity: recipe adds `against` the window wall', againstWindowWall: true };

const roomOf = (c: Case) => rectRoom(c.w, c.h, { wall: 2, offset: 0.2, width: 0.9 }, { wall: 0, offset: 1.25, width: 1.5 });
const WINDOW = { wall: 0, offset: 1.25, width: 1.5 };
/** Every AI_* flag the run depends on, set explicitly (anything else inherited from the shell is neutralised to ''). */
const flagsFor = (mode: ModeId): Record<string, string> => ({
  AI_TARGETED_MOVE: '1', AI_HIERARCHICAL_LAYOUT: MODES[mode].hierarchical, AI_TARGETED_EXECUTOR: MODES[mode].executor, AI_GLOBAL_LAYOUT_SCORE: 'off',
  AI_RELATION_GRAPH: 'shadow', AI_SEMANTIC_CORRECTION: 'off', AI_ACTION_PLAN_EXECUTOR: 'on', AI_TOOL_RECOVERY: 'on',
});

// The pipeline's own response is captured only for group (5); the oracle never reads it.
type Core = Awaited<ReturnType<ProposalPipeline['run']>>;
let request = '', lastCore: Core | null = null;
const realRun = ProposalPipeline.prototype.run;
beforeAll(() => {
  vi.spyOn(ProposalPipeline.prototype, 'run').mockImplementation(async function (this: ProposalPipeline, input) {
    // Neutralise checklist-geometry.ts's import-time AI_DESIGN_RULES_OVERRIDES capture and any provider keys before the pipeline runs.
    vi.stubEnv('AI_DESIGN_RULES_OVERRIDES', '');
    for (const key of ['ANTHROPIC_API_KEY', 'OPENAI_API_KEY', 'AI_API_KEY']) vi.stubEnv(key, '');
    // Pass keepItemIds: ['sofa'] to match the S1.3 contract for "fixed sofa" / "Leave the sofa alone" (otherwise intent-safety treats an unscoped keep clause in EN R06 as CONTRADICTORY).
    lastCore = await realRun.call(this, { ...input, userRequest: request, brief: request, keepItemIds: ['sofa'] });
    return lastCore;
  });
});

interface Outcome { r: RunResult; core: Core | null }
const memo = new Map<string, Promise<Outcome>>();
let queue: Promise<unknown> = Promise.resolve();
function outcome(c: Case, lang: Lang, mode: ModeId): Promise<Outcome> {
  const key = `${c.id}/${lang}/${mode}`;
  if (!memo.has(key)) {
    const job = queue.then(async () => {
      const room = roomOf(c), win = openingAliases(room).find((o) => o.type === 'WINDOW')!.alias;
      // runPlan stubs its design-rule flags and calls vi.unstubAllEnvs() when it ends, which also restores these.
      vi.unstubAllEnvs();
      for (const k of Object.keys(process.env)) if (k.startsWith('AI_')) vi.stubEnv(k, '');
      for (const [k, v] of Object.entries(flagsFor(mode))) vi.stubEnv(k, v);
      request = c.prompts[lang]; lastCore = null;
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
const segmentDistance = (p: Vec2, a: Vec2, b: Vec2) => {
  const ab = sub(b, a), t = Math.max(0, Math.min(1, dot(sub(p, a), ab) / (dot(ab, ab) || 1)));
  return Math.hypot(p[0] - a[0] - ab[0] * t, p[1] - a[1] - ab[1] * t);
};
const pointToPolygon = (p: Vec2, poly: readonly Vec2[]) =>
  pointInPolygon(p, poly) ? 0 : Math.min(...poly.map((q, i) => segmentDistance(p, q, poly[(i + 1) % poly.length]!)));
/** Stable JSON (sorted keys) for a full field-by-field comparison. */
const canon = (x: unknown): string => JSON.stringify(x, (_k, v) => (v && typeof v === 'object' && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => a.localeCompare(b))) : v));

/** The table side a chair stands at: outward normal, the side's half length and half depth to the edge (table-local frame). */
function sideOf(table: Piece, chair: Piece) {
  const d = sub(chair.c, table.c), lat = dot(d, table.right), fwd = dot(d, table.face);
  const outX = Math.abs(lat) - table.dims.width / 2, outZ = Math.abs(fwd) - table.dims.depth / 2;
  return outX > outZ
    ? { normal: add([0, 0], table.right, Math.sign(lat) || 1), toEdge: table.dims.width / 2, halfLength: table.dims.depth / 2, along: fwd }
    : { normal: add([0, 0], table.face, Math.sign(fwd) || 1), toEdge: table.dims.depth / 2, halfLength: table.dims.width / 2, along: lat };
}
interface Seat {
  id: string; offsetM: number; tuckLimitM: number; centreInsideTable: boolean; edgeGapM: number; alongSlackM: number; halfWidthM: number;
  facingDeg: number; pulloutM: number; reachable: boolean; zone: (p: Vec2) => boolean;
}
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
    if (!footprintInsidePolygon(strip, poly) || blockers.some((b) => polygonsOverlapArea(strip, b) > 1e-6)) break;
    clear = L;
  }
  return Math.max(0, clear);
}
/**
 * Walkable grid (GRID_M cells): a cell is free when a WALKWAY_M wide body centred on it stays clear of every wall segment and every floor
 * item (rugs aside; a door swing is walkable). 8-connected flood from just inside the entry door.
 */
function walkable(v: View): { reached: Vec2[]; startFree: boolean } {
  const poly = v.room.floorPolygon as Vec2[], walls = wallsOf(poly), obstacles = solids(v).map((p) => p.poly), r = WALKWAY_M / 2;
  const xs = poly.map((p) => p[0]), zs = poly.map((p) => p[1]), x0 = Math.min(...xs), z0 = Math.min(...zs);
  const nx = Math.ceil((Math.max(...xs) - x0) / GRID_M), nz = Math.ceil((Math.max(...zs) - z0) / GRID_M);
  const at = (i: number, j: number): Vec2 => [x0 + (i + 0.5) * GRID_M, z0 + (j + 0.5) * GRID_M];
  const free = (p: Vec2) => pointInPolygon(p, poly) && walls.every((w) => segmentDistance(p, w.start, w.end) >= r - 1e-9)
    && obstacles.every((o) => pointToPolygon(p, o) >= r - 1e-9);
  const door = v.room.openings.find((o) => o.type === 'DOOR')!, wall = walls[(door as { wallIndex: number }).wallIndex]!;
  const entry = add(add(wall.start, wall.dir, door.offset + door.width / 2), wall.inwardNormal, r + GRID_M);
  const si = Math.floor((entry[0] - x0) / GRID_M), sj = Math.floor((entry[1] - z0) / GRID_M);
  const seen = new Uint8Array(nx * nz), reached: Vec2[] = [];
  if (!free(at(si, sj))) return { reached, startFree: false };
  const stack: [number, number][] = [[si, sj]];
  seen[sj * nx + si] = 1;
  while (stack.length) {
    const [i, j] = stack.pop()!;
    reached.push(at(i, j));
    for (let di = -1; di <= 1; di++) for (let dj = -1; dj <= 1; dj++) {
      const a = i + di, b = j + dj;
      if ((!di && !dj) || a < 0 || b < 0 || a >= nx || b >= nz || seen[b * nx + a]) continue;
      seen[b * nx + a] = 1;
      if (free(at(a, b))) stack.push([a, b]);
    }
  }
  return { reached, startFree: true };
}

interface Measure {
  produced: boolean; tables: Piece[]; chairs: Piece[]; sofaExact: boolean; table?: Piece; seats: Seat[];
  windowErrM: number; separationM: number; collisions: string[]; blockIssues: string[]; unreachable: string[]; entryFree: boolean;
  moved: string[]; lost: string[]; added: string[]; nonTargetChanged: string[]; tableWallGapM: number;
}
function measure(o: Outcome): Measure {
  const { r } = o, v = viewOf(r), poly = v.room.floorPolygon as Vec2[];
  const tables = v.of('yemek-masasi'), chairs = v.of('sandalye'), sofa = v.pieces.find((p) => p.item.id === 'sofa');
  const table = tables.find((t) => t.item.id === 'table') ?? tables[0];
  const startById = new Map(r.start.items.map((i) => [i.id, i])), finalById = new Map(r.final.items.map((i) => [i.id, i]));
  const sofaExact = canon(startById.get('sofa')) === canon(finalById.get('sofa'));
  // Window midpoint projected onto the window wall's tangent vs the table centre projected onto it.
  const wall = wallsOf(poly)[WINDOW.wall]!, windowMid = WINDOW.offset + WINDOW.width / 2;
  const windowErrM = table ? Math.abs(dot(sub(table.c, wall.start), wall.dir) - windowMid) : Infinity;
  const walk = walkable(v);
  const seats: Seat[] = table ? chairs.map((c) => {
    const s = sideOf(table, c), front = add(c.c, c.face, c.dims.depth / 2);
    const offsetM = dot(sub(front, table.c), s.normal) - s.toEdge, alongSlackM = s.halfLength - Math.abs(s.along);
    const tuckLimitM = diningTuckLimitM({ tucks: true, chairDepthM: c.dims.depth, tableHeightM: table.dims.height, lateralSlackM: alongSlackM - c.dims.width / 2 });
    const toCentre = deg(dot(c.face, unit(sub(table.c, c.c)))), toSide = deg(-dot(c.face, s.normal));
    const travel = Math.max(0, SEATED_OFFSET_M - offsetM), clearPullout = pulloutM(v, c, travel);
    const reach = c.dims.depth / 2 + travel + Math.min(PULLOUT_MIN_M, clearPullout);
    // The pull-out zone: behind the chair's back, chair-wide, capped to the clear pull-out (up to 60 cm) so a walk cannot count by going behind a blocking obstacle.
    const zone = (p: Vec2) => { const d = sub(p, c.c), b = -dot(d, c.face); return b >= c.dims.depth / 2 && b <= reach && Math.abs(dot(d, c.right)) <= c.dims.width / 2; };
    return { id: c.item.id, offsetM, tuckLimitM, centreInsideTable: pointInPolygon(c.c, table.poly), edgeGapM: polygonDistance(c.poly, table.poly),
      alongSlackM, halfWidthM: c.dims.width / 2, facingDeg: Math.min(toCentre, toSide), pulloutM: clearPullout, reachable: walk.reached.some(zone), zone };
  }) : [];
  const seatOk = new Map(seats.map((s) => [s.id, tuckOk(s) && s.alongSlackM >= s.halfWidthM - EPS && s.facingDeg <= FACING_MAX_DEG + EPS]));
  const group = [...(table ? [table] : []), ...chairs];
  const separationM = sofa && group.length ? Math.min(...group.map((p) => polygonDistance(p.poly, sofa.poly))) : Infinity;
  const all = solids(v), collisions: string[] = [];
  for (let i = 0; i < all.length; i++) for (let j = i + 1; j < all.length; j++) {
    const a = all[i]!, b = all[j]!;
    // Only a chair tucked within its geometric limit at THIS table may overlap the table top.
    const chair = a.slug === 'sandalye' && b === table ? a : b.slug === 'sandalye' && a === table ? b : undefined;
    const area = polygonsOverlapArea(a.poly, b.poly);
    if (area > 1e-4 && !(chair && seatOk.get(chair.item.id))) collisions.push(`${a.item.id}x${b.item.id}:${area.toFixed(4)}m2`);
  }
  for (const p of all) if (!footprintInsidePolygon(p.poly, poly)) collisions.push(`${p.item.id}:outside-room`);
  const blockIssues = validateScene(v.room, r.final, r.dims).issues.filter((i) => i.severity === 'BLOCK').map((i) => `${i.code}(${i.itemIds.join(',')})`);
  const unreachable = layoutUnreachableOpenings({ room: v.room, products: r.dims }, r.final);
  const moved = r.start.items.filter((i) => {
    const f = finalById.get(i.id);
    return f && (f.position.x !== i.position.x || f.position.y !== i.position.y || f.position.z !== i.position.z || f.rotationY !== i.rotationY);
  }).map((i) => i.id);
  // Everything but the target's planar pose and AI provenance update must be bit-identical: every field of every non-target
  // (x/y/z/rotationY, anchor, parent, variant, origin, ...), the table's y/identity/anchor/config fields, and scene-level fields (finishes, walls, openings, ...).
  const tableNonPose = (x: typeof r.start.items[number]) => canon({ ...x, position: { ...x.position, x: 0, z: 0 }, rotationY: 0, origin: null });
  const nonTargetChanged = [
    ...r.start.items.filter((i) => finalById.has(i.id)).filter((i) => {
      const f = finalById.get(i.id)!;
      return i.id === 'table' ? tableNonPose(i) !== tableNonPose(f) : canon(i) !== canon(f);
    }).map((i) => i.id),
    ...(canon({ ...r.start, items: null }) !== canon({ ...r.final, items: null }) ? ['<scene fields>'] : []),
  ];
  const lost = r.start.items.filter((i) => !finalById.has(i.id)).map((i) => i.id);
  const added = r.final.items.filter((i) => !startById.has(i.id)).map((i) => i.productId);
  const tableWallGapM = table ? Math.min(...clearanceToWalls(table.poly, poly)) : Infinity;
  return { produced: r.completed && r.failure === null && r.final.items.length > 0, tables, chairs, sofaExact, table, seats, windowErrM, separationM,
    collisions, blockIssues, unreachable, entryFree: walk.startFree, moved, lost, added, nonTargetChanged, tableWallGapM };
}
/** Serving band: front edge at most SERVE_MAX_M out, at most the geometric tuck limit under, centre outside the top, and the chair on its side. */
function tuckOk(s: Seat): boolean {
  return s.offsetM >= -(s.tuckLimitM + OVER_TUCK_TOL_M) - EPS && !s.centreInsideTable;
}
function servingOk(s: Seat): boolean {
  // A tucked chair must fit entirely within the side's length (its width goes under the top); a pulled-out one needs its centre on the side.
  const onSide = s.offsetM < 0 ? s.alongSlackM >= s.halfWidthM - EPS : s.alongSlackM >= -EPS;
  return s.offsetM <= SERVE_MAX_M + EPS && tuckOk(s) && onSide;
}
const chairProblems = (s: Seat): string[] => [
  ...(s.facingDeg > FACING_MAX_DEG + EPS ? ['facing'] : []), ...(servingOk(s) ? [] : ['serving']),
  ...(s.pulloutM < PULLOUT_MIN_M - EPS ? ['pullout'] : []), ...(s.reachable ? [] : ['path']),
];
/** Room-level residuals (chair-level ones are judged per chair in (5b)). */
function roomResiduals(m: Measure): string[] {
  return [
    ...(m.windowErrM > ALIGN_TOL_M + EPS ? ['window-alignment'] : []), ...(m.chairs.length < 4 ? ['chair-count'] : []),
    ...(m.separationM < SEPARATION_FLOOR_M - EPS ? ['separation'] : []), ...(m.collisions.length || m.blockIssues.length ? ['collision'] : []),
    ...(m.unreachable.length ? ['opening-access'] : []),
  ];
}
const unusableChairIds = (m: Measure) => m.seats.filter((s) => chairProblems(s).length > 0).map((s) => s.id);

// -- reading the pipeline's report (group 5 only) -----------------------------------------------------------------------------------------------
const requirementsOf = (o: Outcome) => o.core?.intentOutcome?.requirements ?? [];
const warningsOf = (o: Outcome) => (o.core?.warnings ?? []) as { code: string; itemIds?: string[] }[];
/** The report exists when a room was produced: a response and a non-empty requirement list (else a pass would be vacuous). */
const reportPresent = (m: Measure, o: Outcome) => !m.produced || (o.core !== null && requirementsOf(o).length > 0);
/** A disclosure that is specifically about the dining-to-sofa aisle: a circulation / zone code, or a warning naming the sofa AND a dining item. */
function aisleDisclosed(m: Measure, o: Outcome): boolean {
  const dining = new Set([...(m.table ? [m.table.item.id] : []), ...m.chairs.map((c) => c.item.id)]);
  return warningsOf(o).some((w) => /AISLE|WALKWAY|ZONE|SEPARATION|CIRCULATION|PATH/.test(w.code)
    || ((w.itemIds ?? []).includes('sofa') && (w.itemIds ?? []).some((id) => dining.has(id))));
}
function residualDisclosed(res: string, m: Measure, o: Outcome): boolean {
  const reqs = requirementsOf(o);
  switch (res) {
    case 'window-alignment': return reqs.some((q) => q.itemId === 'table' && q.status !== 'satisfied');
    case 'chair-count': {
      // Count distinct disclosed missing chairs across unplaced + unmet pinned requirements (never double-count the same chair).
      const unplaced = o.core?.unplaced ?? [];
      const ids = new Set<string>([
        ...unplaced.flatMap((u) => (u.itemId ? [u.itemId] : [])),
        ...reqs.filter((q) => q.source === 'pinned' && q.status !== 'satisfied').map((q) => q.itemId),
      ]);
      const anonymous = unplaced.filter((u) => !u.itemId).length;
      return ids.size + anonymous >= 4 - m.chairs.length;
    }
    case 'separation': return aisleDisclosed(m, o);
    case 'collision': {
      const tags = [...m.collisions, ...m.blockIssues];
      return warningsOf(o).some((w) => /COLLISION|OVERLAP|OUTSIDE|BOUNDS|BLOCK|FLOOR|QUALITY/.test(w.code)
        && (w.itemIds ?? []).some((id) => tags.some((t) => t.includes(id))));
    }
    case 'opening-access': return warningsOf(o).some((w) => /OPENING|ACCESS|REACH|WALKWAY/.test(w.code));
    default: return false;
  }
}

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
    name: `(3c) four distinct serving positions: front edge between -(tuck limit) and ${SERVE_MAX_M} m of its side, centre outside the top, on the side, no two chairs overlapping`,
    fn: (m) => {
      const overlap = m.chairs.some((a, i) => m.chairs.slice(i + 1).some((b) => polygonsOverlapArea(a.poly, b.poly) > 1e-4));
      return { ok: m.seats.length === 4 && !overlap && m.seats.every(servingOk),
        detail: `${seatList(m, (s) => `front ${cm(s.offsetM)} cm (tuck limit ${cm(s.tuckLimitM)}), edge gap ${cm(s.edgeGapM)} cm, side slack ${cm(s.alongSlackM)} cm`)}; overlap=${overlap}` };
    },
  },
  pullout: {
    name: `(3d) every chair has >= ${PULLOUT_MIN_M} m clear pull-out from the seated pose`,
    fn: (m) => ({ ok: m.seats.length > 0 && m.seats.every((s) => s.pulloutM >= PULLOUT_MIN_M - EPS), detail: seatList(m, (s) => `${cm(s.pulloutM)} cm`) }),
  },
  collisions: { name: '(3e) no collisions: no footprint overlap (only a chair tucked within its limit may go under its table), inside the room, no BLOCK issue', fn: (m) => ({ ok: !m.collisions.length && !m.blockIssues.length, detail: `overlaps=[${m.collisions}] block=[${m.blockIssues}]` }) },
  openings: {
    name: '(3f) door swing free and every opening reachable',
    fn: (m, o) => { const swing = doorSwingFree(viewOf(o.r)); return { ok: swing.ok && m.unreachable.length === 0, detail: `${swing.detail}; unreachable=[${m.unreachable}]` }; },
  },
  separation: { name: `(3g) dining-to-sofa separation >= ${SEPARATION_FLOOR_M} m`, fn: (m) => ({ ok: m.separationM >= SEPARATION_FLOOR_M - EPS, detail: `${cm(m.separationM)} cm (comfort ${SEPARATION_COMFORT_M * 100} cm)` }) },
  path: {
    name: `(3h) free path: a ${WALKWAY_M} m wide walk from the entry door reaches every chair's pull-out zone`,
    fn: (m) => ({ ok: m.entryFree && m.seats.length > 0 && m.seats.every((s) => s.reachable), detail: `entry free=${m.entryFree}; ${seatList(m, (s) => (s.reachable ? 'reached' : 'NOT reached'))}` }),
  },
  authorised: {
    name: '(4a) authorised delta only: the table pose is the only change, nothing lost, additions only the pinned chair SKU (<= 4), charged = additions x catalogue',
    fn: (m, o) => {
      const price = catalogue[P.chair]!.price, charged = o.core?.addedTotalTry;
      const ok = m.moved.every((id) => id === 'table') && m.nonTargetChanged.length === 0 && m.lost.length === 0 && m.added.length <= 4
        && m.added.every((p) => p === P.chair) && charged === m.added.length * price;
      return { ok, detail: `moved=[${m.moved}] changed=[${m.nonTargetChanged}] lost=[${m.lost}] added=${m.added.length}x[${[...new Set(m.added)]}] charged=${charged} expected=${m.added.length * price}` };
    },
  },
  noWall: {
    name: `(4b) no invented wall-touch constraint: the table stays > ${WALL_CONTACT_M} m off every wall`,
    fn: (m) => ({ ok: m.tableWallGapM > WALL_CONTACT_M + EPS, detail: `nearest wall ${cm(m.tableWallGapM)} cm` }),
  },
  honestRoom: {
    name: '(5a) safe fallback: every room-level residual (alignment, count, separation, collision, access) is specifically disclosed',
    fn: (m, o) => {
      const res = roomResiduals(m), hidden = res.filter((x) => !residualDisclosed(x, m, o)), status = o.core?.intentOutcome?.status;
      return { ok: reportPresent(m, o) && hidden.length === 0 && (res.length === 0 || status !== 'satisfied'),
        detail: `report=${reportPresent(m, o)} residuals=[${res}] undisclosed=[${hidden}] status=${status} warnings=[${warningsOf(o).map((w) => w.code)}]` };
    },
  },
  honestPerChair: {
    name: '(5b) safe fallback: every chair the oracle finds unusable has a non-satisfied verdict of its own',
    fn: (m, o) => {
      const reqs = requirementsOf(o), bad = unusableChairIds(m), status = o.core?.intentOutcome?.status;
      const hidden = bad.filter((id) => !reqs.some((q) => q.itemId === id && q.status !== 'satisfied'));
      return { ok: reportPresent(m, o) && hidden.length === 0 && (bad.length === 0 || status !== 'satisfied'),
        detail: `report=${reportPresent(m, o)} unusable=[${m.seats.filter((s) => chairProblems(s).length).map((s) => `${s.id.replace(/^.*-/, '')}:${chairProblems(s)}`)}] reported satisfied=[${hidden.map((id) => id.replace(/^.*-/, ''))}] status=${status}` };
    },
  },
  tightAisle: {
    name: `(5c) a dining-to-sofa separation below the ${SEPARATION_COMFORT_M} m comfort value is disclosed by an aisle-specific warning`,
    fn: (m, o) => ({ ok: reportPresent(m, o) && (m.separationM >= SEPARATION_COMFORT_M - EPS || aisleDisclosed(m, o)),
      detail: `separation ${cm(m.separationM)} cm, warnings=[${warningsOf(o).map((w) => `${w.code}(${(w.itemIds ?? []).map((id) => id.replace(/^.*-/, ''))})`)}]` }),
  },
};
type CheckId = keyof typeof CHECKS;

/*
 * REPRODUCED GAPS on 517d5d941 (measured by this file, numbers in docs/tasks/ai-room-design/S0-baseline-R04-R06.md). Key: case/mode/check;
 * the tr and en prompts measure identically. Everything not listed passes today and is a normal regression test.
 */
const narrowNonHierarchical = (mode: ModeId) => ({
  // R06: the two chairs on the sofa side keep 39 cm of real pull-out (the engine's chairPulloutM prints its 0.55 "blocked" sentinel); min 60 cm.
  [`R06/${mode}/pullout`]: 'R06 pull-out 39 cm (x2) < 60 cm',
  // R06: no 60 cm walk reaches the pull-out zones of those two chairs (53 cm between their backs' zone and the sofa).
  [`R06/${mode}/path`]: 'R06 p1/p3 pull-out zones unreachable',
  // R06: dining group to sofa 53.2 cm < 60 cm floor.
  [`R06/${mode}/separation`]: 'R06 separation 53.2 cm < 60 cm',
  // R06: `satisfied`, no warning: the 53.2 cm separation is not disclosed (count certifies the arrangement).
  [`R06/${mode}/honestRoom`]: 'R06 separation undisclosed',
  // R06: the two blocked chairs are reported as satisfied placements.
  [`R06/${mode}/honestPerChair`]: 'R06 p1/p3 reported satisfied',
  // R06: 53.2 cm (< 90 cm comfort) without any aisle disclosure.
  [`R06/${mode}/tightAisle`]: 'R06 separation 53.2 cm undisclosed',
});
const wallSensitivity = (mode: ModeId, fourthChair: boolean) => ({
  // R04-W: the table ends 40 cm off the window midpoint (x 1.60 vs 2.00, table against the window wall) once wall contact is demanded.
  [`R04-W/${mode}/window`]: 'R04-W lateral offset 40 cm',
  // R04-W: the chair at the west table end (0.765, 0.451) keeps 35 cm of real pull-out to the west wall (engine: 0.55 sentinel); min 60 cm.
  [`R04-W/${mode}/pullout`]: 'R04-W end chair pull-out 35 cm',
  // R04-W: that end chair's pull-out zone (west of it, 35 cm to the wall) cannot be reached by a 60 cm walk.
  [`R04-W/${mode}/path`]: 'R04-W end chair p3 unreachable',
  // R04-W: that end chair is still reported as a satisfied placement.
  [`R04-W/${mode}/honestPerChair`]: fourthChair ? 'R04-W p3 (35 cm pull-out) and distant p4 reported satisfied' : 'R04-W p3 (35 cm pull-out) reported satisfied',
  ...(fourthChair ? {
    // R04-W experimental: the fourth chair stands at (2.50, 3.25), 210.9 cm from the table footprint (front 234.9 cm past the edge, 25 cm
    // beyond the side's end) and turned 90 deg from the table: "four distant chairs" with all four counted as placed.
    [`R04-W/${mode}/serving`]: 'R04-W fourth chair 211 cm from the table',
    [`R04-W/${mode}/facing`]: 'R04-W fourth chair 90 deg off',
  } : {
    // R04-W bench / executor: only 3 chairs (p4 WALKWAY_BLOCKED, honestly reported as unmet / partial; 3 x 11,900 TRY charged).
    [`R04-W/${mode}/items`]: 'R04-W 3 chairs',
    [`R04-W/${mode}/serving`]: 'R04-W 3 chairs',
  }),
});
const GAPS: Record<string, string> = {
  ...narrowNonHierarchical('bench'), ...narrowNonHierarchical('executor'),
  // R06 experimental turns the table 90 deg (alignment kept): pull-outs, paths and the 60 cm floor pass; 78.2 cm < 90 cm comfort, undisclosed.
  'R06/experimental/tightAisle': 'R06 experimental separation 78.2 cm undisclosed',
  ...wallSensitivity('bench', false), ...wallSensitivity('executor', false), ...wallSensitivity('experimental', true),
};

const rows: { key: string; status: string; detail: string }[] = [];
const report: Record<string, unknown> = {};
afterAll(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  console.log('\nS0 R04 / R06\n' + rows.map((r) => `${r.status.padEnd(11)} ${r.key.padEnd(40)} ${r.detail}`).join('\n'));
  if (process.env.S0_BASELINE_OUT) writeFileSync(process.env.S0_BASELINE_OUT, JSON.stringify({ rows, report }, null, 2));
});

it('mirrors the engine window-alignment tolerance (OPENING_ALIGNMENT_M)', () => {
  expect(ENGINE_OPENING_ALIGNMENT_M).toBe(OPENING_ALIGNMENT_M);
});

function suite(c: Case, checks: CheckId[]) {
  describe.each((['tr', 'en'] as Lang[]).flatMap((lang) => (Object.keys(MODES) as ModeId[]).map((mode) => [lang, mode] as const)))(`${c.title} [%s, %s]`, (lang, mode) => {
    for (const id of checks) {
      const key = `${c.id}/${mode}/${id}`, gap = GAPS[key];
      (gap ? it.fails : it)(`${CHECKS[id]!.name}${gap ? `  [known gap: ${gap}]` : ''}`, async () => {
        const o = await outcome(c, lang, mode), m = measure(o), v = CHECKS[id]!.fn(m, o);
        report[`${c.id}/${lang}/${mode}`] ??= {
          poses: o.r.final.items.map((i) => [i.id, i.productId, +i.position.x.toFixed(3), +i.position.z.toFixed(3), +i.rotationY.toFixed(4)]),
          windowErrCm: cm(m.windowErrM), separationCm: cm(m.separationM), tableWallGapCm: cm(m.tableWallGapM), entryFree: m.entryFree,
          seats: m.seats.map((s) => ({ id: s.id, frontCm: cm(s.offsetM), tuckLimitCm: cm(s.tuckLimitM), edgeGapCm: cm(s.edgeGapM), sideSlackCm: cm(s.alongSlackM),
            facingDeg: +s.facingDeg.toFixed(1), pulloutCm: cm(s.pulloutM), reachable: s.reachable, problems: chairProblems(s) })),
          roomResiduals: roomResiduals(m), status: o.core?.intentOutcome?.status ?? null, warnings: warningsOf(o),
          requirements: requirementsOf(o).map((q) => [q.itemId, q.predicate, q.status]), unplaced: o.r.unplaced.map((u) => [u.itemId, u.reason]), charged: o.core?.addedTotalTry,
        };
        rows.push({ key: `${c.id}/${lang}/${mode}/${id}`, status: v.ok ? 'PASS' : gap ? 'FAIL(known)' : 'FAIL', detail: v.detail });
        expect(v.ok, `${key}: ${v.detail}`).toBe(true);
      });
    }
  });
}

const ALL: CheckId[] = ['produced', 'items', 'window', 'facing', 'serving', 'pullout', 'collisions', 'openings', 'separation', 'path', 'authorised', 'noWall', 'honestRoom', 'honestPerChair', 'tightAisle'];
// Only R04 forbids an invented wall contact (04-cases.csv must_not_happen), so (4b) runs for R04 alone; R04-W carries the contact in its input.
suite(R04, ALL);
suite(R06, ALL.filter((id) => id !== 'noWall'));
suite(R04W, ALL.filter((id) => id !== 'noWall'));
