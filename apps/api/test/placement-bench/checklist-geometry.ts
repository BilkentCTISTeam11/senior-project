import {
  doorSwingPolygon, footprintCorners, footprintOf, placedItemRotationY, polygonDistance, polygonsOverlapArea, validateScene, wallsOf,
  type ProductDims,
} from '@keyif/scene-engine';
import { RoomDocumentSchema, type PlacedItem, type RoomDocument, type SceneDocument, type Vec2 } from '@keyif/scene-schema';
import { vi } from 'vitest';
import { FakeAi, FakeUsage, toCandidate, uuid, type Responder } from '../../src/ai/propose/__fixtures__/world';
import { ProposalPipeline, inlineLayoutRunner, type PipelineInput } from '../../src/ai/propose/pipeline';
import { AiProposalFailedException } from '../../src/ai/propose/propose.errors';
import { captureSafe, type ProposalTrace } from '../../src/ai/propose/proposal-trace';
import { segmentHitsConvex } from '../../src/ai/propose/living-guard';
import { DEFAULT_OPTIONS } from '../../src/ai/propose/stage-runner';
import { measure } from './metrics';
import { briefAnswer, catalogue, selectionAnswer, worldFor, type BenchItem, type BenchScene } from './scenes';

/*
 * "Presentation checklist" support: inline rooms and products, a runner for the real proposal pipeline (same wiring as run.ts, plus the
 * chat parameters run.ts has no switch for: PLACE_ONLY without a move, a targeted move) and the interior-designer measurements.
 * Everything is deterministic and offline. Conventions (scene-engine): an item faces (sin r, cos r); local +x is (cos r, -sin r);
 * wall i runs polygon[i] -> polygon[i+1] and its inward normal is (-dir.z, dir.x).
 */

// -- extra products the bench catalogue lacks (inline fixtures; the shared fixture file stays untouched) ---------------------------------------
function addProduct(key: string, category: string, [width, depth, height]: [number, number, number], price: number, extra: { carriesItems?: boolean } = {}) {
  catalogue[key] ??= { source: 'checklist-inline', category, name: key, price, width, depth, height, anchor: 'FLOOR', fixtureType: 'NONE', ...extra };
}
/** The 1.30 x 0.90 table of the owner's capture (the bench tables are 1.6 and 1.8 m). */
export const TABLE_130 = 'checklist-yemek-masasi-130';
export const DESK = 'checklist-calisma-masasi-140';
export const DESK_CHAIR = 'checklist-calisma-koltugu';
addProduct(TABLE_130, 'yemek-masasi', [1.300002217292786, 0.9000473128911449, 0.75], 12_000);
addProduct(DESK, 'calisma-masasi', [1.4, 0.7, 0.75], 9_000);
addProduct(DESK_CHAIR, 'calisma-koltugu', [0.6, 0.6, 0.95], 4_500);
/** Owner capture 013a8fe84f86bf93: its 1.76 m TV unit and 0.50 x 0.62 m dining chair (the sofa, coffee table, rug and TV match the golden ones). */
export const TV_UNIT_176 = 'checklist-tv-unitesi-176';
export const CHAIR_062 = 'checklist-sandalye-062';
addProduct(TV_UNIT_176, 'tv-unitesi', [1.759999990463256, 0.40005126892820003, 0.5799346872472846], 8_000, { carriesItems: true });
addProduct(CHAIR_062, 'sandalye', [0.5004116697358261, 0.619797785295887, 0.9296399354934692], 3_000);
export const P = {
  sofa: 'golden-sofa', armchair: 'golden-wing', coffee: 'golden-coffee', tvUnit: 'golden-tvstand', tv: 'golden-tv', rug: 'golden-rug',
  table: 'dining-table-160', chair: 'doruk-dosemeli-sandalye', bed: 'yalin-cift-kisilik-yatak', nightstand: 'ceviz-cekmeceli-komodin',
  wardrobe: 'arca-dort-kapili-gardirop', table130: TABLE_130, desk: DESK, deskChair: DESK_CHAIR, tvUnit176: TV_UNIT_176, chair062: CHAIR_062,
} as const;

// -- rooms -------------------------------------------------------------------------------------------------------------------------------
export interface OpeningSpec { wall: number; offset: number; width: number; sill?: number; height?: number; swing?: 'INWARD_LEFT' | 'INWARD_RIGHT' }
/** A rectangle [0,w] x [0,d]: wall 0 north (z=0), 1 east (x=w), 2 south (z=d), 3 west (x=0). */
export function rectRoom(w: number, d: number, door: OpeningSpec, window: OpeningSpec): RoomDocument {
  return RoomDocumentSchema.parse({
    schemaVersion: 1, source: 'TEMPLATE', originClass: 'C', ceilingHeight: 2.7, capturedObjects: [], raisedAreas: [], ceilingAreas: [],
    floorPolygon: [[0, 0], [w, 0], [w, d], [0, d]],
    openings: [
      { id: 'entry', type: 'DOOR', wallIndex: door.wall, offset: door.offset, width: door.width, height: door.height ?? 2.05, sillHeight: 0, swing: door.swing ?? 'INWARD_LEFT' },
      { id: 'window', type: 'WINDOW', wallIndex: window.wall, offset: window.offset, width: window.width, height: window.height ?? 1.2, sillHeight: window.sill ?? 0.9, swing: 'NONE' },
    ],
  });
}

/** The bench item shape for something to place (its pose only matters for items that already stand in the room). */
export const item = (id: string, productKey: string, x = 0, z = 0, rotationY = 0, parentItemId?: string): BenchItem =>
  ({ id, productKey, position: { x, y: 0, z }, rotationY, ...(parentItemId ? { parentItemId } : {}) });

// -- relations (what the model would answer) ---------------------------------------------------------------------------------------------------
export interface RelationRow { alias: string; category: string; index: number }
export interface RelationContext { items: RelationRow[]; fixed: RelationRow[]; ref: (category: string, index?: number) => string | undefined }
export type RelationRule = (self: RelationRow, ctx: RelationContext) => object;
/** A responder from per-category rules; a category without a rule gets a bare relation. */
export function relationsFrom(rules: Record<string, RelationRule>): Responder {
  return (request) => {
    const block = request.messages[0]!.content[0]!;
    if (block.type !== 'text') throw new Error('Expected relations JSON');
    const data = JSON.parse(block.text) as { items?: { alias: string; category: string }[]; fixed?: { alias: string; category: string }[] };
    const number = (rows: { alias: string; category: string }[] = []) => rows.map((row, i) => ({ ...row, index: rows.slice(0, i).filter((r) => r.category === row.category).length }));
    const items = number(data.items), fixed = number(data.fixed);
    const ref = (category: string, index = 0) => [...items, ...fixed].find((r) => r.category === category && r.index === index)?.alias;
    const ctx: RelationContext = { items, fixed, ref };
    return { relations: items.map((row) => ({ item: row.alias, ...(rules[row.category]?.(row, ctx) ?? {}) })) };
  };
}

// -- running the pipeline ----------------------------------------------------------------------------------------------------------------------
export interface Plan {
  id: string; roomType: BenchScene['roomType']; room: RoomDocument;
  mode: 'FULL_ROOM' | 'PLACE_ONLY';
  /** FULL_ROOM / place card: the products asked for. Rearrange (`allowMoveManual`): the furniture already standing in the room. */
  items: BenchItem[];
  /** Furniture that stays where it is (place card with existing furniture). */
  fixed?: BenchItem[];
  /** Place card: the products the user picked (one entry per piece). */
  pins?: string[];
  allowMoveManual?: boolean;
  moveItemIds?: string[];
  relations: Responder;
}
export interface RunResult {
  plan: Plan; scene: BenchScene; start: SceneDocument; final: SceneDocument; dims: Map<string, ProductDims>;
  unplaced: { itemId?: string | null; reason: string }[]; completed: boolean; failure: string | null;
  mandatory: ReturnType<typeof measure>['mandatory']; inaccessibleOpeningIds: string[]; events: ProposalTrace[];
}

// AI-32 Phase 1: a shell AI_DESIGN_RULES_OVERRIDES (e.g. `quality.floor:active`, the quality gate arm) is passed through; unset = '' as before.
const ENV: Record<string, string> = {
  AI_SEATING_GROUPS: 'true', AI_DESIGN_RULES: 'active', AI_DESIGN_RULES_OVERRIDES: process.env.AI_DESIGN_RULES_OVERRIDES ?? '', AI_SEATING_GENERATOR: '', AI_PLACE_VIA_GENERATOR: '', AI_PLACE_MIXED_DINING: '',
};

export async function runPlan(plan: Plan): Promise<RunResult> {
  for (const [key, value] of Object.entries(ENV)) vi.stubEnv(key, value);
  try {
    const rearrange = plan.mode === 'PLACE_ONLY' && !!plan.allowMoveManual;
    const scene: BenchScene = {
      id: plan.id, flow: rearrange ? 'A' : 'B', roomType: plan.roomType, room: plan.room, items: plan.items, fixed: plan.fixed ?? [], pins: plan.pins ?? [],
      balconyOpeningIds: [], expectedReference: null, script: 'checklist', expectedFailure: false,
    };
    const { world, working } = worldFor(scene), usage = new FakeUsage();
    const ai = new FakeAi(usage, { brief: () => briefAnswer(scene), selection: selectionAnswer, relations: plan.relations, 'layout-repair': () => ({ relations: [] }) });
    const events: ProposalTrace[] = [];
    const pipeline = new ProposalPipeline({ ai, usage, model: usage.model, products: world.productsPort as never, candidates: world.candidates, catalog: world.catalog,
      layout: inlineLayoutRunner, observe: { proposal: (event) => events.push(captureSafe(event) as ProposalTrace) } }, { ...DEFAULT_OPTIONS, existingSuggestions: false });
    const input: PipelineInput = {
      roomId: uuid(1), designId: uuid(2), userId: 'checklist-user', baseVersion: 1, operationId: `prop-${plan.id.padEnd(10, '0').slice(0, 24)}`,
      mode: plan.mode, allowMoveManual: !!plan.allowMoveManual, room: plan.room, working, stored: working, priceBand: null,
      brief: `A ${plan.roomType.toLowerCase()} room.`, startedAt: Date.now(),
      pinned: (plan.pins ?? []).map((key) => ({ id: key, categorySlug: catalogue[key]!.category, candidate: toCandidate(world.byId.get(key)!) })),
      lease: { subject: 'checklist', renew: async () => undefined, release: async () => undefined }, maxNewItems: null, styles: ['modern'], existingSuggestions: false,
      roomContext: { roomType: plan.roomType, openings: plan.room.openings.map(({ id }) => ({ id, leadsTo: 'unknown' as const })), servingSources: [] },
      ...(plan.moveItemIds ? { moveItemIds: plan.moveItemIds } : {}),
    };
    let core: Awaited<ReturnType<ProposalPipeline['run']>> | undefined, failure: string | null = null;
    try { core = await pipeline.run(input); } catch (error) {
      if (!(error instanceof AiProposalFailedException)) throw error;
      failure = error.reason;
    }
    const final = core?.scene ?? working;
    const catalog = await world.catalog.catalogForProductIds([...working.items, ...final.items].map((i) => i.productId));
    const unplaced = core?.unplaced ?? [];
    const measurements = measure(scene, working, final, catalog.dims, { items: [] }, unplaced, !!core, new Set(core?.aiItemIds ?? []));
    return { plan, scene, start: working, final, dims: catalog.dims, unplaced, completed: !!core, failure, mandatory: measurements.mandatory,
      inaccessibleOpeningIds: measurements.inaccessibleOpeningIds, events };
  } finally {
    vi.unstubAllEnvs();
  }
}
/** The scene a run produced as the items of a follow-up rearrange (all standing furniture, as saved items). */
export const itemsOf = (r: RunResult): BenchItem[] => r.final.items.map((i) => ({ id: i.id, productKey: i.productId, position: i.position, rotationY: i.rotationY, ...(i.parentItemId ? { parentItemId: i.parentItemId } : {}) }));

// -- views ----------------------------------------------------------------------------------------------------------------------------------------
export interface Piece { item: PlacedItem; slug: string; dims: ProductDims; poly: Vec2[]; c: Vec2; face: Vec2; right: Vec2 }
export interface View { r: RunResult; room: RoomDocument; pieces: Piece[]; of: (...slugs: string[]) => Piece[]; first: (...slugs: string[]) => Piece | undefined }
const dot = (a: Vec2, b: Vec2) => a[0] * b[0] + a[1] * b[1];
const sub = (a: Vec2, b: Vec2): Vec2 => [a[0] - b[0], a[1] - b[1]];
const norm = (a: Vec2): Vec2 => { const l = Math.hypot(a[0], a[1]) || 1; return [a[0] / l, a[1] / l]; };
const deg = (rad: number) => rad * 180 / Math.PI;
const r2 = (n: number) => Math.round(n * 100) / 100;

export function viewOf(r: RunResult): View {
  const polygon = r.plan.room.floorPolygon as Vec2[];
  const pieces = r.final.items.flatMap((it): Piece[] => {
    const dims = r.dims.get(it.productId);
    if (!dims) return [];
    const rot = placedItemRotationY(it, polygon);
    return [{ item: it, slug: dims.categorySlug ?? '', dims, poly: footprintCorners(footprintOf(it, dims, polygon)), c: [it.position.x, it.position.z],
      face: [Math.sin(rot), Math.cos(rot)], right: [Math.cos(rot), -Math.sin(rot)] }];
  });
  const of = (...slugs: string[]) => pieces.filter((p) => slugs.includes(p.slug));
  const first = (...slugs: string[]) => of(...slugs).sort((a, b) => b.dims.width * b.dims.depth - a.dims.width * a.dims.depth)[0];
  return { r, room: r.plan.room, pieces, of, first };
}

/** Piece-local coordinates of a point: forward (along the piece's facing) and lateral (along its right). */
const local = (p: Piece, at: Vec2) => ({ fwd: dot(sub(at, p.c), p.face), lat: dot(sub(at, p.c), p.right) });
/** Distance from the middle of the piece's back to the wall that stands behind it (Infinity when no wall is parallel and behind). */
export function backGap(v: View, p: Piece): number {
  const back: Vec2 = [p.c[0] - p.face[0] * p.dims.depth / 2, p.c[1] - p.face[1] * p.dims.depth / 2];
  let best = Infinity;
  for (const w of wallsOf(v.room.floorPolygon as Vec2[])) {
    if (dot(w.inwardNormal, p.face) < 0.98) continue;
    const gap = dot(sub(back, w.start), w.inwardNormal);
    const along = dot(sub(back, w.start), w.dir);
    if (gap >= -0.02 && along >= -0.05 && along <= w.length + 0.05) best = Math.min(best, Math.max(0, gap));
  }
  return best;
}
/** Free distance straight ahead of the piece's front face to the nearest wall. */
export function frontWallDistance(v: View, p: Piece): number {
  const from: Vec2 = [p.c[0] + p.face[0] * p.dims.depth / 2, p.c[1] + p.face[1] * p.dims.depth / 2];
  let best = Infinity;
  for (const w of wallsOf(v.room.floorPolygon as Vec2[])) {
    const denom = dot(p.face, w.inwardNormal);
    if (denom > -1e-6) continue; // the ray must head against the wall's inward normal to reach it
    const t = dot(sub(w.start, from), w.inwardNormal) / denom;
    if (t < -1e-6) continue;
    const hit: Vec2 = [from[0] + p.face[0] * t, from[1] + p.face[1] * t];
    const along = dot(sub(hit, w.start), w.dir);
    if (along >= -1e-6 && along <= w.length + 1e-6) best = Math.min(best, Math.max(0, t));
  }
  return best;
}
const angleTo = (from: Piece, target: Vec2) => deg(Math.acos(Math.max(-1, Math.min(1, dot(from.face, norm(sub(target, from.c)))))));
const dist = (a: Piece, b: Piece) => polygonDistance(a.poly, b.poly);

// -- checks -----------------------------------------------------------------------------------------------------------------------------------------
export interface Check { name: string; ok: boolean; detail: string }
const check = (name: string, ok: boolean, detail: string): Check => ({ name, ok, detail });
const missing = (name: string, what: string): Check => check(name, false, `${what} is not in the final scene`);

/** Products asked for, as { category slug: count }. */
export function countsBySlug(keys: readonly string[]): Record<string, number> {
  const out: Record<string, number> = {};
  for (const key of keys) out[catalogue[key]!.category] = (out[catalogue[key]!.category] ?? 0) + 1;
  return out;
}
export function everyItemPlaced(v: View, wanted: Record<string, number>): Check {
  const have = (slug: string) => v.of(slug).length;
  const short = Object.entries(wanted).filter(([slug, n]) => have(slug) < n).map(([slug, n]) => `${slug} ${have(slug)}/${n}`);
  const unplaced = v.r.unplaced.map((u) => `${u.itemId}:${u.reason}`);
  return check('every requested item is placed', short.length === 0 && unplaced.length === 0 && v.r.completed,
    `completed=${v.r.completed}${v.r.failure ? ` failure=${v.r.failure}` : ''} short=[${short}] unplaced=[${unplaced}]`);
}
/** Nothing of the start scene is lost, and fixed furniture (not allowed to move) stands exactly where it stood. */
export function nothingLost(v: View, { fixedMustStay }: { fixedMustStay: boolean }): Check {
  const final = new Map(v.r.final.items.map((i) => [i.id, i]));
  const lost = v.r.start.items.filter((i) => !final.has(i.id)).map((i) => i.id);
  const moved = fixedMustStay ? v.r.start.items.filter((i) => {
    const f = final.get(i.id);
    return f && (Math.hypot(f.position.x - i.position.x, f.position.z - i.position.z) > 1e-6 || Math.abs(f.rotationY - i.rotationY) > 1e-6);
  }).map((i) => i.id) : [];
  return check('nothing of the start scene is lost' + (fixedMustStay ? ' or moved' : ''), lost.length === 0 && moved.length === 0, `lost=[${lost}] moved=[${moved}]`);
}
export function noBlockIssue(v: View): Check {
  const issues = validateScene(v.room, v.r.final, v.r.dims).issues.filter((i) => i.severity === 'BLOCK');
  return check('no BLOCK validation issue', issues.length === 0, issues.map((i) => `${i.code}(${i.itemIds.join(',')})`).join(' ') || 'none');
}
export function openingAccess(v: View): Check {
  const m = v.r.mandatory;
  return check('every opening stays reachable', m.openingAccess && m.noNewHardViolation && m.noNewPhysicalOverlap && m.noNewOutOfBounds,
    `openingAccess=${m.openingAccess} (blocked=[${v.r.inaccessibleOpeningIds}]) noNewHard=${m.noNewHardViolation} noNewOverlap=${m.noNewPhysicalOverlap} noNewOutOfBounds=${m.noNewOutOfBounds}`);
}
export function doorSwingFree(v: View): Check {
  const hits: string[] = [];
  let swings = 0;
  for (const o of v.room.openings.filter((x) => x.type === 'DOOR')) {
    const poly = doorSwingPolygon(v.room.floorPolygon as Vec2[], o);
    if (!poly) continue;
    swings++;
    for (const p of v.pieces) {
      if (p.item.anchor !== 'FLOOR' || p.slug === 'hali') continue;
      const area = polygonsOverlapArea(poly, p.poly);
      if (area > 0.01) hits.push(`${p.slug}:${r2(area)}m2`);
    }
  }
  return check('door swing area is free of furniture', hits.length === 0, `inward swings=${swings} hits=[${hits}]`);
}

/** The TV (or its unit) when no screen is placed. */
const screenOf = (v: View) => v.first('televizyon') ?? v.first('tv-unitesi');
export function sofaBackOnWall(v: View): Check {
  const sofa = v.first('kanepe', 'moduler-kanepe');
  const name = 'sofa: back against a wall, or legitimately floated by the TV group';
  if (!sofa) return missing(name, 'the sofa');
  const gap = backGap(v, sofa), screen = screenOf(v);
  if (gap <= 0.05) return check(name, true, `back gap ${r2(gap)} m`);
  const tvFacing = screen ? angleTo(sofa, screen.c) <= 30 && dist(sofa, screen) <= 3.5 : false;
  return check(name, tvFacing, `back gap ${gap === Infinity ? 'no wall behind' : r2(gap) + ' m'}; floats ${tvFacing ? 'with the TV in front' : 'without a TV group'}`);
}
export function sofaFrontClear(v: View): Check {
  const sofa = v.first('kanepe', 'moduler-kanepe');
  const name = 'sofa: nothing but 1.5 m of room in front (no wall / window closer)';
  if (!sofa) return missing(name, 'the sofa');
  const d = frontWallDistance(v, sofa);
  return check(name, d >= 1.5 - 1e-6, `wall ${r2(d)} m ahead of the sofa front`);
}
export function tvOppositeSofa(v: View): Check {
  const sofa = v.first('kanepe', 'moduler-kanepe'), unit = v.first('tv-unitesi'), tv = v.first('televizyon');
  const name = 'TV: on a wall opposite the sofa, 1.5-3.5 m away, sofa facing it within 30 deg';
  if (!sofa || !unit || !tv) return missing(name, !sofa ? 'the sofa' : !unit ? 'the TV unit' : 'the TV');
  const gap = dist(sofa, tv), angle = angleTo(sofa, tv.c), unitGap = backGap(v, unit), facing = dot(sofa.face, unit.face);
  const onWall = unitGap <= 0.1, opposite = facing <= -0.85;
  return check(name, onWall && opposite && gap >= 1.5 - 1e-6 && gap <= 3.5 + 1e-6 && angle <= 30,
    `unit back gap ${unitGap === Infinity ? 'no wall' : r2(unitGap)} m, sofa.face.unit.face ${r2(facing)}, sofa front to TV ${r2(gap)} m, sofa angle ${r2(angle)} deg`);
}
export function tvOnUnit(v: View): Check {
  const unit = v.first('tv-unitesi'), tv = v.first('televizyon');
  const name = 'TV: stands on its unit, facing like it';
  if (!unit || !tv) return missing(name, !unit ? 'the TV unit' : 'the TV');
  const off = Math.hypot(tv.c[0] - unit.c[0], tv.c[1] - unit.c[1]);
  return check(name, tv.item.parentItemId === unit.item.id && off <= 0.35 && dot(tv.face, unit.face) >= 0.95, `parent=${tv.item.parentItemId === unit.item.id} centre offset ${r2(off)} m, same facing ${r2(dot(tv.face, unit.face))}`);
}
export function coffeeInFrontOfSofa(v: View): Check {
  const sofa = v.first('kanepe', 'moduler-kanepe'), coffee = v.first('sehpa');
  const name = 'coffee table: in front of the sofa, 0.35-0.50 m gap, roughly centred';
  if (!sofa || !coffee) return missing(name, !sofa ? 'the sofa' : 'the coffee table');
  const gap = dist(sofa, coffee), at = local(sofa, coffee.c);
  return check(name, at.fwd > sofa.dims.depth / 2 && gap >= 0.35 - 1e-6 && gap <= 0.5 + 1e-6 && Math.abs(at.lat) <= 0.45,
    `gap ${r2(gap)} m, ahead ${r2(at.fwd - sofa.dims.depth / 2)} m past the sofa front, off-centre ${r2(at.lat)} m`);
}

/** Capture 013a8fe84f86bf93: no dining table or chair crosses the line from the sofa's front-edge centre to the TV screen (front of the TV, else of its unit). */
export function sightLineClear(v: View): Check {
  const sofa = v.first('kanepe', 'moduler-kanepe'), screen = screenOf(v);
  const name = 'sofa -> TV sight line is not blocked by dining furniture';
  if (!sofa || !screen) return missing(name, !sofa ? 'the sofa' : 'the TV');
  const from: Vec2 = [sofa.c[0] + sofa.face[0] * sofa.dims.depth / 2, sofa.c[1] + sofa.face[1] * sofa.dims.depth / 2];
  const to: Vec2 = [screen.c[0] + screen.face[0] * screen.dims.depth / 2, screen.c[1] + screen.face[1] * screen.dims.depth / 2];
  const blockers = v.of('yemek-masasi', 'sandalye').filter((p) => p.item.anchor === 'FLOOR' && segmentHitsConvex(from, to, p.poly)).map((p) => p.slug);
  return check(name, blockers.length === 0, `sofa front (${r2(from[0])}, ${r2(from[1])}) -> screen (${r2(to[0])}, ${r2(to[1])}), blocked by [${blockers}]`);
}

const dining = (v: View) => ({ table: v.first('yemek-masasi'), chairs: v.of('sandalye') });
export function chairsAtTable(v: View, expected: number): Check {
  const { table, chairs } = dining(v);
  const name = `dining: ${expected} chairs, each within 0.35 m of the table edge and facing it`;
  if (!table) return missing(name, 'the dining table');
  const rows = chairs.map((c) => ({ gap: dist(c, table), angle: angleTo(c, table.c) }));
  const bad = rows.filter((x) => x.gap > 0.35 + 1e-6 || x.angle > 45);
  return check(name, chairs.length === expected && bad.length === 0, `chairs=${chairs.length} ${rows.map((x) => `[gap ${r2(x.gap)} angle ${Math.round(x.angle)}]`).join(' ')}`);
}
/** Chairs per table face: +z/-z (the table's local depth faces) and +x/-x (its width faces). */
export function chairSplit(v: View, expected: number): Check {
  const { table, chairs } = dining(v);
  const name = `dining: ${expected} chairs balanced across the table (2+2)`;
  if (!table) return missing(name, 'the dining table');
  const faces = { '+x': 0, '-x': 0, '+z': 0, '-z': 0 };
  for (const c of chairs) {
    const at = (() => { const d = sub(c.c, table.c); return { lat: dot(d, table.right), fwd: dot(d, table.face) }; })();
    const outX = Math.abs(at.lat) - table.dims.width / 2, outZ = Math.abs(at.fwd) - table.dims.depth / 2;
    if (outX > outZ) faces[at.lat > 0 ? '+x' : '-x']++; else faces[at.fwd > 0 ? '+z' : '-z']++;
  }
  const longAxis = table.dims.width >= table.dims.depth ? (['+z', '-z'] as const) : (['+x', '-x'] as const);
  const balanced = faces[longAxis[0]] === faces[longAxis[1]] && chairs.length === expected;
  return check(name, balanced, `faces ${JSON.stringify(faces)} long sides ${longAxis.join('/')}`);
}
export function diningAwayFromSofa(v: View, min = 0.9): Check {
  const { table, chairs } = dining(v), sofa = v.first('kanepe', 'moduler-kanepe');
  const name = `dining group keeps >= ${min} m from the sofa`;
  if (!table || !sofa) return missing(name, !table ? 'the dining table' : 'the sofa');
  const gaps = [table, ...chairs].map((p) => ({ slug: p.slug, gap: dist(p, sofa) }));
  const worst = gaps.reduce((a, b) => (b.gap < a.gap ? b : a));
  return check(name, worst.gap >= min - 1e-6, `nearest ${worst.slug} ${r2(worst.gap)} m`);
}

export function bedHeadOnWall(v: View): Check {
  const bed = v.first('yatak'), name = 'bed: headboard against a wall';
  if (!bed) return missing(name, 'the bed');
  const gap = backGap(v, bed);
  return check(name, gap <= 0.05, `head gap ${gap === Infinity ? 'no wall behind' : r2(gap) + ' m'}`);
}
export function bedSidesFree(v: View, lane = 0.5): Check {
  const bed = v.first('yatak'), name = `bed: >= ${lane} m free along both long sides`;
  if (!bed) return missing(name, 'the bed');
  const headZone = 0.55; // the nightstands stand beside the head; the lane is measured from there to the foot
  const strip = (side: 1 | -1): Vec2[] => {
    const lat0 = side * bed.dims.width / 2, lat1 = side * (bed.dims.width / 2 + lane), f0 = -bed.dims.depth / 2 + headZone, f1 = bed.dims.depth / 2;
    return ([[lat0, f0], [lat1, f0], [lat1, f1], [lat0, f1]] as Vec2[]).map(([lat, fwd]) => [bed.c[0] + bed.right[0] * lat + bed.face[0] * fwd, bed.c[1] + bed.right[1] * lat + bed.face[1] * fwd] as Vec2);
  };
  const area = lane * (bed.dims.depth - headZone);
  const sides = ([1, -1] as const).map((side) => {
    const s = strip(side);
    const inside = polygonsOverlapArea(s, v.room.floorPolygon as Vec2[]);
    const blockers = v.pieces.filter((p) => p !== bed && p.item.anchor === 'FLOOR' && p.slug !== 'hali' && polygonsOverlapArea(s, p.poly) > 0.01).map((p) => p.slug);
    return { side, free: inside >= area - 0.01 && blockers.length === 0, blockers, outside: r2(area - inside) };
  });
  const bbox = (v.room.floorPolygon as Vec2[]).reduce((m, p) => ({ x0: Math.min(m.x0, p[0]), x1: Math.max(m.x1, p[0]), z0: Math.min(m.z0, p[1]), z1: Math.max(m.z1, p[1]) }), { x0: Infinity, x1: -Infinity, z0: Infinity, z1: -Infinity });
  const across = Math.abs(bed.right[0]) > 0.7 ? bbox.x1 - bbox.x0 : bbox.z1 - bbox.z0;
  const forced = across < bed.dims.width + 2 * lane; // the room cannot give both lanes: one is enough
  const ok = forced ? sides.some((s) => s.free) : sides.every((s) => s.free);
  return check(name, ok, `${forced ? 'room forces one side; ' : ''}${sides.map((s) => `side ${s.side}: ${s.free ? 'free' : `blocked by [${s.blockers}] outside ${s.outside} m2`}`).join('; ')}`);
}
export function nightstandsBesideHead(v: View): Check {
  const bed = v.first('yatak'), stands = v.of('komodin'), name = 'bed: a nightstand beside the head on each side';
  if (!bed) return missing(name, 'the bed');
  const rows = stands.map((n) => {
    const at = local(bed, n.c);
    return { side: Math.sign(at.lat), gap: Math.abs(at.lat) - bed.dims.width / 2 - n.dims.width / 2, head: at.fwd + bed.dims.depth / 2, same: dot(n.face, bed.face) };
  });
  const ok = rows.length >= 2 && rows.some((x) => x.side > 0) && rows.some((x) => x.side < 0)
    && rows.every((x) => x.gap >= -0.02 && x.gap <= 0.3 && x.head >= 0 && x.head <= 0.9 && x.same >= 0.9);
  return check(name, ok, rows.map((x) => `[side ${x.side} gap ${r2(x.gap)} from head ${r2(x.head)} facing ${r2(x.same)}]`).join(' ') || 'no nightstand');
}
export function deskOnWall(v: View): Check {
  const desk = v.first('calisma-masasi'), name = 'desk: against a wall (or under the window)';
  if (!desk) return missing(name, 'the desk');
  const gap = backGap(v, desk);
  return check(name, gap <= 0.05, `back gap ${gap === Infinity ? 'no wall behind' : r2(gap) + ' m'}`);
}
export function deskChairInFront(v: View): Check {
  const desk = v.first('calisma-masasi'), chair = v.first('calisma-koltugu', 'sandalye'), name = 'desk: chair in front of it, facing it';
  if (!desk || !chair) return missing(name, !desk ? 'the desk' : 'the chair');
  const at = local(desk, chair.c), gap = dist(chair, desk), angle = angleTo(chair, desk.c);
  return check(name, at.fwd > desk.dims.depth / 2 && Math.abs(at.lat) <= 0.5 && gap <= 0.6 && angle <= 45, `ahead ${r2(at.fwd - desk.dims.depth / 2)} m, off-centre ${r2(at.lat)} m, gap ${r2(gap)} m, facing off ${Math.round(angle)} deg`);
}

/** Everything the chat run must guarantee, whatever the room. */
export const baseline = (v: View, wanted: Record<string, number>, fixedMustStay = false): Check[] => [
  everyItemPlaced(v, wanted), nothingLost(v, { fixedMustStay }), noBlockIssue(v), openingAccess(v), doorSwingFree(v),
];
