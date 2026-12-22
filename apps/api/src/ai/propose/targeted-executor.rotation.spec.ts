import type { GraphEntity, PreservationPolicy, ProductDims, CanonicalDestination } from '@keyif/scene-engine';
import { RoomDocumentSchema, emptyScene, type PlacedItem, type SceneDocument } from '@keyif/scene-schema';
import { describe, expect, it } from 'vitest';
import type { ArrangeIntent } from './arrange-intent';
import { executorEligibility, movingSetOf, rigidMove, runTargetedExecutor } from './targeted-executor';

/**
 * FIX-01 Part 5: the executor realises facing / beside / against_wall / rotate as RIGID motions (turn about the target's centre, then
 * translate) of the target and what rests on it. Plain 6 x 5 m room, wall 0 = north (z = 0, inward +z), an item faces (sin r, cos r).
 */
const room = RoomDocumentSchema.parse({
  schemaVersion: 1, source: 'TEMPLATE', originClass: 'C', ceilingHeight: 2.7, openings: [], capturedObjects: [], raisedAreas: [], ceilingAreas: [],
  floorPolygon: [[0, 0], [6, 0], [6, 5], [0, 5]],
});
const dims = (id: string, width: number, depth: number, height: number, slug: string, anchorType: ProductDims['anchorType'] = 'FLOOR', extra: Partial<ProductDims> = {}): ProductDims =>
  ({ productId: id, width, depth, height, anchorType, allowedAnchors: [anchorType], categorySlug: slug, ...extra });
const products = new Map<string, ProductDims>([
  ['sofa', dims('sofa', 2.0, 0.9, 0.85, 'kanepe')], ['armchair', dims('armchair', 0.8, 0.8, 0.8, 'koltuk')], ['ns', dims('ns', 0.48, 0.4, 0.55, 'komodin')],
  ['shelf', dims('shelf', 0.92, 0.32, 1.85, 'kitaplik')], ['side', dims('side', 0.45, 0.45, 0.55, 'yan-sehpa')],
  ['table', dims('table', 1.2, 0.8, 0.75, 'calisma-masasi', 'FLOOR', { carriesItems: true })], ['lamp', dims('lamp', 0.3, 0.3, 0.5, 'masa-lambasi', 'SURFACE')],
]);
const item = (id: string, productId: string, x: number, z: number, rotationY = 0, extra: Partial<PlacedItem> = {}): PlacedItem =>
  ({ id, productId, variantId: null, assetVersion: 1, position: { x, y: 0, z }, rotationY, anchor: 'FLOOR', origin: 'MANUAL', ...extra }) as PlacedItem;
const sceneOf = (items: PlacedItem[]): SceneDocument => ({ ...emptyScene('00000000-0000-4000-8000-000000000001'), items });

function run(items: PlacedItem[], clauses: CanonicalDestination[], target = 'moved') {
  const baseline = sceneOf(items);
  const eligibility = executorEligibility({ canonicalDestination: clauses, moveItemIds: [target], working: baseline });
  expect(eligibility.eligible, eligibility.reason).toBe(true);
  const moving = movingSetOf(baseline, target);
  const intent: ArrangeIntent = { mode: 'targeted', scopeIds: new Set(moving), lockedIds: new Set(items.map(i => i.id).filter(id => !moving.has(id))), baseline };
  const policy: PreservationPolicy = {
    locked: new Set(intent.lockedIds), targeted: { ids: new Set([target]) }, preserveSatisfiedEdges: false, scopeMode: 'targeted', scope: new Set(moving),
    baseline: 'fallbackOnly', requireChange: true,
  };
  const entities: GraphEntity[] = items.map(i => ({ id: i.id, productId: i.productId, anchor: i.anchor, ...(i.parentItemId ? { parentItemId: i.parentItemId } : {}) }));
  const exec = runTargetedExecutor({
    room, products, baseline, intent, policy, entities, completeness: { required: new Set([target]), optional: new Map() }, targets: [target], clauses,
  });
  const scene = exec.result.scene;
  const at = (id: string) => scene.items.find(i => i.id === id)!;
  const from = (id: string) => baseline.items.find(i => i.id === id)!;
  const report = exec.report(scene, { validation: exec.result.validation, unreachableOpeningIds: exec.result.unreachableOpeningIds });
  return { exec, scene, at, from, report, turned: (id: string) => Math.atan2(Math.sin(at(id).rotationY - from(id).rotationY), Math.cos(at(id).rotationY - from(id).rotationY)) * 180 / Math.PI };
}
const noBlock = (r: ReturnType<typeof run>) => expect(r.exec.result.validation.issues.filter(i => i.severity === 'BLOCK')).toEqual([]);
const moved = (r: ReturnType<typeof run>, id = 'moved') => Math.hypot(r.at(id).position.x - r.from(id).position.x, r.at(id).position.z - r.from(id).position.z);

describe('rigidMove', () => {
  const base = sceneOf([item('table', 'table', 2, 2, 0), item('lamp', 'lamp', 2.3, 2.1, 0, { anchor: 'SURFACE', parentItemId: 'table', position: { x: 2.3, y: 0.75, z: 2.1 } })]);
  it('turns a surface child about the parent centre and keeps it on the parent', () => {
    const out = rigidMove(base, movingSetOf(base, 'table'), 'table', 0, 0, Math.PI / 2);
    const table = out.items.find(i => i.id === 'table')!, lamp = out.items.find(i => i.id === 'lamp')!;
    expect(table.position).toEqual({ x: 2, y: 0, z: 2 });
    expect(table.rotationY).toBeCloseTo(Math.PI / 2, 9);
    // the offset (0.3, 0.1) in the parent's frame becomes (0.1, -0.3) in the plan after a quarter turn (rotationY = +90: local +x -> world -z)
    expect(lamp.position.x).toBeCloseTo(2.1, 9);
    expect(lamp.position.z).toBeCloseTo(1.7, 9);
    expect(lamp.position.y).toBe(0.75);
    expect(lamp.rotationY).toBeCloseTo(Math.PI / 2, 9);
    expect(lamp.parentItemId).toBe('table');
  });
  it('translates after turning and is exactly `translate` without a turn', () => {
    const out = rigidMove(base, movingSetOf(base, 'table'), 'table', 1, -0.5, Math.PI);
    expect(out.items.find(i => i.id === 'lamp')!.position.x).toBeCloseTo(2 + 1 - 0.3, 9);
    expect(out.items.find(i => i.id === 'lamp')!.position.z).toBeCloseTo(2 - 0.5 - 0.1, 9);
    expect(rigidMove(base, movingSetOf(base, 'table'), 'table', 0.2, 0.1).items.find(i => i.id === 'lamp')!.position).toEqual({ x: 2.5, y: 0.75, z: 2.2 });
  });
});

describe('targeted executor: turning kinds', () => {
  it('eligibility accepts the new kinds (no reference for rotate / against_wall) and still refuses a turning target that is a reference', () => {
    const w = sceneOf([item('moved', 'armchair', 2, 2), item('ref', 'shelf', 4, 2)]);
    for (const c of [{ kind: 'facing', referenceId: 'ref' }, { kind: 'beside', referenceId: 'ref', side: 'left' }, { kind: 'against_wall', wallIndex: 0 }, { kind: 'rotate', deg: 90 }] as CanonicalDestination[])
      expect(executorEligibility({ canonicalDestination: [c], moveItemIds: ['moved'], working: w }).eligible, c.kind).toBe(true);
    expect(executorEligibility({ canonicalDestination: [{ kind: 'facing', referenceId: 'moved' }], moveItemIds: ['moved'], working: w }).reason).toBe('REFERENCE_IS_TARGET');
    expect(executorEligibility({ canonicalDestination: [{ kind: 'facing', referenceId: 'ghost' }], moveItemIds: ['moved'], working: w }).reason).toBe('REFERENCE_MISSING');
  });

  it('facing: turns the armchair to the shelf, keeps its position, validates, and reports the turn', () => {
    const r = run([item('moved', 'armchair', 2, 2, 0), item('ref', 'shelf', 4.5, 2, 0)], [{ kind: 'facing', referenceId: 'ref' }]);
    expect(r.exec.winnerId).not.toBe(r.exec.baselineId);
    expect(r.turned('moved')).toBeCloseTo(90, 4);
    expect(moved(r)).toBeLessThan(1e-9);
    expect(r.at('ref')).toEqual(r.from('ref'));
    noBlock(r);
    expect(r.report.warnings.filter(w => w.code.startsWith("LAYOUT_INTENT"))).toEqual([]);
    expect(r.report.intentOutcome).toMatchObject({ status: 'satisfied', items: [{ itemId: 'moved', operation: 'facing', turnedDeg: 90 }] });
  });

  it.each([[90], [-90], [180]])('rotate %i: a relative turn from the current rotation, in place', deg => {
    const r = run([item('moved', 'armchair', 2, 2, 0.4)], [{ kind: 'rotate', deg }]);
    expect(Math.abs(Math.abs(r.turned('moved')) - Math.abs(deg))).toBeLessThan(1e-4);
    expect(Math.sign(r.turned('moved')) === Math.sign(deg) || Math.abs(deg) === 180).toBe(true);
    expect(moved(r)).toBeLessThan(1e-9);
    noBlock(r);
    expect(r.report.intentOutcome).toMatchObject({ status: 'satisfied', items: [{ operation: 'rotate' }] });
  });

  it('against_wall: from a turned pose in the middle of the room to flush with the north wall, front into the room', () => {
    const r = run([item('moved', 'sofa', 3, 3, Math.PI / 2)], [{ kind: 'against_wall', wallIndex: 0 }]);
    expect(r.at('moved').position.z).toBeCloseTo(0.45, 2);
    expect(Math.cos(r.at('moved').rotationY)).toBeCloseTo(1, 6); // rotationY 0: facing +z, away from the wall
    expect(moved(r)).toBeGreaterThan(1);
    noBlock(r);
    expect(r.report.warnings.filter(w => w.code.startsWith("LAYOUT_INTENT"))).toEqual([]);
    expect(r.report.intentOutcome?.items[0]).toMatchObject({ operation: 'against_wall' });
  });

  it('against_wall on the east wall turns the item to face west', () => {
    const r = run([item('moved', 'sofa', 3, 2.5, 0)], [{ kind: 'against_wall', wallIndex: 1 }]);
    expect(r.at('moved').position.x).toBeCloseTo(6 - 0.45, 2);
    expect(Math.sin(r.at('moved').rotationY)).toBeCloseTo(-1, 6);
    noBlock(r);
  });

  it('beside: the night stand ends next to the sofa on the right-hand side, validated', () => {
    const r = run([item('moved', 'ns', 1, 4, 0), item('ref', 'sofa', 3, 2.5, 0)], [{ kind: 'beside', referenceId: 'ref', side: 'right' }]);
    expect(r.at('moved').position.x).toBeCloseTo(3 + (2.0 + 0.48) / 2 + 0.15, 3);
    noBlock(r);
    expect(r.report.warnings.filter(w => w.code.startsWith('LAYOUT_INTENT'))).toEqual([]);
  });

  it('a surface child turns with its parent and stays on it (rotate the table, the lamp rides along)', () => {
    const lamp = item('lamp', 'lamp', 2.3, 2.1, 0, { anchor: 'SURFACE', parentItemId: 'moved', position: { x: 2.3, y: 0.75, z: 2.1 } });
    const r = run([item('moved', 'table', 2, 2, 0), lamp], [{ kind: 'rotate', deg: 90 }]);
    expect(r.turned('moved')).toBeCloseTo(90, 4);
    expect(r.turned('lamp')).toBeCloseTo(90, 4);
    expect(r.at('lamp').parentItemId).toBe('moved');
    expect(r.at('lamp').position.x).toBeCloseTo(2.1, 4);
    expect(r.at('lamp').position.z).toBeCloseTo(1.7, 4);
    noBlock(r);
  });

  it('the refine loop keeps the candidate turn (closer + rotate: only the length is refined, never the angle)', () => {
    const r = run([item('moved', 'armchair', 1.5, 2.5, 0), item('ref', 'shelf', 5, 2.5, 0)], [{ kind: 'closer', referenceId: 'ref' }, { kind: 'rotate', deg: 90 }]);
    expect(r.exec.refined).toBeGreaterThan(0);
    expect(r.turned('moved')).toBeCloseTo(90, 4);
    expect(moved(r)).toBeGreaterThan(0.01);
    noBlock(r);
  });

  it('the adaptive pass keeps the turn: a blocked fast candidate falls back to a slid, turned pose along the wall', () => {
    // The sofa must go flush to the north wall; a side table sits exactly where the fast candidates land (x = 3), so only a slide is clear.
    const r = run([item('moved', 'sofa', 3, 3.5, Math.PI / 2), item('block', 'side', 3, 0.225, 0)], [{ kind: 'against_wall', wallIndex: 0 }]);
    expect(r.exec.adaptive.status).toBe('found');
    expect(r.at('moved').position.z).toBeCloseTo(0.45, 2);
    expect(Math.abs(r.at('moved').position.x - 3)).toBeGreaterThan(1);
    expect(Math.cos(r.at('moved').rotationY)).toBeCloseTo(1, 6);
    expect(r.at('block')).toEqual(r.from('block'));
    noBlock(r);
  });

  it('a blocked turn keeps the baseline and says so: a 2.0 x 0.9 sofa cannot turn a quarter in a 2.0 x 1.2 m room', () => {
    const slim = RoomDocumentSchema.parse({ ...room, floorPolygon: [[0, 0], [2.0, 0], [2.0, 1.2], [0, 1.2]] });
    const baseline = sceneOf([item('moved', 'sofa', 1.0, 0.6, 0)]);
    const clauses: CanonicalDestination[] = [{ kind: 'rotate', deg: 90 }];
    const policy: PreservationPolicy = { locked: new Set(), targeted: { ids: new Set(['moved']) }, preserveSatisfiedEdges: false, scopeMode: 'targeted', scope: new Set(['moved']), baseline: 'fallbackOnly', requireChange: true };
    const exec = runTargetedExecutor({ room: slim, products, baseline, intent: { mode: 'targeted', scopeIds: new Set(['moved']), lockedIds: new Set(), baseline }, policy,
      entities: [{ id: 'moved', productId: 'sofa', anchor: 'FLOOR' }], completeness: { required: new Set(['moved']), optional: new Map() }, targets: ['moved'], clauses });
    expect(exec.winnerId).toBe(exec.baselineId);
    expect(exec.result.scene.items[0]).toEqual(baseline.items[0]);
    const report = exec.report(exec.result.scene, { validation: exec.result.validation, unreachableOpeningIds: exec.result.unreachableOpeningIds });
    expect(report.warnings.map(w => w.code)).toContain('LAYOUT_INTENT_UNRESOLVED');
    expect(report.intentOutcome?.status).not.toBe('satisfied');
  });
});
