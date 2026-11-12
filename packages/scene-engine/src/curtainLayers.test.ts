/**
 * CV2-21 (21a): layered curtain rails. Scenes without `layers` are covered by the existing suites and goldens (unchanged); this file
 * pins the layered rules: standoffs, the `wallCentreDistance` callers, round-trips of a front-layer curtain, the ceiling minimum over
 * all tracks, the recess segments, role/auto order/prune/split/fold, the validation codes and the daylight rule.
 */
import { describe, expect, it } from 'vitest';
import {
  type CurtainRail,
  emptyScene,
  rectangularRoomPolygon,
  type PlacedItem,
  type RoomDocument,
  type SceneDocument,
} from '@keyif/scene-schema';
import {
  autoOrderLayer,
  changedRailLayers,
  curtainLayerRole,
  layerFoldScale,
  pruneCurtainLayers,
  shrinkCurtainLayers,
  splitLegacyStack,
  swapCurtainLayerSlots,
  pickCurtainFamilyMember,
  withCurtainInLayer,
  type CurtainLayerRole,
} from './curtainLayers';
import {
  CURTAIN_LAYER_PITCH,
  CURTAIN_RAIL_STANDOFF,
  curtainOnRail,
  effectiveLayers,
  layerOfCurtain,
  railForWindow,
  railHeight,
  railLayerStandoff,
  railLocalCeiling,
} from './curtainRails';
import { CURTAIN_LAYER_TRANSMISSION, resolveExterior, WINDOW_FILL_CURTAIN_FACTOR, windowFillLights } from './lighting';
import { reconcileOpeningBindings } from './openingBindings';
import { ceilingRailSegments } from './recessCeiling';
import { wallsOf } from './polygon';
import { type ProductDims, validateScene, wallCentreDistance } from './validation';
import { repairDetachedWallItems, reprojectWallItems } from './wallReproject';

// 4 x 3 room; wall 0 runs along z = 0 from x = 0 to 4, facing +z. One window at 1.4 .. 2.6.
const window1 = { id: 'w', wallIndex: 0, type: 'WINDOW' as const, width: 1.2, height: 1.2, sillHeight: 0.9, offset: 1.4, swing: 'NONE' as const };
const room: RoomDocument = {
  schemaVersion: 1,
  source: 'CONFIGURATOR_RECT',
  originClass: 'C',
  floorPolygon: rectangularRoomPolygon(4, 3),
  ceilingHeight: 2.7,
  openings: [window1],
  capturedObjects: [],
  raisedAreas: [],
  ceilingAreas: [],
};
const wall = wallsOf(room.floorPolygon)[0]!;
const base: CurtainRail = railForWindow(window1, wall, room, 'r'); // 1.25 .. 2.75, wall mount
const ceilingBase: CurtainRail = { ...base, mount: 'CEILING', height: 2.66 };

const dims = (depth: number, name?: string, extra: Partial<ProductDims> = {}): ProductDims => ({
  productId: 'p',
  width: 1.4,
  depth,
  height: 2.1,
  anchorType: 'WALL',
  categorySlug: 'perde',
  ...(name ? { name } : {}),
  ...extra,
});
const products = new Map<string, ProductDims>([
  ['tul', { ...dims(0.1, 'Kruşe tül', { productId: 'tul', curtainType: 'SHEER' }) }],
  ['fon', { ...dims(0.11, 'Kadife fon', { productId: 'fon', curtainType: 'DRAPE' }) }],
  ['black', { ...dims(0.05, 'Karartma', { productId: 'black', curtainType: 'BLACKOUT' }) }],
  ['chair', { productId: 'chair', width: 0.5, depth: 0.5, height: 0.9, anchorType: 'FLOOR', categorySlug: 'sandalye' }],
]);

const layered = (n: 1 | 2 | 3, slots: (string | undefined)[] = [], over: Partial<CurtainRail> = {}): CurtainRail => ({
  ...base,
  ...over,
  layers: Array.from({ length: n }, (_, k) => (slots[k] ? { itemId: slots[k] } : {})),
});
/** A curtain hung on layer `layer` of `rail` at `along`. */
const hung = (id: string, productId: string, rail: CurtainRail, layer: number, along = 2.0): PlacedItem => {
  const d = products.get(productId)!;
  const p = curtainOnRail(rail, wall, along, d.height, railHeight(rail, room), d.width, layer);
  return { id, productId, variantId: null, assetVersion: 1, position: { x: p.x, y: p.y, z: p.z }, rotationY: 0, anchor: 'WALL', wallIndex: 0, origin: 'MANUAL' };
};
const sceneOf = (rails: CurtainRail[], items: PlacedItem[]): SceneDocument => ({ ...emptyScene('room'), curtainRails: rails, items });
const issues = (s: SceneDocument, r: RoomDocument = room) => validateScene(r, s, products, { skipWalkway: true }).issues;
const codes = (s: SceneDocument, r: RoomDocument = room) => issues(s, r).map((i) => i.code);

describe('layer geometry', () => {
  it('layer 0 is exactly the legacy standoff, the pitch differs by mount', () => {
    expect(railLayerStandoff(base, 0)).toBe(CURTAIN_RAIL_STANDOFF);
    expect(railLayerStandoff({}, 0)).toBe(CURTAIN_RAIL_STANDOFF);
    expect(railLayerStandoff(base, 2)).toBeCloseTo(CURTAIN_RAIL_STANDOFF + 0.2);
    expect(railLayerStandoff(ceilingBase, 1)).toBeCloseTo(CURTAIN_RAIL_STANDOFF + 0.09);
    expect(railLayerStandoff(ceilingBase, 2)).toBeCloseTo(CURTAIN_RAIL_STANDOFF + 0.18);
    expect(CURTAIN_LAYER_PITCH).toEqual({ CEILING: 0.09, WALL: 0.1 });
  });

  it('a rail without layers is one legacy layer; layerOfCurtain reads the slot', () => {
    expect(effectiveLayers(base)).toEqual([{}]);
    const rail = layered(2, [undefined, 'a']);
    expect(layerOfCurtain(sceneOf([rail], []), 'r', 'a')).toBe(1);
    expect(layerOfCurtain(sceneOf([rail], []), 'r', 'zz')).toBeNull();
    expect(layerOfCurtain(sceneOf([base], []), 'r', 'a')).toBeNull();
  });

  it('curtainOnRail: no layer argument is byte-identical to layer 0, higher layers move into the room', () => {
    const legacy = curtainOnRail(base, wall, 2, 2.1);
    expect(curtainOnRail(base, wall, 2, 2.1, base.height, 0, 0)).toEqual(legacy);
    expect(legacy.z).toBe(CURTAIN_RAIL_STANDOFF);
    expect(curtainOnRail(layered(3), wall, 2, 2.1, base.height, 0, 2).z).toBeCloseTo(CURTAIN_RAIL_STANDOFF + 0.2);
  });

  it('wallCentreDistance: legacy, slot line, unassigned at layer 0, off rail, other items', () => {
    const rail = layered(3, ['a', 'b']);
    const s = sceneOf([rail], []);
    const curtain = { depth: 0.1, categorySlug: 'perde' };
    expect(wallCentreDistance(curtain, sceneOf([base], []), { id: 'a', wallIndex: 0 }, 2)).toBe(CURTAIN_RAIL_STANDOFF);
    expect(wallCentreDistance(curtain, s, { id: 'a', wallIndex: 0 }, 2)).toBe(CURTAIN_RAIL_STANDOFF);
    expect(wallCentreDistance(curtain, s, { id: 'b', wallIndex: 0 }, 2)).toBeCloseTo(CURTAIN_RAIL_STANDOFF + 0.1);
    expect(wallCentreDistance(curtain, s, { id: 'loose', wallIndex: 0 }, 2)).toBe(CURTAIN_RAIL_STANDOFF);
    expect(wallCentreDistance(curtain, s, { id: 'b', wallIndex: 0 }, 3.9)).toBe(0.05);
    expect(wallCentreDistance({ depth: 0.4, categorySlug: 'sandalye' }, s, { id: 'b', wallIndex: 0 }, 2)).toBe(0.2);
  });
});

describe('round-trips: a front-layer curtain keeps its pose', () => {
  const rail = layered(2, ['back', 'front']);
  const items = [hung('back', 'tul', rail, 0), hung('front', 'fon', rail, 1)];
  const scene = sceneOf([rail], items);
  const pose = (s: SceneDocument, id: string) => s.items.find((i) => i.id === id)!.position;
  const same = (s: SceneDocument) => {
    for (const id of ['back', 'front']) {
      expect(pose(s, id).x).toBeCloseTo(pose(scene, id).x, 9);
      expect(pose(s, id).z).toBeCloseTo(pose(scene, id).z, 9);
    }
  };

  it('validates clean on its own lines (no detached warning, no layer issue)', () => {
    const c = codes(scene);
    expect(c).not.toContain('WALL_ITEM_DETACHED');
    expect(c).not.toContain('CURTAIN_NOT_ON_RAIL');
    expect(c.filter((code) => code.startsWith('CURTAIN_LAYER'))).toEqual([]);
  });

  it('a curtain on the wrong line is detached: the front curtain on layer 0 line', () => {
    const bad = sceneOf([rail], [hung('back', 'tul', rail, 0), hung('front', 'fon', rail, 0)]);
    expect(codes(bad)).toContain('WALL_ITEM_DETACHED');
  });

  it('load: repairDetachedWallItems leaves both curtains where they hang (same scene object)', () => {
    expect(repairDetachedWallItems(room, scene, products)).toBe(scene);
  });

  it('load: a curtain pulled flush is repaired to ITS layer line, not the legacy one', () => {
    const flush: SceneDocument = { ...scene, items: scene.items.map((i) => (i.id === 'front' ? { ...i, position: { ...i.position, z: 0.06 } } : i)) };
    const fixed = repairDetachedWallItems(room, flush, products);
    expect(pose(fixed, 'front').z).toBeCloseTo(CURTAIN_RAIL_STANDOFF + 0.1, 9);
  });

  it('reprojectWallItems after a wall-length change keeps the layer line (z unchanged within 1e-9)', () => {
    const wider: RoomDocument = { ...room, floorPolygon: rectangularRoomPolygon(5, 3) };
    const out = reprojectWallItems(room, wider, scene, products);
    for (const id of ['back', 'front']) expect(pose(out, id).z).toBeCloseTo(pose(scene, id).z, 9);
  });

  it('reprojectWallItems with only the ceiling changed keeps the layer line', () => {
    const taller: RoomDocument = { ...room, ceilingHeight: 3 };
    const out = reprojectWallItems(room, taller, scene, products);
    same(out);
  });

  it('the opening fan-out (reconcile) moves along the wall and keeps layers and z', () => {
    const moved: RoomDocument = { ...room, openings: [{ ...window1, offset: 1.9 }] };
    const { scene: out } = reconcileOpeningBindings(room, moved, scene, products);
    expect(out.curtainRails![0]!.layers).toEqual(rail.layers);
    for (const id of ['back', 'front']) {
      expect(pose(out, id).z).toBeCloseTo(pose(scene, id).z, 9);
      expect(pose(out, id).x).toBeCloseTo(pose(scene, id).x + 0.5, 6);
    }
    expect(codes(out, moved)).not.toContain('WALL_ITEM_DETACHED');
  });
});

describe('ceiling: one profile, one height', () => {
  // A dropped area (0.3 m) only under the FRONT track line (z 0.265 .. 3): between the 0.22 and 0.31 lines.
  const dropped: RoomDocument = { ...room, ceilingAreas: [{ id: 'a', x: 0, z: 0.265, width: 4, depth: 2.7, elevation: 0.3 }] };
  it('1 to 2 layers lowers railHeight by the drop and 2 to 1 restores it', () => {
    const one = railHeight(ceilingBase, dropped);
    const two = railHeight({ ...ceilingBase, layers: [{}, {}] }, dropped);
    expect(one).toBeCloseTo(2.66);
    expect(two).toBeCloseTo(2.36);
    expect(railHeight({ ...ceilingBase, layers: [{}] }, dropped)).toBeCloseTo(one);
    expect(railLocalCeiling({ ...ceilingBase, layers: [{}, {}] }, dropped)).toBeCloseTo(2.4);
  });
  it('without a drop the layers change nothing, and a legacy rail samples the single line', () => {
    expect(railHeight({ ...ceilingBase, layers: [{}, {}, {}] }, room)).toBeCloseTo(railHeight(ceilingBase, room), 12);
  });
  it('the back curtain moves down with the rod (same shift)', () => {
    const rod1 = railHeight(ceilingBase, dropped);
    const rod2 = railHeight({ ...ceilingBase, layers: [{}, {}] }, dropped);
    const y1 = curtainOnRail(ceilingBase, wall, 2, 2.1, rod1, 1.4).y;
    const y2 = curtainOnRail({ ...ceilingBase, layers: [{}, {}] }, wall, 2, 2.1, rod2, 1.4).y;
    expect(y1 - y2).toBeCloseTo(rod1 - rod2, 9);
  });
});

describe('recessed ceiling: one segment per layer track (R2)', () => {
  it('a legacy ceiling rail has one track, a 3 layer rail three at the layer lines; wall rails none', () => {
    const segs = (rails: CurtainRail[]) => ceilingRailSegments(room, { curtainRails: rails });
    expect(segs([ceilingBase])).toHaveLength(1);
    expect(segs([{ ...ceilingBase, layers: [{}] }])).toHaveLength(1);
    const three = segs([{ ...ceilingBase, layers: [{}, {}, {}] }]);
    expect(three.map((s) => s.layer)).toEqual([0, 1, 2]);
    expect(three.map((s) => s.segment[0][1])).toEqual([0.22, 0.22 + 0.09, 0.22 + 0.18].map((z) => expect.closeTo(z, 9)));
    expect(segs([layered(3)])).toHaveLength(0);
  });
});

describe('role, auto order, prune, split, fold, flag change', () => {
  it('curtainLayerRole: the type first, the name only for an untyped product', () => {
    expect(curtainLayerRole({ curtainType: 'DRAPE', name: 'Tül perde' })).toBe('DRAPE');
    expect(curtainLayerRole({ curtainType: null, name: 'Kruşe Tül 200' })).toBe('SHEER');
    expect(curtainLayerRole({ name: 'Sheer voile' })).toBe('SHEER');
    expect(curtainLayerRole({ slug: 'keten-vual-perde' })).toBe('SHEER');
    expect(curtainLayerRole({ name: 'Blackout perde' })).toBe('BLACKOUT');
    expect(curtainLayerRole({ name: 'Karartma perde' })).toBe('BLACKOUT');
    expect(curtainLayerRole({ name: 'Keten fon' })).toBe('DRAPE');
    expect(curtainLayerRole({ name: 'Stulle perde' })).toBe('DRAPE');
    expect(curtainLayerRole(undefined)).toBe('DRAPE');
  });

  const occupied = (roles: Record<string, CurtainLayerRole>) => (id: string) => roles[id] ?? null;
  it('auto order: sheer back, drape front, blackout between when three are free', () => {
    const empty3 = layered(3);
    expect(autoOrderLayer(empty3, 'SHEER', occupied({}))).toBe(0);
    expect(autoOrderLayer(empty3, 'DRAPE', occupied({}))).toBe(2);
    expect(autoOrderLayer(empty3, 'BLACKOUT', occupied({}))).toBe(1);
    expect(autoOrderLayer(layered(2), 'SHEER', occupied({}))).toBe(0);
    expect(autoOrderLayer(layered(2), 'DRAPE', occupied({}))).toBe(1);
  });
  it('auto order keeps the rail in rank order and never stacks on a full rail', () => {
    const r = layered(3, ['t']);
    expect(autoOrderLayer(r, 'DRAPE', occupied({ t: 'SHEER' }))).toBe(2);
    expect(autoOrderLayer(r, 'BLACKOUT', occupied({ t: 'SHEER' }))).toBe(2);
    expect(autoOrderLayer(layered(3, [undefined, undefined, 'f']), 'SHEER', occupied({ f: 'DRAPE' }))).toBe(0);
    expect(autoOrderLayer(layered(3, [undefined, undefined, 'f']), 'BLACKOUT', occupied({ f: 'DRAPE' }))).toBe(1);
    const full = layered(2, ['t', 'f']);
    expect(autoOrderLayer(full, 'SHEER', occupied({ t: 'SHEER', f: 'DRAPE' }))).toBeNull();
    // A dangling id is a free slot.
    expect(autoOrderLayer(full, 'SHEER', occupied({ f: 'DRAPE' }))).toBe(0);
  });
  it('withCurtainInLayer sets one slot on a copy', () => {
    const r = layered(2);
    const next = withCurtainInLayer(r, 1, 'x');
    expect(next.layers).toEqual([{}, { itemId: 'x' }]);
    expect(r.layers).toEqual([{}, {}]);
  });

  it('pruneCurtainLayers drops the open fraction with the curtain, and removing open or the item is not a flag change', () => {
    const rail = layered(2, ['gone', 'ok']);
    const withOpen: CurtainRail = { ...rail, layers: [{ itemId: 'gone', open: 1 }, { itemId: 'ok', open: 0.5 }] };
    const s = sceneOf([withOpen], [hung('ok', 'tul', withOpen, 1)]);
    const out = pruneCurtainLayers(s, products, (_i, slug) => slug === 'perde');
    expect(out.curtainRails![0]!.layers).toEqual([{}, { itemId: 'ok', open: 0.5 }]);
    expect(changedRailLayers([withOpen], out.curtainRails)).toBe(false);
  });

  it('pruneCurtainLayers clears missing and non-curtain slots, keeps unknown products, and is the same object when clean', () => {
    const rail = layered(3, ['gone', 'chair1', 'ok']);
    const s = sceneOf([rail], [
      { ...hung('ok', 'tul', rail, 2) },
      { id: 'chair1', productId: 'chair', variantId: null, assetVersion: 1, position: { x: 1, y: 0, z: 1 }, rotationY: 0, anchor: 'FLOOR', origin: 'MANUAL' },
    ]);
    const isCurtain = (_item: PlacedItem, slug: string | undefined) => slug === 'perde';
    const out = pruneCurtainLayers(s, products, isCurtain);
    expect(out.curtainRails![0]!.layers).toEqual([{}, {}, { itemId: 'ok' }]);
    expect(pruneCurtainLayers(out, products, isCurtain)).toBe(out);
    const unknown = sceneOf([layered(1, ['ghost'])], [{ ...hung('ghost', 'tul', base, 0), productId: 'not-loaded' }]);
    expect(pruneCurtainLayers(unknown, products, isCurtain)).toBe(unknown);
    const legacy = sceneOf([base], []);
    expect(pruneCurtainLayers(legacy, products, isCurtain)).toBe(legacy);
  });

  const c = (id: string, along: number, role: CurtainLayerRole, name = id, width = 1.4) => ({ id, along, width, role, name });
  it('splitLegacyStack orders SHEER back, BLACKOUT middle, DRAPE front and leaves the side-by-side curtain alone (O5)', () => {
    const split = splitLegacyStack(base, [c('fon', 2, 'DRAPE'), c('tul', 2.05, 'SHEER'), c('black', 1.95, 'BLACKOUT'), c('beside', 3.9, 'DRAPE', 'beside', 0.4)]);
    expect(split).toEqual({
      layers: [{ itemId: 'tul' }, { itemId: 'black' }, { itemId: 'fon' }],
      assigned: ['tul', 'black', 'fon'],
      unassigned: ['beside'],
    });
  });
  it('splitLegacyStack: a tül + fon stack next to a separate curtain gives two layers', () => {
    const split = splitLegacyStack(base, [c('tul', 1.6, 'SHEER', 'a', 0.8), c('fon', 1.7, 'DRAPE', 'b', 0.8), c('solo', 2.7, 'DRAPE', 'c', 0.3)]);
    expect(split!.layers).toEqual([{ itemId: 'tul' }, { itemId: 'fon' }]);
    expect(split!.unassigned).toEqual(['solo']);
  });
  it('splitLegacyStack: more than 3 leaves the extras unassigned, ties by name; no stack or existing layers gives null', () => {
    const four = splitLegacyStack(base, [c('a', 2, 'DRAPE', 'a'), c('b', 2, 'DRAPE', 'b'), c('c', 2, 'DRAPE', 'c'), c('d', 2, 'DRAPE', 'd')]);
    expect(four!.assigned).toEqual(['a', 'b', 'c']);
    expect(four!.unassigned).toEqual(['d']);
    expect(splitLegacyStack(base, [c('a', 1.5, 'DRAPE', 'a', 0.5), c('b', 3, 'DRAPE', 'b', 0.5)])).toBeNull();
    expect(splitLegacyStack(layered(2), [c('a', 2, 'DRAPE'), c('b', 2, 'SHEER')])).toBeNull();
  });

  it('layerFoldScale reproduces the spec examples and flags a residual overlap (O3)', () => {
    const ceiling = layerFoldScale({ mount: 'CEILING' }, [0.1, 0.13]);
    expect(ceiling.scale).toBeCloseTo(0.696, 2);
    expect(ceiling.tight).toBe(false);
    expect(layerFoldScale({ mount: 'WALL' }, [0.1, 0.13]).scale).toBeCloseTo(0.783, 2);
    const worst = layerFoldScale({ mount: 'CEILING' }, [0.128, 0.135]);
    expect(worst.scale).toBeCloseTo(0.608, 2);
    expect(worst.tight).toBe(false);
    const thick = layerFoldScale({ mount: 'CEILING' }, [0.16, 0.16]);
    expect(thick.scale).toBe(0.6);
    expect(thick.raw).toBeLessThan(0.6);
    expect(thick.tight).toBe(true);
    expect(layerFoldScale({ mount: 'WALL' }, [0.1, null, 0.1]).scale).toBeCloseTo(1, 5);
    expect(layerFoldScale({ mount: 'WALL' }, [0.13])).toEqual({ scale: 1, raw: 1, tight: false });
    expect(layerFoldScale({ mount: 'WALL' }, [])).toEqual({ scale: 1, raw: 1, tight: false });
  });

  it('changedRailLayers: new, grown, newly named, swapped and open are flag changes; removals and unchanged are not', () => {
    const stored: CurtainRail[] = [layered(2, ['a', 'b'])];
    expect(changedRailLayers(stored, stored)).toBe(false);
    expect(changedRailLayers(undefined, [base])).toBe(false);
    expect(changedRailLayers(undefined, [layered(1)])).toBe(true);
    expect(changedRailLayers([base], [layered(1)])).toBe(true);
    expect(changedRailLayers(stored, [layered(3, ['a', 'b'])])).toBe(true);
    expect(changedRailLayers(stored, [layered(2, ['b', 'a'])])).toBe(true);
    expect(changedRailLayers(stored, [layered(2, ['a', 'c'])])).toBe(true);
    expect(changedRailLayers([layered(2, ['a'])], [layered(2, ['a', 'b'])])).toBe(true);
    expect(changedRailLayers(stored, [{ ...base, layers: [{ itemId: 'a', open: 0.5 }, { itemId: 'b' }] }])).toBe(true);
    // Compaction ([{a},{},{b}] to [{a},{b}]) moves b into a slot that did not name it: gated.
    expect(changedRailLayers([layered(3, ['a', undefined, 'b'])], [layered(2, ['a', 'b'])])).toBe(true);
    // Removal-only.
    expect(changedRailLayers(stored, [layered(2, ['a'])])).toBe(false);
    expect(changedRailLayers(stored, [layered(1, ['a'])])).toBe(false);
    expect(changedRailLayers(stored, [base])).toBe(false);
    expect(changedRailLayers(stored, [])).toBe(false);
    expect(changedRailLayers(stored, undefined)).toBe(false);
    expect(changedRailLayers([{ ...base, layers: [{ itemId: 'a', open: 0.5 }] }], [layered(1, ['a'])])).toBe(false);
  });
});

describe('validation codes', () => {
  const rail = layered(2, ['back', 'front']);
  const items = [hung('back', 'tul', rail, 0), hung('front', 'fon', rail, 1)];
  const find = (s: SceneDocument, code: string) => issues(s).filter((i) => i.code === code);

  it('a layered rail with both curtains on their slots has no layer issue', () => {
    expect(codes(sceneOf([rail], items)).filter((c) => c.startsWith('CURTAIN_LAYER'))).toEqual([]);
  });

  it('CURTAIN_LAYER_DUPLICATE (BLOCK): one item id in slots of two rails', () => {
    const other = layered(1, ['back'], { id: 'r2', offset: 3.0, length: 0.8 });
    const dup = find(sceneOf([rail, other], items), 'CURTAIN_LAYER_DUPLICATE');
    expect(dup).toHaveLength(1);
    expect(dup[0]).toMatchObject({ severity: 'BLOCK', itemIds: ['back'] });
  });

  it('CURTAIN_LAYER_STALE (WARNING): missing item, non-curtain item, curtain off the rail; mutate each', () => {
    const missing = find(sceneOf([layered(2, ['back', 'gone'])], [items[0]!]), 'CURTAIN_LAYER_STALE');
    expect(missing).toMatchObject([{ severity: 'WARNING', details: { layer: 1, reason: 'missing' } }]);
    const chair: PlacedItem = { id: 'chair1', productId: 'chair', variantId: null, assetVersion: 1, position: { x: 1, y: 0, z: 1 }, rotationY: 0, anchor: 'FLOOR', origin: 'MANUAL' };
    expect(find(sceneOf([layered(2, ['back', 'chair1'])], [items[0]!, chair]), 'CURTAIN_LAYER_STALE')).toMatchObject([{ details: { reason: 'not-a-curtain' } }]);
    const away = { ...items[1]!, position: { ...items[1]!.position, x: 3.8 } };
    expect(find(sceneOf([rail], [items[0]!, away]), 'CURTAIN_LAYER_STALE')).toMatchObject([{ details: { layer: 1, reason: 'off-rail' } }]);
  });

  it('CURTAIN_LAYER_UNASSIGNED (WARNING): overlapping the slot 0 curtain only; one beside it is silent (O5)', () => {
    const lone = layered(2, ['back']);
    const overlapping = hung('loose', 'fon', lone, 0, 2.2);
    const unassigned = find(sceneOf([lone], [hung('back', 'tul', lone, 0), overlapping]), 'CURTAIN_LAYER_UNASSIGNED');
    expect(unassigned).toMatchObject([{ severity: 'WARNING', itemIds: ['loose'] }]);
    const wideRail = layered(2, ['back'], { offset: 0.2, length: 3.6 });
    const narrow = (id: string, along: number): PlacedItem => hung(id, 'tul', wideRail, 0, along);
    const beside = sceneOf([wideRail], [narrow('back', 0.95), narrow('loose', 3.05)]);
    // Widths 1.4: 0.95 spans .25..1.65, 3.05 spans 2.35..3.75: no overlap.
    expect(find(beside, 'CURTAIN_LAYER_UNASSIGNED')).toEqual([]);
    expect(find(sceneOf([rail], items), 'CURTAIN_LAYER_UNASSIGNED')).toEqual([]);
  });

  it('CURTAIN_LAYER_TIGHT (WARNING): too deep for the pitch; none for the normal pair', () => {
    const thick = new Map(products);
    thick.set('tul', { ...products.get('tul')!, depth: 0.2 });
    thick.set('fon', { ...products.get('fon')!, depth: 0.2 });
    const tight = validateScene(room, sceneOf([rail], items), thick, { skipWalkway: true }).issues.filter((i) => i.code === 'CURTAIN_LAYER_TIGHT');
    expect(tight).toMatchObject([{ severity: 'WARNING', itemIds: ['back', 'front'] }]);
    expect(find(sceneOf([rail], items), 'CURTAIN_LAYER_TIGHT')).toEqual([]);
  });

  it('saved legacy content (no layers) never gets a layer code, whatever its curtains', () => {
    const legacy = sceneOf([base], [hung('a', 'tul', base, 0), hung('b', 'fon', base, 0)]);
    expect(codes(legacy).filter((c) => c.startsWith('CURTAIN_LAYER'))).toEqual([]);
  });
});

describe('daylight over layers (R4)', () => {
  const sun = resolveExterior({ preset: 'DAYLIGHT', exterior: { azimuth: 0, elevation: 45, intensity: 1, colorTemp: 3000 } });
  const widths = new Map([['back', 1.4], ['front', 1.4], ['side', 1.4]]);
  const intensityOf = (s: SceneDocument, roles: Record<string, CurtainLayerRole> = {}) =>
    windowFillLights(room, s, sun, { max: 4, curtains: widths, curtainRoles: new Map(Object.entries(roles)) })[0]!.intensity;
  const bare = windowFillLights(room, sceneOf([], []), sun, { max: 4 })[0]!.intensity;
  const ratio = (s: SceneDocument, roles?: Record<string, CurtainLayerRole>) => intensityOf(s, roles) / bare;

  it('a legacy rail stays exactly 0.35 for a tül, a fon and two side by side', () => {
    const legacy = (ids: string[]) => sceneOf([base], ids.map((id, k) => hung(id, 'tul', base, 0, 1.8 + k * 0.4)));
    expect(ratio(legacy(['back']), { back: 'SHEER' })).toBeCloseTo(WINDOW_FILL_CURTAIN_FACTOR, 12);
    expect(ratio(legacy(['back']), { back: 'BLACKOUT' })).toBeCloseTo(WINDOW_FILL_CURTAIN_FACTOR, 12);
    expect(ratio(legacy(['back', 'front']), { back: 'SHEER', front: 'DRAPE' })).toBeCloseTo(WINDOW_FILL_CURTAIN_FACTOR, 12);
    expect(intensityOf(legacy(['back']))).toBe(bare * WINDOW_FILL_CURTAIN_FACTOR);
  });

  it('layered: a single drape is 0.35, SHEER + DRAPE is 0.2625, BLACKOUT is 0.08', () => {
    const one = layered(2, ['back']);
    expect(ratio(sceneOf([one], [hung('back', 'fon', one, 0)]), { back: 'DRAPE' })).toBeCloseTo(0.35, 12);
    const two = layered(2, ['back', 'front']);
    const s = sceneOf([two], [hung('back', 'tul', two, 0), hung('front', 'fon', two, 1)]);
    expect(ratio(s, { back: 'SHEER', front: 'DRAPE' })).toBeCloseTo(0.75 * 0.35, 12);
    expect(ratio(s, { back: 'SHEER', front: 'DRAPE' })).toBeCloseTo(0.2625, 12);
    const black = layered(1, ['back']);
    expect(ratio(sceneOf([black], [hung('back', 'black', black, 0)]), { back: 'BLACKOUT' })).toBeCloseTo(CURTAIN_LAYER_TRANSMISSION.BLACKOUT, 12);
  });

  it('layered: two curtains in one layer (an unassigned one beside) combine by coverage, never multiplied', () => {
    const rail = layered(2, ['back']);
    const s = sceneOf([rail], [hung('back', 'fon', rail, 0, 1.8), hung('side', 'fon', rail, 0, 2.2)]);
    expect(ratio(s, { back: 'DRAPE', side: 'DRAPE' })).toBeCloseTo(0.35, 12);
  });

  it('open fraction lets light through: open 1 leaves 1 - 0.25 * 0.65, and the product is clamped at 0.05', () => {
    const rail: CurtainRail = { ...base, layers: [{ itemId: 'back', open: 1 }, { itemId: 'front', open: 0.5 }] };
    const s = sceneOf([rail], [hung('back', 'tul', rail, 0), hung('front', 'black', rail, 1)]);
    const expected = (1 - 0.25 * (1 - 0.75)) * (1 - 0.625 * (1 - 0.08));
    expect(ratio(s, { back: 'SHEER', front: 'BLACKOUT' })).toBeCloseTo(Math.max(0.05, expected), 12);
    const dark: CurtainRail = { ...base, layers: [{ itemId: 'back' }, { itemId: 'front' }, { itemId: 'side' }] };
    const d = sceneOf([dark], [hung('back', 'black', dark, 0), hung('front', 'black', dark, 1), hung('side', 'black', dark, 2)]);
    expect(ratio(d, { back: 'BLACKOUT', front: 'BLACKOUT', side: 'BLACKOUT' })).toBeCloseTo(0.05, 12);
  });

  it('an uncovered window and a layered rail with no curtain are unchanged', () => {
    expect(ratio(sceneOf([layered(2)], []))).toBe(1);
  });
});

describe('CV2-21c layer helpers', () => {
  it('shrinkCurtainLayers compacts into free lower layers first and reports what cannot move', () => {
    const l = (...ids: (string | undefined)[]) => ids.map((itemId) => (itemId ? { itemId } : {}));
    expect(shrinkCurtainLayers(l('a', undefined, 'b'), 2)).toEqual({ layers: l('a', 'b'), removed: [] });
    expect(shrinkCurtainLayers(l('a', 'b', 'c'), 2)).toEqual({ layers: l('a', 'b'), removed: ['c'] });
    expect(shrinkCurtainLayers(l('a', 'b', 'c'), 1)).toEqual({ layers: l('a'), removed: ['b', 'c'] });
    expect(shrinkCurtainLayers(l(undefined, undefined, 'c'), 1)).toEqual({ layers: l('c'), removed: [] });
    expect(shrinkCurtainLayers(l('a', 'b'), 3).layers).toEqual(l('a', 'b'));
    expect(shrinkCurtainLayers([{ itemId: 'a' }, {}, { itemId: 'b', open: 0.5 }], 2).layers).toEqual([{ itemId: 'a' }, { itemId: 'b', open: 0.5 }]);
  });

  it('swapCurtainLayerSlots exchanges two slots, an empty one included, on a copy', () => {
    const src = [{ itemId: 'a' }, {}, { itemId: 'c' }];
    expect(swapCurtainLayerSlots(src, 0, 1)).toEqual([{}, { itemId: 'a' }, { itemId: 'c' }]);
    expect(swapCurtainLayerSlots(src, 0, 2)).toEqual([{ itemId: 'c' }, {}, { itemId: 'a' }]);
    expect(swapCurtainLayerSlots(src, 1, 1)).toEqual(src);
    expect(swapCurtainLayerSlots(src, 0, 5)).toEqual(src);
    expect(src[0]).toEqual({ itemId: 'a' });
  });

  it('pickCurtainFamilyMember: largest width up to span + 0.05, else the smallest (1.5 m -> 140, 2.1 m -> 200)', () => {
    const family = [{ id: '280', width: 2.8 }, { id: '140', width: 1.4 }, { id: '200', width: 2.0 }];
    expect(pickCurtainFamilyMember(family, 1.5)!.id).toBe('140');
    expect(pickCurtainFamilyMember(family, 2.1)!.id).toBe('200');
    expect(pickCurtainFamilyMember(family, 2.0)!.id).toBe('200');
    expect(pickCurtainFamilyMember(family, 3.5)!.id).toBe('280');
    expect(pickCurtainFamilyMember(family, 0.8)!.id).toBe('140');
    expect(pickCurtainFamilyMember([], 1)).toBeUndefined();
    // A tie keeps the first (the picked product), whatever the order of the rest; the smallest-fallback tie too.
    const tie = [{ id: 'picked', width: 1.4 }, { id: 'sibling', width: 1.4 }, { id: '200', width: 2.0 }];
    expect(pickCurtainFamilyMember(tie, 1.5)!.id).toBe('picked');
    expect(pickCurtainFamilyMember([{ id: 'x', width: 2 }, { id: 'picked', width: 1.4 }, { id: 'y', width: 1.4 }], 1.0)!.id).toBe('picked');
  });
});
