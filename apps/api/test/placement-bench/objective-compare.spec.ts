import { afterAll, describe, expect, it, vi } from 'vitest';
import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createHash } from 'node:crypto';
import { svg } from './render';
import { evaluateLayoutQuality, footprintCorners, footprintOf, placedItemRotationY, polygonDistance, validateScene, type ProductDims } from '@keyif/scene-engine';
import type { RoomDocument, Vec2 } from '@keyif/scene-schema';
import { segmentHitsConvex } from '../../src/ai/propose/living-guard';
import type { LayoutScoreTrace, LayoutScoreFailure } from '../../src/ai/propose/candidate-pool';
import type { ProposalTrace } from '../../src/ai/propose/proposal-trace';
import {
  P, chairsAtTable, diningAwayFromSofa, doorSwingFree, item, openingAccess, rectRoom, relationsFrom, runPlan, viewOf,
  type Plan, type RelationRule, type RunResult,
} from './checklist-geometry';
import {
  BAD_AS_SENT, BAD_START, GOOD_AS_SENT, GOOD_START, GOOD_START_FLOOR, movementOf, runCase, type FlagState,
} from './exact-scenario-7';
import { runScene } from './run';
import { loadScenes, type BenchItem } from './scenes';

/*
 * AI-33 Phase 3 (design 7.4, 8): legacy winner versus the global layout score's experimental winner, scene by scene, measured with metrics
 * that are NOT the objective itself (scoring the objective with itself would be circular): the legacy functional gate's floor violations,
 * view angle / distance, sight line, chair pull-out, circulation (door swing, opening access), living-dining separation, completeness,
 * displacement of the start, geometric validity (BLOCK issues) and runtime. Every scenario runs twice through the real pipeline (scripted
 * model): legacy (AI_GLOBAL_LAYOUT_SCORE unset) and experimental (=experimental), same flags otherwise.
 *
 * Asserted (safety only, plus the acceptance case): experimental never fails where legacy succeeded, never loses an item legacy kept, never
 * places fewer items, never adds a BLOCK issue or an unreachable opening legacy did not have, never moves an item a targeted move locked; and
 * GOOD_START_FLOOR with the flags off keeps the start. Everything else is RECORDED (JSON + markdown under COMPARE_DIR), not asserted: a worse
 * metric is listed with the trace's decidedBy / rationale until the owner rates it. Where experimental equals legacy the reason is recorded
 * (no alternative in the pool = a Phase 4 limitation, or legacy already best in the pool).
 */
const COMPARE_DIR = process.env.OBJECTIVE_COMPARE_DIR ?? '/private/tmp/claude-501/-Users-utkukaya/11fb68aa-6cec-472f-9ab3-5df6a7e25769/scratchpad/phase3/compare';

/** One pipeline run in a common shape (a checklist RunResult, so the checklist views and checks apply). */
interface Norm extends RunResult { ms: number; requestedMoves?: string[]; paidStages?: Record<string, number> }
type Arm = 'legacy' | 'experimental';

const H = Math.PI / 2;
const room5x65 = () => rectRoom(5, 6.5, { wall: 0, offset: 0.9, width: 0.9 }, { wall: 2, offset: 2, width: 1.2 });
const room45x55 = () => rectRoom(4.5, 5.5, { wall: 0, offset: 0.4, width: 0.9 }, { wall: 1, offset: 1.8, width: 1.4 });
const livingRules = (tvWall: number, zone?: string): Record<string, RelationRule> => ({
  'tv-unitesi': (_s, c) => ({ against: { wallIndex: tvWall }, ...(zone ? { zone } : { centeredOn: { type: 'wall', wallIndex: tvWall } }), ...(c.ref('kanepe') ? { facing: c.ref('kanepe') } : {}) }),
  televizyon: (_s, c) => (c.ref('tv-unitesi') ? { onSurface: c.ref('tv-unitesi') } : {}),
  kanepe: (_s, c) => ({ ...(c.ref('tv-unitesi') ? { facing: c.ref('tv-unitesi') } : {}), ...(zone ? { zone } : {}) }),
  berjer: (_s, c) => (c.ref('tv-unitesi') ? { facing: c.ref('tv-unitesi') } : {}),
  sehpa: (_s, c) => (c.ref('kanepe') ? { facing: c.ref('kanepe') } : {}),
  hali: (_s, c) => ({ under: ['kanepe', 'berjer', 'sehpa'].map((k) => c.ref(k)).filter((a): a is string => !!a) }),
});
const diningRules = (zone?: string): Record<string, RelationRule> => ({
  'yemek-masasi': () => ({ zone: zone ?? 'z-centre' }),
  sandalye: (_s, c) => (c.ref('yemek-masasi') ? { facing: c.ref('yemek-masasi') } : {}),
});
const asItems = (keys: readonly string[]) => keys.map((key, i) => item(`new-${i}`, key));
const chairs = (n: number) => Array.from({ length: n }, (_, i) => item(`chair-${1 + i}`, P.chair));

// -- checklist plans (copies of presentation-checklist.spec.ts scenes; that file keeps its own) ----------------------------------------------
const PLANS: Record<string, { label: string; plan: () => Plan | Promise<Plan> }> = {
  'cl-1': { label: 'FULL_ROOM living 4.5x5.5 (TV + reading armchair)', plan: () => ({ id: 'cl-1', roomType: 'LIVING', room: room45x55(), mode: 'FULL_ROOM',
    items: asItems([P.sofa, P.armchair, P.coffee, P.tvUnit, P.tv, P.rug]), relations: relationsFrom(livingRules(3)) }) },
  'cl-2': { label: 'FULL_ROOM living + dining 5x6.5', plan: () => ({ id: 'cl-2', roomType: 'LIVING', room: room5x65(), mode: 'FULL_ROOM',
    items: asItems([P.sofa, P.coffee, P.tvUnit, P.tv, P.rug, P.table, ...Array(4).fill(P.chair)]), relations: relationsFrom({ ...livingRules(3, 'z-bottom'), ...diningRules('z-top') }) }) },
  'cl-3': { label: 'place card: 4 chairs for an existing table', plan: () => ({ id: 'cl-3', roomType: 'LIVING', room: room5x65(), mode: 'PLACE_ONLY', allowMoveManual: false,
    items: chairs(4), pins: Array(4).fill(P.chair), fixed: [item('table', P.table130, 2.5, 3.25, 0)], relations: relationsFrom(diningRules()) }) },
  'cl-4': { label: 'place card: TV set into a room with a dining group', plan: () => ({ id: 'cl-4', roomType: 'LIVING', room: room5x65(), mode: 'PLACE_ONLY', allowMoveManual: false,
    items: asItems([P.sofa, P.coffee, P.tvUnit, P.tv, P.rug]), pins: [P.sofa, P.coffee, P.tvUnit, P.tv, P.rug],
    fixed: [item('table', P.table, 3, 2.3, 0), ...[[2.5, 1.57, Math.PI], [3.5, 1.57, Math.PI], [2.5, 3.03, 0], [3.5, 3.03, 0]].map(([x, z, r], i) => item(`chair-${i + 1}`, P.chair, x!, z!, r!))],
    relations: relationsFrom(livingRules(3, 'z-bottom')) }) },
  'cl-5': { label: 'rearrange sofa + dining, no TV (owner case)', plan: () => ({ id: 'cl-5', roomType: 'LIVING', room: room5x65(), mode: 'PLACE_ONLY', allowMoveManual: true,
    items: [item('sofa', P.sofa, 2.4, 6.5 - 0.956 / 2, Math.PI), item('table', P.table130, 2.5, 3.25, 0),
      ...[[2.2, 3.25 - 0.76, 0], [2.8, 3.25 - 0.76, 0], [2.2, 3.25 + 0.76, Math.PI], [2.8, 3.25 + 0.76, Math.PI]].map(([x, z, r], i) => item(`chair-${i + 1}`, P.chair, x!, z!, r!))],
    relations: relationsFrom({ kanepe: () => ({ against: { wallIndex: 2 } }), ...diningRules() }) }) },
  'cl-6': { label: 'FULL_ROOM bedroom 3.6x4.2', plan: () => ({ id: 'cl-6', roomType: 'BEDROOM', room: rectRoom(3.6, 4.2, { wall: 0, offset: 0.4, width: 0.9 }, { wall: 1, offset: 1.5, width: 1.2 }),
    mode: 'FULL_ROOM', items: asItems([P.bed, P.nightstand, P.nightstand, P.wardrobe]), relations: relationsFrom({
      yatak: () => ({ against: { wallIndex: 2 }, centeredOn: { type: 'wall', wallIndex: 2 } }),
      komodin: (s, c) => (c.ref('yatak') ? { beside: { itemId: c.ref('yatak'), side: s.index % 2 ? 'right' : 'left', gapM: 0.05 } } : {}),
      gardirop: () => ({ against: { wallIndex: 3 } }),
    }) }) },
  'cl-7': { label: 'FULL_ROOM small living 3x3.5 (small room)', plan: () => ({ id: 'cl-7', roomType: 'LIVING', room: rectRoom(3, 3.5, { wall: 0, offset: 0.3, width: 0.8 }, { wall: 2, offset: 0.9, width: 1.2 }),
    mode: 'FULL_ROOM', items: asItems([P.sofa, P.tvUnit, P.tv, P.coffee]), relations: relationsFrom(livingRules(3)) }) },
  'cl-8': { label: 'FULL_ROOM study 3x3', plan: () => ({ id: 'cl-8', roomType: 'OFFICE', room: rectRoom(3, 3, { wall: 0, offset: 0.3, width: 0.8 }, { wall: 2, offset: 0.9, width: 1.2 }),
    mode: 'FULL_ROOM', items: asItems([P.desk, P.deskChair]), relations: relationsFrom({
      'calisma-masasi': () => ({ against: { wallIndex: 2 }, centeredOn: { type: 'wall', wallIndex: 2 } }),
      'calisma-koltugu': (_s, c) => ({ facing: c.ref('calisma-masasi') }),
    }) }) },
  'cl-9b': { label: 'targeted move: sofa to the free wall', plan: () => ({ id: 'cl-9b', roomType: 'LIVING', room: room45x55(), mode: 'PLACE_ONLY', allowMoveManual: true,
    items: [item('unit', P.tvUnit, 0.21, 2.75, H), { ...item('tv', P.tv, 0.21, 2.75, H, 'unit'), position: { x: 0.21, y: 0.31, z: 2.75 } }, item('sofa', P.sofa, 2.9, 2.75, -H)],
    moveItemIds: ['sofa'], relations: relationsFrom({ kanepe: () => ({ against: { wallIndex: 2 }, centeredOn: { type: 'wall', wallIndex: 2 } }) }) }) },
  'cl-10': { label: 'rearrange TV living + dining (owner capture 013a8fe8)', plan: () => ({ id: 'cl-10', roomType: 'LIVING', room: room5x65(), mode: 'PLACE_ONLY', allowMoveManual: true,
    items: [item('table', P.table130, 3.05, 3.05, H), ...[[2.23, 3.375, H], [2.23, 2.725, H], [3.87, 3.375, -H], [3.87, 2.725, -H]].map(([x, z, r], i) => item(`chair-${i + 1}`, P.chair062, x!, z!, r!)),
      item('sofa', P.sofa, 0.4786, 4.875, H), item('coffee', P.coffee, 1.648, 4.875, -H), item('rug', P.rug, 1.0783, 4.875, H),
      item('unit', P.tvUnit176, 4.7995, 4.875, -H), { ...item('tv', P.tv, 4.7995, 4.875, -H, 'unit'), position: { x: 4.7995, y: 0.58, z: 4.875 } }],
    relations: relationsFrom({
      'yemek-masasi': () => ({ zone: 'z-ne' }), sandalye: (_s, c) => (c.ref('yemek-masasi') ? { facing: c.ref('yemek-masasi') } : {}),
      kanepe: (_s, c) => ({ against: { wallIndex: 2 }, centeredOn: { type: 'zone', zoneId: 'z-sw' }, ...(c.ref('tv-unitesi') ? { facing: c.ref('tv-unitesi') } : {}) }),
      'tv-unitesi': (_s, c) => ({ against: { wallIndex: 0 }, centeredOn: { type: 'zone', zoneId: 'z-nw' }, ...(c.ref('kanepe') ? { facing: c.ref('kanepe') } : {}) }),
      televizyon: (_s, c) => (c.ref('tv-unitesi') ? { onSurface: c.ref('tv-unitesi') } : {}),
      sehpa: () => ({ centeredOn: { type: 'zone', zoneId: 'z-sw' }, zone: 'z-sw' }),
      hali: (_s, c) => ({ under: ['kanepe', 'sehpa'].map((k) => c.ref(k)).filter((a): a is string => !!a), zone: 'z-sw' }),
    }) }) },
  'two-tables': { label: 'rearrange two dining tables x 4 chairs, 6x8 (multiple tables)', plan: () => {
    const table = (n: number, tx: number, tz: number): BenchItem[] => [item(`table-${n}`, P.table130, tx, tz, H),
      item(`chair-${n}1`, P.chair062, tx - 0.82, tz + 0.325, H), item(`chair-${n}2`, P.chair062, tx - 0.82, tz - 0.325, H),
      item(`chair-${n}3`, P.chair062, tx + 0.82, tz + 0.325, -H), item(`chair-${n}4`, P.chair062, tx + 0.82, tz - 0.325, -H)];
    return { id: 'two-tables', roomType: 'DINING', room: rectRoom(6, 8, { wall: 0, offset: 0.9, width: 0.9 }, { wall: 2, offset: 2, width: 1.2 }), mode: 'PLACE_ONLY', allowMoveManual: true,
      items: [...table(1, 2.0, 2.6), ...table(2, 3.6, 5.6)],
      relations: relationsFrom({ 'yemek-masasi': (s) => ({ zone: s.index === 0 ? 'z-top' : 'z-bottom' }), sandalye: (s, c) => ({ facing: c.ref('yemek-masasi', s.index < 4 ? 0 : 1) }) }) };
  } },
};

// -- the scenarios ---------------------------------------------------------------------------------------------------------------------------
interface Scenario { id: string; label: string; run: (arm: Arm) => Promise<Norm>; acceptance?: true }
const exact7Norm = async (id: string, start: BenchItem[], script: typeof GOOD_AS_SENT, flags: FlagState): Promise<Norm> => {
  const r = await runCase(id, start, script, flags);
  return { plan: { id, roomType: 'LIVING', room: r.room, mode: 'PLACE_ONLY', allowMoveManual: true, items: start, relations: () => ({}) }, scene: r.scene, start: r.start, final: r.final,
    dims: r.dims, unplaced: r.unplaced, completed: r.completed, failure: r.failure, mandatory: r.mandatory, inaccessibleOpeningIds: r.inaccessibleOpeningIds, events: r.events, ms: r.solveMs };
};
const largeTv = (items: BenchItem[]) => items.map((i) => (i.productKey === P.tv ? { ...i, productKey: 'tv-65' } : i));
const exact7: Scenario[] = ([
  ['good', GOOD_START, GOOD_AS_SENT], ['bad', BAD_START, BAD_AS_SENT], ['floor', GOOD_START_FLOOR, GOOD_AS_SENT], ['floor-tv65', () => largeTv(GOOD_START_FLOOR()), GOOD_AS_SENT],
] as const).flatMap(([name, start, script]) => (['on', 'off'] as const).map((flags): Scenario => ({
  id: `ex7-${name}-${flags}`, label: `exact-7 ${name} start, flags ${flags}${name === 'floor-tv65' ? ' (large TV 1.43 m)' : name === 'floor' ? ' (small TV 0.91 m)' : ''}`,
  run: (arm) => exact7Norm(`cmp-${name}`, start(), script, arm === 'legacy' ? flags : `${flags}-score-exp`),
  ...(name === 'floor' && flags === 'off' ? { acceptance: true as const } : {}),
})));
const scoreEnv = (arm: Arm) => vi.stubEnv('AI_GLOBAL_LAYOUT_SCORE', arm === 'experimental' ? 'experimental' : '');
const planNorm = async (id: string, arm: Arm): Promise<Norm> => {
  scoreEnv(arm); // runPlan stubs its own flags and unstubs every env stub (this one too) when it finishes
  const plan = await PLANS[id]!.plan();
  const t0 = performance.now();
  const r = await runPlan(plan);
  return { ...r, ms: performance.now() - t0, ...(plan.moveItemIds ? { requestedMoves: plan.moveItemIds } : {}) };
};
const planScenarios: Scenario[] = Object.entries(PLANS).map(([id, p]) => ({ id, label: p.label, run: (arm) => planNorm(id, arm) }));
const SCENE_IDS: Record<string, string> = {
  'a-bedroom': 'rearrange bedroom (bedroom gate)', 'a-small-bedroom': 'rearrange small bedroom', 'a-irregular': 'rearrange concave (L-shaped) living',
  'b-irregular': 'FULL_ROOM concave (L-shaped) living', 'a-dining-office': 'rearrange dining + office', 'a-owner': 'rearrange owner living', 's31-3': 'FULL_ROOM s31-3 (no item lost by rule)',
};
const sceneNorm = async (id: string, arm: Arm): Promise<Norm> => {
  const scene = loadScenes().find((s) => s.id === id)!;
  vi.stubEnv('AI_SEATING_GROUPS', 'true');
  vi.stubEnv('AI_DESIGN_RULES', 'active');
  scoreEnv(arm);
  try {
    const r = await runScene(scene);
    return { plan: { id, roomType: scene.roomType, room: scene.room, mode: scene.flow === 'A' ? 'PLACE_ONLY' : 'FULL_ROOM', allowMoveManual: scene.flow === 'A', items: scene.items, relations: () => ({}) },
      scene, start: r.inputScene, final: r.finalScene, dims: new Map(r.products as [string, ProductDims][]), unplaced: r.unplaced, completed: r.completed, failure: r.failure,
      mandatory: r.measurements.mandatory, inaccessibleOpeningIds: r.measurements.inaccessibleOpeningIds, events: r.trace.events as ProposalTrace[], ms: r.elapsedMs,
      // Review fix: model calls per feature (paid stages), so a lazy solve that paid for a call shows up as a difference to legacy.
      paidStages: (r.trace.stages as { feature: string }[]).reduce<Record<string, number>>((acc, st) => ({ ...acc, [st.feature]: (acc[st.feature] ?? 0) + 1 }), {}) };
  } finally { vi.unstubAllEnvs(); }
};
const available = new Set(loadScenes().map((s) => s.id));
const sceneScenarios: Scenario[] = Object.entries(SCENE_IDS).filter(([id]) => available.has(id)).map(([id, label]) => ({ id, label, run: (arm) => sceneNorm(id, arm) }));
const EVIDENCE_DIR = process.env.PHASE4_EVIDENCE_DIR;
const holdoutPlans: Plan[] = EVIDENCE_DIR ? [
  { id: 'study-guest', roomType: 'BEDROOM', room: rectRoom(5.6, 6.8, { wall: 3, offset: 0.6, width: 0.85 }, { wall: 0, offset: 1.2, width: 1.5 }),
    mode: 'PLACE_ONLY', allowMoveManual: true, items: [item('desk', P.desk, 1.2, 2, 0), item('chair', P.deskChair, 2.8, 1, 0), item('bed', P.bed, 3.9, 4.3, Math.PI), item('nightstand', P.nightstand, 1.9, 5.4, 0), item('wardrobe', P.wardrobe, 1.3, 4.2, 0)],
    relations: relationsFrom({ 'calisma-koltugu': (_s,c) => ({ facing: c.ref('calisma-masasi') }) }) },
  { id: 'reading-work-dining', roomType: 'LIVING', room: { ...room5x65(), floorPolygon: [[0,0],[7,0],[7,6.5],[3.8,6.5],[3.8,4.8],[0,4.8]] },
    mode: 'PLACE_ONLY', allowMoveManual: true, items: [item('desk', P.desk, 1.1, 2.7, 0), item('work', P.deskChair, 2.7, 3.5, 0), item('table', P.table130, 5, 3.1, 0), item('chair', P.chair, 4.9, 4.2, 0), item('reader', P.armchair, 4.7, 5.7, Math.PI)],
    relations: relationsFrom({ ...diningRules(), 'calisma-koltugu': (_s,c) => ({ facing: c.ref('calisma-masasi') }) }) },
] : [];
const heldouts: Scenario[] = holdoutPlans.map(plan => ({ id: plan.id, label: 'untuned mixed-use replay', run: async arm => {
  scoreEnv(arm);
  const start = performance.now();
  return { ...await runPlan(plan), ms: performance.now() - start };
} }));
const SCENARIOS: Scenario[] = [...exact7, ...planScenarios, ...sceneScenarios, ...heldouts];

// -- independent metrics ---------------------------------------------------------------------------------------------------------------------
const r3 = (n: number) => Math.round(n * 1000) / 1000;
const LIVING = ['kanepe', 'moduler-kanepe', 'berjer', 'tv-unitesi', 'televizyon'], DINING = ['yemek-masasi', 'sandalye'];
function inside(p: Vec2, poly: readonly Vec2[]): boolean {
  let c = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i]!, b = poly[j]!;
    if ((a[1] > p[1]) !== (b[1] > p[1]) && p[0] < ((b[0] - a[0]) * (p[1] - a[1])) / (b[1] - a[1]) + a[0]) c = !c;
  }
  return c;
}
interface Metrics {
  completed: boolean; failure: string | null; placed: number; unplaced: number; lost: string[];
  gateFloor: string[]; gateComfort: number; blockIssues: string[]; overlapIssues: number; inaccessibleOpenings: string[];
  viewAngleDeg: number | null; viewDistanceM: number | null; sightLineClear: boolean | null;
  storageFrontM: number | null; workSeatPullOutM: number | null; tvSurfaceSupported: boolean | null;
  minPullOutM: number | null; chairsAtTable: boolean | null; doorSwingFree: boolean; openingAccess: boolean;
  livingDiningGapM: number | null; diningAwayFromSofa: boolean | null;
  displacement: { maxM: number; maxDeg: number; moved: string[] } | null; runMs: number;
}
function metricsOf(n: Norm): Metrics {
  const room = n.plan.room as RoomDocument, polygon = room.floorPolygon as Vec2[];
  const v = viewOf(n);
  const pieces = n.final.items.flatMap((it) => {
    const d = n.dims.get(it.productId);
    if (!d || it.anchor === 'CEILING') return [];
    const rot = placedItemRotationY(it, polygon);
    return [{ it, slug: d.categorySlug ?? '', d, poly: footprintCorners(footprintOf(it, d, polygon)) as Vec2[], c: [it.position.x, it.position.z] as Vec2, face: [Math.sin(rot), Math.cos(rot)] as Vec2 }];
  });
  const sofa = pieces.filter((p) => p.slug === 'kanepe' || p.slug === 'moduler-kanepe').sort((a, b) => b.d.width - a.d.width)[0];
  const screen = pieces.find((p) => p.slug === 'televizyon') ?? pieces.find((p) => p.slug === 'tv-unitesi');
  let viewAngleDeg: number | null = null, viewDistanceM: number | null = null, sight: boolean | null = null;
  if (sofa && screen) {
    const d: Vec2 = [screen.c[0] - sofa.c[0], screen.c[1] - sofa.c[1]], l = Math.hypot(d[0], d[1]) || 1;
    viewAngleDeg = r3(Math.acos(Math.max(-1, Math.min(1, (sofa.face[0] * d[0] + sofa.face[1] * d[1]) / l))) * 180 / Math.PI);
    const from: Vec2 = [sofa.c[0] + sofa.face[0] * sofa.d.depth / 2, sofa.c[1] + sofa.face[1] * sofa.d.depth / 2];
    const to: Vec2 = [screen.c[0] + screen.face[0] * screen.d.depth / 2, screen.c[1] + screen.face[1] * screen.d.depth / 2];
    viewDistanceM = r3(Math.hypot(to[0] - from[0], to[1] - from[1]));
    sight = !pieces.some((p) => DINING.includes(p.slug) && p.it.anchor === 'FLOOR' && segmentHitsConvex(from, to, p.poly));
  }
  const chairsP = pieces.filter((p) => p.slug === 'sandalye');
  const pullOut = (c: (typeof pieces)[number], sign = -1) => {
    const back: Vec2 = [c.c[0] + sign * c.face[0] * c.d.depth / 2, c.c[1] + sign * c.face[1] * c.d.depth / 2];
    let free = 0;
    for (let t = 0.02; t <= 1.2 + 1e-9; t += 0.02) {
      const at: Vec2 = [back[0] + sign * c.face[0] * t, back[1] + sign * c.face[1] * t];
      if (!inside(at, polygon) || pieces.some((o) => o !== c && o.it.anchor === 'FLOOR' && o.slug !== 'hali' && inside(at, o.poly))) break;
      free = t;
    }
    return free;
  };
  const minLane = (slugs: string[], sign: number) => {
    const lanes = pieces.filter(p => slugs.includes(p.slug)).map(p => pullOut(p,sign));
    return lanes.length ? r3(Math.min(...lanes)) : null;
  };
  const living = pieces.filter((p) => LIVING.includes(p.slug)), diners = pieces.filter((p) => DINING.includes(p.slug));
  const validation = validateScene(room, n.final, n.dims);
  const gate = evaluateLayoutQuality(n.final, { room, products: n.dims, mode: 'full', scope: new Set([...n.start.items, ...n.final.items].map((i) => i.id)), baseline: n.start });
  const finalIds = new Set(n.final.items.map((i) => i.id));
  const hasTable = pieces.some((p) => p.slug === 'yemek-masasi');
  return {
    completed: n.completed, failure: n.failure, placed: n.final.items.filter((i) => i.anchor !== 'CEILING').length, unplaced: n.unplaced.length,
    lost: n.start.items.filter((i) => !finalIds.has(i.id)).map((i) => i.id),
    gateFloor: gate.functional.violations.filter((x) => x.severity === 'floor').map((x) => `${x.ruleId}:${x.itemIds[0]}`).sort(),
    gateComfort: gate.functional.violations.filter((x) => x.severity === 'comfort').length,
    blockIssues: validation.issues.filter((i) => i.severity === 'BLOCK').map((i) => `${i.code}(${[...i.itemIds].sort().join(',')})`).sort(),
    overlapIssues: validation.issues.filter((i) => /OVERLAP/.test(i.code)).length, inaccessibleOpenings: [...n.inaccessibleOpeningIds].sort(),
    viewAngleDeg, viewDistanceM, sightLineClear: sight,
    storageFrontM:minLane(['gardirop','kitaplik'],1), workSeatPullOutM:minLane(['calisma-koltugu'],-1),
    tvSurfaceSupported:screen?.it.anchor === 'SURFACE' ? !!screen.it.parentItemId && finalIds.has(screen.it.parentItemId) &&
      !validation.issues.some(issue => issue.severity === 'BLOCK' && issue.itemIds.includes(screen.it.id)) : null,
    minPullOutM: chairsP.length ? r3(Math.min(...chairsP.map(p => pullOut(p)))) : null, chairsAtTable: hasTable ? chairsAtTable(v, chairsP.length).ok : null,
    doorSwingFree: doorSwingFree(v).ok, openingAccess: openingAccess(v).ok,
    livingDiningGapM: living.length && diners.length ? r3(Math.min(...living.flatMap((a) => diners.map((b) => polygonDistance(a.poly, b.poly))))) : null,
    diningAwayFromSofa: hasTable && sofa ? diningAwayFromSofa(v, 0.9).ok : null,
    displacement: n.start.items.length && n.plan.allowMoveManual ? (({ maxM, maxDeg, moved }) => ({ maxM, maxDeg, moved }))(movementOf(n)) : null,
    runMs: Math.round(n.ms),
  };
}

/** Per metric: 'better' | 'worse' | 'same' for experimental against legacy (recorded, never asserted). */
function deltas(l: Metrics, e: Metrics): Record<string, string> {
  const out: Record<string, string> = {};
  const cmp = (k: string, a: number | null, b: number | null, lowerIsBetter = true, eps = 1e-3) => {
    if (a === null || b === null) { out[k] = a === b ? 'same' : 'n/a'; return; }
    out[k] = Math.abs(a - b) <= eps ? 'same' : (b < a) === lowerIsBetter ? 'better' : 'worse';
  };
  const bool = (k: string, a: boolean | null, b: boolean | null) => { out[k] = a === b ? 'same' : a === null || b === null ? 'n/a' : b ? 'better' : 'worse'; };
  cmp('gateFloor', l.gateFloor.length, e.gateFloor.length);
  cmp('gateComfort', l.gateComfort, e.gateComfort);
  cmp('viewAngle', l.viewAngleDeg, e.viewAngleDeg, true, 0.5);
  bool('sightLine', l.sightLineClear, e.sightLineClear);
  cmp('pullOut', l.minPullOutM, e.minPullOutM, false, 0.02);
  bool('doorSwing', l.doorSwingFree, e.doorSwingFree);
  bool('openingAccess', l.openingAccess, e.openingAccess);
  cmp('separation', l.livingDiningGapM, e.livingDiningGapM, false, 0.01);
  cmp('placed', l.placed, e.placed, false);
  cmp('blocks', l.blockIssues.length, e.blockIssues.length);
  cmp('displacement', l.displacement?.maxM ?? null, e.displacement?.maxM ?? null, true, 0.05);
  return out;
}

function traceOf(n: Norm): LayoutScoreTrace | null {
  const t = n.events.find(e => e.phase === 'hard-check')?.layoutScore as LayoutScoreTrace | LayoutScoreFailure | undefined;
  if (t && 'error' in t) throw new Error(JSON.stringify(t));
  return t ?? null;
}
interface ComparisonRow {
  id: string; label: string; legacy: Metrics; experimental: Metrics; delta: Record<string,string>; why: string;
  trace: ({ ms:LayoutScoreTrace['ms'] } & Record<string,unknown>) | null; paidStages: unknown; warnings: unknown;
}
const rows: ComparisonRow[] = [];
const memo = new Map<string, Promise<{ legacy: Norm; exp: Norm }>>();
const pair = (s: Scenario) => {
  if (!memo.has(s.id)) memo.set(s.id, (async () => ({ legacy: await s.run('legacy'), exp: await s.run('experimental') }))());
  return memo.get(s.id)!;
};

const phase4Rows: unknown[] = [];
const blindKey: Record<string, string[]> = {};
const blindPanels: string[] = [];
async function compareSearch(s: Scenario, legacy: Norm, phase3: Norm) {
  if (!EVIDENCE_DIR) return;
  vi.stubEnv('AI_HIERARCHICAL_LAYOUT', 'experimental');
  let result: Norm;
  try { result = await s.run('experimental'); } finally { vi.unstubAllEnvs(); }
  const trace = traceOf(result);
  const a = metricsOf(legacy), b = metricsOf(phase3), c = metricsOf(result);
  const arms = [{ name: 'legacy', norm: legacy }, { name: 'global', norm: phase3 }, { name: 'search', norm: result }];
  const randomized = arms.map(arm => ({ ...arm, order: createHash('sha256').update('review-04/'+s.id+'/'+arm.name).digest('hex') })).sort((x,y) => x.order.localeCompare(y.order));
  blindKey[s.id] = randomized.map(x => x.name);
  blindPanels.push('<section><h2>'+s.id+'</h2><div>'+randomized.map(({norm},i) => '<figure><figcaption>'+String.fromCharCode(65+i)+'</figcaption>'+
    svg({ id:s.id, room:norm.plan.room, products:[...norm.dims] }, norm.final, s.id+'-'+i)+'</figure>').join('')+'</div></section>');
  phase4Rows.push({ id:s.id, legacy:a, global:b, search:c, diagnostic:trace?.hierarchical, winner:trace?.winner, unresolved:trace?.unresolved,
    seedQuality:trace?.candidates?.find((x:{id:string}) => x.id === trace?.hierarchical?.seedId)?.floorCells,
    budget:trace?.ms, finalOutcome:trace?.acceptable });
  if (!phase3.failure) expect(result.failure).toBeNull();
  expect(c.blockIssues).toEqual([]);
  expect(c.inaccessibleOpenings).toEqual([]);
  if (b.openingAccess) expect(c.openingAccess).toBe(true);
  expect(c.lost).toEqual(b.lost);
  expect(c.placed).toBeGreaterThanOrEqual(b.placed);
  if (s.acceptance) expect(c.displacement?.moved).toEqual([]);
  if (s.id === 'ex7-good-off' || s.id === 'ex7-floor-tv65-off') expect(c.displacement?.moved).toEqual([]);
  if (s.id === 'cl-8' || s.id === 'study-guest') expect(c.workSeatPullOutM).toBeGreaterThanOrEqual(0.9);
  if (!result.failure) expect(trace?.hierarchical?.outcome).toBe('evaluated');
}
describe.each(SCENARIOS.map((s) => ({ s, id: s.id, label: s.label })))('legacy vs experimental: $id ($label)', ({ s }) => {
  it('safety invariants hold for the experimental winner; independent metrics recorded', async () => {
    const { legacy, exp } = await pair(s);
    await compareSearch(s, legacy, exp);
    const l = metricsOf(legacy), e = metricsOf(exp), t = traceOf(exp);
    const why = !t ? 'NO_TRACE' : t.changed ? `CHANGED:${t.decidedBy}`
      : !(t.candidates ?? []).some((c: { legacy?: true; baseline?: true }) => !c.legacy && !c.baseline) ? 'NO_ALTERNATIVE_IN_POOL (only the legacy winner and the baseline; Phase 4: solver variants)'
      : `LEGACY_BEST_IN_POOL:${t.decidedBy}`;
    rows.push({ id: s.id, label: s.label, legacy: l, experimental: e, delta: deltas(l, e), why,
      trace: t ? { changed: t.changed, decidedBy: t.decidedBy, rationale: t.rationale, acceptable: t.acceptable, graphFrom: t.graphFrom,
        candidates: t.candidates.map((c) => ({ origins: c.origins, legacy: !!c.legacy, baseline: !!c.baseline, floorCells: c.floorCells.length, presentation: c.presentation })),
        winnerOrigins: t.candidates.find((c) => c.id === t.winner)?.origins ?? [], lazy: t.lazy, ms: t.ms, rejected: t.rejected.length, evicted: t.evicted?.length ?? 0,
        graphMismatch: t.graphMismatch ?? [], unresolved: t.unresolved } : t,
      paidStages: { legacy: legacy.paidStages ?? null, experimental: exp.paidStages ?? null },
      warnings: { legacy: (legacy as { warnings?: unknown }).warnings ?? null, experimental: (exp as { warnings?: unknown }).warnings ?? null } });
    // Safety (asserted): never worse than legacy on the hard invariants.
    if (!legacy.failure) expect(exp.failure, why).toBeNull();
    if (l.lost.length === 0) expect(e.lost, why).toEqual([]);
    expect(e.placed, why).toBeGreaterThanOrEqual(l.placed);
    expect(e.blockIssues.filter((b) => !l.blockIssues.includes(b)), why).toEqual([]);
    expect(e.inaccessibleOpenings.filter((o) => !l.inaccessibleOpenings.includes(o)), why).toEqual([]);
    if (exp.requestedMoves) {
      const allowed = new Set(exp.requestedMoves);
      const before = new Map(exp.start.items.map((i) => [i.id, i]));
      const moved = exp.final.items.filter((i) => {
        const b = before.get(i.id);
        return b && !allowed.has(i.id) && !(i.parentItemId && allowed.has(i.parentItemId))
          && (Math.hypot(i.position.x - b.position.x, i.position.z - b.position.z) > 1e-6 || Math.abs(i.rotationY - b.rotationY) > 1e-6);
      }).map((i) => i.id);
      expect(moved, 'a targeted move locks every other item').toEqual([]);
    }
    // Review fix (lazy solves): the pool's lazy solves make no paid call, so the relations / layout-repair calls equal legacy's.
    if (legacy.paidStages && exp.paidStages) {
      const paid = (n: Norm) => ({ relations: n.paidStages!.relations ?? 0, repair: n.paidStages!['layout-repair'] ?? 0 });
      expect(paid(exp), why).toEqual(paid(legacy));
    }
    // Review fix (graph mismatch, a-owner): the experimental winner never shows MORE legacy-gate floor violations than the legacy winner.
    expect(e.gateFloor.length, `${why} legacy ${JSON.stringify(l.gateFloor)} experimental ${JSON.stringify(e.gateFloor)}`).toBeLessThanOrEqual(l.gateFloor.length);
  });
  if (s.acceptance) {
    it('ACCEPTANCE: the floor-passing good start is kept (no piece moves > 5 cm or turns > 5 deg) and passes the legacy gate', async () => {
      const { exp } = await pair(s);
      const e = metricsOf(exp);
      expect(e.displacement!.moved, JSON.stringify(e.displacement)).toEqual([]);
      expect(e.gateFloor).toEqual([]);
    });
  }
});

afterAll(() => {
  if (EVIDENCE_DIR) {
    mkdirSync(EVIDENCE_DIR, { recursive:true });
    writeFileSync(resolve(EVIDENCE_DIR,'comparison.json'), JSON.stringify(phase4Rows,null,2)+'\n');
    writeFileSync(resolve(EVIDENCE_DIR,'review-key.json'), JSON.stringify(blindKey,null,2)+'\n');
    writeFileSync(resolve(EVIDENCE_DIR,'blind-plans.html'), '<!doctype html><meta charset="utf-8"><title>Room layout comparisons</title><style>body{font:16px system-ui}section{break-inside:avoid}section div{display:flex}figure{width:33%;margin:.4em}svg{width:100%}</style><h1>Room layout comparisons</h1><p>Record your preferred letter and the reason for each room. Each row uses the same scale and orientation.</p>'+blindPanels.join(''));
  }
  mkdirSync(COMPARE_DIR, { recursive: true });
  writeFileSync(resolve(COMPARE_DIR, 'objective-compare.json'), JSON.stringify(rows, null, 1));
  const f = (m: Metrics) => `floor ${m.gateFloor.length} / view ${m.viewAngleDeg ?? '-'}deg ${m.viewDistanceM ?? '-'}m / sight ${m.sightLineClear ?? '-'} / pull ${m.minPullOutM ?? '-'} / sep ${m.livingDiningGapM ?? '-'} / placed ${m.placed} / blocks ${m.blockIssues.length} / disp ${m.displacement ? `${m.displacement.maxM}m (${m.displacement.moved.length})` : '-'} / ${m.runMs}ms`;
  const md = ['# Legacy vs experimental (AI_GLOBAL_LAYOUT_SCORE), independent metrics', '',
    '| scenario | legacy | experimental | better | worse | why | score ms |', '|---|---|---|---|---|---|---|',
    ...rows.map((r) => {
      const better = Object.entries(r.delta).filter(([, v]) => v === 'better').map(([k]) => k).join(', ') || '-';
      const worse = Object.entries(r.delta).filter(([, v]) => v === 'worse').map(([k]) => k).join(', ') || '-';
      return `| ${r.id} | ${f(r.legacy)} | ${f(r.experimental)} | ${better} | ${worse} | ${r.why} | ${r.trace?.ms?.total ?? '-'} |`;
    })].join('\n');
  writeFileSync(resolve(COMPARE_DIR, 'objective-compare.md'), md + '\n');
});
