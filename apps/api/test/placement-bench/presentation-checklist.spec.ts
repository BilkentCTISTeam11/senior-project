import { afterAll, describe, expect, it } from 'vitest';
import {
  P, baseline, bedHeadOnWall, bedSidesFree, backGap, chairSplit, chairsAtTable, coffeeInFrontOfSofa, countsBySlug, deskChairInFront, deskOnWall,
  diningAwayFromSofa, item, itemsOf, nightstandsBesideHead, rectRoom, relationsFrom, runPlan, sightLineClear, sofaBackOnWall, sofaFrontClear,
  tvOnUnit, tvOppositeSofa, viewOf, type Check, type Plan, type RelationRule, type RunResult, type View,
} from './checklist-geometry';

/*
 * Presentation checklist: the requests a demo will try, run through the REAL proposal pipeline (AI_SEATING_GROUPS=true, AI_DESIGN_RULES=active,
 * scripted relations like a model would answer) and judged like an interior designer would. Each line is one `it`; a line marked `it.fails`
 * is a measured, known gap (see the comment above it) and flips to a plain `it` when the engine is fixed.
 * Rooms are rectangles: wall 0 north (z=0), 1 east, 2 south, 3 west. Tolerances are generous: the point is to catch nonsense.
 */

const rows: { scenario: string; line: string; status: string; detail: string }[] = [];
afterAll(() => {
  const width = Math.max(...rows.map((r) => r.scenario.length));
  console.log('\nPRESENTATION CHECKLIST\n' + rows.map((r) => `${r.status.padEnd(9)} ${r.scenario.padEnd(width)}  ${r.line}  ::  ${r.detail}`).join('\n'));
});

const memo = new Map<string, Promise<RunResult>>();
const run = (id: string, plan: () => Plan | Promise<Plan>) => {
  if (!memo.has(id)) memo.set(id, Promise.resolve().then(plan).then(runPlan));
  return memo.get(id)!;
};

/** A checklist line; `knownGap` marks a measured failure (it.fails), with the numbers in the comment above the call. */
function line(scenario: string, id: string, plan: () => Plan | Promise<Plan>, name: string, make: (v: View) => Check, knownGap = false) {
  const body = async () => {
    const v = viewOf(await run(id, plan));
    const c = make(v);
    if (process.env.CHECKLIST_POSES) console.log(`POSES ${id}: ` + JSON.stringify(v.r.final.items.map((i) => [i.productId, +i.position.x.toFixed(2), +i.position.z.toFixed(2), +i.rotationY.toFixed(2)])));
    rows.push({ scenario, line: c.name, status: c.ok ? 'PASS' : knownGap ? 'FAIL(known)' : 'FAIL', detail: c.detail });
    expect(c.ok, `${c.name}: ${c.detail}`).toBe(true);
  };
  (knownGap ? it.fails : it)(name, body);
}

// -- relation scripts (what a model answers for the usual requests) -----------------------------------------------------------------------------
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
const chairs = (n: number, from = 1) => Array.from({ length: n }, (_, i) => item(`chair-${from + i}`, P.chair));

// -- rooms -------------------------------------------------------------------------------------------------------------------------------------
const room45x55 = () => rectRoom(4.5, 5.5, { wall: 0, offset: 0.4, width: 0.9 }, { wall: 1, offset: 1.8, width: 1.4 });
const room5x65 = () => rectRoom(5, 6.5, { wall: 0, offset: 0.9, width: 0.9 }, { wall: 2, offset: 2, width: 1.2 });

const LIVING_SET = [P.sofa, P.armchair, P.coffee, P.tvUnit, P.tv, P.rug];
const asItems = (keys: readonly string[]) => keys.map((key, i) => item(`new-${i}`, key));

// 1 -------------------------------------------------------------------------------------------------------------------------------------------
const s1 = (): Plan => ({ id: 'cl-1', roomType: 'LIVING', room: room45x55(), mode: 'FULL_ROOM', items: asItems(LIVING_SET), relations: relationsFrom(livingRules(3)) });
describe('1. empty living room 4.5 x 5.5, full living set (FULL_ROOM)', () => {
  const S = '1 living 4.5x5.5';
  const wanted = countsBySlug(LIVING_SET);
  line(S, 'cl-1', s1, 'every item placed, nothing lost, no BLOCK, openings reachable, door swing free', (v) => failFirst(baseline(v, wanted)));
  line(S, 'cl-1', s1, 'sofa back against a wall or floated by the TV group', sofaBackOnWall);
  line(S, 'cl-1', s1, 'sofa has 1.5 m of room in front', sofaFrontClear);
  line(S, 'cl-1', s1, 'TV opposite the sofa, 1.5-3.5 m, within 30 deg', tvOppositeSofa);
  line(S, 'cl-1', s1, 'TV stands on its unit', tvOnUnit);
  line(S, 'cl-1', s1, 'coffee table in front of the sofa, 0.35-0.50 m, centred', coffeeInFrontOfSofa);
});

// 2 -------------------------------------------------------------------------------------------------------------------------------------------
const s2 = (): Plan => ({
  id: 'cl-2', roomType: 'LIVING', room: room5x65(), mode: 'FULL_ROOM', items: asItems([P.sofa, P.coffee, P.tvUnit, P.tv, P.rug, P.table, ...Array(4).fill(P.chair)]),
  relations: relationsFrom({ ...livingRules(3, 'z-bottom'), ...diningRules('z-top') }),
});
describe('2. empty living + dining 5 x 6.5 (FULL_ROOM)', () => {
  const S = '2 living+dining 5x6.5';
  const wanted = countsBySlug([P.sofa, P.coffee, P.tvUnit, P.tv, P.rug, P.table, ...Array(4).fill(P.chair)]);
  line(S, 'cl-2', s2, 'every item placed, nothing lost, no BLOCK, openings reachable, door swing free', (v) => failFirst(baseline(v, wanted)));
  line(S, 'cl-2', s2, 'sofa back against a wall or floated by the TV group', sofaBackOnWall);
  line(S, 'cl-2', s2, 'sofa has 1.5 m of room in front', sofaFrontClear);
  line(S, 'cl-2', s2, 'TV opposite the sofa, 1.5-3.5 m, within 30 deg', tvOppositeSofa);
  line(S, 'cl-2', s2, 'coffee table in front of the sofa, 0.35-0.50 m, centred', coffeeInFrontOfSofa);
  line(S, 'cl-2', s2, '4 chairs at the table, facing it', (v) => chairsAtTable(v, 4));
  line(S, 'cl-2', s2, '4 chairs split 2+2', (v) => chairSplit(v, 4));
  line(S, 'cl-2', s2, 'dining group >= 0.9 m from the sofa', (v) => diningAwayFromSofa(v));
});

// 3 -------------------------------------------------------------------------------------------------------------------------------------------
const s3 = (): Plan => ({
  id: 'cl-3', roomType: 'LIVING', room: room5x65(), mode: 'PLACE_ONLY', allowMoveManual: false, items: chairs(4), pins: Array(4).fill(P.chair),
  fixed: [item('table', P.table130, 2.5, 3.25, 0)], relations: relationsFrom(diningRules()),
});
describe('3. place card: 4 chairs for an existing dining table (PLACE_ONLY, no move)', () => {
  const S = '3 chairs for table';
  const wanted = { sandalye: 4, 'yemek-masasi': 1 };
  line(S, 'cl-3', s3, 'every chair placed, table untouched, no BLOCK, openings reachable, door swing free', (v) => failFirst(baseline(v, wanted, true)));
  line(S, 'cl-3', s3, '4 chairs at the table, facing it', (v) => chairsAtTable(v, 4));
  line(S, 'cl-3', s3, '4 chairs split 2+2', (v) => chairSplit(v, 4));
});

// 4 -------------------------------------------------------------------------------------------------------------------------------------------
const existingDining = () => [
  item('table', P.table, 3, 2.3, 0),
  ...[[2.5, 1.57, Math.PI], [3.5, 1.57, Math.PI], [2.5, 3.03, 0], [3.5, 3.03, 0]].map(([x, z, r], i) => item(`chair-${i + 1}`, P.chair, x!, z!, r!)),
];
const s4 = (): Plan => ({
  id: 'cl-4', roomType: 'LIVING', room: room5x65(), mode: 'PLACE_ONLY', allowMoveManual: false,
  items: asItems([P.sofa, P.coffee, P.tvUnit, P.tv, P.rug]), pins: [P.sofa, P.coffee, P.tvUnit, P.tv, P.rug], fixed: existingDining(),
  relations: relationsFrom(livingRules(3, 'z-bottom')),
});
describe('4. place card: TV living set into a room with an existing dining group (PLACE_ONLY, no move)', () => {
  const S = '4 TV set + dining';
  const wanted = { kanepe: 1, sehpa: 1, 'tv-unitesi': 1, televizyon: 1, hali: 1, 'yemek-masasi': 1, sandalye: 4 };
  line(S, 'cl-4', s4, 'every item placed, dining group untouched, no BLOCK, openings reachable, door swing free', (v) => failFirst(baseline(v, wanted, true)));
  line(S, 'cl-4', s4, 'sofa back against a wall or floated by the TV group', sofaBackOnWall);
  line(S, 'cl-4', s4, 'sofa has 1.5 m of room in front', sofaFrontClear);
  line(S, 'cl-4', s4, 'TV opposite the sofa, 1.5-3.5 m, within 30 deg', tvOppositeSofa);
  line(S, 'cl-4', s4, 'coffee table in front of the sofa, 0.35-0.50 m, centred', coffeeInFrontOfSofa);
  // KNOWN GAP (measured): the sofa group lands at the west wall (TV unit 0.21,4.88; sofa 2.90,4.88 facing west) and its east end stands 0.59 m
  // from the nearest existing dining chair (3.5,3.03): the 0.9 m rule between the dining group and the sofa is not enforced for a place card.
  line(S, 'cl-4', s4, 'dining group >= 0.9 m from the sofa', (v) => diningAwayFromSofa(v), true);
});

// 5 (the owner's failing case) -------------------------------------------------------------------------------------------------------------
const start5 = () => [
  item('sofa', P.sofa, 2.4, 6.5 - 0.956 / 2, Math.PI), item('table', P.table130, 2.5, 3.25, 0),
  ...[[2.2, 3.25 - 0.76, 0], [2.8, 3.25 - 0.76, 0], [2.2, 3.25 + 0.76, Math.PI], [2.8, 3.25 + 0.76, Math.PI]].map(([x, z, r], i) => item(`chair-${i + 1}`, P.chair, x!, z!, r!)),
];
// The model's answer for the sofa varies (nothing tells it where a TV-less sofa goes), so the same capture runs with three answers.
const answers5: Record<string, Record<string, RelationRule>> = {
  'sofa against the window wall': { kanepe: () => ({ against: { wallIndex: 2 } }), ...diningRules() },
  'sofa without relation': { kanepe: () => ({}), ...diningRules() },
  'sofa in the south zone, table in the north zone': { kanepe: () => ({ zone: 'z-bottom' }), ...diningRules('z-top') },
};
describe.each(Object.entries(answers5))("5. chat rearrange 5 x 6.5: sofa on the window wall + dining table with 4 chairs in the middle, no TV (owner's case); model says: %s", (answer, rules) => {
  const S = `5 rearrange (${answer.split(',')[0]})`, id = `cl-5-${answer.length}`;
  const plan = (): Plan => ({ id: 'cl-5', roomType: 'LIVING', room: room5x65(), mode: 'PLACE_ONLY', allowMoveManual: true, items: start5(), relations: relationsFrom(rules) });
  const wanted = { kanepe: 1, 'yemek-masasi': 1, sandalye: 4 };
  line(S, id, plan, 'every item kept, no BLOCK, openings reachable, door swing free', (v) => failFirst(baseline(v, wanted)));
  line(S, id, plan, 'sofa back against a wall', sofaBackOnWall);
  line(S, id, plan, 'sofa has 1.5 m of room in front', sofaFrontClear);
  line(S, id, plan, '4 chairs at the table, facing it', (v) => chairsAtTable(v, 4));
  line(S, id, plan, '4 chairs split 2+2', (v) => chairSplit(v, 4));
  line(S, id, plan, 'dining group >= 0.9 m from the sofa', (v) => diningAwayFromSofa(v));
});

// 6 -------------------------------------------------------------------------------------------------------------------------------------------
const s6 = (): Plan => ({
  id: 'cl-6', roomType: 'BEDROOM', room: rectRoom(3.6, 4.2, { wall: 0, offset: 0.4, width: 0.9 }, { wall: 1, offset: 1.5, width: 1.2 }), mode: 'FULL_ROOM',
  items: asItems([P.bed, P.nightstand, P.nightstand, P.wardrobe]),
  relations: relationsFrom({
    yatak: () => ({ against: { wallIndex: 2 }, centeredOn: { type: 'wall', wallIndex: 2 } }),
    komodin: (s, c) => (c.ref('yatak') ? { beside: { itemId: c.ref('yatak'), side: s.index % 2 ? 'right' : 'left', gapM: 0.05 } } : {}),
    gardirop: () => ({ against: { wallIndex: 3 } }),
  }),
});
describe('6. bedroom 3.6 x 4.2: bed, 2 nightstands, wardrobe (FULL_ROOM)', () => {
  const S = '6 bedroom 3.6x4.2';
  const wanted = countsBySlug([P.bed, P.nightstand, P.nightstand, P.wardrobe]);
  line(S, 'cl-6', s6, 'every item placed, no BLOCK, openings reachable, door swing free', (v) => failFirst(baseline(v, wanted)));
  line(S, 'cl-6', s6, 'bed headboard against a wall', bedHeadOnWall);
  // KNOWN GAP (measured): bed 1.80,3.13 (headboard on the south wall), wardrobe 0.31,2.10 facing east against the west wall: its face is at
  // x=0.62 and the bed side at x=0.94, so the west lane is 0.32 m (< 0.5 m) over the wardrobe's z span; the east lane is free.
  line(S, 'cl-6', s6, 'bed has 0.5 m free on both long sides', (v) => bedSidesFree(v), true);
  line(S, 'cl-6', s6, 'a nightstand beside the head on each side', nightstandsBesideHead);
});

// 7 -------------------------------------------------------------------------------------------------------------------------------------------
const s7 = (): Plan => ({
  id: 'cl-7', roomType: 'LIVING', room: rectRoom(3, 3.5, { wall: 0, offset: 0.3, width: 0.8 }, { wall: 2, offset: 0.9, width: 1.2 }), mode: 'FULL_ROOM',
  items: asItems([P.sofa, P.tvUnit, P.tv, P.coffee]), relations: relationsFrom(livingRules(3)),
});
describe('7. small living 3.0 x 3.5: sofa + TV unit + TV + coffee table (FULL_ROOM)', () => {
  const S = '7 small living 3x3.5';
  const wanted = countsBySlug([P.sofa, P.tvUnit, P.tv, P.coffee]);
  line(S, 'cl-7', s7, 'every item placed, no BLOCK, openings reachable, door swing free', (v) => failFirst(baseline(v, wanted)));
  line(S, 'cl-7', s7, 'sofa back against a wall or floated by the TV group', sofaBackOnWall);
  line(S, 'cl-7', s7, 'sofa has 1.5 m of room in front', sofaFrontClear);
  line(S, 'cl-7', s7, 'TV opposite the sofa, 1.5-3.5 m, within 30 deg', tvOppositeSofa);
  line(S, 'cl-7', s7, 'coffee table in front of the sofa, 0.35-0.50 m, centred', coffeeInFrontOfSofa);
});

// 8 -------------------------------------------------------------------------------------------------------------------------------------------
const s8 = (): Plan => ({
  id: 'cl-8', roomType: 'OFFICE', room: rectRoom(3, 3, { wall: 0, offset: 0.3, width: 0.8 }, { wall: 2, offset: 0.9, width: 1.2 }), mode: 'FULL_ROOM',
  items: asItems([P.desk, P.deskChair]),
  relations: relationsFrom({
    'calisma-masasi': () => ({ against: { wallIndex: 2 }, centeredOn: { type: 'wall', wallIndex: 2 } }),
    'calisma-koltugu': (_s, c) => ({ facing: c.ref('calisma-masasi') }),
  }),
});
describe('8. study 3 x 3: desk + chair (FULL_ROOM)', () => {
  const S = '8 study 3x3';
  const wanted = countsBySlug([P.desk, P.deskChair]);
  line(S, 'cl-8', s8, 'every item placed, no BLOCK, openings reachable, door swing free', (v) => failFirst(baseline(v, wanted)));
  line(S, 'cl-8', s8, 'desk against a wall', deskOnWall);
  line(S, 'cl-8', s8, 'chair in front of the desk, facing it', deskChairInFront);
});

// 9 -------------------------------------------------------------------------------------------------------------------------------------------
const moveSofaSouth = (): RelationRule => () => ({ against: { wallIndex: 2 }, centeredOn: { type: 'wall', wallIndex: 2 } });
const onlySofaMoved = (v: View): Check => {
  const before = new Map(v.r.start.items.map((i) => [i.id, i]));
  const moved = v.r.final.items.filter((i) => {
    const b = before.get(i.id);
    return b && i.productId !== P.sofa && Math.hypot(i.position.x - b.position.x, i.position.z - b.position.z) > 1e-6;
  }).map((i) => i.productId);
  return { name: 'only the sofa moved', ok: moved.length === 0, detail: `moved others=[${moved}]` };
};
const sofaMoved = (v: View): Check => {
  const sofa = v.r.final.items.find((i) => i.productId === P.sofa)!, b = v.r.start.items.find((i) => i.id === sofa.id)!;
  const d = Math.hypot(sofa.position.x - b.position.x, sofa.position.z - b.position.z);
  return { name: 'the sofa moved', ok: d > 0.3, detail: `moved ${d.toFixed(2)} m` };
};
const sofaOnSouthWall = (v: View): Check => {
  const sofa = v.first('kanepe')!, gap = backGap(v, sofa), atSouth = Math.abs(sofa.c[1] - (v.room.floorPolygon[2]![1] - sofa.dims.depth / 2));
  return { name: 'sofa stands against the wall opposite the door', ok: gap <= 0.05 && atSouth <= 0.1, detail: `back gap ${gap.toFixed(2)} m, ${atSouth.toFixed(2)} m off the south wall, facing (${sofa.face.map((n) => n.toFixed(1))})` };
};

const s9 = async (): Promise<Plan> => {
  const first = await run('cl-1', s1);
  const sofaId = first.final.items.find((i) => i.productId === P.sofa)!.id;
  return { id: 'cl-9', roomType: 'LIVING', room: first.plan.room, mode: 'PLACE_ONLY', allowMoveManual: true, items: itemsOf(first), moveItemIds: [sofaId], relations: relationsFrom({ kanepe: moveSofaSouth() }) };
};
describe("9. targeted move: 'move the sofa to the wall opposite the door' in scenario 1's result room (the TV unit stands on that wall)", () => {
  const S = '9 move sofa (room of 1)';
  line(S, 'cl-9', s9, 'every item kept, no BLOCK, openings reachable, door swing free', (v) => failFirst(baseline(v, countsBySlug(LIVING_SET))));
  // KNOWN GAP (measured): scenario 1 ends with the TV unit on the south wall (2.25,5.26), so the wall opposite the door has only 1.55 m free
  // beside it (< sofa 1.99). The move lands the sofa SIDEWAYS at 3.45,4.51 facing east, 0.57 m from the east wall (window wall): a nonsense pose.
  line(S, 'cl-9', s9, 'sofa has 1.5 m of room in front', sofaFrontClear, true);
  line(S, 'cl-9', s9, 'only the sofa (and what rests on it) moved', onlySofaMoved);
  line(S, 'cl-9', s9, 'the sofa moved', sofaMoved);
});

// 9b: the same request where the wall is actually free: a TV on the west wall, the sofa floating in front of it.
const s9b = (): Plan => ({
  id: 'cl-9b', roomType: 'LIVING', room: room45x55(), mode: 'PLACE_ONLY', allowMoveManual: true,
  items: [item('unit', P.tvUnit, 0.21, 2.75, Math.PI / 2), { ...item('tv', P.tv, 0.21, 2.75, Math.PI / 2, 'unit'), position: { x: 0.21, y: 0.31, z: 2.75 } }, item('sofa', P.sofa, 2.9, 2.75, -Math.PI / 2)],
  moveItemIds: ['sofa'], relations: relationsFrom({ kanepe: moveSofaSouth() }),
});
describe("9b. targeted move: 'move the sofa to the wall opposite the door' where that wall is free", () => {
  const S = '9b move sofa (free wall)';
  line(S, 'cl-9b', s9b, 'every item kept, no BLOCK, openings reachable, door swing free', (v) => failFirst(baseline(v, { kanepe: 1, 'tv-unitesi': 1, televizyon: 1 })));
  line(S, 'cl-9b', s9b, 'sofa stands against the wall opposite the door', sofaOnSouthWall);
  line(S, 'cl-9b', s9b, 'sofa has 1.5 m of room in front', sofaFrontClear);
  line(S, 'cl-9b', s9b, 'only the sofa (and what rests on it) moved', onlySofaMoved);
});

// 10 (owner capture 013a8fe84f86bf93) ------------------------------------------------------------------------------------------------------
const H = Math.PI / 2;
const start10 = () => [
  item('table', P.table130, 3.0500236564455734, 3.0500011086463936, H),
  ...[[2.2301011073520574, 3.37500166296959, H], [2.2301011073520574, 2.725000554323197, H], [3.8699462055390894, 3.37500166296959, -H], [3.8699462055390894, 2.725000554323197, -H]]
    .map(([x, z, r], i) => item(`chair-${i + 1}`, P.chair062, x!, z!, r!)),
  item('sofa', P.sofa, 0.47861434195061814, 4.875, H), item('coffee', P.coffee, 1.6480391847128237, 4.875, -H), item('rug', P.rug, 1.078269630264966, 4.875, H),
  item('unit', P.tvUnit176, 4.7994743655359, 4.875, -H), { ...item('tv', P.tv, 4.7994743655359, 4.875, -H, 'unit'), position: { x: 4.7994743655359, y: 0.58, z: 4.875 } },
];
// The model's later answer from the capture (the one the free re-solve followed): sofa against the window wall, TV unit against the door wall.
const s10 = (): Plan => ({
  id: 'cl-10', roomType: 'LIVING', room: room5x65(), mode: 'PLACE_ONLY', allowMoveManual: true, items: start10(),
  relations: relationsFrom({
    'yemek-masasi': () => ({ zone: 'z-ne' }),
    sandalye: (_s, c) => (c.ref('yemek-masasi') ? { facing: c.ref('yemek-masasi') } : {}),
    kanepe: (_s, c) => ({ against: { wallIndex: 2 }, centeredOn: { type: 'zone', zoneId: 'z-sw' }, ...(c.ref('tv-unitesi') ? { facing: c.ref('tv-unitesi') } : {}) }),
    'tv-unitesi': (_s, c) => ({ against: { wallIndex: 0 }, centeredOn: { type: 'zone', zoneId: 'z-nw' }, ...(c.ref('kanepe') ? { facing: c.ref('kanepe') } : {}) }),
    televizyon: (_s, c) => (c.ref('tv-unitesi') ? { onSurface: c.ref('tv-unitesi') } : {}),
    sehpa: () => ({ centeredOn: { type: 'zone', zoneId: 'z-sw' }, zone: 'z-sw' }),
    hali: (_s, c) => ({ under: ['kanepe', 'sehpa'].map((k) => c.ref(k)).filter((a): a is string => !!a), zone: 'z-sw' }),
  }),
});
describe('10. chat rearrange 5 x 6.5: TV living set (sofa west, TV east) + dining table with 4 chairs in the middle (owner capture 013a8fe84f86bf93)', () => {
  const S = '10 rearrange TV + dining';
  const wanted = { kanepe: 1, sehpa: 1, 'tv-unitesi': 1, televizyon: 1, hali: 1, 'yemek-masasi': 1, sandalye: 4 };
  line(S, 'cl-10', s10, 'every item kept, no BLOCK, openings reachable, door swing free', (v) => failFirst(baseline(v, wanted)));
  line(S, 'cl-10', s10, 'sofa back against a wall or floated by the TV group', sofaBackOnWall);
  line(S, 'cl-10', s10, 'sofa has 1.5 m of room in front', sofaFrontClear);
  line(S, 'cl-10', s10, 'sofa -> TV sight line not blocked by dining furniture', sightLineClear);
  line(S, 'cl-10', s10, 'coffee table in front of the sofa, 0.35-0.50 m, centred', coffeeInFrontOfSofa);
  line(S, 'cl-10', s10, 'dining group >= 0.9 m from the sofa', (v) => diningAwayFromSofa(v));
  // Was a KNOWN GAP (input living group kept, sofa front to TV 3.69 m). Joint zoning (owner decision A, 2026-11-30) moves the dining group to
  // the door end as well: sofa (1.41, 4.88) floating 0.93 m off the west wall, TV unit on the east wall, sofa front to TV 2.73 m (measured).
  line(S, 'cl-10', s10, 'TV opposite the sofa, 1.5-3.5 m, within 30 deg', tvOppositeSofa);
});

/** The first failing check of a baseline set (its name and numbers), or a pass. */
function failFirst(checks: Check[]): Check {
  const bad = checks.filter((c) => !c.ok);
  return bad.length === 0 ? { name: checks.map((c) => c.name).join('; '), ok: true, detail: 'all pass' } : { name: bad.map((c) => c.name).join('; '), ok: false, detail: bad.map((c) => c.detail).join(' | ') };
}
