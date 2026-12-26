import { emptyScene, type PlacedItem, type SceneDocument } from '@keyif/scene-schema';
import { describe, expect, it, vi } from 'vitest';
import type { Prisma } from '../generated/prisma/client';
import { SharingService, withFreshExternalIds } from './sharing.service';

/** CV2-16e0a: a copy of a design with params/host is refused while ITEM_PARAMS_ENABLED is off. */
const item: PlacedItem = {
  id: 'i1', productId: 'p', variantId: null, assetVersion: 1, position: { x: 1, y: 0, z: 1 }, rotationY: 0,
  anchor: 'FLOOR', origin: 'MANUAL',
};
const scene = (extra: Partial<PlacedItem>): SceneDocument => ({ ...emptyScene('room'), items: [{ ...item, ...extra }] });
const service = (itemParams: boolean, curtainLayers = true, skirting = true, materialColor = true) =>
  new SharingService(
    {} as never,
    { get: (key: string) => (key === 'ITEM_PARAMS_ENABLED' ? itemParams : key === 'CURTAIN_LAYERS_ENABLED' ? curtainLayers : key === 'SKIRTING_ENABLED' ? skirting : key === 'MATERIAL_COLOR_ENABLED' ? materialColor : true) } as never,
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

describe('copy refusal for folded bedding (66-E E1)', () => {
  const draped = (flag: boolean) =>
    new SharingService({} as never, { get: (key: string) => (key === 'BEDDING_DRAPE_ENABLED' ? flag : true) } as never, {} as never, {} as never, {} as never, {} as never, {} as never) as unknown as {
      assertCopyFeatures(tx: Prisma.TransactionClient, scene: SceneDocument): Promise<void>;
    };
  it('flag off: a folded item is 422 FEATURE_DISABLED bedding-fold-v1; a scene without fold copies; flag on copies', async () => {
    expect(await refusal(draped(false).assertCopyFeatures(tx, scene({ fold: true })))).toEqual([422, 'FEATURE_DISABLED', { feature: 'bedding-fold-v1' }]);
    expect(await refusal(draped(false).assertCopyFeatures(tx, scene({})))).toBeNull();
    expect(await refusal(draped(true).assertCopyFeatures(tx, scene({ fold: true })))).toBeNull();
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

describe('copy refusal for free colours (LV-8 ADR-1)', () => {
  const coloured: SceneDocument = { ...emptyScene('room'), floor: { key: 'floor/oak-light', colorHex: '#aa0000' } };
  it('flag off: a colour is 422 FEATURE_DISABLED material-color-v1; a plain scene copies; flag on copies', async () => {
    expect(await refusal(service(true, true, true, false).assertCopyFeatures(tx, coloured))).toEqual([422, 'FEATURE_DISABLED', { feature: 'material-color-v1' }]);
    expect(await refusal(service(true, true, true, false).assertCopyFeatures(tx, emptyScene('room')))).toBeNull();
    expect(await refusal(service(true, true, true, true).assertCopyFeatures(tx, coloured))).toBeNull();
  });
});

describe('copy refusal for the design layer (LV-8 ADR-1 stage 1b)', () => {
  const flags = (on: Record<string, boolean>) =>
    new SharingService({} as never, { get: (key: string) => on[key] ?? true } as never, {} as never, {} as never, {} as never, {} as never, {} as never) as unknown as { assertCopyFeatures(tx: Prisma.TransactionClient, scene: SceneDocument): Promise<void> };
  const layered = (zones: unknown[]): SceneDocument => ({ ...emptyScene('room'), designZones: zones } as SceneDocument);
  const floor = { id: 'f', kind: 'FLOOR_ZONE', polygon: [[0, 0], [1, 0], [1, 1], [0, 1]] };
  const ceilingZone = { id: 'c', kind: 'CEILING_ZONE', polygon: [[0, 0], [1, 0], [1, 1], [0, 1]], finish: { key: 'ceiling/paint-white' } };
  const wall = { id: 'w', kind: 'WALL_ZONE', wallId: 'w0', from: 0, to: 1 };
  const wallOpening = { id: 'wo', kind: 'WALL_OPENING', wallId: 'w0', type: 'WINDOW', along: 1, width: 1.2, height: 1.2, sillHeight: 0.9 };
  const sky = { id: 's', kind: 'CEILING_OPENING', x: 1, z: 1, width: 1, depth: 1, wellDepth: 0.1, host: 'ROOF' };
  it.each([
    ['design-zones-v1', 'DESIGN_ZONES_ENABLED', floor],
    ['design-zones-v1', 'DESIGN_ZONES_ENABLED', ceilingZone],
    ['design-walls-v1', 'DESIGN_WALLS_ENABLED', wall],
    ['design-openings-v1', 'DESIGN_OPENINGS_ENABLED', sky],
    // LV-8f-4: a copy of a design with a designed wall opening needs its own flag.
    ['design-wall-openings-v1', 'DESIGN_WALL_OPENINGS_ENABLED', wallOpening],
  ])('%s: flag off is 422 FEATURE_DISABLED; flag on, or a scene without the family, copies', async (key, flag, zone) => {
    expect(await refusal(flags({ [flag]: false }).assertCopyFeatures(tx, layered([zone])))).toEqual([422, 'FEATURE_DISABLED', { feature: key }]);
    expect(await refusal(flags({ [flag]: true }).assertCopyFeatures(tx, layered([zone])))).toBeNull();
    expect(await refusal(flags({ [flag]: false }).assertCopyFeatures(tx, emptyScene('room')))).toBeNull();
  });

  it('an unknown future kind is never copied (design-zones-future)', async () => {
    expect(await refusal(flags({}).assertCopyFeatures(tx, layered([floor, { id: 'x', kind: 'SPA_POOL' }])))).toEqual([422, 'FEATURE_DISABLED', { feature: 'design-zones-future' }]);
  });
});

describe('copy refusal for storage systems (CV3-09a, custom-furniture-v3)', () => {
  const interior = { bays: [{ zones: [{ kind: 'HANG' as const, front: 'OPEN' as const }] }] };
  const stored = scene({ config: { templateRev: 1, width: 1, height: 2.4, depth: 0.6, options: {}, interior } });
  const flags = (on: Record<string, boolean>) =>
    new SharingService({} as never, { get: (key: string) => on[key] ?? true } as never, {} as never, {} as never, {} as never, {} as never, {} as never) as unknown as {
      assertCopyFeatures(tx: Prisma.TransactionClient, scene: SceneDocument): Promise<void>;
    } & { __tx: Prisma.TransactionClient };
  const txWith = (storageTemplates: number) => ({ productConfigTemplate: { count: async () => storageTemplates } }) as unknown as Prisma.TransactionClient;

  it('flag off: an interior is 422 FEATURE_DISABLED custom-furniture-v3; flag on copies', async () => {
    expect(await refusal(flags({ CUSTOM_STORAGE_ENABLED: false }).assertCopyFeatures(tx, stored))).toEqual([422, 'FEATURE_DISABLED', { feature: 'custom-furniture-v3' }]);
    expect(await refusal(flags({ CUSTOM_STORAGE_ENABLED: true }).assertCopyFeatures(tx, stored))).toBeNull();
  });

  it('flag off: a scene with a storage template item and no interior is refused too; one without storage copies', async () => {
    expect(await refusal(flags({ CUSTOM_STORAGE_ENABLED: false }).assertCopyFeatures(txWith(1), scene({})))).toEqual([422, 'FEATURE_DISABLED', { feature: 'custom-furniture-v3' }]);
    expect(await refusal(flags({ CUSTOM_STORAGE_ENABLED: false }).assertCopyFeatures(txWith(0), scene({})))).toBeNull();
  });

  it('CV3-09s flag off: a shelf guest is 422 FEATURE_DISABLED storage-shelf-v1; flag on copies', async () => {
    const shelved = scene({ anchor: 'SURFACE', parentItemId: 'host', shelf: { zone: 'b1z1', cell: 0 } });
    expect(await refusal(flags({ CUSTOM_STORAGE_ENABLED: false }).assertCopyFeatures(tx, shelved))).toEqual([422, 'FEATURE_DISABLED', { feature: 'storage-shelf-v1' }]);
    expect(await refusal(flags({ CUSTOM_STORAGE_ENABLED: true }).assertCopyFeatures(tx, shelved))).toBeNull();
  });
});

describe('S1-01: a design copy drops saved cameras (spec §3)', () => {
  const room = {
    schemaVersion: 1, source: 'CONFIGURATOR_RECT', originClass: 'C', floorPolygon: [[0, 0], [5, 0], [5, 4], [0, 4]],
    ceilingHeight: 2.7, openings: [], capturedObjects: [], raisedAreas: [], ceilingAreas: [],
    walls: [{ id: 'w0' }, { id: 'w1' }, { id: 'w2' }, { id: 'w3' }],
  };
  const camera = { id: 'c1', name: 'H1', mode: 'ORBIT', position: [3, 1.6, 4], target: [2.5, 1.6, 2], fov: 50, verticalShift: 0.2 };
  const copyWith = async (savedCameras: boolean, extra: Partial<SceneDocument> = {}) => {
    const create = vi.fn(async (_args: { data: { scene: SceneDocument } }) => ({ id: 'd2' }));
    const db = {
      $queryRaw: vi.fn(async () => []),
      designCopyInvite: {
        findFirst: vi.fn(async () => ({ id: 'inv', design: { userId: 'author', name: 'D', scene: { ...emptyScene('room'), cameras: [camera], ...extra }, room: { document: room } } })),
        updateMany: vi.fn(async () => ({ count: 1 })),
      },
      productConfigTemplate: { count: async () => 0 },
      design: { create },
    };
    const sharing = new SharingService(
      { $transaction: async (fn: (tx: unknown) => unknown) => fn(db) } as never,
      { get: (key: string) => (key === 'SAVED_CAMERAS_ENABLED' ? savedCameras : true) } as never,
      {} as never, {} as never,
      { copyDocument: vi.fn(async () => ({ id: 'room2', homeId: null })) } as never,
      {
        assertUser: vi.fn(async () => undefined),
        assertRoomCreate: vi.fn(async () => undefined),
        assertPlacements: vi.fn(async () => undefined),
      } as never,
      {} as never,
    );
    expect(await sharing.accept('recipient', 'a'.repeat(43))).toEqual({ roomId: 'room2', designId: 'd2' });
    return create.mock.calls[0]![0].data.scene;
  };

  it.each([false, true])('SAVED_CAMERAS_ENABLED=%s: the copy is made without a cameras key, never refused for them', async (flag) => {
    const scene = await copyWith(flag);
    expect('cameras' in scene).toBe(false);
    expect(scene.roomId).toBe('room2');
  });

  it('PRO-V2-12: the copy keeps points, links and wall ids; a scanned light becomes the product that replaced it, or its link goes', async () => {
    const points = [{ id: 'p1', kind: 'SWITCH', on: { wallId: 'w2' }, along: 1.205, height: 1.1 }, { id: 'p2', kind: 'SOCKET', on: { structureId: 'dz:wall', side: 'B' as const }, along: 0.3, height: 0.4 }];
    const copied = await copyWith(true, {
      items: [{ ...item, id: 'lamp' }],
      capturedEdits: [{ capturedId: '7', replacedByItemId: 'lamp' }],
      electrical: { points, controls: [{ id: 'c1', switches: ['p1'], lights: ['cap:7', 'cap:8', 'dz:line'] }, { id: 'c2', switches: ['p1'], outside: true, lights: ['cap:8'] }], notLights: ['cap:8', 'item:shelf'] },
    });
    expect(copied).not.toHaveProperty('cameras');
    expect(copied.electrical).toEqual({
      points, controls: [{ id: 'c1', switches: ['p1'], lights: ['item:lamp', 'dz:line'] }, { id: 'c2', switches: ['p1'], outside: true, lights: [] }], notLights: ['item:shelf'],
    });
    expect(JSON.stringify(copied)).not.toContain('cap:');
  });
});

describe('S1-01: a public share view carries no saved cameras (owner 2026-12-08)', () => {
  it('drops the cameras and the electrical points from the shared scene', async () => {
    const room = {
      schemaVersion: 1, source: 'CONFIGURATOR_RECT', originClass: 'C', floorPolygon: [[0, 0], [5, 0], [5, 4], [0, 4]],
      ceilingHeight: 2.7, openings: [], capturedObjects: [], raisedAreas: [], ceilingAreas: [],
      walls: [{ id: 'w0' }, { id: 'w1' }, { id: 'w2' }, { id: 'w3' }],
    };
    const camera = { id: 'c1', name: 'H1', mode: 'ORBIT', position: [3, 1.6, 4], target: [2.5, 1, 2], fov: 50 };
    const stored = { ...emptyScene('room'), cameras: [camera], electrical: { points: [{ id: 'p1', kind: 'SOCKET', on: { wallId: 'w0' }, along: 1, height: 0.4 }], controls: [] } };
    const now = new Date();
    const design = {
      id: 'd1', userId: 'author', roomId: 'room', name: 'D', scene: stored, version: 3, itemCount: 0, thumbnailUrl: null,
      createdAt: now, updatedAt: now, deletedAt: null, schemaVersion: 1, homeId: null, homeDesignId: null,
      room: { id: 'room', name: 'Salon', document: room, createdAt: now, updatedAt: now },
    };
    const sharing = new SharingService(
      {
        designShare: { findFirst: vi.fn(async () => ({ id: 's1', designId: 'd1', design })) },
        product: { findMany: vi.fn(async () => []) },
      } as never,
      { get: () => true } as never,
      { editorBatch: vi.fn(async () => []) } as never,
      { shareView: vi.fn(async (_id: string, scene: SceneDocument) => ({ scene, cost: {} })) } as never,
      {} as never, {} as never,
      { sceneReads: vi.fn(async () => ({ revisions: [], lines: [] })) } as never,
    );
    const view = await sharing.publicShare('a'.repeat(43));
    expect(view.design.scene).not.toHaveProperty('cameras');
    expect(view.design.scene).not.toHaveProperty('electrical');
    expect(JSON.stringify(view)).not.toContain('SOCKET');
    expect(stored.cameras).toHaveLength(1); // the stored design keeps them
  });
});

describe('copy refusal for electrical points (PRO-V2-12)', () => {
  const flag = (on: boolean) =>
    new SharingService({} as never, { get: (key: string) => key !== 'ELECTRICAL_PLAN_ENABLED' || on } as never, {} as never, {} as never, {} as never, {} as never, {} as never) as unknown as {
      assertCopyFeatures(tx: Prisma.TransactionClient, scene: SceneDocument): Promise<void>;
    };
  it('flag off: a design with points is 422 FEATURE_DISABLED electrical-points-v1; one without copies; flag on copies', async () => {
    const pointed: SceneDocument = { ...emptyScene('room'), electrical: { points: [{ id: 'p', kind: 'TV', on: { wallId: 'w' }, along: 1, height: 0.4 }], controls: [] } };
    expect(await refusal(flag(false).assertCopyFeatures(tx, pointed))).toEqual([422, 'FEATURE_DISABLED', { feature: 'electrical-points-v1' }]);
    expect(await refusal(flag(false).assertCopyFeatures(tx, emptyScene('room')))).toBeNull();
    expect(await refusal(flag(true).assertCopyFeatures(tx, pointed))).toBeNull();
  });
});

describe('PRO-V1-8: off-platform products in a share and a copy', () => {
  const A = 'external:0a8f3f0e-6a0b-7c1d-8e2f-000000000001';
  const B = 'external:0a8f3f0e-6a0b-7c1d-8e2f-000000000002';
  const box = { external: { kind: 'GENERAL' as const, width: 1.2, depth: 0.6, height: 0.7 } };
  const items = [
    { ...item, id: 'a1', productId: A, ...box }, { ...item, id: 'a2', productId: A, ...box },
    { ...item, id: 'b1', productId: B, ...box }, { ...item, id: 'gone', productId: 'unpublished' },
  ];
  const ID = /^external:[0-9a-f-]{36}$/;

  it('the flag is needed for a copy', async () => {
    const off = new SharingService({} as never, { get: (key: string) => key !== 'EXTERNAL_PRODUCTS_ENABLED' } as never, {} as never, {} as never, {} as never, {} as never, {} as never) as unknown as {
      assertCopyFeatures(tx: Prisma.TransactionClient, scene: SceneDocument): Promise<void>;
    };
    expect(await refusal(off.assertCopyFeatures(tx, { ...emptyScene('room'), items }))).toEqual([422, 'FEATURE_DISABLED', { feature: 'external-products-v1' }]);
    expect(await refusal(off.assertCopyFeatures(tx, scene({})))).toBeNull();
    expect(await refusal(service(true).assertCopyFeatures(tx, { ...emptyScene('room'), items }))).toBeNull();
  });

  it('gives equal products equal new ids, a fresh one each time, and leaves a scene without them alone', () => {
    const base: SceneDocument = { ...emptyScene('room'), items };
    const one = withFreshExternalIds(base);
    const [a1, a2, b1, gone] = one.items.map((i) => i.productId);
    expect(a1).toMatch(ID);
    expect([a1 === a2, a1 === b1, [A, B].includes(a1!), [A, B].includes(b1!), gone]).toEqual([true, false, false, false, 'unpublished']);
    expect(one.items[0]).toEqual({ ...items[0], productId: a1 });
    expect(withFreshExternalIds(base).items[0]!.productId).not.toBe(a1);
    const plain = scene({});
    expect(withFreshExternalIds(plain)).toBe(plain);
  });

  it('the public view keeps the boxes under random ids and never sends the cost group', async () => {
    const now = new Date();
    const design = {
      id: 'd1', userId: 'author', roomId: 'room', name: 'D', scene: { ...emptyScene('room'), items }, version: 3, itemCount: 4, thumbnailUrl: null,
      createdAt: now, updatedAt: now, deletedAt: null, schemaVersion: 1, homeId: null, homeDesignId: null,
      room: {
        id: 'room', name: 'Salon', createdAt: now, updatedAt: now,
        document: {
          schemaVersion: 1, source: 'CONFIGURATOR_RECT', originClass: 'C', floorPolygon: [[0, 0], [5, 0], [5, 4], [0, 4]], ceilingHeight: 2.7,
          openings: [], capturedObjects: [], raisedAreas: [], ceilingAreas: [], walls: [{ id: 'w0' }, { id: 'w1' }, { id: 'w2' }, { id: 'w3' }],
        },
      },
    };
    const products = vi.fn(async (_args: { where: { id: { in: string[] } } }) => []);
    const cost = { currency: 'TRY', lines: [], surfaceLines: [], configuredLines: [], vendors: [], total: 0, itemCount: 0, unpriced: [], external: { lines: [{ name: 'Mermer sehpa' }], subtotal: 5, unpricedCount: 0 } };
    const sharing = new SharingService(
      { designShare: { findFirst: vi.fn(async () => ({ id: 's1', designId: 'd1', design })) }, product: { findMany: products } } as never,
      { get: () => true } as never, { editorBatch: vi.fn(async () => []) } as never,
      { shareView: vi.fn(async (_id: string, s: SceneDocument) => ({ scene: s, cost })) } as never,
      {} as never, {} as never, { sceneReads: vi.fn(async () => ({ revisions: [], lines: [] })) } as never,
    );
    const view = await sharing.publicShare('a'.repeat(43));
    expect(view.design.scene.items.map((i) => i.id)).toEqual(['a1', 'a2', 'b1']);
    expect(view.design.scene.items[0]!.external).toEqual(box.external);
    const text = JSON.stringify(view);
    for (const secret of ['Mermer', A, B, '"cost":{"external"', 'subtotal":5']) expect(text).not.toContain(secret);
    expect(view.design.cost).not.toHaveProperty('external');
    expect(products.mock.calls[0]![0].where.id.in).toEqual(['unpublished']);
  });
});
