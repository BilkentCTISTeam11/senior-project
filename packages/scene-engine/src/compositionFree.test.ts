/**
 * MOD-7 7b-1: free modules (an OTTOMAN placed by a pose in the anchor's frame). Structural and catalogue rules, layout,
 * bounds/clamp/overlap/spot inheritance, the flag rule (a pose is a transform), re-basing on anchor removal, reconfigure and
 * the chain round trip, and invertible group turns with an ottoman.
 */
import { describe, expect, it } from 'vitest';
import { rectangularRoomPolygon, type Composition, type CompositionModule, type PlacedItem, type RoomDocument } from '@keyif/scene-schema';
import {
  FREE_MAX_DISTANCE,
  FREE_MODULE_GAP,
  addFreeModule,
  applyCompositionLayout,
  changedCompositions,
  clampComposition,
  compositionBounds,
  compositionDimensions,
  compositionFreeModules,
  compositionFromChain,
  compositionIdentityOf,
  compositionIssues,
  compositionShapeReasons,
  compositionToChain,
  diffForReconfigure,
  findCompositionSpot,
  freeDistance,
  layoutComposition,
  modularMappingKey,
  moveComposition,
  moveFreeModule,
  moveFreeModuleTo,
  reanchorComposition,
  removeModule,
  rotateComposition,
  selfOverlaps,
  structuralCompositionIssues,
  withFreeModules,
  type ModuleTransform,
} from './compositions';
import { convexPolygonsOverlap, footprintCorners } from './geometry';
import {
  bagley,
  bagleyMapping,
  bagleyProducts,
  catalogOf,
  compositionOf,
  membersOf,
  moduleDef,
  productOf,
  revisionOf,
  sceneOf,
  straightModules,
} from './compositionTestKit';

const rev = revisionOf([...bagley.modules, moduleDef('footrest', 'OTTOMAN', 0.93, 0.93)], { presets: bagley.presets });
const mapping = new Map([...bagleyMapping, [modularMappingKey('footrest', 'dove'), { productId: productOf('footrest', 'dove'), variantId: null }]]);
const catalog = catalogOf({ 1: rev }, { mapping });
const room = (w = 8, d = 8): RoomDocument => ({
  schemaVersion: 1, source: 'CONFIGURATOR_RECT', originClass: 'C', floorPolygon: rectangularRoomPolygon(w, d),
  ceilingHeight: 3, openings: [], capturedObjects: [], raisedAreas: [], ceilingAreas: [],
});
const ottoman = (itemId = 'o1', pose = { x: 0.5, z: 1.6, rotationY: 0 }): CompositionModule => ({ itemId, moduleKey: 'footrest', pose });
/** laf-loveseat · armless-chair · raf-loveseat, plus `free`. */
const sofa = (free: CompositionModule[] = [ottoman()], extra: Partial<Composition> = {}) =>
  compositionOf([...straightModules(['laf-loveseat', 'armless-chair', 'raf-loveseat']), ...free], extra);
const sceneFor = (comp: Composition, guests: PlacedItem[] = []) => sceneOf([...membersOf(comp, rev, mapping), ...guests], [comp]);
const world = (comp: Composition, itemId: string): ModuleTransform => {
  const layout = layoutComposition(comp, rev);
  if (!layout.ok) throw new Error(layout.reasons.join(','));
  return layout.transforms.get(itemId)!;
};
const expectSame = (a: ModuleTransform, b: ModuleTransform, digits = 3) => {
  expect(a.x).toBeCloseTo(b.x, digits);
  expect(a.z).toBeCloseTo(b.z, digits);
  expect(Math.cos(a.rotationY)).toBeCloseTo(Math.cos(b.rotationY), 6);
  expect(Math.sin(a.rotationY)).toBeCloseTo(Math.sin(b.rotationY), 6);
};

describe('MOD-7 7b-1 structure (catalogue-free)', () => {
  it('a posed member off the path is valid', () => {
    expect(compositionShapeReasons(sofa())).toEqual([]);
    expect(structuralCompositionIssues(sceneFor(sofa()))).toEqual([]);
  });

  it('posed anchor / posed head / posed with attach / all posed / 3 posed / a join onto a posed member are `chain`', () => {
    const [m0, m1, m2] = straightModules(['laf-loveseat', 'armless-chair', 'raf-loveseat']) as [CompositionModule, CompositionModule, CompositionModule];
    const pose = { x: 0, z: 2, rotationY: 0 };
    const cases: Composition[] = [
      compositionOf([m0, m1, m2, ottoman()], { anchorItemId: 'o1' }),
      compositionOf([ottoman(), m0, m1, m2], { anchorItemId: 'm0' }),
      compositionOf([m0, m1, { ...m2, pose }]),
      compositionOf([ottoman('o1'), ottoman('o2')], { anchorItemId: 'o1' }),
      compositionOf([m0, m1, ottoman('o1'), ottoman('o2'), ottoman('o3')]),
      compositionOf([m0, ottoman(), { itemId: 'm1', moduleKey: 'armless-chair', attach: { toItemId: 'o1', toConnector: 'r', connector: 'l' } }]),
    ];
    for (const comp of cases) {
      expect(compositionShapeReasons(comp)).toContain('chain');
      expect(structuralCompositionIssues(sceneOf([], [comp])).some((i) => i.code === 'COMPOSITION_INVALID')).toBe(true);
    }
    // Two posed members are allowed.
    expect(compositionShapeReasons(compositionOf([m0, m1, ottoman('o1'), ottoman('o2', { x: -1, z: 1.6, rotationY: 0 })]))).toEqual([]);
  });
});

describe('MOD-7 7b-1 catalogue rule and layout', () => {
  it('def.free ⇔ pose, else COMPOSITION_INVALID reason `free`; free modules count toward maxModules', () => {
    const posedSeat = compositionOf([...straightModules(['laf-loveseat', 'armless-chair']), { itemId: 'x', moduleKey: 'armless-chair', pose: { x: 0, z: 2, rotationY: 0 } }]);
    expect(layoutComposition(posedSeat, rev)).toEqual({ ok: false, reasons: ['free'] });
    const unposed = compositionOf([{ itemId: 'f', moduleKey: 'footrest' }]);
    expect(layoutComposition(unposed, rev)).toEqual({ ok: false, reasons: ['free'] });
    const scene = sceneOf([], [posedSeat]);
    expect(compositionIssues(scene, catalog).find((i) => i.code === 'COMPOSITION_INVALID')?.details).toMatchObject({ reasons: 'free' });
    const tight = revisionOf(rev.modules, { rules: { maxModules: 3, openEnd: 'WARN' } });
    expect(layoutComposition(sofa(), tight)).toEqual({ ok: false, reasons: ['max-modules'] });
  });

  it('a posed member is placed at anchor ∘ pose, also under group rotation', () => {
    const comp = sofa([ottoman('o1', { x: 0, z: 1.5, rotationY: 0.25 })], { position: { x: 3, z: 3 }, rotationY: Math.PI / 2 });
    const t = world(comp, 'o1');
    expect(t.x).toBeCloseTo(4.5, 9);
    expect(t.z).toBeCloseTo(3, 9);
    expect(t.rotationY).toBeCloseTo(Math.PI / 2 + 0.25, 9);
  });

  it('bounds and clamp include the ottoman; compositionDimensions stays the sofa W×D', () => {
    const without = compositionBounds(sofa([]), rev)!.rect;
    const withIt = compositionBounds(sofa(), rev)!.rect;
    expect(withIt.maxZ).toBeGreaterThan(without.maxZ + 1);
    expect(compositionDimensions(sofa(), rev)).toEqual(compositionDimensions(sofa([]), rev));
    // The ottoman sticks out through the front wall at z = 5: the clamp pulls the whole group in.
    const clamped = clampComposition(sofa(undefined, { position: { x: 2, z: 4 } }), rev, room(8, 5), undefined, { snap: false });
    expect(clamped.ok).toBe(true);
    if (clamped.ok) expect(compositionBounds(clamped.comp, rev)!.rect.maxZ).toBeLessThanOrEqual(5 + 1e-6);
  });

  it('an ottoman overlapping a seat is COMPOSITION_SELF_OVERLAP (BLOCK); clear of it there is none', () => {
    const overlapping = sofa([ottoman('o1', { x: 0.3, z: 0.2, rotationY: 0 })]);
    expect(selfOverlaps(compositionBounds(overlapping, rev)!)).toContainEqual(['m0', 'o1']);
    expect(compositionIssues(sceneFor(overlapping), catalog)).toContainEqual(expect.objectContaining({ code: 'COMPOSITION_SELF_OVERLAP', severity: 'BLOCK' }));
    expect(compositionIssues(sceneFor(sofa()), catalog).map((i) => i.code)).not.toContain('COMPOSITION_SELF_OVERLAP');
  });

  it('findCompositionSpot keeps the ottoman clear of other items; guests ride the ottoman', () => {
    const comp = sofa();
    const o = world(comp, 'o1');
    const blocker: PlacedItem = { id: 'b', productId: 'blocker', variantId: null, assetVersion: 1, position: { x: o.x, y: 0, z: o.z }, rotationY: 0, anchor: 'FLOOR', origin: 'MANUAL' };
    const dims = new Map([...bagleyProducts(), ['blocker', { productId: 'blocker', width: 0.5, depth: 0.5, height: 0.5, anchorType: 'FLOOR' as const }]]);
    const rect = compositionBounds(comp, rev)!.rect;
    const start = { x: (rect.minX + rect.maxX) / 2, z: (rect.minZ + rect.maxZ) / 2 };
    const spot = findCompositionSpot(sceneOf([blocker]), room(), comp, rev, dims, start);
    expect(spot.ok).toBe(true);
    if (!spot.ok) return;
    const placed = moveComposition(comp, rev, { dx: spot.position.x - comp.position.x, dz: spot.position.z - comp.position.z });
    const blockerBox = footprintCorners({ cx: o.x, cz: o.z, width: 0.5, depth: 0.5, rotationY: 0 });
    expect(convexPolygonsOverlap(compositionBounds(placed, rev)!.members.get('o1')!.corners, blockerBox)).toBe(false);
    // The ottoman alone stood on the blocker: the group had to move away from the start.
    expect(Math.hypot(spot.position.x - comp.position.x, spot.position.z - comp.position.z)).toBeGreaterThan(0.05);

    const guest: PlacedItem = {
      id: 'g1', productId: 'lamp', variantId: null, assetVersion: 1, position: { x: o.x + 0.1, y: 0.4, z: o.z }, rotationY: 0,
      anchor: 'SURFACE', origin: 'MANUAL', parentItemId: 'o1',
    };
    const moved = moveComposition(comp, rev, { dx: 1, dz: 0.5 });
    const out = applyCompositionLayout({ ...sceneFor(comp, [guest]), compositions: [moved] }, comp.id, rev);
    expect(out.items.find((i) => i.id === 'g1')!.position.x).toBeCloseTo(o.x + 1.1, 9);
    const nudged = moveFreeModule(comp, 'o1', { x: 0.5, z: 2, rotationY: 0 });
    expect(nudged.ok).toBe(true);
    if (!nudged.ok) return;
    const out2 = applyCompositionLayout({ ...sceneFor(comp, [guest]), compositions: [nudged.comp] }, comp.id, rev);
    expect(out2.items.find((i) => i.id === 'g1')!.position.z).toBeCloseTo(o.z + 0.4, 9);
  });
});

describe('MOD-7 7b-1 the flag rule', () => {
  it('a pose change is a transform (no structural change), being free is identity', () => {
    const stored = sceneFor(sofa());
    const moved = moveFreeModule(sofa(), 'o1', { x: -0.8, z: 2, rotationY: 0.5 });
    if (!moved.ok) throw new Error(moved.reason);
    const next = sceneFor(moved.comp);
    expect(changedCompositions(stored, next)).toEqual([]);
    expect(compositionIdentityOf(moved.comp, next)).toBe(compositionIdentityOf(sofa(), stored));
    // Unchanged layout codes stay WARNING only while the transforms are unchanged: the pose is part of them.
    const overlapping = sofa([ottoman('o1', { x: 0.3, z: 0.2, rotationY: 0 })]);
    const added = sceneFor(sofa([]));
    expect(changedCompositions(added, sceneFor(sofa()))).toEqual(['c1']);
    expect(compositionIssues(sceneFor(overlapping), catalog).find((i) => i.code === 'COMPOSITION_SELF_OVERLAP')?.severity).toBe('BLOCK');
  });
});

describe('MOD-7 7b-1 helpers', () => {
  it('addFreeModule: default pose centred in front of the anchor run with a 0.25 m gap; limits', () => {
    const base = sofa([], { position: { x: 0, z: 0 } });
    const added = addFreeModule(base, rev, 'footrest', mapping, () => 'o1');
    expect(added.ok).toBe(true);
    if (!added.ok) return;
    const bounds = compositionBounds(base, rev)!;
    const pose = added.comp.modules.at(-1)!.pose!;
    expect(pose.x).toBeCloseTo((bounds.rect.minX + bounds.rect.maxX) / 2, 3);
    expect(pose.z).toBeCloseTo(bounds.rect.maxZ + FREE_MODULE_GAP + 0.93 / 2, 3);
    expect(pose.rotationY).toBe(0);
    expect(selfOverlaps(compositionBounds(added.comp, rev)!)).toEqual([]);
    expect(added.comp.modules.at(-1)).toMatchObject({ itemId: 'o1', moduleKey: 'footrest' });

    const two = addFreeModule(added.comp, rev, 'footrest', mapping, () => 'o2');
    expect(two.ok).toBe(true);
    if (two.ok) expect(addFreeModule(two.comp, rev, 'footrest', mapping, () => 'o3')).toEqual({ ok: false, reason: 'max-free' });
    expect(addFreeModule(base, rev, 'armless-chair', mapping, () => 'x')).toEqual({ ok: false, reason: 'not-free' });
    const tight = revisionOf(rev.modules, { rules: { maxModules: 3, openEnd: 'WARN' } });
    expect(addFreeModule(base, tight, 'footrest', mapping, () => 'x')).toEqual({ ok: false, reason: 'max-modules' });
    expect(addFreeModule(base, rev, 'footrest', bagleyMapping, () => 'x')).toEqual({ ok: false, reason: 'unmapped-module' });
  });

  it('moveFreeModule rounds to 1 mm and bounds to ±30 m; refuses joined members', () => {
    const moved = moveFreeModule(sofa(), 'o1', { x: 0.12345, z: 31, rotationY: 3 * Math.PI });
    expect(moved.ok && moved.comp.modules.at(-1)!.pose).toEqual({ x: 0.123, z: 30, rotationY: Math.PI });
    expect(moveFreeModule(sofa(), 'm1', { x: 0, z: 0, rotationY: 0 })).toEqual({ ok: false, reason: 'not-free' });
    expect(moveFreeModule(sofa(), 'o1', { x: Number.NaN, z: 0, rotationY: 0 })).toEqual({ ok: false, reason: 'pose' });
  });

  it('moveFreeModuleTo puts the member centre at a world point of a turned group and keeps its own turn (7b-3)', () => {
    const comp = sofa([ottoman('o1', { x: 0.5, z: 1.6, rotationY: 0.3 })], { position: { x: 2, z: 1.5 }, rotationY: 0.7 });
    const moved = moveFreeModuleTo(comp, 'o1', { x: 3.1, z: 3.4 });
    if (!moved.ok) throw new Error(moved.reason);
    expectSame(world(moved.comp, 'o1'), { x: 3.1, z: 3.4, rotationY: 1.0 });
    expect(moveFreeModuleTo(comp, 'm1', { x: 0, z: 0 })).toEqual({ ok: false, reason: 'not-free' });
    expect(moveFreeModuleTo(comp, 'nope', { x: 0, z: 0 })).toEqual({ ok: false, reason: 'unknown-module' });
    expect(moveFreeModuleTo(comp, 'o1', { x: Number.NaN, z: 0 })).toEqual({ ok: false, reason: 'pose' });
  });

  it('freeDistance measures the ottoman footprint from the joined members rectangle', () => {
    const base = sofa([], { position: { x: 0, z: 0 } });
    const added = addFreeModule(base, rev, 'footrest', mapping, () => 'o1');
    if (!added.ok) throw new Error(added.reason);
    expect(freeDistance(added.comp, rev, 'o1')).toBeCloseTo(FREE_MODULE_GAP, 3);
    const pose = added.comp.modules.at(-1)!.pose!;
    const far = moveFreeModule(added.comp, 'o1', { ...pose, z: pose.z + 1 });
    if (!far.ok) throw new Error(far.reason);
    expect(freeDistance(far.comp, rev, 'o1')).toBeCloseTo(FREE_MODULE_GAP + 1, 2);
    expect(freeDistance(far.comp, rev, 'nope')).toBe(Infinity);
    expect(FREE_MAX_DISTANCE).toBe(2);
  });

  it('removeModule: a free member just leaves; the last joined one stays; the head goes without leaving a posed modules[0]', () => {
    const gone = removeModule(sofa(), rev, 'o1');
    expect(gone.ok && gone.comp.modules.map((m) => m.itemId)).toEqual(['m0', 'm1', 'm2']);
    expect(removeModule(compositionOf([{ itemId: 'm0', moduleKey: 'armless-chair' }, ottoman()]), rev, 'm0')).toEqual({ ok: false, reason: 'last-module' });
    const reordered = compositionOf([{ itemId: 'm0', moduleKey: 'laf-loveseat' }, ottoman(), { itemId: 'm1', moduleKey: 'armless-chair', attach: { toItemId: 'm0', toConnector: 'r', connector: 'l' } }], { anchorItemId: 'm1' });
    const out = removeModule(reordered, rev, 'm0');
    expect(out.ok).toBe(true);
    if (out.ok) {
      expect(out.comp.modules[0]!.pose).toBeUndefined();
      expect(compositionShapeReasons(out.comp)).toEqual([]);
    }
  });

  it('the pose survives removing the anchor (re-based on the new anchor, nothing moves)', () => {
    const comp = sofa([ottoman('o1', { x: 0.7, z: 1.4, rotationY: 0.3 })], { position: { x: 2.5, z: 3.5 }, rotationY: 0.6 });
    const before = world(comp, 'o1');
    const out = removeModule(comp, rev, 'm0');
    expect(out.ok).toBe(true);
    if (!out.ok) return;
    expect(out.comp.anchorItemId).toBe('m1');
    expectSame(world(out.comp, 'o1'), before);
    expectSame(world(out.comp, 'm2'), world(comp, 'm2'), 9);
  });

  it('review: on a long sofa an ottoman far from the anchor (> 6 m) survives anchor removal unmoved (no silent clamp)', () => {
    // 8 armless sofas (~2.09 m each): the ottoman in front of the far end lies ~15 m from the head.
    const keys = Array.from({ length: 7 }, () => 'armless-sofa');
    const far = (() => {
      const draft = compositionOf(straightModules(keys));
      const layout = layoutComposition(draft, rev);
      if (!layout.ok) throw new Error(layout.reasons.join(','));
      return layout.transforms.get('m6')!.x;
    })();
    expect(far).toBeGreaterThan(6);
    const comp = compositionOf([...straightModules(keys), ottoman('o1', { x: far, z: 1.6, rotationY: 0 })], { position: { x: 1, z: 2 }, rotationY: 0.4 });
    const before = world(comp, 'o1');
    const out = removeModule(comp, rev, 'm0');
    expect(out.ok).toBe(true);
    if (out.ok) expectSame(world(out.comp, 'o1'), before);
  });

  it('reanchorComposition moves the anchor to a joined member without moving anything', () => {
    const comp = sofa(undefined, { position: { x: 2, z: 2 }, rotationY: 1.1 });
    const out = reanchorComposition(comp, rev, 'm2');
    expect(out.ok).toBe(true);
    if (!out.ok) return;
    for (const id of ['m0', 'm1', 'm2', 'o1']) expectSame(world(out.comp, id), world(comp, id));
    expect(reanchorComposition(comp, rev, 'o1')).toEqual({ ok: false, reason: 'free' });
  });

  it('compositionToChain leaves the ottoman out; compositionFreeModules + withFreeModules round-trip it', () => {
    const comp = sofa([ottoman('o1', { x: 0.7, z: 1.4, rotationY: 0.3 })], { anchorItemId: 'm1', position: { x: 2, z: 5 }, rotationY: -0.7 });
    const chain = compositionToChain(comp, rev)!;
    expect(chain.map((c) => c.moduleKey)).toEqual(['laf-loveseat', 'armless-chair', 'raf-loveseat']);
    const free = compositionFreeModules(comp, rev)!;
    expect(free).toHaveLength(1);
    let n = 0;
    const ids = () => `n${n++}`;
    const rebuilt = compositionFromChain(rev, chain, comp.finishKey, mapping, ids);
    if (!rebuilt.ok) throw new Error(rebuilt.reason);
    const withFree = withFreeModules(rebuilt.comp, rev, free, mapping, ids)!;
    expect(withFree.dropped).toEqual([]);
    expect(compositionFreeModules(withFree.comp, rev)).toEqual(free);
    expect(withFreeModules(rebuilt.comp, revisionOf(bagley.modules), free, mapping, ids)?.dropped).toEqual(['footrest']);
  });

  it('reconfigure keeps the ottoman (same id, same place) through diffForReconfigure and a re-anchor on the kept anchor', () => {
    const old = sofa([ottoman('o1', { x: 0.7, z: 1.4, rotationY: 0.3 })], { anchorItemId: 'm1', position: { x: 2, z: 5 }, rotationY: -0.7 });
    let n = 0;
    const ids = () => `n${n++}`;
    const rebuilt = compositionFromChain(rev, compositionToChain(old, rev)!, old.finishKey, mapping, ids);
    if (!rebuilt.ok) throw new Error(rebuilt.reason);
    const draft = withFreeModules(rebuilt.comp, rev, compositionFreeModules(old, rev)!, mapping, ids)!.comp;
    const diff = diffForReconfigure(old, { ...draft, systemId: old.systemId, systemRev: 1 });
    expect(diff.kept.sort()).toEqual(['m0', 'm1', 'm2', 'o1']);
    expect(diff.removed).toEqual([]);
    // The editor keeps the old anchor at its old transform (planReconfigure).
    const reanchored = reanchorComposition(diff.comp, rev, old.anchorItemId);
    if (!reanchored.ok) throw new Error(reanchored.reason);
    const applied: Composition = { ...reanchored.comp, position: old.position, rotationY: old.rotationY };
    for (const id of ['m0', 'm1', 'm2', 'o1']) expectSame(world(applied, id), world(old, id));
  });

  it('four quarter turns and +θ then −θ with an ottoman return every member exactly', () => {
    const comp = sofa([ottoman('o1', { x: 0.7, z: 1.4, rotationY: 0.3 })], { position: { x: 3.3, z: 2.9 }, rotationY: 0.4 });
    let quarter = comp;
    for (let i = 0; i < 4; i++) quarter = rotateComposition(quarter, rev, Math.PI / 2);
    const theta = (15 * Math.PI) / 180;
    const back = rotateComposition(rotateComposition(comp, rev, theta), rev, -theta);
    for (const out of [quarter, back]) {
      expect(out.modules).toEqual(comp.modules);
      for (const id of ['m0', 'm1', 'm2', 'o1']) expectSame(world(out, id), world(comp, id), 9);
    }
  });
});
