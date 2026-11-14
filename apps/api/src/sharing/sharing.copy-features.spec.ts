import { emptyScene, type PlacedItem, type SceneDocument } from '@keyif/scene-schema';
import { describe, expect, it } from 'vitest';
import type { Prisma } from '../generated/prisma/client';
import { SharingService } from './sharing.service';

/** CV2-16e0a: a copy of a design with params/host is refused while ITEM_PARAMS_ENABLED is off. */
const item: PlacedItem = {
  id: 'i1', productId: 'p', variantId: null, assetVersion: 1, position: { x: 1, y: 0, z: 1 }, rotationY: 0,
  anchor: 'FLOOR', origin: 'MANUAL',
};
const scene = (extra: Partial<PlacedItem>): SceneDocument => ({ ...emptyScene('room'), items: [{ ...item, ...extra }] });
const service = (itemParams: boolean, curtainLayers = true, skirting = true) =>
  new SharingService(
    {} as never,
    { get: (key: string) => (key === 'ITEM_PARAMS_ENABLED' ? itemParams : key === 'CURTAIN_LAYERS_ENABLED' ? curtainLayers : key === 'SKIRTING_ENABLED' ? skirting : true) } as never,
    {} as never, {} as never, {} as never, {} as never, {} as never,
  ) as unknown as { assertCopyFeatures(tx: Prisma.TransactionClient, scene: SceneDocument): Promise<void> };
const tx = { productConfigTemplate: { count: async () => 0 } } as unknown as Prisma.TransactionClient;
const refusal = (p: Promise<unknown>) =>
  p.then(() => null, (e: { getStatus: () => number; getResponse: () => { code: string; details: unknown } }) => [e.getStatus(), e.getResponse().code, e.getResponse().details]);

describe('copy refusal for item params and host (CV2-16e0a)', () => {
  it('flag off: params and host are 422 FEATURE_DISABLED with their key', async () => {
    expect(await refusal(service(false).assertCopyFeatures(tx, scene({ params: { width: 1 } })))).toEqual([422, 'FEATURE_DISABLED', { feature: 'item-params-v1' }]);
    expect(await refusal(service(false).assertCopyFeatures(tx, scene({ host: { kind: 'RAIL', railId: 'r' } })))).toEqual([422, 'FEATURE_DISABLED', { feature: 'item-host-v1' }]);
  });

  it('flag off: an ordinary scene copies; flag on: params copy', async () => {
    expect(await refusal(service(false).assertCopyFeatures(tx, scene({})))).toBeNull();
    expect(await refusal(service(true).assertCopyFeatures(tx, scene({ params: { width: 1 } })))).toBeNull();
  });
});

describe('copy refusal for layered curtain rails (CV2-21)', () => {
  const layered: SceneDocument = {
    ...emptyScene('room'),
    curtainRails: [{ id: 'r', wallIndex: 0, offset: 1, length: 1.5, height: 2.25, layers: [{}, {}] }],
  };
  it('flag off: a rail with layers is 422 FEATURE_DISABLED curtain-layers-v1; a legacy rail copies; flag on copies', async () => {
    expect(await refusal(service(true, false).assertCopyFeatures(tx, layered))).toEqual([422, 'FEATURE_DISABLED', { feature: 'curtain-layers-v1' }]);
    const legacy: SceneDocument = { ...emptyScene('room'), curtainRails: [{ id: 'r', wallIndex: 0, offset: 1, length: 1.5, height: 2.25 }] };
    expect(await refusal(service(true, false).assertCopyFeatures(tx, legacy))).toBeNull();
    expect(await refusal(service(true, true).assertCopyFeatures(tx, layered))).toBeNull();
  });
});

describe('copy refusal for skirting presets (CV2-25a1)', () => {
  const board = (extra: object): SceneDocument => ({ ...emptyScene('room'), baseboard: { key: 'wall/paint-white', height: 0.1, ...extra } });
  it('flag off: a baseboard with a profile, matchFloor or overrides is 422 FEATURE_DISABLED skirting-v1; a legacy baseboard copies; flag on copies', async () => {
    for (const extra of [{ profile: 'chamfered' }, { matchFloor: true }, { wallOverrides: [{ wallIndex: 0, at: [0, 0], enabled: false }] }])
      expect(await refusal(service(true, true, false).assertCopyFeatures(tx, board(extra)))).toEqual([422, 'FEATURE_DISABLED', { feature: 'skirting-v1' }]);
    expect(await refusal(service(true, true, false).assertCopyFeatures(tx, board({})))).toBeNull();
    expect(await refusal(service(true, true, true).assertCopyFeatures(tx, board({ profile: 'chamfered' })))).toBeNull();
  });
});

describe('M9-4 P1c: a design copy demotes matcher items', () => {
  it('turns MATCH into MANUAL and the recipient\'s quota counts them (the owner\'s exemption does not travel)', async () => {
    const { countedPlacements } = await import('@keyif/scene-engine');
    const { emptyScene, rectangularRoomPolygon } = await import('@keyif/scene-schema');
    const { demoteMatchOrigin } = await import('./sharing.service');
    const base = emptyScene('room');
    const mk = (id: string, origin: 'MANUAL' | 'MATCH') => ({ id, productId: 'p', variantId: null, assetVersion: 1, position: { x: 1, y: 0, z: 1 }, rotationY: 0, anchor: 'FLOOR' as const, origin });
    const scene = { ...base, items: [mk('a', 'MATCH'), mk('b', 'MATCH'), mk('c', 'MANUAL')] };
    const room = { floorPolygon: rectangularRoomPolygon(5, 4) };
    expect(countedPlacements(scene, room)).toBe(1);
    const copy = demoteMatchOrigin(scene);
    expect(copy.items.map((i) => i.origin)).toEqual(['MANUAL', 'MANUAL', 'MANUAL']);
    expect(countedPlacements(copy, room)).toBe(3);
    expect(scene.items[0]!.origin).toBe('MATCH'); // the original is untouched
  });

  it('turns a MATCH surface guest into MANUAL too (owner 2026-11-15) and the recipient\'s quota counts it', async () => {
    const { countedPlacements } = await import('@keyif/scene-engine');
    const { emptyScene, rectangularRoomPolygon } = await import('@keyif/scene-schema');
    const { demoteMatchOrigin } = await import('./sharing.service');
    const mk = (id: string, origin: 'MANUAL' | 'MATCH', extra: object = {}) => ({ id, productId: 'p', variantId: null, assetVersion: 1, position: { x: 1, y: 0, z: 1 }, rotationY: 0, anchor: 'FLOOR' as const, origin, ...extra });
    const scene = { ...emptyScene('room'), items: [mk('host', 'MATCH'), mk('cup', 'MATCH', { anchor: 'SURFACE', parentItemId: 'host' })] };
    const room = { floorPolygon: rectangularRoomPolygon(5, 4) };
    expect(countedPlacements(scene, room)).toBe(0);
    const copy = demoteMatchOrigin(scene);
    expect(copy.items.map((i) => i.origin)).toEqual(['MANUAL', 'MANUAL']);
    expect(countedPlacements(copy, room)).toBe(2);
  });
});
