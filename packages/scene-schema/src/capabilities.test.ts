import { describe, expect, it } from 'vitest';
import {
  CompositionSchema,
  KitchenRunSchema,
  PlacedItemSchema,
  SCENE_CAPABILITIES,
  SCENE_CAPABILITY_FLAGS,
  emptyScene,
  requiredSceneCapabilities,
} from './index';

const item = PlacedItemSchema.parse({
  id: 'i1', productId: 'p1', assetVersion: 1, position: { x: 1, y: 0, z: 1 }, rotationY: 0, anchor: 'FLOOR',
});
const composition = CompositionSchema.parse({
  id: 'c1', systemId: '0b9a7c1e-6f1d-4a5b-9c2e-3d4f5a6b7c8d', systemRev: 1, finishKey: 'dove', anchorItemId: 'i1',
  position: { x: 0, z: 0 }, rotationY: 0, modules: [{ itemId: 'i1', moduleKey: 'seat' }],
});
const run = KitchenRunSchema.parse({ id: 'r1', kind: 'BASE', wall: { wallId: 'w-1' } });

describe('MOD-1a scene capabilities', () => {
  it('modular-v1 is appended after the CV3 keys', () => {
    expect(SCENE_CAPABILITIES).toEqual(['custom-furniture-v1', 'custom-furniture-v2', 'modular-v1', 'recess-ceiling-v1', 'item-params-v1', 'item-host-v1', 'curtain-layers-v1', 'skirting-v1', 'match-origin-v1']);
  });

  it('every capability has a flag', () => {
    for (const key of SCENE_CAPABILITIES) expect(SCENE_CAPABILITY_FLAGS[key]).toMatch(/^[A-Z_]+_ENABLED$/);
    expect(Object.keys(SCENE_CAPABILITY_FLAGS).sort()).toEqual([...SCENE_CAPABILITIES].sort());
    expect(SCENE_CAPABILITY_FLAGS['modular-v1']).toBe('MODULAR_ENABLED');
    expect(SCENE_CAPABILITY_FLAGS['custom-furniture-v1']).toBe('CUSTOM_FURNITURE_ENABLED');
    expect(SCENE_CAPABILITY_FLAGS['recess-ceiling-v1']).toBe('RECESS_ENABLED');
    expect(SCENE_CAPABILITY_FLAGS['custom-furniture-v2']).toBe('CUSTOM_FURNITURE_ENABLED');
    expect(SCENE_CAPABILITY_FLAGS['item-params-v1']).toBe('ITEM_PARAMS_ENABLED');
    expect(SCENE_CAPABILITY_FLAGS['item-host-v1']).toBe('ITEM_PARAMS_ENABLED');
    expect(SCENE_CAPABILITY_FLAGS['curtain-layers-v1']).toBe('CURTAIN_LAYERS_ENABLED');
    expect(SCENE_CAPABILITY_FLAGS['match-origin-v1']).toBe('ROOM_MATCH_ENABLED');
  });

  it('M9-4 P1c: an item with origin MATCH needs match-origin-v1 (last in order); MANUAL and AI need nothing', () => {
    const scene = emptyScene('room');
    expect(PlacedItemSchema.parse({ ...item, origin: 'MATCH' }).origin).toBe('MATCH');
    expect(PlacedItemSchema.safeParse({ ...item, origin: 'OTHER' }).success).toBe(false);
    expect(requiredSceneCapabilities({ ...scene, items: [{ ...item, origin: 'MATCH' }] })).toEqual(['match-origin-v1']);
    expect(requiredSceneCapabilities({ ...scene, items: [{ ...item, origin: 'AI' }, { ...item, id: 'i2', origin: 'MANUAL' }] })).toEqual([]);
    expect(requiredSceneCapabilities({ ...scene, items: [{ ...item, runId: 'r1', origin: 'MATCH' }] })).toEqual(['custom-furniture-v1', 'match-origin-v1']);
  });

  it('the capability set for each scene shape, in SCENE_CAPABILITIES order', () => {
    const scene = emptyScene('room');
    expect(requiredSceneCapabilities(scene)).toEqual([]);
    expect(requiredSceneCapabilities({ ...scene, compositions: [] })).toEqual([]);
    expect(requiredSceneCapabilities({ ...scene, compositions: [composition] })).toEqual(['modular-v1']);
    expect(requiredSceneCapabilities({ ...scene, items: [{ ...item, compositionId: 'c1' }] })).toEqual(['modular-v1']);
    expect(requiredSceneCapabilities({ ...scene, items: [{ ...item, runId: 'r1' }] })).toEqual(['custom-furniture-v1']);
    expect(
      requiredSceneCapabilities({ ...scene, kitchenRuns: [run], compositions: [composition], items: [{ ...item, compositionId: 'c1' }] }),
    ).toEqual(['custom-furniture-v1', 'modular-v1']);
    // Older call sites without `compositions` still type-check and work.
    expect(requiredSceneCapabilities({ items: [], kitchenRuns: [run] })).toEqual(['custom-furniture-v1']);
  });

  it('CV2-04g: recess-ceiling-v1 is required only for the item ids the caller passes (default empty keeps every caller unchanged)', () => {
    const scene = { ...emptyScene('room'), items: [{ ...item, id: 'spot' }, { ...item, id: 'other' }] };
    expect(requiredSceneCapabilities(scene)).toEqual([]);
    expect(requiredSceneCapabilities(scene, new Set())).toEqual([]);
    expect(requiredSceneCapabilities(scene, new Set(['absent']))).toEqual([]);
    expect(requiredSceneCapabilities(scene, new Set(['spot']))).toEqual(['recess-ceiling-v1']);
    // Combined with the CV3 and modular keys, still in SCENE_CAPABILITIES order.
    expect(
      requiredSceneCapabilities({ ...scene, kitchenRuns: [run], compositions: [composition] }, new Set(['spot'])),
    ).toEqual(['custom-furniture-v1', 'modular-v1', 'recess-ceiling-v1']);
  });
});

describe('CV2-16e0a item params and host', () => {
  const scene = emptyScene('room');
  const host = { kind: 'RAIL', railId: 'rail-1' } as const;

  it('params needs item-params-v1, host needs item-host-v1, both need both, in order', () => {
    expect(requiredSceneCapabilities({ ...scene, items: [{ ...item, params: { width: 1.2 } }] })).toEqual(['item-params-v1']);
    expect(requiredSceneCapabilities({ ...scene, items: [{ ...item, host }] })).toEqual(['item-host-v1']);
    expect(requiredSceneCapabilities({ ...scene, items: [{ ...item, params: {}, host }] })).toEqual(['item-params-v1', 'item-host-v1']);
    expect(
      requiredSceneCapabilities({ ...scene, items: [{ ...item, params: { open: 0 }, compositionId: 'c1' }] }),
    ).toEqual(['modular-v1', 'item-params-v1']);
    expect(requiredSceneCapabilities({ ...scene, items: [item] })).toEqual([]);
  });
});

describe('CV2-21 curtain layers', () => {
  const scene = emptyScene('room');
  const rail = { id: 'r', wallIndex: 0, offset: 1, length: 1.5, height: 2.25 };

  it('needs curtain-layers-v1 only when a rail has layers, in order after the item keys', () => {
    expect(requiredSceneCapabilities({ ...scene, curtainRails: [rail] })).toEqual([]);
    expect(requiredSceneCapabilities({ ...scene, curtainRails: [] })).toEqual([]);
    expect(requiredSceneCapabilities({ ...scene, curtainRails: [{ ...rail, layers: [{}] }] })).toEqual(['curtain-layers-v1']);
    expect(
      requiredSceneCapabilities({ ...scene, items: [{ ...item, params: {} }], curtainRails: [rail, { ...rail, id: 's', layers: [{ itemId: 'c' }, {}] }] }),
    ).toEqual(['item-params-v1', 'curtain-layers-v1']);
  });
});

describe('CV2-25a1 skirting presets', () => {
  const scene = emptyScene('room');
  const legacy = { key: 'wall/paint-white', height: 0.1 };
  const wall = { wallIndex: 0, at: [0, 0] as [number, number], enabled: false };

  it('is gated by SKIRTING_ENABLED and sits right before match-origin-v1 (M9-4 P1c)', () => {
    expect(SCENE_CAPABILITIES.at(-2)).toBe('skirting-v1');
    expect(SCENE_CAPABILITY_FLAGS['skirting-v1']).toBe('SKIRTING_ENABLED');
  });

  it('a missing or legacy baseboard (key, height, thickness) needs nothing', () => {
    expect(requiredSceneCapabilities(scene)).toEqual([]);
    expect(requiredSceneCapabilities({ ...scene, baseboard: legacy })).toEqual([]);
    expect(requiredSceneCapabilities({ ...scene, baseboard: { ...legacy, thickness: 0.02 } })).toEqual([]);
    expect(requiredSceneCapabilities({ ...scene, baseboard: { key: 'skirting/oak', height: 0.1 } })).toEqual([]);
  });

  it('needs skirting-v1 for any of profile, productId, matchFloor, wallOverrides (an empty list included)', () => {
    const id = '0b9a7c1e-6f1d-4a5b-9c2e-3d4f5a6b7c8d';
    for (const extra of [{ profile: 'flat' }, { productId: id }, { productId: id, variantId: id }, { matchFloor: true as const }, { wallOverrides: [wall] }])
      expect(requiredSceneCapabilities({ ...scene, baseboard: { ...legacy, ...extra } }), JSON.stringify(extra)).toEqual(['skirting-v1']);
  });

  it('an empty wallOverrides list counts as absent', () => {
    expect(requiredSceneCapabilities({ ...scene, baseboard: { ...legacy, wallOverrides: [] } })).toEqual([]);
  });

  it('keeps SCENE_CAPABILITIES order after the curtain key', () => {
    expect(
      requiredSceneCapabilities({ ...scene, items: [{ ...item, params: {} }], curtainRails: [{ id: 'r', wallIndex: 0, offset: 1, length: 1, height: 2, layers: [{}] }], baseboard: { ...legacy, profile: 'flat' } }),
    ).toEqual(['item-params-v1', 'curtain-layers-v1', 'skirting-v1']);
  });
});
