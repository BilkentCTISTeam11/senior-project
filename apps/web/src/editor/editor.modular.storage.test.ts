import { beforeEach, describe, expect, it } from 'vitest';
import {
  MODULAR_WALL_CLEARANCE,
  SNAP_INSET,
  clampComposition,
  compositionBounds,
  defaultConnectors,
  findCompositionSpot,
  layoutComposition,
  modularCatalogOf,
  presetToComposition,
  type ModularCatalogEntry,
} from '@keyif/scene-engine';
import {
  ModularSystemRevPayloadSchema,
  rectangularRoomPolygon,
  type Composition,
  type ModularModuleType,
  type RoomDocument,
  type Vec2,
} from '@keyif/scene-schema';
import { counterIds } from '../configurator/modular.logic';
import { dimsOf } from './editor.store';
import { product, room as baseRoom, state } from './recessTestKit';
import { SYSTEM_ID, allProducts, issueCodes, loadGroup, presetDraft, rev as sofaRev, storedGroup } from './modularStore.fixtures';

/**
 * MOD-9b (spec MOD-9 §8.3): `addComposition` of a STORAGE system stands the new group with its back to the nearest wall that
 * has room; when no wall works, today's free-spot placement. Sofas keep today's path.
 */
const STORAGE_ID = '1c2d3e4f-5a6b-4c7d-8e9f-0a1b2c3d4e5f';
const unit = (key: string, moduleType: ModularModuleType, w: number, d: number) => ({
  key, moduleType, labelTr: key, labelEn: key, footprint: { w, d }, connectors: defaultConnectors(moduleType, { w, d }),
});
const payload = ModularSystemRevPayloadSchema.parse({
  payloadVersion: 1,
  modules: [unit('cx1', 'UNIT', 0.415, 0.29), unit('cx3', 'UNIT', 0.414, 0.29), unit('cx3c', 'CORNER_UNIT', 0.29, 0.29)],
  finishes: [{ key: 'brown', labelTr: 'Kahve', labelEn: 'Brown' }],
  presets: [
    { key: 'run', labelTr: 'Düz', shape: 'STRAIGHT', chain: ['cx3', 'cx1', 'cx3'] },
    { key: 'l', labelTr: 'L', shape: 'L_RIGHT', chain: ['cx3', 'cx3c', 'cx1'] },
  ],
  rules: { maxModules: 8, openEnd: 'ALLOW' },
});
const HEIGHTS: Record<string, number> = { cx1: 0.305, cx3: 0.876, cx3c: 0.872 };
const products = payload.modules.map((m) =>
  product(`p-${m.key}`, { anchorType: 'FLOOR', width: m.footprint.w, depth: m.footprint.d, height: HEIGHTS[m.key]!, categorySlug: 'kitaplik' }),
);
const entry: ModularCatalogEntry = modularCatalogOf({
  systems: [{ id: STORAGE_ID, status: 'ACTIVE', kind: 'STORAGE', vendorId: 'vendor', currentRev: 1 }],
  revisions: [{ systemId: STORAGE_ID, rev: 1, payload }],
  mapping: payload.modules.map((m) => ({ systemId: STORAGE_ID, moduleKey: m.key, finishKey: 'brown', productId: `p-${m.key}`, variantId: null })),
}).get(STORAGE_ID)!;

const draft = (preset: string) => {
  const built = presetToComposition(payload, preset, 'brown', entry.mapping, counterIds('s'));
  if (!built.ok) throw new Error(built.reason);
  return built.comp;
};
const add = (preset: string, start?: { x: number; z: number }) =>
  state().addComposition(draft(preset), { systemId: STORAGE_ID, rev: 1, entry, products, ...(start ? { start } : {}) });
const added = () => state().scene!.compositions!.at(-1)!;
/** The anchor's front (+Z turned by its rotation), rounded to the room axes. */
const front = (rotationY: number): Vec2 => [Math.round(Math.sin(rotationY)) || 0, Math.round(Math.cos(rotationY)) || 0];
/** Every member's back direction (−Z turned), rounded to the axes. */
const backs = (comp: Composition): string[] => {
  const layout = layoutComposition(comp, payload);
  if (!layout.ok) throw new Error('layout');
  return [...new Set([...layout.transforms.values()].map(({ rotationY: t }) => `${Math.round(-Math.sin(t)) || 0},${Math.round(-Math.cos(t)) || 0}`))].sort();
};
const blocks = () => issueCodes().filter((c) => c.startsWith('BLOCK:'));
const FLUSH = MODULAR_WALL_CLEARANCE + SNAP_INSET;
const empty = (room: RoomDocument = baseRoom) =>
  loadGroup({ ...storedGroup().scene, items: [], compositions: undefined }, { room });

describe('MOD-9b addComposition of a STORAGE system', () => {
  beforeEach(() => empty());

  it('stands a new run with its back to the nearest wall, flush (7a-5), selected and validation-clean', () => {
    const result = add('run', { x: 3, z: 0.4 });
    expect(result.ok).toBe(true);
    const comp = added();
    expect(front(comp.rotationY)).toEqual([0, 1]);
    const rect = compositionBounds(comp, payload)!.rect;
    expect(rect.minZ).toBeCloseTo(FLUSH, 6);
    expect(state().selectedCompositionId).toBe(comp.id);
    expect(blocks()).toEqual([]);
    expect(state().past).toHaveLength(1);
  });

  it('from the room centre (no start) it still stands against a wall', () => {
    expect(add('run').ok).toBe(true);
    const rect = compositionBounds(added(), payload)!.rect;
    const gaps = [rect.minX, rect.minZ, 6 - rect.maxX, 6 - rect.maxZ];
    expect(Math.min(...gaps)).toBeCloseTo(FLUSH, 6);
    expect(blocks()).toEqual([]);
  });

  it('turns the back to the east wall when the start is there', () => {
    expect(add('run', { x: 5.7, z: 3 }).ok).toBe(true);
    expect(front(added().rotationY)).toEqual([-1, 0]);
    expect(6 - compositionBounds(added(), payload)!.rect.maxX).toBeCloseTo(FLUSH, 6);
    expect(blocks()).toEqual([]);
  });

  it('skips a door wall and an L group goes into the nearest matching corner', () => {
    empty({
      ...baseRoom,
      floorPolygon: rectangularRoomPolygon(2.5, 4),
      openings: [{ id: 'd', wallIndex: 0, type: 'DOOR', offset: 0.8, width: 0.9, height: 2.1, sillHeight: 0, swing: 'INWARD_LEFT' }],
    });
    expect(add('run', { x: 1.25, z: 0.3 }).ok).toBe(true);
    expect(front(added().rotationY)).not.toEqual([0, 1]);
    expect(blocks()).toEqual([]);
    empty();
    expect(add('l', { x: 0.4, z: 0.2 }).ok).toBe(true);
    // The head's front points into the room; every member's back is on one of the corner's two walls.
    expect(front(added().rotationY)).toEqual([1, 0]);
    expect(backs(added())).toEqual(['-1,0', '0,-1']);
    const rect = compositionBounds(added(), payload)!.rect;
    expect(rect.minX).toBeCloseTo(FLUSH, 6);
    expect(rect.minZ).toBeCloseTo(FLUSH, 6);
    expect(blocks()).toEqual([]);
  });

  it('with no axis wall it keeps today\'s placement (the draft rotation, the free spot)', () => {
    empty({ ...baseRoom, floorPolygon: [[3, 0], [6, 3], [3, 6], [0, 3]] });
    expect(add('run', { x: 3, z: 3 }).ok).toBe(true);
    expect(added().rotationY).toBe(0);
    expect(blocks()).toEqual([]);
  });

  it('a sofa next to the east wall keeps today\'s path exactly: findCompositionSpot then the clamp, no turn', () => {
    const start = { x: 4.5, z: 3 };
    const draft = presetDraft('straight');
    // Today's path computed by hand on the empty scene (the room has no structures).
    const pinned = { ...draft, systemId: SYSTEM_ID, systemRev: 1 } as Composition;
    const dims = dimsOf(Object.fromEntries(allProducts.map((p) => [p.id, p])));
    const spot = findCompositionSpot(state().scene!, baseRoom, pinned, sofaRev, dims, start);
    if (!spot.ok) throw new Error('no spot');
    const expected = clampComposition({ ...pinned, position: spot.position }, sofaRev, baseRoom, { obstacles: [] });
    if (!expected.ok) throw new Error(expected.reason);
    expect(state().addComposition(draft, { systemId: SYSTEM_ID, rev: 1, start }).ok).toBe(true);
    const comp = added();
    expect(comp.rotationY).toBe(0);
    expect(comp.position.x).toBeCloseTo(expected.comp.position.x, 9);
    expect(comp.position.z).toBeCloseTo(expected.comp.position.z, 9);
    expect(blocks()).toEqual([]);
  });

  it('re-judges a spot after the clamp: a wall snap into a door frame refuses it and takes the next spot', () => {
    // A door (no swing) at the south end of the east wall. The first spot leaves the run 8.5 cm off the east wall, clear of
    // the 6 cm frame; the clamp's wall snap (12 cm) would pull it into the corner, into the frame.
    empty({
      ...baseRoom,
      openings: [{ id: 'd', wallIndex: 1, type: 'DOOR', offset: 0, width: 0.8, height: 2.1, sillHeight: 0, swing: 'NONE' }],
    });
    const half = (0.414 + 0.415 + 0.414) / 2 + MODULAR_WALL_CLEARANCE;
    expect(add('run', { x: 6 - 0.08 - half, z: 0.3 }).ok).toBe(true);
    const rect = compositionBounds(added(), payload)!.rect;
    expect(front(added().rotationY)).toEqual([0, 1]);
    expect(rect.minZ).toBeCloseTo(FLUSH, 6);
    // The next spot along the wall (10 cm further), out of the snap's reach.
    expect(6 - rect.maxX).toBeCloseTo(0.08 + 0.1 + MODULAR_WALL_CLEARANCE, 6);
    expect(blocks()).toEqual([]);
  });
});
