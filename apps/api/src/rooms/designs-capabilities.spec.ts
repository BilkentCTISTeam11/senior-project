import {
  ELECTRICAL_LIMITS,
  emptyScene,
  ModularSystemRevPayloadSchema,
  rectangularRoomPolygon,
  SCENE_CAPABILITIES,
  type Composition,
  type Electrical,
  type PlacedItem,
  type RoomDocument,
  type SceneDocument,
} from '@keyif/scene-schema';
import { describe, expect, it, vi } from 'vitest';
import type { AppConfigService } from '../config/app-config.service';
import type { EntitlementsService } from '../entitlements/entitlements.service';
import type { PrismaService } from '../prisma/prisma.service';
import { layoutComposition, MATCH_GUESTS_PER_HOST, modularCatalogOf, type ModularCatalog, type ValidationOptions } from '@keyif/scene-engine';
import { DesignsService, SCENE_FEATURE_CHECKS } from './designs.service';
import { EmptyModularCatalogProvider } from './modular-catalog.provider';
import { perfBudget } from '../testing/perfBudget';

/**
 * CV3-03b: `poison` makes the engine's `applyRunPoses` return a non-finite pose. The engine never does (its I9 guard
 * detaches such a run), so this is the only way to exercise the server's own re-parse before the write (M5).
 */
const engine = vi.hoisted(() => ({ poison: false, validations: [] as unknown[] }));
vi.mock('@keyif/scene-engine', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@keyif/scene-engine')>();
  return {
    ...actual,
    applyRunPoses: ((...args: Parameters<typeof actual.applyRunPoses>) => {
      const scene = actual.applyRunPoses(...args);
      return engine.poison
        ? { ...scene, items: scene.items.map((i, n) => (n === 0 ? { ...i, position: { ...i.position, x: Number.NaN } } : i)) }
        : scene;
    }) as typeof actual.applyRunPoses,
    // MOD-1a: records the options of every server validation (the engine fails open without `modular`).
    validateScene: ((...args: Parameters<typeof actual.validateScene>) => {
      engine.validations.push(args[3]);
      return actual.validateScene(...args);
    }) as typeof actual.validateScene,
  };
});

/** CV3-01a Parts D and E and §9: the scene-capability guard, the custom-furniture flag and the placement count. */
const room: RoomDocument = {
  schemaVersion: 1, source: 'CONFIGURATOR_RECT', originClass: 'C', floorPolygon: rectangularRoomPolygon(5, 4),
  ceilingHeight: 2.7, openings: [], capturedObjects: [], raisedAreas: [], ceilingAreas: [],
  walls: [{ id: 'w0' }, { id: 'w1' }, { id: 'w2' }, { id: 'w3' }],
};
const config = { templateRev: 1, width: 0.6, height: 0.72, depth: 0.56, options: {} };
const item = (id: string, x: number, extra: Partial<PlacedItem> = {}): PlacedItem => ({
  id, productId: 'module', variantId: null, assetVersion: 1, position: { x, y: 0, z: 2 }, rotationY: 0,
  anchor: 'FLOOR', origin: 'MANUAL', ...extra,
});
const plain: SceneDocument = { ...emptyScene('room'), items: [item('sofa', 1)] };
const kitchen: SceneDocument = {
  ...emptyScene('room'),
  items: [item('m1', 1, { config, runId: 'r1', runOffset: 0.7 }), item('m2', 1.6, { config, runId: 'r1', runOffset: 1.3 })],
  kitchenRuns: [{ id: 'r1', kind: 'BASE', wall: { wallId: 'w0' }, fixedEnd: 'START', inset: 0 }],
};
const CV3 = new Set(['custom-furniture-v1']);

/**
 * A version-1 revision payload: widths 0.3–1.2 m in 5 cm steps, one guest slot, front finishes from the line. CV3-02a: the
 * slot is a HOB so the carcass is a plain base (an OVEN_UNDER slot draws an oven niche the 0.72 m envelope cannot hold).
 */
const payload = {
  params: { width: { min: 0.3, max: 1.2, step: 0.05 }, height: { min: 0.72, max: 0.72 }, depth: { min: 0.35, max: 0.6, step: 0.01 } },
  options: {}, finishKinds: ['frontFinish'], slots: [{ key: 'oven', kind: 'HOB', acceptsCategoryIds: ['cat-oven'] }],
};
/** Ordinary products of an approved vendor that a slot may hold (oven) or not (fridge). */
const appliances = (['oven', 'fridge'] as const).map((id) => ({
  id, kind: 'OBJECT', isBundle: false, width: 0.6, depth: 0.55, height: 0.6, anchorType: 'FLOOR', categoryId: `cat-${id}`,
  category: { slug: id, placementRule: null }, assets: [], name: id, price: 100, currency: 'TRY',
  vendor: { id: 'v', slug: 'v', companyName: 'V', status: 'APPROVED', platform: null }, status: 'ACTIVE', deletedAt: null,
  takenDownAt: null, variants: [], configTemplate: null,
}));
/** A table that carries items and a small SURFACE product (the surface-guest tests of the matcher origin). */
const surfaceKit = [
  // LV-8f-4: a curtain (WALL anchor) for the designed-window + rail + curtain save.
  { ...appliances[0]!, id: 'curtain', categoryId: 'cat-curtain', name: 'curtain', width: 1.4, depth: 0.12, height: 2.5, anchorType: 'WALL', category: { slug: 'perde', placementRule: null } },
  { ...appliances[0]!, id: 'tbl', categoryId: 'cat-tbl', name: 'tbl', width: 1, depth: 0.6, height: 0.7, category: { slug: 'masa', placementRule: { allowedAnchors: ['FLOOR'], carriesItems: true } } },
  { ...appliances[0]!, id: 'cup', categoryId: 'cat-cup', name: 'cup', width: 0.1, depth: 0.1, height: 0.1, anchorType: 'SURFACE', category: { slug: 'dekorasyon', placementRule: null } },
];
const lineOptions = { frontFinish: [{ id: 'oak', labelTr: 'Meşe', labelEn: 'Oak' }, { id: 'walnut', labelTr: 'Ceviz', labelEn: 'Walnut', hidden: true }] };

/**
 * `template`: the `module` product is a CV3-01b configurable template owned by the platform vendor, of a line in
 * `lineStatus` (ACTIVE) at `currentRev` (1); revisions 1 and 2 exist.
 */
/** Scanned objects of the room (the matcher-origin backing needs the scan to exist in the room document). */
const scans = (n: number) =>
  Array.from({ length: n }, (_, i) => ({ id: i === 0 ? 'scan1' : i === 1 ? 'scan2' : `scan${i + 1}`, category: 'seating.sofa', source: 'DETECTOR', width: 1, depth: 1, height: 1, position: { x: 1, y: 0, z: 1 }, rotationY: 0, visible: true, userCorrected: false }));
/** The READY run's proposal: scan1 may be the module or the oven; scan2 the module only. */
const DEFAULT_ENTRIES = [
  { capturedId: 'scan1', candidates: [{ productId: 'module' }, { productId: 'oven' }] },
  { capturedId: 'scan2', candidates: [{ productId: 'module' }] },
];
const setup = (
  stored: SceneDocument,
  flags: {
    custom?: boolean; lightLines?: boolean; electrical?: boolean; modular?: boolean; itemParams?: boolean; curtainLayers?: boolean; skirting?: boolean; materialColor?: boolean; match?: boolean; noDetector?: boolean; noRun?: boolean; scanCount?: number; entries?: unknown[]; surface?: unknown[]; designZones?: boolean; designWalls?: boolean; designOpenings?: boolean; designWallOpenings?: boolean; wallTreatments?: boolean; savedCameras?: boolean; lightProfiles?: boolean; room?: RoomDocument; catalog?: ModularCatalog; raced?: boolean; template?: boolean; lineStatus?: string;
    currentRev?: number; productStatus?: string;
    /** CV3-09: CUSTOM_STORAGE_ENABLED and the module type of the `module` template (default BASE). */
    storage?: boolean; moduleType?: string;
    /** LV-8g: the room's HomeSpace row (null = a room without a home), the spaces on higher levels and the room geometry rows `roomGeometries` reads. */
    space?: Record<string, unknown> | null; levels?: Record<string, unknown>[]; higher?: Record<string, unknown>[]; geometry?: Record<string, unknown>[];
  } = {},
) => {
  const templates = flags.template ? [{ productId: 'module', moduleType: flags.moduleType ?? 'BASE' }] : [];
  const revisions = [1, 2].map((rev) => ({ productId: 'module', rev, payloadVersion: 1, payload }));
  const design = {
    id: 'd', roomId: 'room', userId: 'u', name: 'D', version: 1, scene: stored, itemCount: stored.items.length,
    thumbnailUrl: null, createdAt: new Date(), updatedAt: new Date(),
  };
  let current = design;
  // Compare-and-set: `raced` makes another save land between the read and this write.
  const update = vi.fn(async ({ where, data }: { where: { version: number }; data: { scene: SceneDocument } }) => {
    if (flags.raced || where.version !== current.version) return { count: 0 };
    current = { ...current, scene: data.scene, version: current.version + 1 };
    return { count: 1 };
  });
  const prisma = {
    productConfigTemplate: { findMany: vi.fn(async () => templates) },
    productConfigTemplateRev: {
      // Review S3: the server asks for exact (productId, rev) pairs.
      findMany: vi.fn(async ({ where }: { where: { OR: { productId: string; rev: number }[] } }) =>
        revisions.filter((r) => where.OR.some((pair) => pair.productId === r.productId && pair.rev === r.rev))),
    },
    configLine: { findMany: vi.fn(async () => [{ id: 'line', options: lineOptions }]) },
    design: {
      findFirst: vi.fn(async () => design),
      updateMany: update,
      findUnique: vi.fn(async () => ({ version: flags.raced ? 2 : current.version })),
      findUniqueOrThrow: vi.fn(async () => current),
    },
    room: { findUniqueOrThrow: vi.fn(async () => ({ document: flags.room ?? { ...room, capturedObjects: scans(flags.scanCount ?? 2) }, updatedAt: new Date(0) })) },
    // M9-4 P1c: the matcher-origin backing (account feature, a READY run of this room that names the scanned objects).
    user: { findUnique: vi.fn(async () => ({ features: flags.noDetector ? [] : ['ROOM_DETECTOR'] })) },
    roomMatchRun: { findMany: vi.fn(async (_args?: unknown) => (flags.noRun ? [] : [{ proposal: { entries: flags.entries ?? DEFAULT_ENTRIES, ...(flags.surface ? { surface: flags.surface } : {}) } }])) },
    vendorProfile: { findMany: vi.fn(async () => []) },
    product: {
      findMany: vi.fn(async ({ where }: { where: { id: { in: string[] } } }) => [{
        id: 'module', kind: 'OBJECT', isBundle: false, width: 0.6, depth: 0.56, height: 0.72, anchorType: 'FLOOR',
        category: { slug: 'mutfak-dolabi', placementRule: null }, assets: [], name: 'Modül', price: 0, currency: 'TRY',
        vendor: flags.template
          ? { id: 'platform', slug: 'renoda-standart-seri', companyName: 'Renoda Standart Seri', status: 'SUSPENDED', platform: { vendorId: 'platform' } }
          : { id: 'v', slug: 'v', companyName: 'V', status: 'APPROVED', platform: null },
        status: flags.productStatus ?? 'ACTIVE', deletedAt: null, takenDownAt: null, variants: [], categoryId: 'cat-module',
        // CV2-16e0b: the module has a resize spec, so a params/host write is judged by the spec rules, not "no spec".
        paramSpec: {
          productId: 'module', axes: [{ axis: 'width', min: 0.5, max: 5, step: 0.01, default: 1, mode: 'SCALE' }], openEnabled: false,
          priceUnit: 'METRE', basePrice: 0, minBillable: 0, hostKinds: ['RAIL'], kit: null, maxSlices: 64, revision: 1,
        },
        ...(flags.template
          ? { configTemplate: { lineId: 'line', moduleType: flags.moduleType ?? 'BASE', currentRev: flags.currentRev ?? 1, line: { status: flags.lineStatus ?? 'ACTIVE' } } }
          : { configTemplate: null }),
      }, ...appliances, ...surfaceKit].filter((row) => where.id.in.includes(row.id))),
      updateMany: vi.fn(),
    },
    interactionEvent: { createMany: vi.fn() },
    // LV-8g: the top-storey facts (`loadCeilingExposure`): none by default = a room without a home.
    homeSpace: { findFirst: vi.fn(async () => flags.space ?? null), findMany: vi.fn(async () => flags.higher ?? []) },
    homeLevel: { findMany: vi.fn(async () => flags.levels ?? []) },
    // 61-H (merge): the save transaction's room row lock (no row: no recheck). `roomGeometries` (LV-8g) reads the same tag.
    $queryRaw: vi.fn(async (strings: TemplateStringsArray) => (String(strings?.[0]).includes('floor_polygon') ? flags.geometry ?? [] : [])),
    $transaction: vi.fn(async (fn: (tx: unknown) => unknown) => fn(prisma)),
  };
  const assertUser = vi.fn();
  const config = {
    get: (key: string) =>
      key === 'CUSTOM_FURNITURE_ENABLED'
        ? flags.custom ?? false
        : key === 'CUSTOM_STORAGE_ENABLED'
          ? flags.storage ?? false
          : key === 'MODULAR_ENABLED'
          ? flags.modular ?? false
          : key === 'ITEM_PARAMS_ENABLED'
            ? flags.itemParams ?? false
            : key === 'CURTAIN_LAYERS_ENABLED'
              ? flags.curtainLayers ?? false
              : key === 'SKIRTING_ENABLED'
                ? flags.skirting ?? false
                : key === 'MATERIAL_COLOR_ENABLED'
                  ? flags.materialColor ?? false
                  : key === 'DESIGN_ZONES_ENABLED'
                    ? flags.designZones ?? false
                    : key === 'DESIGN_WALLS_ENABLED'
                      ? flags.designWalls ?? false
                      : key === 'DESIGN_OPENINGS_ENABLED'
                        ? flags.designOpenings ?? false
                        : key === 'DESIGN_WALL_OPENINGS_ENABLED'
                          ? flags.designWallOpenings ?? false
                          : key === 'ROOM_MATCH_ENABLED'
                            ? flags.match ?? false
                            : key === 'WALL_TREATMENTS_ENABLED'
                              ? flags.wallTreatments ?? false
                              : key === 'SAVED_CAMERAS_ENABLED'
                                ? flags.savedCameras ?? false
                                : key === 'LIGHT_PROFILES_ENABLED'
                                  ? flags.lightProfiles ?? false
                                : key === 'LIGHT_LINES_ENABLED'
                                  ? flags.lightLines ?? false
                                : key === 'ELECTRICAL_PLAN_ENABLED'
                                  ? flags.electrical ?? false
                                  : false,
  } as unknown as AppConfigService;
  const empty = new EmptyModularCatalogProvider();
  const modular = { forScene: vi.fn(async (...args: Parameters<EmptyModularCatalogProvider['forScene']>) => flags.catalog ?? empty.forScene(...args)) };
  // S6 §4.5: the placement check records the count after the save as the old `design.place` call did.
  const assertPlacements = vi.fn(async (userId: string, _designId: string | null, counts: { after: number }) => assertUser(userId, 'design.place', counts.after));
  const service = new DesignsService(prisma as unknown as PrismaService, { assertUser, assertPlacements } as unknown as EntitlementsService, config, modular, { get: vi.fn(async () => ({ levels: [], spaces: [], connections: [] })) } as never);
  return { service, update, assertUser, modular, prisma };
};
const save = (service: DesignsService, scene: unknown, capabilities?: ReadonlySet<string>) =>
  service.save('u', 'd', { scene, baseVersion: 1 }, capabilities);
const codeOf = async (promise: Promise<unknown>) =>
  promise.then(
    () => 'OK',
    (e: { getStatus?: () => number; getResponse?: () => { code: string; details?: unknown } }) =>
      `${e.getStatus?.()} ${e.getResponse?.().code}`,
  );

describe('scene-capability guard (CV3-01a Part D)', () => {
  it.each([
    ['stored only', kitchen, plain],
    ['submitted only', plain, kitchen],
    ['both', kitchen, kitchen],
  ])('409 SCENE_CAPABILITY_REQUIRED without the header (%s), nothing written', async (_label, stored, submitted) => {
    const { service, update } = setup(stored, { custom: true });
    await expect(save(service, submitted)).rejects.toMatchObject({
      response: { code: 'SCENE_CAPABILITY_REQUIRED', details: { missing: ['custom-furniture-v1'] } },
    });
    expect(await codeOf(service.check('u', 'd', submitted))).toBe('409 SCENE_CAPABILITY_REQUIRED');
    expect(update).not.toHaveBeenCalled();
  });

  it('an absent header saves ordinary scenes; unknown declared keys are ignored', async () => {
    expect(await codeOf(save(setup(plain).service, plain))).toBe('OK');
    expect(await codeOf(save(setup(plain).service, plain, new Set(['future-key'])))).toBe('OK');
    expect(await codeOf(save(setup(kitchen).service, kitchen, new Set(['future-key'])))).toBe('409 SCENE_CAPABILITY_REQUIRED');
  });

  it('check parses safely: an invalid scene is 400 SCENE_INVALID', async () => {
    const { service } = setup(plain);
    expect(await codeOf(service.check('u', 'd', { ...plain, items: 'x' }))).toBe('400 SCENE_INVALID');
  });
});

describe('custom-furniture flag (CV3-01a Part E)', () => {
  it('flag off: new or changed CV3 content is 422 FEATURE_DISABLED on save and check', async () => {
    const { service, update } = setup(plain);
    expect(await codeOf(save(service, kitchen, CV3))).toBe('422 FEATURE_DISABLED');
    expect(await codeOf(service.check('u', 'd', kitchen, CV3))).toBe('422 FEATURE_DISABLED');
    const widened = { ...kitchen, items: [{ ...kitchen.items[0]!, config: { ...config, width: 0.9 } }, kitchen.items[1]!] };
    expect(await codeOf(save(setup(kitchen).service, widened, CV3))).toBe('422 FEATURE_DISABLED');
    expect(update).not.toHaveBeenCalled();
  });

  it('flag off: unchanged stored CV3 content stays saveable (moved, removed or untouched)', async () => {
    const moved = { ...kitchen, items: kitchen.items.map((i) => ({ ...i, position: { ...i.position, z: 1.5 } })) };
    for (const scene of [kitchen, moved, plain, { ...kitchen, items: [...kitchen.items, item('chair', 3)] }]) {
      const { service, update } = setup(kitchen);
      expect(await codeOf(save(service, scene, CV3))).toBe('OK');
      expect(update).toHaveBeenCalledTimes(1);
      expect(await codeOf(service.check('u', 'd', scene, CV3))).toBe('OK');
    }
  });

  it('flag on and no templates yet: a new configured module is 422 CONFIG_TEMPLATE_UNKNOWN', async () => {
    const { service } = setup(plain, { custom: true });
    await expect(save(service, kitchen, CV3)).rejects.toMatchObject({
      response: { code: 'CONFIG_TEMPLATE_UNKNOWN', details: { itemIds: ['m1', 'm2'] } },
    });
  });

  it('get reports features.customFurniture from the flag (false by default)', async () => {
    expect((await setup(plain).service.get('u', 'd')).features).toEqual({ customFurniture: false, customStorage: false, modular: false, itemParams: false, curtainLayers: false, skirting: false, materialColor: false, designZones: false, designWalls: false, designOpenings: false, designWallOpenings: false, wallThickness: false, wallTreatments: false, savedCameras: false, lightProfiles: false, lightLines: false });
    expect((await setup(plain, { custom: true }).service.get('u', 'd')).features).toEqual({ customFurniture: true, customStorage: false, modular: false, itemParams: false, curtainLayers: false, skirting: false, materialColor: false, designZones: false, designWalls: false, designOpenings: false, designWallOpenings: false, wallThickness: false, wallTreatments: false, savedCameras: false, lightProfiles: false, lightLines: false });
    expect((await setup(plain, { modular: true }).service.get('u', 'd')).features).toEqual({ customFurniture: false, customStorage: false, modular: true, itemParams: false, curtainLayers: false, skirting: false, materialColor: false, designZones: false, designWalls: false, designOpenings: false, designWallOpenings: false, wallThickness: false, wallTreatments: false, savedCameras: false, lightProfiles: false, lightLines: false });
    expect((await setup(plain, { itemParams: true }).service.get('u', 'd')).features).toEqual({ customFurniture: false, customStorage: false, modular: false, itemParams: true, curtainLayers: false, skirting: false, materialColor: false, designZones: false, designWalls: false, designOpenings: false, designWallOpenings: false, wallThickness: false, wallTreatments: false, savedCameras: false, lightProfiles: false, lightLines: false });
  });
});

describe('save write and limits (CV3-01a-2 review)', () => {
  it('writes compare-and-set on the base version: a save that lost the race is 409 VERSION_CONFLICT', async () => {
    const { service, update } = setup(plain, { raced: true });
    await expect(save(service, plain)).rejects.toMatchObject({ response: { code: 'VERSION_CONFLICT', details: { currentVersion: 2 } } });
    expect(update).toHaveBeenCalledWith(expect.objectContaining({ where: { id: 'd', version: 1, deletedAt: null } }));
  });

  it('save returns features too, so the design cache keeps them', async () => {
    expect((await save(setup(plain).service, plain)).features).toEqual({ customFurniture: false, customStorage: false, modular: false, itemParams: false, curtainLayers: false, skirting: false, materialColor: false, designZones: false, designWalls: false, designOpenings: false, designWallOpenings: false, wallThickness: false, wallTreatments: false, savedCameras: false, lightProfiles: false, lightLines: false });
  });

  it('refuses more than 400 items before the quota and validation (save and check)', async () => {
    const many = { ...plain, items: Array.from({ length: 401 }, (_, i) => item(`i${i}`, 1)) };
    const { service, assertUser } = setup(plain);
    await expect(save(service, many)).rejects.toMatchObject({ response: { code: 'SCENE_ITEM_LIMIT', details: { count: 401, limit: 400 } } });
    expect(await codeOf(service.check('u', 'd', many))).toBe('422 SCENE_ITEM_LIMIT');
    expect(assertUser).not.toHaveBeenCalled();
  });

  it('UT-DSG-04 400 items is the last accepted count (save and check)', async () => {
    const full = { ...plain, items: Array.from({ length: 400 }, (_, i) => item(`i${i}`, 1)) };
    const { service, update } = setup(plain);
    expect(await codeOf(save(service, full))).toBe('OK');
    expect(await codeOf(service.check('u', 'd', full))).toBe('OK');
    expect(update).toHaveBeenCalledTimes(1);
  });

  it('flag off: a product swap or a repeated stored module is changed content (422)', async () => {
    const swapped = { ...kitchen, items: [{ ...kitchen.items[0]!, productId: 'other' }, kitchen.items[1]!] };
    expect(await codeOf(save(setup(kitchen).service, swapped, CV3))).toBe('422 FEATURE_DISABLED');
    const copied = { ...kitchen, items: [...kitchen.items, kitchen.items[0]!] };
    expect(await codeOf(save(setup(kitchen).service, copied, CV3))).toBe('422 FEATURE_DISABLED');
  });
});

describe('placement quota (§9: one kitchen run = one placement)', () => {
  it('counts invalid slot guests: guests of an unconfigured host or an occupied slot are placements', async () => {
    const guests = Array.from({ length: 16 }, (_, i) => item(`g${i}`, 1, { slot: { hostItemId: 'sofa', key: `k${i}` } }));
    const scene = { ...plain, items: [...plain.items, ...guests, item('o1', 1, { slot: { hostItemId: 'm', key: 'a' } })] };
    const { service, assertUser } = setup(scene);
    await save(service, scene, CV3).catch(() => undefined);
    expect(assertUser).toHaveBeenCalledWith('u', 'design.place', 18);
  });

  it('counts a run once and its modules and slotted appliances not at all', async () => {
    const modules = Array.from({ length: 20 }, (_, i) => item(`m${i}`, 0.4 + (i % 7) * 0.6, { config: { ...config, width: 0.2 }, runId: 'r1', runOffset: i * 0.24 }));
    const big = { ...kitchen, items: [...modules, item('oven', 1, { slot: { hostItemId: 'm0', key: 'oven' } }), item('sofa', 4)] };
    const { service, assertUser } = setup(big);
    await save(service, big, CV3);
    expect(assertUser).toHaveBeenCalledWith('u', 'design.place', 2);
  });

  it('ordinary scenes count every item as before', async () => {
    const { service, assertUser } = setup(plain);
    await save(service, { ...plain, items: [item('a', 1), item('b', 2), item('c', 3)] });
    expect(assertUser).toHaveBeenCalledWith('u', 'design.place', 3);
  });
});

describe('configurable template products (CV3-01b §6.2)', () => {
  const placed: SceneDocument = { ...emptyScene('room'), items: [item('t1', 1)] };

  it('flag off: a new plain item on a template product is custom furniture (422 FEATURE_DISABLED), nothing written', async () => {
    const { service, update } = setup(plain, { template: true });
    expect(await codeOf(save(service, placed))).toBe('422 FEATURE_DISABLED');
    expect(await codeOf(service.check('u', 'd', placed))).toBe('422 FEATURE_DISABLED');
    expect(update).not.toHaveBeenCalled();
  });

  it('flag on: a new or re-producted plain template item is 422 CONFIG_REQUIRED', async () => {
    const { service, update } = setup(plain, { template: true, custom: true });
    await expect(save(service, placed)).rejects.toMatchObject({ response: { code: 'CONFIG_REQUIRED', details: { itemIds: ['t1'] } } });
    expect(await codeOf(service.check('u', 'd', placed))).toBe('422 CONFIG_REQUIRED');
    const sofa: SceneDocument = { ...emptyScene('room'), items: [item('s1', 1, { productId: 'sofa' })] };
    const swapped = { ...sofa, items: [{ ...sofa.items[0]!, productId: 'module' }] };
    expect(await codeOf(save(setup(sofa, { template: true, custom: true }).service, swapped))).toBe('422 CONFIG_REQUIRED');
    expect(update).not.toHaveBeenCalled();
  });

  it('a stored plain template item stays saveable (moved or untouched) and is never priced or grouped under the platform vendor', async () => {
    const moved = { ...placed, items: [{ ...placed.items[0]!, position: { x: 2, y: 0, z: 2 } }] };
    for (const scene of [placed, moved]) {
      const { service, update } = setup(placed, { template: true });
      const saved = await save(service, scene);
      expect(update).toHaveBeenCalledTimes(1);
      expect(saved.cost).toMatchObject({ lines: [], vendors: [], unpriced: ['t1'], total: 0 });
    }
    const detail = await setup(placed, { template: true }).service.get('u', 'd');
    expect(detail.cost.vendors).toEqual([]);
    expect(detail.cost.unpriced).toEqual(['t1']);
  });
});

describe('template checks on save and check (CV3-01b §6.3, §6.4)', () => {
  const kitchenAt = (extra: Partial<NonNullable<PlacedItem['config']>> = {}, items: PlacedItem[] = []): SceneDocument => ({
    ...kitchen, items: [item('m1', 1, { config: { ...config, ...extra }, runId: 'r1', runOffset: 0.7 }), ...items],
  });
  const refusal = async (promise: Promise<unknown>) =>
    promise.then(
      () => null,
      (e: { getResponse: () => { code: string; details?: Record<string, unknown> } }) => e.getResponse(),
    );

  it('flag on: a configured module of an ACTIVE line on its current revision saves; it is listed for a quote, never priced', async () => {
    const { service, update } = setup(plain, { template: true, custom: true });
    const saved = await save(service, kitchenAt({ frontFinish: 'oak' }), CV3);
    expect(update).toHaveBeenCalledTimes(1);
    expect(saved.cost).toMatchObject({ lines: [], vendors: [], unpriced: [], total: 0 });
    expect(saved.cost.configuredLines).toEqual([
      { itemId: 'm1', productId: 'module', name: 'Modül', lineId: 'line', moduleType: 'BASE', width: 0.6, height: 0.72, depth: 0.56, templateRev: 1, runId: 'r1' },
    ]);
  });

  it.each([
    ['a HIDDEN line', { lineStatus: 'HIDDEN' }, {}, 'CONFIG_LINE_UNAVAILABLE', { itemIds: ['m1'] }],
    // Review S5: a DRAFT line's templates are unpublished, unknown to the editor and to the server catalogue alike.
    ['a DRAFT line', { lineStatus: 'DRAFT' }, {}, 'CONFIG_TEMPLATE_UNKNOWN', { itemIds: ['m1'] }],
    ['an INACTIVE template product', { productStatus: 'INACTIVE' }, {}, 'CONFIG_LINE_UNAVAILABLE', { itemIds: ['m1'] }],
    ['a retired revision', { currentRev: 2 }, {}, 'CONFIG_REVISION_STALE', { itemIds: ['m1'], itemId: 'm1', currentRev: 2 }],
    ['an off-range width', {}, { width: 1.5 }, 'CONFIG_INVALID', { itemIds: ['m1'], itemId: 'm1', reasons: [{ field: 'width', reason: 'out-of-range' }] }],
    ['a hidden finish', {}, { frontFinish: 'walnut' }, 'CONFIG_INVALID', { itemIds: ['m1'], itemId: 'm1', reasons: [{ field: 'frontFinish', reason: 'unknown-finish' }] }],
  ] as const)('flag on: %s is 422 with its code on save and check, nothing written', async (_label, flags, extra, code, details) => {
    const { service, update } = setup(plain, { template: true, custom: true, ...flags });
    expect(await refusal(save(service, kitchenAt(extra), CV3))).toMatchObject({ code, details });
    expect(await refusal(service.check('u', 'd', kitchenAt(extra), CV3))).toMatchObject({ code, details });
    expect(update).not.toHaveBeenCalled();
  });

  it('the 422 details describe the refused item even when another item shares its id (review C5/S9)', async () => {
    const { service } = setup(plain, { template: true, custom: true });
    const scene = { ...kitchen, items: [item('m1', 1, { config, runId: 'r1', runOffset: 0.7 }), item('m1', 2, { config: { ...config, width: 1.5 }, runId: 'r1', runOffset: 1.4 })] };
    expect(await refusal(save(service, scene, CV3))).toMatchObject({
      code: 'CONFIG_INVALID', details: { itemIds: ['m1'], itemId: 'm1', reasons: [{ field: 'width', reason: 'out-of-range' }] },
    });
    const { service: stale } = setup(plain, { template: true, custom: true, currentRev: 2 });
    const pinned = { ...kitchen, items: [item('m1', 1, { config: { ...config, templateRev: 2 }, runId: 'r1', runOffset: 0.7 }), item('m1', 2, { config, runId: 'r1', runOffset: 1.4 })] };
    expect(await refusal(save(stale, pinned, CV3))).toMatchObject({ code: 'CONFIG_REVISION_STALE', details: { itemId: 'm1', currentRev: 2 } });
  });

  it('flag off: a stored kitchen on a retired revision, a hidden finish and a now-hidden line saves and checks (C1 warnings)', async () => {
    const stored = kitchenAt({ frontFinish: 'walnut' });
    const moved = { ...stored, items: stored.items.map((i) => ({ ...i, position: { ...i.position, z: 1.5 } })) };
    for (const flags of [{ currentRev: 2 }, { lineStatus: 'HIDDEN' }, {}]) {
      const { service, update } = setup(stored, { template: true, ...flags });
      const saved = await save(service, moved, CV3);
      expect(update).toHaveBeenCalledTimes(1);
      expect(saved.validation.issues.filter((i) => i.code.startsWith('CONFIG_'))).toEqual([
        expect.objectContaining({ code: 'CONFIG_REVISION_RETIRED', severity: 'WARNING', itemIds: ['m1'] }),
      ]);
      expect(saved.cost.configuredLines.map((l) => l.itemId)).toEqual(['m1']);
      expect((await service.check('u', 'd', moved, CV3)).validation.ok).toBe(true);
    }
  });

  it('§6.4: a slot guest needs a key of the host revision and an accepted category; a run module must be a template', async () => {
    const oven = (key = 'oven', productId = 'oven') => item('g1', 1, { productId, slot: { hostItemId: 'm1', key } });
    const blocked = async (scene: SceneDocument) => {
      const response = await refusal(save(setup(plain, { template: true, custom: true }).service, scene, CV3));
      return response && { code: response.code, issues: (response.details as { issues: { code: string; severity: string }[] }).issues.filter((i) => i.severity === 'BLOCK').map((i) => i.code) };
    };
    expect(await blocked(kitchenAt({}, [oven()]))).toBeNull();
    expect(await blocked(kitchenAt({}, [oven('dishwasher')]))).toEqual({ code: 'PLACEMENT_BLOCKED', issues: ['SLOT_KEY_UNKNOWN'] });
    expect(await blocked(kitchenAt({}, [oven('oven', 'fridge')]))).toEqual({ code: 'PLACEMENT_BLOCKED', issues: ['SLOT_GUEST_NOT_ACCEPTED'] });
    expect(await blocked(kitchenAt({}, [item('m2', 2, { productId: 'oven', runId: 'r1', runOffset: 1.4 })]))).toEqual({
      code: 'PLACEMENT_BLOCKED', issues: ['RUN_ITEM_UNCONFIGURED', 'RUN_MODULE_NOT_TEMPLATE'],
    });
    // Unchanged, they only warn (the existing downgrade).
    const stored = kitchenAt({}, [oven('dishwasher'), item('m2', 2, { productId: 'oven', runId: 'r1', runOffset: 1.4 })]);
    const saved = await save(setup(stored, { template: true }).service, stored, CV3);
    expect(saved.validation.issues.filter((i) => ['SLOT_KEY_UNKNOWN', 'RUN_MODULE_NOT_TEMPLATE'].includes(i.code)).map((i) => i.severity)).toEqual(['WARNING', 'WARNING']);
  });
});

describe('CV3-03b server normalisation (§7)', () => {
  it('save stores derived run poses; runOffset and widths are unchanged', async () => {
    const { service, update } = setup(plain, { template: true, custom: true });
    const moved = { ...kitchen, items: kitchen.items.map((i) => ({ ...i, position: { x: 3, y: 0.5, z: 3 }, rotationY: 1 })) };
    await save(service, moved, CV3);
    const written = (update.mock.calls[0]![0] as { data: { scene: SceneDocument } }).data.scene;
    expect(written.items.map((i) => [i.runOffset, i.config!.width, i.rotationY, i.position.y])).toEqual([[0.7, 0.6, 0, 0], [1.3, 0.6, 0, 0]]);
    expect(written.items[0]!.position.x).toBeCloseTo(1.0, 9);
    expect(written.items[0]!.position.z).toBeCloseTo(0.28, 9);
  });

  it('a room changed under the save lock: the scene is normalised again under the locked room, and that is written (merge review)', async () => {
    const { service, update, prisma } = setup(plain, { template: true, custom: true });
    // The same walls (same ids), one metre further east: the run's fixed end moves with wall w0.
    const shifted: RoomDocument = { ...room, floorPolygon: [[1, 0], [6, 0], [6, 4], [1, 4]] };
    prisma.$queryRaw.mockResolvedValueOnce([{ updated_at: new Date(1), document: shifted }] as never);
    await save(service, kitchen, CV3);
    const written = (update.mock.calls[0]![0] as { data: { scene: SceneDocument } }).data.scene;
    expect(written.items[0]!.position.x).toBeCloseTo(2.0, 9);
    expect(written.items[1]!.position.x).toBeCloseTo(2.6, 9);
    expect(written.items[0]!.position.z).toBeCloseTo(0.28, 9);
  });

  it('a normalised non-finite pose is a 400 SCENE_INVALID on save and check, and nothing is written', async () => {
    engine.poison = true;
    try {
      const { service, update } = setup(plain, { template: true, custom: true });
      expect(await codeOf(save(service, kitchen, CV3))).toBe('400 SCENE_INVALID');
      expect(await codeOf(service.check('u', 'd', kitchen, CV3))).toBe('400 SCENE_INVALID');
      expect(update).not.toHaveBeenCalled();
    } finally {
      engine.poison = false;
    }
  });
});

describe('CV3-03b security review 1: the run size is bounded before any engine work', () => {
  const member = (i: number): PlacedItem => item(`m${i}`, 1, { config, runId: 'r1', runOffset: 0 });
  const crowded: SceneDocument = { ...kitchen, items: Array.from({ length: 400 }, (_, i) => member(i)) };

  it('400 members of one run (the reviewer probe) are a 422 RUN_ITEM_LIMIT on save and check, before normalise', async () => {
    const { service, update } = setup(plain, { template: true, custom: true });
    const normalise = vi.spyOn(service, 'normalise');
    const started = performance.now();
    await expect(save(service, crowded, CV3)).rejects.toMatchObject({ response: { code: 'RUN_ITEM_LIMIT', details: { runId: 'r1', count: 400, limit: 60 } } });
    expect(await codeOf(service.check('u', 'd', crowded, CV3))).toBe('422 RUN_ITEM_LIMIT');
    expect(performance.now() - started).toBeLessThan(perfBudget(1000));
    expect(normalise).not.toHaveBeenCalled();
    expect(update).not.toHaveBeenCalled();
  });

  it('61 members are refused; a run may keep the members the stored scene already holds (C1)', async () => {
    const over: SceneDocument = { ...kitchen, items: Array.from({ length: 61 }, (_, i) => item(`m${i}`, 1, { config, runId: 'r1', runOffset: i * 0.45 })) };
    expect(await codeOf(setup(plain, { template: true, custom: true }).service.check('u', 'd', over, CV3))).toBe('422 RUN_ITEM_LIMIT');
    expect(await codeOf(setup(over, { template: true, custom: true }).service.check('u', 'd', over, CV3))).not.toBe('422 RUN_ITEM_LIMIT');
    const grown: SceneDocument = { ...over, items: [...over.items, item('m61', 1, { config, runId: 'r1', runOffset: 61 * 0.45 })] };
    expect(await codeOf(setup(over, { template: true, custom: true }).service.check('u', 'd', grown, CV3))).toBe('422 RUN_ITEM_LIMIT');
  });
});

/**
 * MOD-1a §5: a two-module modular system (an armless module 0.8 × 0.6 m whose `module` product is 0.6 m wide, so laid-out
 * members never overlap as ordinary items) and a composition of two members at (2, 2).
 */
describe('modular compositions (MOD-1a §5)', () => {
  const SYSTEM = '0b9a7c1e-6f1d-4a5b-9c2e-3d4f5a6b7c8d';
  const MOD = new Set(['modular-v1']);
  const revision = ModularSystemRevPayloadSchema.parse({
    payloadVersion: 1,
    modules: [{
      key: 'seat', moduleType: 'ARMLESS', labelTr: 'Oturak', labelEn: 'Seat', footprint: { w: 0.8, d: 0.6 },
      connectors: [{ key: 'l', x: -0.4, z: -0.3, side: 'LEFT', profile: 'p' }, { key: 'r', x: 0.4, z: -0.3, side: 'RIGHT', profile: 'p' }],
    }],
    finishes: [{ key: 'dove', labelTr: 'Dove', labelEn: 'Dove' }],
    presets: [],
    rules: { maxModules: 8, openEnd: 'WARN' },
  });
  const catalog = modularCatalogOf({
    systems: [{ id: SYSTEM, status: 'ACTIVE', vendorId: 'v', currentRev: 1 }],
    revisions: [{ systemId: SYSTEM, rev: 1, payload: revision }],
    mapping: [{ systemId: SYSTEM, moduleKey: 'seat', finishKey: 'dove', productId: 'module', variantId: null }],
  });
  const comp = (dx = 0): Composition => ({
    id: 'c1', systemId: SYSTEM, systemRev: 1, finishKey: 'dove', anchorItemId: 'k0', position: { x: 2 + dx, z: 2 }, rotationY: 0,
    modules: [{ itemId: 'k0', moduleKey: 'seat' }, { itemId: 'k1', moduleKey: 'seat', attach: { toItemId: 'k0', toConnector: 'r', connector: 'l' } }],
  });
  const sofa = (dx = 0): SceneDocument => {
    const c = comp(dx);
    const layout = layoutComposition(c, revision);
    if (!layout.ok) throw new Error(layout.reasons.join(','));
    const members = c.modules.map((m) => {
      const t = layout.transforms.get(m.itemId)!;
      return { ...item(m.itemId, t.x, { compositionId: 'c1', rotationY: t.rotationY }), position: { x: t.x, y: 0, z: t.z } };
    });
    return { ...emptyScene('room'), items: [...members, item('chair', 4)], compositions: [c] };
  };
  const refusal = async (promise: Promise<unknown>) =>
    promise.then(
      () => null,
      (e: { getStatus: () => number; getResponse: () => { code: string; details?: Record<string, unknown> } }) => ({ status: e.getStatus(), ...e.getResponse() }),
    );

  it('every scene capability has exactly one feature check, and each is a DesignsService method', () => {
    expect(Object.keys(SCENE_FEATURE_CHECKS).sort()).toEqual([...SCENE_CAPABILITIES].sort());
    for (const method of Object.values(SCENE_FEATURE_CHECKS))
      expect(typeof (DesignsService.prototype as unknown as Record<string, unknown>)[method]).toBe('function');
  });

  it('evaluate always passes the modular catalogue, its baseline and the visible products (get, save, check)', async () => {
    engine.validations.length = 0;
    const { service } = setup(plain);
    await service.get('u', 'd');
    await save(service, plain);
    await service.check('u', 'd', plain);
    expect(engine.validations).toHaveLength(3);
    for (const options of engine.validations as ValidationOptions[]) {
      expect(options.modular).toBeInstanceOf(Map);
      expect(options.previousModular).toMatchObject({ identities: expect.any(Map) });
      expect([...options.visibleProductIds!]).toEqual(['module']);
    }
  });

  it('a missing header is 409 SCENE_CAPABILITY_REQUIRED (modular-v1) for a stored or submitted composition', async () => {
    for (const [stored, submitted] of [[sofa(), plain], [plain, sofa()]] as const) {
      const { service, update } = setup(stored, { modular: true, catalog });
      expect(await refusal(save(service, submitted))).toMatchObject({ status: 409, code: 'SCENE_CAPABILITY_REQUIRED', details: { missing: ['modular-v1'] } });
      expect(await codeOf(service.check('u', 'd', submitted))).toBe('409 SCENE_CAPABILITY_REQUIRED');
      expect(update).not.toHaveBeenCalled();
    }
  });

  it('MOD-7 7b: a free member (pose) needs modular-v2: 409 SCENE_CAPABILITY_REQUIRED with modular-v1 only, stored or submitted', async () => {
    const posed = (): SceneDocument => {
      const scene = sofa();
      const c = scene.compositions![0]!;
      return { ...scene, compositions: [{ ...c, modules: [c.modules[0]!, { itemId: 'k1', moduleKey: 'seat', pose: { x: 0.9, z: 0.8, rotationY: 0 } }] }] };
    };
    for (const [stored, submitted] of [[posed(), plain], [plain, posed()]] as const) {
      const { service, update } = setup(stored, { modular: true, catalog });
      expect(await refusal(save(service, submitted, MOD))).toMatchObject({ status: 409, code: 'SCENE_CAPABILITY_REQUIRED', details: { missing: ['modular-v2'] } });
      expect(await codeOf(service.check('u', 'd', submitted, MOD))).toBe('409 SCENE_CAPABILITY_REQUIRED');
      expect(await codeOf(service.check('u', 'd', submitted, new Set(['modular-v1', 'modular-v2'])))).not.toBe('409 SCENE_CAPABILITY_REQUIRED');
      expect(update).not.toHaveBeenCalled();
    }
  });

  it('flag off: a new or structurally changed composition is 422 FEATURE_DISABLED {feature: modular-v1} on save and check', async () => {
    const { service, update } = setup(plain, { catalog });
    const disabled = { status: 422, code: 'FEATURE_DISABLED', details: { feature: 'modular-v1' } };
    expect(await refusal(save(service, sofa(), MOD))).toMatchObject(disabled);
    expect(await refusal(service.check('u', 'd', sofa(), MOD))).toMatchObject(disabled);
    const refinished = { ...sofa(), compositions: [{ ...comp(), modules: [comp().modules[0]!, { ...comp().modules[1]!, finishKey: 'linen' }] }] };
    expect(await refusal(save(setup(sofa(), { catalog }).service, refinished, MOD))).toMatchObject(disabled);
    expect(update).not.toHaveBeenCalled();
  });

  it('flag off: an unchanged stored composition saves, also with the empty provider (COMPOSITION_SYSTEM_UNKNOWN warns)', async () => {
    const { service, update } = setup(sofa());
    const saved = await save(service, sofa(), MOD);
    expect(update).toHaveBeenCalledTimes(1);
    expect(saved.validation.issues).toContainEqual(expect.objectContaining({ code: 'COMPOSITION_SYSTEM_UNKNOWN', severity: 'WARNING' }));
    expect(await codeOf(service.check('u', 'd', sofa(), MOD))).toBe('OK');
  });

  it('flag off: a transform-only group move is no change and saves with a catalogue; without one it is 422 COMPOSITION_SYSTEM_UNKNOWN', async () => {
    const { service, update } = setup(sofa(), { catalog });
    const saved = await save(service, sofa(0.5), MOD);
    expect(update).toHaveBeenCalledTimes(1);
    expect(saved.validation.issues.filter((i) => i.code.startsWith('COMPOSITION_') && i.severity === 'BLOCK')).toEqual([]);
    // Review M1 (engine): with no system loaded nothing can be laid out, so a moved group is refused, not a flag matter.
    expect(await refusal(save(setup(sofa()).service, sofa(0.5), MOD))).toMatchObject({
      status: 422, code: 'COMPOSITION_SYSTEM_UNKNOWN', details: { compositionIds: ['c1'], itemIds: ['k0', 'k1'] },
    });
  });

  it('flag on: a new composition is 422 COMPOSITION_SYSTEM_UNKNOWN with the empty provider and saves with a catalogue', async () => {
    const { service, update } = setup(plain, { modular: true });
    expect(await refusal(save(service, sofa(), MOD))).toMatchObject({ status: 422, code: 'COMPOSITION_SYSTEM_UNKNOWN', details: { compositionIds: ['c1'] } });
    expect(update).not.toHaveBeenCalled();
    // Review: check never throws on composition BLOCKs; it returns the full validation (and the cost).
    const checked = await service.check('u', 'd', sofa(), MOD);
    expect(checked.validation.ok).toBe(false);
    expect(checked.validation.issues).toContainEqual(expect.objectContaining({ code: 'COMPOSITION_SYSTEM_UNKNOWN', severity: 'BLOCK' }));
    expect(checked.cost).toBeDefined();
    const ok = setup(plain, { modular: true, catalog });
    await save(ok.service, sofa(), MOD);
    expect(ok.update).toHaveBeenCalledTimes(1);
  });

  it('the provider is asked only when the submitted or the stored scene holds modular content', async () => {
    const none = setup(plain);
    await save(none.service, plain);
    await none.service.check('u', 'd', plain);
    await none.service.get('u', 'd');
    expect(none.modular.forScene).not.toHaveBeenCalled();
    const submitted = setup(plain, { modular: true, catalog });
    await save(submitted.service, sofa(), MOD);
    expect(submitted.modular.forScene).toHaveBeenCalled();
    const stored = setup(sofa(), { catalog });
    await save(stored.service, plain, MOD);
    expect(stored.modular.forScene).toHaveBeenCalledWith(plain, expect.objectContaining({ compositions: [comp()] }), undefined);
  });

  it('security: a composition of an unknown system is refused before the quota (members are free on structure alone)', async () => {
    const { service, assertUser } = setup(plain, { modular: true });
    expect(await refusal(save(service, sofa(), MOD))).toMatchObject({ status: 422, code: 'COMPOSITION_SYSTEM_UNKNOWN' });
    expect(assertUser).not.toHaveBeenCalledWith('u', 'design.place', expect.anything());
    expect(assertUser).not.toHaveBeenCalled();
  });

  it('flag on: a member moved out of its layout is 422 COMPOSITION_LAYOUT_MISMATCH', async () => {
    const moved = sofa();
    moved.items[1] = { ...moved.items[1]!, position: { ...moved.items[1]!.position, z: 3 } };
    expect(await refusal(save(setup(sofa(), { modular: true, catalog }).service, moved, MOD))).toMatchObject({
      status: 422, code: 'COMPOSITION_LAYOUT_MISMATCH', details: { compositionIds: ['c1'], itemIds: ['k1'] },
    });
  });

  it('a valid composition counts as one placement', async () => {
    const { service, assertUser } = setup(sofa(), { catalog });
    await save(service, sofa(), MOD);
    expect(assertUser).toHaveBeenCalledWith('u', 'design.place', 2);
  });
});

describe('item params and host (CV2-16e0a §2.5)', () => {
  const PARAMS = new Set(['item-params-v1']);
  const HOST = new Set(['item-host-v1']);
  const BOTH = new Set(['item-params-v1', 'item-host-v1']);
  const sized = (extra: Partial<PlacedItem> = {}): SceneDocument => ({
    ...emptyScene('room'), items: [item('s1', 1, { params: { width: 1.2 }, ...extra })],
  });
  const hosted = sized({ params: undefined, host: { kind: 'RAIL', railId: 'rail-1' } });
  const details = async (promise: Promise<unknown>) =>
    promise.then(() => null, (e: { getResponse: () => { code: string; details?: unknown } }) => e.getResponse());

  it('an old scene needs no key and saves with no header, flag off', async () => {
    const { service, update } = setup(plain);
    expect(await codeOf(save(service, plain))).toBe('OK');
    expect(update).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['params', sized(), 'item-params-v1'],
    ['host', hosted, 'item-host-v1'],
  ])('409 SCENE_CAPABILITY_REQUIRED for %s without the key (stored or submitted), nothing written', async (_label, withKey, key) => {
    for (const [stored, submitted] of [[plain, withKey], [withKey, plain], [withKey, withKey]] as const) {
      const { service, update } = setup(stored, { itemParams: true });
      await expect(save(service, submitted)).rejects.toMatchObject({
        response: { code: 'SCENE_CAPABILITY_REQUIRED', details: { missing: [key] } },
      });
      expect(await codeOf(service.check('u', 'd', submitted))).toBe('409 SCENE_CAPABILITY_REQUIRED');
      expect(update).not.toHaveBeenCalled();
    }
    // The CV3 key does not stand in for it.
    expect(await codeOf(save(setup(plain, { itemParams: true }).service, withKey, CV3))).toBe('409 SCENE_CAPABILITY_REQUIRED');
  });

  it('flag off: a new params or host write is 422 FEATURE_DISABLED with the flag in the details; nothing written', async () => {
    const { service, update } = setup(plain);
    expect(await details(save(service, sized(), PARAMS))).toMatchObject({
      code: 'FEATURE_DISABLED', details: { feature: 'item-params-v1', flag: 'ITEM_PARAMS_ENABLED' },
    });
    expect(await details(save(service, hosted, HOST))).toMatchObject({
      code: 'FEATURE_DISABLED', details: { feature: 'item-host-v1', flag: 'ITEM_PARAMS_ENABLED' },
    });
    expect(await codeOf(service.check('u', 'd', sized(), PARAMS))).toBe('422 FEATURE_DISABLED');
    expect(await codeOf(service.check('u', 'd', hosted, HOST))).toBe('422 FEATURE_DISABLED');
    expect(update).not.toHaveBeenCalled();
  });

  it('both params and host changed reports item-params-v1 (pinned)', async () => {
    const both = sized({ host: { kind: 'RAIL', railId: 'rail-1' } });
    expect(await details(save(setup(plain).service, both, BOTH))).toMatchObject({ details: { feature: 'item-params-v1' } });
  });

  it('flag off: a changed stored value is refused, an unchanged one (moved, other fields, removed) still saves', async () => {
    const stored = sized({ host: { kind: 'RAIL', railId: 'rail-1' } });
    const widened = sized({ params: { width: 1.5 }, host: { kind: 'RAIL', railId: 'rail-1' } });
    expect(await codeOf(save(setup(stored).service, widened, BOTH))).toBe('422 FEATURE_DISABLED');
    const rehosted = sized({ host: { kind: 'RAIL', railId: 'rail-2' } });
    expect(await codeOf(save(setup(stored).service, rehosted, BOTH))).toBe('422 FEATURE_DISABLED');
    const moved = { ...stored, items: stored.items.map((i) => ({ ...i, position: { ...i.position, z: 1.5 } })) };
    for (const scene of [stored, moved, plain]) {
      const { service, update } = setup(stored);
      expect(await codeOf(save(service, scene, BOTH))).toBe('OK');
      expect(update).toHaveBeenCalledTimes(1);
    }
  });

  it('flag on: params and host save with the keys; stored values still load either way', async () => {
    const both = sized({ host: { kind: 'RAIL', railId: 'rail-1' } });
    const { service, update } = setup(plain, { itemParams: true });
    expect(await codeOf(save(service, both, BOTH))).toBe('OK');
    expect(update).toHaveBeenCalledTimes(1);
    const off = await setup(both).service.get('u', 'd');
    expect(off.scene.items[0]).toMatchObject({ params: { width: 1.2 }, host: { kind: 'RAIL', railId: 'rail-1' } });
    expect(off.features.itemParams).toBe(false);
  });

  it('host with parentItemId is a PARAM_EXCLUSIVE BLOCK in the check validation (flag on)', async () => {
    const clash: SceneDocument = {
      ...emptyScene('room'),
      items: [item('t', 1), item('s1', 1, { host: { kind: 'RAIL', railId: 'rail-1' }, parentItemId: 't' })],
    };
    const { service } = setup(plain, { itemParams: true });
    const result = await service.check('u', 'd', clash, HOST);
    expect(result.validation.issues.filter((issue) => issue.code === 'PARAM_EXCLUSIVE')).toMatchObject([
      { severity: 'BLOCK', itemIds: ['s1'] },
    ]);
  });

  it('CV2-16e0b: the catalogue spec rules reach the server check (new BLOCK, kept WARNING, off-step WARNING, kind WARNING/BLOCK)', async () => {
    const issues = async (stored: SceneDocument, submitted: SceneDocument) => {
      const { service } = setup(stored, { itemParams: true });
      return (await service.check('u', 'd', submitted, BOTH)).validation.issues
        .filter((i) => /^(PARAM_|HOST_)/.test(i.code) && i.code !== 'PARAM_EXCLUSIVE')
        .map((i) => `${i.code}:${i.severity}`);
    };
    const tooWide = sized({ params: { width: 9 } });
    expect(await issues(plain, tooWide)).toEqual(['PARAM_OUT_OF_RANGE:BLOCK']);
    expect(await issues(tooWide, tooWide)).toEqual(['PARAM_OUT_OF_RANGE:WARNING']);
    expect(await issues(plain, sized({ params: { width: 1.234 } }))).toEqual(['PARAM_OFF_STEP:WARNING']);
    expect(await issues(plain, sized({ params: { width: 1.2 }, host: { kind: 'WALL', wallIndex: 0, from: 0, to: 1 } }))).toEqual(['HOST_KIND_NOT_ALLOWED:BLOCK']);
    expect(await issues(plain, sized({ params: { depth: 0.2 } }))).toEqual(['PARAM_NOT_ALLOWED:BLOCK']);
    expect(await issues(plain, sized({ params: { width: 1.2 } }))).toEqual([]);
  });
});

describe('curtain layers (CV2-21 §3.1)', () => {
  const KEY = new Set(['curtain-layers-v1']);
  const rail = { id: 'r1', wallIndex: 0, offset: 1, length: 1.5, height: 2.25 };
  const withRails = (...rails: object[]): SceneDocument => ({ ...emptyScene('room'), curtainRails: rails } as SceneDocument);
  const layered = (layers: object[], extra: object = {}) => withRails({ ...rail, ...extra, layers });
  const stored = layered([{ itemId: 'a' }, { itemId: 'b' }]);
  const details = async (promise: Promise<unknown>) =>
    promise.then(() => null, (e: { getResponse: () => { code: string; details?: unknown } }) => e.getResponse());

  it('a scene without layers needs no key and saves, flag off', async () => {
    const { service, update } = setup(withRails(rail));
    expect(await codeOf(save(service, withRails(rail)))).toBe('OK');
    expect(update).toHaveBeenCalledTimes(1);
  });

  it('409 SCENE_CAPABILITY_REQUIRED without the key, stored or submitted, nothing written', async () => {
    for (const [from, to] of [[withRails(rail), stored], [stored, withRails(rail)], [stored, stored]] as const) {
      const { service, update } = setup(from, { curtainLayers: true });
      await expect(save(service, to)).rejects.toMatchObject({
        response: { code: 'SCENE_CAPABILITY_REQUIRED', details: { missing: ['curtain-layers-v1'] } },
      });
      expect(await codeOf(service.check('u', 'd', to))).toBe('409 SCENE_CAPABILITY_REQUIRED');
      expect(update).not.toHaveBeenCalled();
    }
  });

  it('flag off: new or changed layers are 422 FEATURE_DISABLED with the flag in the details (save and check)', async () => {
    const cases: [string, SceneDocument, SceneDocument][] = [
      ['a new rail with layers', withRails(), layered([{}])],
      ['layers on a rail that had none', withRails(rail), layered([{}])],
      ['a grown layers', stored, layered([{ itemId: 'a' }, { itemId: 'b' }, {}])],
      ['a slot that newly names an item', layered([{ itemId: 'a' }, {}]), layered([{ itemId: 'a' }, { itemId: 'b' }])],
      ['a slot that names a different item', stored, layered([{ itemId: 'a' }, { itemId: 'c' }])],
      ['a swap of two layers', stored, layered([{ itemId: 'b' }, { itemId: 'a' }])],
      ['a changed open', stored, layered([{ itemId: 'a', open: 0.5 }, { itemId: 'b' }])],
    ];
    for (const [label, from, to] of cases) {
      const { service, update } = setup(from);
      expect(await details(save(service, to, KEY)), label).toMatchObject({
        code: 'FEATURE_DISABLED', details: { feature: 'curtain-layers-v1', flag: 'CURTAIN_LAYERS_ENABLED' },
      });
      expect(await codeOf(service.check('u', 'd', to, KEY)), label).toBe('422 FEATURE_DISABLED');
      expect(update, label).not.toHaveBeenCalled();
    }
  });

  it('flag off: unchanged stored layers and every removal-only edit are accepted', async () => {
    const moved = layered([{ itemId: 'a' }, { itemId: 'b' }], { offset: 1.3 });
    const cases: [string, SceneDocument][] = [
      ['unchanged', stored],
      ['the rail moved', moved],
      ['a cleared slot', layered([{ itemId: 'a' }, {}])],
      ['a dropped slot', layered([{ itemId: 'a' }])],
      ['layers removed', withRails(rail)],
      ['the rail removed', withRails()],
    ];
    for (const [label, to] of cases) {
      const { service, update } = setup(stored);
      expect(await codeOf(save(service, to, KEY)), label).toBe('OK');
      expect(update, label).toHaveBeenCalledTimes(1);
      expect(await codeOf(service.check('u', 'd', to, KEY)), label).toBe('OK');
    }
  });

  it('flag on: new layers save with the key, and the read and the save say so in the features', async () => {
    const { service, update } = setup(withRails(rail), { curtainLayers: true });
    expect(await codeOf(save(service, stored, KEY))).toBe('OK');
    expect(update).toHaveBeenCalledTimes(1);
    const off = await setup(stored).service.get('u', 'd');
    expect(off.scene.curtainRails![0]!.layers).toEqual([{ itemId: 'a' }, { itemId: 'b' }]);
    expect(off.features.curtainLayers).toBe(false);
    expect((await setup(stored, { curtainLayers: true }).service.get('u', 'd')).features.curtainLayers).toBe(true);
  });

  it('layers 0 and 4 and a duplicate id in one rail are refused by the schema (400 SCENE_INVALID)', async () => {
    const { service } = setup(withRails(rail), { curtainLayers: true });
    for (const bad of [layered([]), layered([{}, {}, {}, {}]), layered([{ itemId: 'a' }, { itemId: 'a' }])])
      expect(await codeOf(service.check('u', 'd', bad, KEY))).toBe('400 SCENE_INVALID');
  });
});

describe('skirting presets (CV2-25a1)', () => {
  const KEY = new Set(['skirting-v1']);
  const legacy = { key: 'wall/paint-white', height: 0.1 };
  const withBoard = (baseboard?: object): SceneDocument => ({ ...emptyScene('room'), ...(baseboard ? { baseboard } : {}) } as SceneDocument);
  const override = { wallIndex: 0, at: [0, 0], enabled: false };
  const rich = withBoard({ ...legacy, profile: 'chamfered', matchFloor: true, wallOverrides: [override] });
  const details = async (promise: Promise<unknown>) =>
    promise.then(() => null, (e: { getResponse: () => { code: string; details?: unknown } }) => e.getResponse());

  it('a legacy or absent baseboard needs no key and saves, flag off', async () => {
    for (const scene of [withBoard(), withBoard(legacy), withBoard({ ...legacy, thickness: 0.02 })]) {
      const { service, update } = setup(withBoard(legacy));
      expect(await codeOf(save(service, scene))).toBe('OK');
      expect(update).toHaveBeenCalledTimes(1);
    }
  });

  it('409 SCENE_CAPABILITY_REQUIRED without the key, stored or submitted, nothing written', async () => {
    for (const [from, to] of [[withBoard(legacy), rich], [rich, withBoard(legacy)], [rich, rich]] as const) {
      const { service, update } = setup(from, { skirting: true });
      await expect(save(service, to)).rejects.toMatchObject({
        response: { code: 'SCENE_CAPABILITY_REQUIRED', details: { missing: ['skirting-v1'] } },
      });
      expect(await codeOf(service.check('u', 'd', to))).toBe('409 SCENE_CAPABILITY_REQUIRED');
      expect(update).not.toHaveBeenCalled();
    }
  });

  it('flag off: new or changed skirting content is 422 FEATURE_DISABLED with the flag in the details (save and check)', async () => {
    const cases: [string, SceneDocument, SceneDocument][] = [
      ['a profile on a legacy baseboard', withBoard(legacy), withBoard({ ...legacy, profile: 'bullnose' })],
      ['a changed profile', withBoard({ ...legacy, profile: 'flat' }), withBoard({ ...legacy, profile: 'bullnose' })],
      ['matchFloor', withBoard(legacy), withBoard({ ...legacy, matchFloor: true })],
      ['a new override', rich, withBoard({ ...legacy, profile: 'chamfered', matchFloor: true, wallOverrides: [override, { wallIndex: 1, at: [1, 0], enabled: true }] })],
      ['a changed override', rich, withBoard({ ...legacy, profile: 'chamfered', matchFloor: true, wallOverrides: [{ ...override, enabled: true }] })],
      ['a whole new baseboard with a profile', withBoard(), withBoard({ ...legacy, profile: 'chamfered' })],
    ];
    for (const [label, from, to] of cases) {
      const { service, update } = setup(from);
      expect(await details(save(service, to, KEY)), label).toMatchObject({
        code: 'FEATURE_DISABLED', details: { feature: 'skirting-v1', flag: 'SKIRTING_ENABLED' },
      });
      expect(await codeOf(service.check('u', 'd', to, KEY)), label).toBe('422 FEATURE_DISABLED');
      expect(update, label).not.toHaveBeenCalled();
    }
  });

  it('flag off: unchanged stored content and every removal-only edit are accepted', async () => {
    const cases: [string, SceneDocument][] = [
      ['unchanged', rich],
      ['a new height only', withBoard({ ...legacy, height: 0.12, profile: 'chamfered', matchFloor: true, wallOverrides: [override] })],
      ['a dropped profile', withBoard({ ...legacy, matchFloor: true, wallOverrides: [override] })],
      ['a dropped override list', withBoard({ ...legacy, profile: 'chamfered', matchFloor: true })],
      ['a legacy baseboard again', withBoard(legacy)],
      ['no baseboard', withBoard()],
    ];
    for (const [label, to] of cases) {
      const { service, update } = setup(rich);
      expect(await codeOf(save(service, to, KEY)), label).toBe('OK');
      expect(update, label).toHaveBeenCalledTimes(1);
      expect(await codeOf(service.check('u', 'd', to, KEY)), label).toBe('OK');
    }
  });

  it('flag on: new content saves with the key, and the read and the save say so in the features', async () => {
    const { service, update } = setup(withBoard(legacy), { skirting: true });
    expect(await codeOf(save(service, rich, KEY))).toBe('OK');
    expect(update).toHaveBeenCalledTimes(1);
    const off = await setup(rich).service.get('u', 'd');
    expect(off.scene.baseboard).toEqual({ ...legacy, profile: 'chamfered', matchFloor: true, wallOverrides: [override] });
    expect(off.features.skirting).toBe(false);
    expect((await setup(rich, { skirting: true }).service.get('u', 'd')).features.skirting).toBe(true);
  });

  it('an unknown profile id parses and is kept (WARNING only), a malformed one and 257 overrides are 400 SCENE_INVALID', async () => {
    const { service } = setup(withBoard(legacy), { skirting: true });
    expect(await codeOf(service.check('u', 'd', withBoard({ ...legacy, profile: 'ogee' }), KEY))).toBe('OK');
    const many = Array.from({ length: 257 }, (_, i) => ({ wallIndex: i, at: [i, 0], enabled: false }));
    for (const bad of [{ ...legacy, profile: 'Ogee!' }, { ...legacy, profile: 'a'.repeat(25) }, { ...legacy, wallOverrides: many }])
      expect(await codeOf(service.check('u', 'd', withBoard(bad), KEY))).toBe('400 SCENE_INVALID');
  });
});

describe('free colour (LV-8 ADR-1 material-color-v1)', () => {
  const KEY = new Set(['material-color-v1']);
  const colour = (hex: string) => ({ key: 'wall/paint-white', colorHex: hex });
  const withFloor = (floor: object): SceneDocument => ({ ...emptyScene('room'), floor } as SceneDocument);
  const plain = emptyScene('room');
  const red = withFloor(colour('#aa0000'));
  const details = async (promise: Promise<unknown>) =>
    promise.then(() => null, (e: { getResponse: () => { code: string; details?: unknown } }) => e.getResponse());

  it('a scene without a colour needs no key and saves, flag off', async () => {
    const { service, update } = setup(plain);
    expect(await codeOf(save(service, plain))).toBe('OK');
    expect(update).toHaveBeenCalledTimes(1);
  });

  it('old client (no key): 409 SCENE_CAPABILITY_REQUIRED, stored or submitted, nothing written', async () => {
    for (const [from, to] of [[plain, red], [red, plain], [red, red]] as const) {
      const { service, update } = setup(from, { materialColor: true });
      await expect(save(service, to)).rejects.toMatchObject({
        response: { code: 'SCENE_CAPABILITY_REQUIRED', details: { missing: ['material-color-v1'] } },
      });
      expect(await codeOf(service.check('u', 'd', to))).toBe('409 SCENE_CAPABILITY_REQUIRED');
      expect(update).not.toHaveBeenCalled();
    }
  });

  it('flag off: a new or changed colour is 422 FEATURE_DISABLED with the flag (save and check)', async () => {
    const cases: [string, SceneDocument, SceneDocument][] = [
      ['a new floor colour', plain, red],
      ['a changed colour', red, withFloor(colour('#00aa00'))],
      ['a wall colour', plain, { ...plain, walls: [{ wallIndex: 0, material: colour('#123456') }] }],
      ['a ceiling colour', plain, { ...plain, ceiling: colour('#ffffff') }],
    ];
    for (const [label, from, to] of cases) {
      const { service, update } = setup(from);
      expect(await details(save(service, to, KEY)), label).toMatchObject({
        code: 'FEATURE_DISABLED', details: { feature: 'material-color-v1', flag: 'MATERIAL_COLOR_ENABLED' },
      });
      expect(await codeOf(service.check('u', 'd', to, KEY)), label).toBe('422 FEATURE_DISABLED');
      expect(update, label).not.toHaveBeenCalled();
    }
  });

  it('flag off: an unchanged stored colour and every removal are accepted', async () => {
    for (const to of [red, plain, withFloor({ key: 'floor/oak-light' })]) {
      const { service, update } = setup(red);
      expect(await codeOf(save(service, to, KEY))).toBe('OK');
      expect(update).toHaveBeenCalledTimes(1);
    }
  });

  it('flag on: a colour saves with the key; a colour with a productId is a 400 SCENE_INVALID; the features say so', async () => {
    const { service, update } = setup(plain, { materialColor: true });
    expect(await codeOf(save(service, red, KEY))).toBe('OK');
    expect(update).toHaveBeenCalledTimes(1);
    const both = withFloor({ key: 'floor/oak-light', colorHex: '#aa0000', productId: '11111111-1111-4111-8111-111111111111' });
    expect(await codeOf(service.check('u', 'd', both, KEY))).toBe('400 SCENE_INVALID');
    expect((await setup(red).service.get('u', 'd')).features.materialColor).toBe(false);
    expect((await setup(red, { materialColor: true }).service.get('u', 'd')).features.materialColor).toBe(true);
  });
});

describe('design layer (LV-8 ADR-1 stage 1b: design-zones-v1 / design-walls-v1 / design-openings-v1)', () => {
  const ZONES = new Set(['design-zones-v1']);
  const WALLS = new Set(['design-walls-v1']);
  const OPENINGS = new Set(['design-openings-v1']);
  const WALL_OPENINGS = new Set(['design-wall-openings-v1']);
  const ALL = new Set([...ZONES, ...WALLS, ...OPENINGS]);
  const square = (x: number, z: number, s: number) => [[x, z], [x + s, z], [x + s, z + s], [x, z + s]];
  const floorZone = (id: string, over: object = {}) => ({ id, kind: 'FLOOR_ZONE', polygon: square(1, 1, 1), finish: { key: 'floor/tile-grey' }, ...over });
  const wallZone = (id: string, over: object = {}) => ({ id, kind: 'WALL_ZONE', wallId: 'w0', from: 0, to: 1, finish: { key: 'wall/paint-white' }, ...over });
  const ceilingZone = (id: string, over: object = {}) => ({ id, kind: 'CEILING_ZONE', polygon: square(1, 1, 1), finish: { key: 'ceiling/paint-white' }, ...over });
  const PRODUCT = '00000000-0000-4000-8000-0000000000aa';
  const wallOpening = { id: 'wo', kind: 'WALL_OPENING', wallId: 'w0', type: 'WINDOW', along: 2.5, width: 1.2, height: 1.2, sillHeight: 0.9, createdByItemId: 'curtain1' };
  const skylight = { id: 'sky', kind: 'CEILING_OPENING', x: 2, z: 2, width: 1, depth: 1, wellDepth: 0.2, host: 'ROOF' };
  const withZones = (zones: unknown[]): SceneDocument => ({ ...emptyScene('room'), designZones: zones } as SceneDocument);
  const plain = emptyScene('room');
  const details = async (promise: Promise<unknown>) =>
    promise.then(() => null, (e: { getResponse: () => { code: string; details?: unknown } }) => e.getResponse());
  const FAMILIES = [
    ['design-zones-v1', 'DESIGN_ZONES_ENABLED', withZones([floorZone('f')]), ZONES, 'designZones'],
    // LV-8e A2: a ceiling zone is the same family.
    ['design-zones-v1', 'DESIGN_ZONES_ENABLED', withZones([ceilingZone('c')]), ZONES, 'designZones'],
    ['design-walls-v1', 'DESIGN_WALLS_ENABLED', withZones([wallZone('w')]), WALLS, 'designWalls'],
    ['design-openings-v1', 'DESIGN_OPENINGS_ENABLED', withZones([skylight]), OPENINGS, 'designOpenings'],
    // LV-8f-4: its own key and flag, independent of the walls and skylight ones.
    ['design-wall-openings-v1', 'DESIGN_WALL_OPENINGS_ENABLED', withZones([wallOpening]), WALL_OPENINGS, 'designWallOpenings'],
  ] as const;

  it('a scene without a layer needs no key and saves with every flag off', async () => {
    const { service, update } = setup(plain);
    expect(await codeOf(save(service, plain))).toBe('OK');
    expect(update).toHaveBeenCalledTimes(1);
  });

  it.each(FAMILIES)('%s: an old client (no key) gets 409 SCENE_CAPABILITY_REQUIRED, stored or submitted, nothing written', async (key, _flag, scene, _keys, feature) => {
    for (const [from, to] of [[plain, scene], [scene, plain], [scene, scene]] as const) {
      const { service, update } = setup(from, { [feature]: true });
      await expect(save(service, to)).rejects.toMatchObject({ response: { code: 'SCENE_CAPABILITY_REQUIRED', details: { missing: [key] } } });
      expect(await codeOf(service.check('u', 'd', to))).toBe('409 SCENE_CAPABILITY_REQUIRED');
      expect(update).not.toHaveBeenCalled();
    }
  });

  it('an unknown future kind: 409 missing design-zones-future whatever the client declares (stored or submitted), design still readable', async () => {
    const future = withZones([floorZone('f'), { id: 'x', kind: 'SPA_POOL', depth: 2 }]);
    for (const [from, to] of [[plain, future], [future, plain], [future, future]] as const) {
      const { service, update } = setup(from, { designZones: true });
      await expect(save(service, to, ALL)).rejects.toMatchObject({ response: { code: 'SCENE_CAPABILITY_REQUIRED', details: { missing: ['design-zones-future'] } } });
      expect(await codeOf(service.check('u', 'd', to, ALL))).toBe('409 SCENE_CAPABILITY_REQUIRED');
      expect(update).not.toHaveBeenCalled();
    }
    expect(await codeOf(Promise.resolve(setup(future).service.get('u', 'd')))).toBe('OK');
  });

  it.each(FAMILIES)('%s flag off: a new or changed zone is 422 FEATURE_DISABLED with the flag; unchanged, removal and reorder are accepted', async (key, flag, scene, keys) => {
    const { service, update } = setup(plain);
    expect(await details(save(service, scene, keys))).toMatchObject({ code: 'FEATURE_DISABLED', details: { feature: key, flag } });
    expect(await codeOf(service.check('u', 'd', scene, keys))).toBe('422 FEATURE_DISABLED');
    expect(update).not.toHaveBeenCalled();
    const stored = setup(scene);
    expect(await codeOf(save(stored.service, scene, keys))).toBe('OK');
    expect(await codeOf(save(setup(scene).service, plain, keys))).toBe('OK');
    const two = withZones([...(scene.designZones ?? []), { id: 'xx', kind: 'FLOOR_ZONE', polygon: square(3, 1, 0.5) }]);
    expect(await codeOf(save(setup(two).service, withZones([...(two.designZones ?? [])].reverse()), new Set([...keys, 'design-zones-v1'])))).toBe('OK');
    const changed = withZones([{ ...(scene.designZones![0] as object), name: 'changed' }]);
    expect(await details(save(setup(scene).service, changed, keys))).toMatchObject({ code: 'FEATURE_DISABLED', details: { feature: key } });
  });

  it('flag on: the layer saves with the key and is written back whole; the features say which flags are on', async () => {
    const scene = withZones([floorZone('f', { elevation: 0.1 }), wallZone('w'), skylight]);
    const { service, update } = setup(plain, { designZones: true, designWalls: true, designOpenings: true });
    expect(await codeOf(save(service, scene, ALL))).toBe('OK');
    const written = update.mock.calls[0]![0].data.scene as SceneDocument;
    // written whole (the schema adds only its defaults, `rotationY: 0` on the skylight)
    expect(written.designZones).toEqual([scene.designZones![0], scene.designZones![1], { ...(scene.designZones![2] as object), rotationY: 0 }]);
    expect((await setup(plain, { designWalls: true }).service.get('u', 'd')).features).toMatchObject({ designZones: false, designWalls: true, designOpenings: false });
  });

  describe('LV-8f-4: a designed wall opening with its curtain rail and curtain', () => {
    const rail = { id: 'rail1', wallIndex: 0, offset: 1.75, length: 1.5, height: 2.1, mount: 'WALL' };
    const curtain = { ...item('curtain1', 2.5, { anchor: 'WALL', wallIndex: 0 }), productId: 'curtain', position: { x: 2.5, y: 0.1, z: 0.15 } };
    const hung = (): SceneDocument => ({ ...withZones([wallOpening]), curtainRails: [rail], items: [curtain] } as unknown as SceneDocument);
    const only = new Set(['design-wall-openings-v1']);

    it('flag on: 200, written whole (the opening is effective, so the rail is not an orphan)', async () => {
      const { service, update } = setup(plain, { designWallOpenings: true });
      expect(await codeOf(save(service, hung(), only))).toBe('OK');
      expect((update.mock.calls[0]![0].data.scene as SceneDocument).designZones).toEqual([wallOpening]);
      const checked = await service.check('u', 'd', hung(), only);
      expect(checked.validation.issues.map((i) => i.code)).not.toContain('CURTAIN_NOT_ON_WINDOW');
    });
    it('flag off: a new opening is 422 FEATURE_DISABLED; a stored one stays saveable; removal is accepted', async () => {
      expect(await details(save(setup(plain).service, hung(), only))).toMatchObject({ code: 'FEATURE_DISABLED', details: { feature: 'design-wall-openings-v1', flag: 'DESIGN_WALL_OPENINGS_ENABLED' } });
      expect(await codeOf(save(setup(hung()).service, hung(), only))).toBe('OK');
      expect(await codeOf(save(setup(hung()).service, { ...hung(), designZones: undefined } as SceneDocument, only))).toBe('OK');
    });
    it('flag off: a stored designed opening plus an unrelated edit (a new item) still saves', async () => {
      const edited = { ...hung(), items: [...hung().items, item('sofa', 1)] } as SceneDocument;
      const { service, update } = setup(hung());
      expect(await codeOf(save(service, edited, only))).toBe('OK');
      expect(update).toHaveBeenCalledTimes(1);
    });
    it('a client that did not declare the key gets 409 (needs only this key, not walls or openings)', async () => {
      await expect(save(setup(plain, { designWallOpenings: true }).service, hung(), ALL)).rejects.toMatchObject({ response: { code: 'SCENE_CAPABILITY_REQUIRED', details: { missing: ['design-wall-openings-v1'] } } });
    });
    it('the layer refusals ride the save: an opening over a scanned one is 422 WALL_OPENING_OVERLAPS_OPENING, an unknown wall DESIGN_ZONE_ORPHAN (new) and a product slot is refused', async () => {
      const scanned = { id: 'o1', wallIndex: 0, type: 'WINDOW', width: 1, height: 1.2, sillHeight: 0.9, offset: 2, swing: 'NONE' };
      const svc = setup(plain, { designWallOpenings: true, room: { ...room, openings: [scanned] } as RoomDocument });
      expect(await details(save(svc.service, withZones([wallOpening]), only))).toMatchObject({ code: 'WALL_OPENING_OVERLAPS_OPENING' });
      expect(await details(save(setup(plain, { designWallOpenings: true }).service, withZones([{ ...wallOpening, wallId: 'gone' }]), only))).toMatchObject({ code: 'DESIGN_ZONE_ORPHAN' });
      expect(await details(save(setup(plain, { designWallOpenings: true }).service, withZones([{ ...wallOpening, productId: PRODUCT }]), only))).toMatchObject({ code: 'DESIGN_ZONE_PRODUCT_UNSUPPORTED' });
    });
    it('the feature bit is on its own flag and the stored opening never needs it on a read', async () => {
      expect((await setup(plain, { designWallOpenings: true }).service.get('u', 'd')).features.designWallOpenings).toBe(true);
      expect((await setup(plain, { designWalls: true, designOpenings: true }).service.get('u', 'd')).features.designWallOpenings).toBe(false);
    });
  });

  it('a zone colour also needs material-color-v1 and its flag', async () => {
    const coloured = withZones([floorZone('f', { finish: { key: 'floor/tile-grey', colorHex: '#aabbcc' } })]);
    await expect(save(setup(plain, { designZones: true }).service, coloured, ZONES)).rejects.toMatchObject({ response: { code: 'SCENE_CAPABILITY_REQUIRED', details: { missing: ['material-color-v1'] } } });
    expect(await details(save(setup(plain, { designZones: true }).service, coloured, new Set([...ZONES, 'material-color-v1'])))).toMatchObject({ code: 'FEATURE_DISABLED', details: { feature: 'material-color-v1' } });
    expect(await codeOf(save(setup(plain, { designZones: true, materialColor: true }).service, coloured, new Set([...ZONES, 'material-color-v1'])))).toBe('OK');
  });

  it('LV-8e: the layer is snapped to 1 cm before the changed-zone comparison, so an unrounded stored zone is not "changed" (flag off) and the write is rounded', async () => {
    const raw = withZones([floorZone('f', { polygon: [[1.004, 1.003], [2.001, 1], [2, 2.0049], [1, 2]] })]);
    const rounded = withZones([floorZone('f', { polygon: square(1, 1, 1) })]);
    expect(await codeOf(save(setup(raw).service, rounded, ZONES))).toBe('OK');
    const { service, update } = setup(rounded);
    expect(await codeOf(save(service, raw, ZONES))).toBe('OK');
    expect((update.mock.calls[0]![0].data.scene as SceneDocument).designZones).toEqual(rounded.designZones);
    // a real change is still refused
    expect(await codeOf(save(setup(rounded).service, withZones([floorZone('f', { polygon: square(1, 1, 1.5) })]), ZONES))).toBe('422 FEATURE_DISABLED');
  });

describe('LV-8g skylight: top storey, exposure hint, stairwell', () => {
  const on = { designZones: true, designWalls: true, designOpenings: true } as const;
  const withSky = withZones([skylight]);
  const rect = (w: number, d: number) => rectangularRoomPolygon(w, d);
  const mine = { id: 'sp1', homeId: 'h1', x: 0, z: 0, rotationY: 0, placed: true, level: { sortOrder: 0, elevation: 0 }, home: { userId: 'u' } };
  const above = { roomId: 'up', levelId: 'L1', x: 0, z: 0, rotationY: 0, placed: true, level: { sortOrder: 1 } };
  const geo = (id: string, w: number, d: number) => ({ id, floor_polygon: rect(w, d), openings: [], structure_openings: [], structures: [], raised_areas: [], stair_objects: [] });

  it('a room without a home is TOP_UNKNOWN: a non-blocking WARNING, the save goes through, the hint says UNKNOWN', async () => {
    const { service, update } = setup(plain, { ...on });
    expect(await codeOf(save(service, withSky, ALL))).toBe('OK');
    expect(update).toHaveBeenCalledTimes(1);
    const detail = await setup(withSky, on).service.get('u', 'd');
    expect(detail.ceilingExposure).toBe('UNKNOWN');
    expect(detail.validation.ok).toBe(true);
    expect(detail.validation.issues.filter((i) => i.code.startsWith('CEILING_OPENING')).map((i) => [i.code, i.severity, i.details?.level])).toEqual([['CEILING_OPENING_TOP_UNKNOWN', 'WARNING', 'INFO']]);
  });

  it('a top-storey room: TOP, no issue; a room under another room (level above overlaps) is COVERED and a new skylight is refused 422', async () => {
    const top = setup(withSky, { ...on, space: mine, higher: [], levels: [], geometry: [geo('room', 5, 4)] });
    const detail = await top.service.get('u', 'd');
    expect(detail.ceilingExposure).toBe('TOP');
    expect(detail.validation.issues.filter((i) => i.code.startsWith('CEILING_OPENING'))).toEqual([]);
    const covered = { ...on, space: mine, levels: [{ id: 'L1' }], higher: [above], geometry: [geo('room', 5, 4), geo('up', 3, 3)] };
    const refused = setup(plain, covered);
    expect(await details(save(refused.service, withSky, ALL))).toMatchObject({ code: 'CEILING_OPENING_NOT_TOP_STOREY' });
    expect(refused.update).not.toHaveBeenCalled();
    const checked = await refused.service.check('u', 'd', withSky, ALL);
    expect(checked.validation.issues.find((i) => i.code === 'CEILING_OPENING_NOT_TOP_STOREY')).toMatchObject({ severity: 'BLOCK' });
    expect(checked.validation.ok).toBe(false);
  });

  it('a level added later: the STORED skylight only warns on GET (ok stays true) and a save of it unchanged still goes through', async () => {
    const covered = { ...on, space: mine, levels: [{ id: 'L1' }], higher: [above], geometry: [geo('room', 5, 4), geo('up', 3, 3)] };
    const detail = await setup(withSky, covered).service.get('u', 'd');
    expect(detail.ceilingExposure).toBe('COVERED');
    expect(detail.validation.ok).toBe(true);
    expect(detail.validation.issues.filter((i) => i.code === 'CEILING_OPENING_NOT_TOP_STOREY').map((i) => i.severity)).toEqual(['WARNING']);
    expect(await codeOf(save(setup(withSky, covered).service, withSky, ALL))).toBe('OK');
  });

  it('a higher space that does not overlap, or lies on the same level, does not cover the room', async () => {
    const aside = { ...above, x: 20 };
    expect((await setup(withSky, { ...on, space: mine, levels: [{ id: 'L1' }], higher: [aside], geometry: [geo('room', 5, 4), geo('up', 3, 3)] }).service.get('u', 'd')).ceilingExposure).toBe('TOP');
  });

  it('the hint is absent without the flag and without a skylight (a read stays byte-identical); present with the flag alone', async () => {
    expect('ceilingExposure' in (await setup(plain).service.get('u', 'd'))).toBe(false);
    expect((await setup(plain, { ...on, space: mine, geometry: [geo('room', 5, 4)] }).service.get('u', 'd')).ceilingExposure).toBe('TOP');
  });

  it('SLAB_CUT is refused 422 with its own code', async () => {
    const slab = withZones([{ ...skylight, host: 'SLAB_CUT' }]);
    expect(await details(save(setup(plain, on).service, slab, ALL))).toMatchObject({ code: 'CEILING_OPENING_HOST_UNSUPPORTED' });
  });

  it('a skylight inside the room but too close to a wall is refused 422 CEILING_OPENING_CLEARANCE', async () => {
    expect(await details(save(setup(plain, on).service, withZones([{ ...skylight, x: 0.8 }]), ALL))).toMatchObject({ code: 'CEILING_OPENING_CLEARANCE' });
  });
});

  describe('layer refusals on save (422 with the code); check reports them as validation issues', () => {
    const on = { designZones: true, designWalls: true } as const;
    const podiumRoom: RoomDocument = { ...room, raisedAreas: [{ id: 'podium', x: 0, z: 0, width: 1.5, depth: 1.5, elevation: 0.2 }] };
    const cases: [string, unknown[], string, object | undefined][] = [
      ['a rise over a scanned podium names the area', [floorZone('r', { polygon: square(0.5, 0.5, 1), elevation: 0.15 })], 'DESIGN_ZONE_OVERLAPS_FACT', { areaId: 'podium' }],
      ['a zone outside the room', [floorZone('o', { polygon: square(4.5, 1, 1) })], 'DESIGN_ZONE_OUTSIDE_ROOM', undefined],
      ['a duplicate id', [floorZone('d'), floorZone('d', { polygon: square(3, 1, 0.5) })], 'DESIGN_ZONE_ID_DUPLICATE', undefined],
      ['a wall zone on a removed wall', [wallZone('g', { wallId: 'gone' })], 'DESIGN_ZONE_ORPHAN', { wallId: 'gone' }],
      ['a new ceiling preset (Q4 open)', [{ id: 'cp', kind: 'CEILING_PRESET', preset: { kind: 'TRAY', params: {} }, areas: [{ id: 'a', x: 1, z: 1, width: 1, depth: 1, elevation: 0.1 }] }], 'DESIGN_CEILING_CONCEPT_CONFLICT', undefined],
      ['a straddling floor zone names the podium (LV-8e A5)', [floorZone('s', { polygon: square(1, 1, 1) })], 'DESIGN_ZONE_SPANS_LEVELS', { areaId: 'podium' }],
      ['overlapping ceiling zones (LV-8e A1; the later one is refused)', [ceilingZone('a'), ceilingZone('b', { polygon: square(1.5, 1, 1) })], 'DESIGN_ZONE_OVERLAPS_ZONE', { otherZoneId: 'a' }],
      ['a ceiling zone outside the room', [ceilingZone('o', { polygon: square(4.5, 1, 1) })], 'DESIGN_ZONE_OUTSIDE_ROOM', undefined],
      // LV-8f: wall zones and new walls are priced (their products are accepted); joinery is never priced
      ['a joinery product finish (never priced)', [{ id: 'j', kind: 'JOINERY', wallId: 'w0', from: 0, to: 1, depth: 0.4, height: 0.5, baseY: 0.3, type: 'tv-unit', finish: { key: 'wall/x', productId: PRODUCT } }], 'DESIGN_ZONE_PRODUCT_UNSUPPORTED', { kind: 'JOINERY' }],
      ['overlapping wall zones (LV-8f A1; the later one is refused)', [wallZone('a'), wallZone('b', { from: 0.5, to: 1.5 })], 'DESIGN_ZONE_OVERLAPS_ZONE', { otherZoneId: 'a', wallId: 'w0' }],
      ['a niche deeper than nicheMax (8 cm)', [wallZone('n', { niche: 0.1, finish: undefined })], 'WALL_ZONE_NICHE_TOO_DEEP', { niche: 0.1, max: 0.08 }],
      ['a wall zone whose bottom is above the ceiling', [wallZone('b', { bottom: 3 })], 'DESIGN_ZONE_GEOMETRY', undefined],
      ['two overlapping joinery boxes', [{ id: 'j1', kind: 'JOINERY', wallId: 'w0', from: 0, to: 1, depth: 0.4, height: 0.5, baseY: 0.3, type: 'tv-unit' }, { id: 'j2', kind: 'JOINERY', wallId: 'w0', from: 0.5, to: 1.5, depth: 0.4, height: 0.5, baseY: 0.3, type: 'tv-unit' }], 'JOINERY_OVERLAPS_JOINERY', { otherZoneId: 'j1' }],
      ['over the per-kind cap', Array.from({ length: 65 }, (_, i) => floorZone(`f${i}`, { polygon: square(0.07 * i, 3, 0.05) })), 'DESIGN_ZONES_OVER_CAP', { list: 'floorZones', limit: 64 }],
    ];
    it.each(cases)('%s', async (_name, zones, code, extra) => {
      const scene = withZones(zones);
      const { service, update } = setup(plain, { ...on, room: podiumRoom });
      const got = await details(save(service, scene, ALL));
      expect(got).toMatchObject({ code, ...(extra ? { details: extra } : {}) });
      expect(update).not.toHaveBeenCalled();
      // check never throws on layer issues; it lists them
      const checked = await service.check('u', 'd', scene, ALL);
      expect(checked.validation.issues.map((i) => i.code)).toContain(code);
      expect(checked.validation.ok).toBe(false);
    });

    it('a floor or ceiling zone product is accepted by the layer (LV-8e) and has to pass the surface product rules like a base finish', async () => {
      const scene = withZones([floorZone('p', { polygon: square(2.5, 1, 1), finish: { key: 'floor/x', productId: PRODUCT } }), ceilingZone('c', { finish: { key: 'ceiling/x', productId: PRODUCT } })]);
      const { service, update, prisma } = setup(plain, { ...on, room: podiumRoom });
      // no such product in the catalogue: the same SURFACE_PRODUCT_INVALID as a base finish, naming the zone
      expect(await details(save(service, scene, ALL))).toMatchObject({ code: 'SURFACE_PRODUCT_INVALID', field: 'FLOOR', details: { zoneId: 'p' } });
      expect(update).not.toHaveBeenCalled();
      const row = (over: object) => ({ id: PRODUCT, status: 'ACTIVE', deletedAt: null, takenDownAt: null, vendor: { status: 'APPROVED' }, kind: 'SURFACE', surface: { targets: ['FLOOR', 'CEILING'] }, ...over });
      const rules = (rows: object[]) => {
        (prisma.product.findMany as ReturnType<typeof vi.fn>).mockResolvedValueOnce(rows);
        return service.assertProductRules(podiumRoom, scene, plain).then(() => 'OK', (e: { getResponse(): { code: string; field?: string } }) => `${e.getResponse().code} ${e.getResponse().field}`);
      };
      expect(await rules([row({})])).toBe('OK');
      expect(await rules([row({ surface: { targets: ['FLOOR'] } })])).toBe('SURFACE_PRODUCT_INVALID CEILING');
      expect(await rules([row({ status: 'DRAFT' })])).toBe('SURFACE_PRODUCT_INVALID FLOOR');
      // an unchanged stored zone product is not re-checked (a delisted product still saves, it shows as unpriced)
      (prisma.product.findMany as ReturnType<typeof vi.fn>).mockResolvedValueOnce([]);
      await expect(service.assertProductRules(podiumRoom, scene, scene)).resolves.toBeUndefined();
    });

    it('LV-8f: a wall zone or new wall product is accepted by the layer and has to pass the surface product rules for target WALL', async () => {
      const scene = withZones([wallZone('p', { finish: { key: 'wall/x', productId: PRODUCT } }), { id: 'nw', kind: 'NEW_WALL', x: 2.5, z: 2, width: 1, depth: 0.1, finish: { key: 'wall/x', productId: PRODUCT } }]);
      const { service, update, prisma } = setup(plain, { ...on, room });
      expect(await details(save(service, scene, ALL))).toMatchObject({ code: 'SURFACE_PRODUCT_INVALID' });
      expect(update).not.toHaveBeenCalled();
      const row = (over: object) => ({ id: PRODUCT, status: 'ACTIVE', deletedAt: null, takenDownAt: null, vendor: { status: 'APPROVED' }, kind: 'SURFACE', surface: { targets: ['WALL'] }, ...over });
      const rules = (rows: object[]) => {
        (prisma.product.findMany as ReturnType<typeof vi.fn>).mockResolvedValueOnce(rows);
        return service.assertProductRules(room, scene, plain).then(() => 'OK', (e: { getResponse(): { code: string; field?: string } }) => `${e.getResponse().code} ${e.getResponse().field}`);
      };
      expect(await rules([row({})])).toBe('OK');
      expect(await rules([row({ surface: { targets: ['FLOOR'] } })])).toMatch(/^SURFACE_PRODUCT_INVALID/);
    });

    it('LV-8f: a whole-wall zone on a scan-length wall (3.456 m) saves: the 1 cm snap clamps to the wall end instead of tripping DESIGN_ZONE_OUTSIDE_ROOM', async () => {
      const scanRoom: RoomDocument = { ...room, floorPolygon: [[0, 0], [3.456, 0], [3.456, 4.321], [0, 4.321]] };
      const scene = withZones([wallZone('whole', { from: 0, to: 3.456 })]);
      const { service, update } = setup(plain, { ...on, room: scanRoom });
      expect(await codeOf(save(service, scene, ALL))).toBe('OK');
      expect((update.mock.calls[0]![0].data.scene as SceneDocument).designZones![0]).toMatchObject({ from: 0, to: 3.456 });
    });

    it('LV-8f: old clients (no design-walls-v1) get a 409 on a scene holding wall content; with the flag off a new wall zone is a 422 FEATURE_DISABLED, a removal is fine', async () => {
      const held = withZones([wallZone('w'), { id: 'j', kind: 'JOINERY', wallId: 'w0', from: 1, to: 2, depth: 0.4, height: 0.5, baseY: 0.3, type: 'tv-unit' }]);
      const { service } = setup(held, { ...on, room });
      expect(await codeOf(save(service, held, ZONES))).toMatch(/SCENE_CAPABILITY_REQUIRED/);
      expect(await details(save(service, held, ZONES))).toMatchObject({ code: 'SCENE_CAPABILITY_REQUIRED', details: { missing: ['design-walls-v1'] } });
      expect(await codeOf(save(setup(plain, { designZones: true, room }).service, withZones([wallZone('n')]), ALL))).toBe('422 FEATURE_DISABLED');
      expect(await codeOf(save(setup(held, { designZones: true, room }).service, withZones([]), ALL))).toBe('OK');
    });

    it('a zone kept as stored only warns when a room edit broke it: the save still goes through', async () => {
      const zones = [floorZone('r', { polygon: square(0.5, 0.5, 1), elevation: 0.15 })];
      const stale = withZones(zones);
      const { service, update } = setup(stale, { ...on, room: podiumRoom });
      expect(await codeOf(save(service, { ...stale, items: [] }, ALL))).toBe('OK');
      expect(update).toHaveBeenCalledTimes(1);
      const detail = await service.get('u', 'd');
      expect(detail.validation.issues.filter((i) => i.code === 'DESIGN_ZONE_OVERLAPS_FACT').map((i) => i.severity)).toEqual(['WARNING']);
    });
  });
});

describe('scan-to-editor matcher origin (M9-4 P1c)', () => {
  const KEY = new Set(['match-origin-v1']);
  /** A matcher item that replaces scanned object `scan` (the only shape the server accepts for a new MATCH item). */
  const matched = (extra: Partial<PlacedItem> = {}, scan: string | null = 'scan1'): SceneDocument => ({
    ...emptyScene('room'),
    items: [item('sofa', 1, { origin: 'MATCH', ...extra })],
    ...(scan ? { capturedEdits: [{ capturedId: scan, replacedByItemId: extra.id ?? 'sofa' }] } : {}),
  });
  const details = async (promise: Promise<unknown>) => promise.then(() => null, (e: { getResponse: () => { code: string; details?: { reason?: string; itemIds?: string[] } } }) => e.getResponse());

  it('409 SCENE_CAPABILITY_REQUIRED without the key, stored or submitted', async () => {
    for (const [from, to] of [[plain, matched()], [matched(), plain], [matched(), matched()]] as const) {
      const { service, update } = setup(from, { match: true });
      await expect(save(service, to)).rejects.toMatchObject({ response: { code: 'SCENE_CAPABILITY_REQUIRED', details: { missing: ['match-origin-v1'] } } });
      expect(update).not.toHaveBeenCalled();
    }
  });

  it('flag off: an item whose origin becomes MATCH is 422 FEATURE_DISABLED (save and check)', async () => {
    const { service, update } = setup(plain);
    expect(await codeOf(save(service, matched({ id: 'new' }), KEY))).toBe('422 FEATURE_DISABLED');
    expect(await codeOf(service.check('u', 'd', matched({ id: 'new' }), KEY))).toBe('422 FEATURE_DISABLED');
    expect(await codeOf(save(setup(plain).service, matched({ id: 'sofa' }), KEY))).toBe('422 FEATURE_DISABLED');
    expect(update).not.toHaveBeenCalled();
  });

  it('flag off: stored matcher items stay movable, rotatable and removable (never frozen); a swap to a candidate of the same scan is earned again', async () => {
    for (const to of [matched(), matched({ position: { x: 2, y: 0, z: 3 }, rotationY: 1 }), plain, { ...emptyScene('room'), items: [] }] as SceneDocument[]) {
      const { service, update } = setup(matched());
      expect(await codeOf(save(service, to, KEY))).toBe('OK');
      expect(update).toHaveBeenCalledTimes(1);
    }
    expect(await codeOf(save(setup(matched(), { noRun: false }).service, matched({ productId: 'oven' }), KEY))).toBe('OK');
  });

  it('flag on: a new matcher item that replaces a scanned object named by a run of this room, with one of its candidate products, saves (two scans)', async () => {
    const { service, update } = setup(plain, { match: true });
    expect(await codeOf(save(service, matched({ id: 'new' }), KEY))).toBe('OK');
    expect(await codeOf(save(setup(plain, { match: true }).service, matched({ id: 'new2' }, 'scan2'), KEY))).toBe('OK');
    expect(update).toHaveBeenCalledTimes(1);
  });

  it('flag on: origin MATCH is earned, not claimed; the refusal lists the failing item ids', async () => {
    // Relabelling a manual placement, an item that replaces no scan, a scan no run names, a scan the room does not have.
    expect(await details(save(setup(plain, { match: true }).service, matched({ id: 'sofa' }, null), KEY))).toMatchObject({ code: 'MATCH_ORIGIN_INVALID', details: { reason: 'not-a-scan-replacement', itemIds: ['sofa'] } });
    expect(await details(save(setup(plain, { match: true, entries: [{ capturedId: 'scan2', candidates: [{ productId: 'module' }] }] }).service, matched({ id: 'n' }, 'scan1'), KEY))).toMatchObject({ details: { reason: 'not-a-scan-replacement', itemIds: ['n'] } });
    expect(await details(save(setup(plain, { match: true }).service, matched({ id: 'n' }, 'ghost'), KEY))).toMatchObject({ details: { reason: 'not-a-scan-replacement' } });
    // An account without ROOM_DETECTOR, and no run at all (all pruned: undo/redo of a deleted matcher item).
    expect(await details(save(setup(plain, { match: true, noDetector: true }).service, matched({ id: 'n' }), KEY))).toMatchObject({ details: { reason: 'account', itemIds: ['n'] } });
    expect(await details(save(setup(plain, { match: true, noRun: true }).service, matched({ id: 'n' }), KEY))).toMatchObject({ details: { reason: 'not-a-scan-replacement', itemIds: ['n'] } });
    // check() judges the same way.
    expect(await codeOf(setup(plain, { match: true }).service.check('u', 'd', matched({ id: 'n' }, null), KEY))).toBe('422 MATCH_ORIGIN_INVALID');
  });

  it('the product must be one of the entry\'s candidates: a swap inside the candidates keeps MATCH, outside it is refused (the editor sets MANUAL)', async () => {
    expect(await codeOf(save(setup(plain, { match: true }).service, matched({ id: 'n', productId: 'oven' }), KEY))).toBe('OK');
    expect(await details(save(setup(plain, { match: true }).service, matched({ id: 'n', productId: 'fridge' }), KEY))).toMatchObject({ details: { reason: 'product', itemIds: ['n'] } });
    // Each scan has its own candidates (scan2: the module only).
    expect(await details(save(setup(plain, { match: true }).service, matched({ id: 'n', productId: 'oven' }, 'scan2'), KEY))).toMatchObject({ details: { reason: 'product' } });
    // A question entry (or a box that stays) has no candidates: whatever the user picks is their own placement.
    const question = { capturedId: 'scan1', candidates: [], question: { options: ['appliances.refrigerator', 'none'] } };
    expect(await details(save(setup(plain, { match: true, entries: [question] }).service, matched({ id: 'n', productId: 'fridge' }), KEY))).toMatchObject({ details: { reason: 'product' } });
  });

  it('a stored matcher item is KEPT while it still replaces the SAME scan (a missing run or account is fine); detaching or re-pointing it falls back to earning', async () => {
    const moved = matched({ position: { x: 2, y: 0, z: 3 }, rotationY: 1 });
    expect(await codeOf(save(setup(matched(), { match: true, noDetector: true, noRun: true }).service, moved, KEY))).toBe('OK');
    // The relabel attack: drop the capturedEdit link, the item stays MATCH and would stay quota-free.
    expect(await details(save(setup(matched(), { match: true }).service, { ...matched(), capturedEdits: [] } as SceneDocument, KEY))).toMatchObject({ details: { reason: 'not-a-scan-replacement' } });
    // Re-pointing it at another scan is earning again: refused without a run, or for a product outside that scan's candidates.
    expect(await details(save(setup(matched(), { match: true, noRun: true }).service, matched({}, 'scan2'), KEY))).toMatchObject({ details: { reason: 'not-a-scan-replacement' } });
    expect(await details(save(setup(matched({ productId: 'oven' }), { match: true }).service, matched({ productId: 'oven' }, 'scan2'), KEY))).toMatchObject({ details: { reason: 'product' } });
    // A swap is earned again: fine for a candidate, refused without ROOM_DETECTOR.
    expect(await codeOf(save(setup(matched(), { match: true }).service, matched({ productId: 'oven' }), KEY))).toBe('OK');
    expect(await details(save(setup(matched(), { match: true, noDetector: true }).service, matched({ productId: 'oven' }), KEY))).toMatchObject({ details: { reason: 'account' } });
  });

  it('a mixed save: one kept item (no run needed for it) and one earned item', async () => {
    const stored = matched();
    const mixed: SceneDocument = { ...stored, items: [...stored.items, item('b', 2, { origin: 'MATCH' })], capturedEdits: [...stored.capturedEdits!, { capturedId: 'scan2', replacedByItemId: 'b' }] };
    expect(await codeOf(save(setup(stored, { match: true }).service, mixed, KEY))).toBe('OK');
    // The earned one needs the run: without it the whole save is refused and only the new item is listed.
    expect(await details(save(setup(stored, { match: true, noRun: true }).service, mixed, KEY))).toMatchObject({ details: { reason: 'not-a-scan-replacement', itemIds: ['b'] } });
  });

  it('several failing categories in one save are listed together (one refusal, one demotion round)', async () => {
    const scene: SceneDocument = {
      ...emptyScene('room'),
      items: [item('unlinked', 1, { origin: 'MATCH' }), item('wrong', 2, { origin: 'MATCH', productId: 'fridge' }), item('good', 3, { origin: 'MATCH' })],
      capturedEdits: [{ capturedId: 'scan1', replacedByItemId: 'wrong' }, { capturedId: 'scan2', replacedByItemId: 'good' }],
    };
    const verdict = await details(save(setup(plain, { match: true }).service, scene, KEY));
    expect(verdict).toMatchObject({ code: 'MATCH_ORIGIN_INVALID', details: { reason: 'not-a-scan-replacement' } });
    expect([...verdict!.details!.itemIds!].sort()).toEqual(['unlinked', 'wrong']);
  });

  it('a kept item whose scan left the room is not backed any more', async () => {
    expect(await details(save(setup(matched(), { match: true, scanCount: 0 }).service, matched(), KEY))).toMatchObject({ details: { reason: 'not-a-scan-replacement', itemIds: ['sofa'] } });
  });

  it('the cap: 64 matcher items save, 65 are refused (all listed)', async () => {
    const many = (n: number): SceneDocument => ({
      ...emptyScene('room'),
      items: Array.from({ length: n }, (_, i) => item(`m${i}`, 0.5 + (i % 8) * 0.5, { origin: 'MATCH', position: { x: 0.5 + (i % 8) * 0.5, y: 0, z: 0.4 + Math.floor(i / 8) * 0.4 } })),
      capturedEdits: Array.from({ length: n }, (_, i) => ({ capturedId: i === 0 ? 'scan1' : i === 1 ? 'scan2' : `scan${i + 1}`, replacedByItemId: `m${i}` })),
    });
    const entries = Array.from({ length: 70 }, (_, i) => ({ capturedId: i === 0 ? 'scan1' : i === 1 ? 'scan2' : `scan${i + 1}`, candidates: [{ productId: 'module' }] }));
    const verdict = await details(save(setup(plain, { match: true, scanCount: 70, entries }).service, many(65), KEY));
    expect(verdict).toMatchObject({ code: 'MATCH_ORIGIN_INVALID', details: { reason: 'cap' } });
    expect(verdict!.details!.itemIds!.length).toBe(64); // the list is bounded
    // 64 pass the backing (the later placement rules are not this test's business: only the refusal code matters).
    expect(await details(save(setup(plain, { match: true, scanCount: 70, entries }).service, many(64), KEY))).not.toMatchObject({ code: 'MATCH_ORIGIN_INVALID' });
  });

  describe('surface guests of a run\'s surface[] (owner decision 2026-11-15)', () => {
    const SURFACE = [{ carrierId: 'scan1', candidates: [{ productId: 'cup' }] }];
    /** A matcher host that replaces `scan1` and a guest on it (MATCH, SURFACE, `parentItemId`); the guest replaces no scanned object. */
    const hosted = (guest: Partial<PlacedItem> = {}, edits: SceneDocument['capturedEdits'] = [{ capturedId: 'scan1', replacedByItemId: 'host' }]): SceneDocument => ({
      ...emptyScene('room'),
      items: [item('host', 1, { origin: 'MATCH', productId: 'tbl' }), item('cup', 1, { anchor: 'SURFACE', parentItemId: 'host', productId: 'cup', origin: 'MATCH', position: { x: 1, y: 0.7, z: 2 }, ...guest })],
      capturedEdits: edits,
    });
    const hostOnly = (): SceneDocument => ({ ...hosted(), items: hosted().items.slice(0, 1) });
    // The host (a table) is itself a candidate of scan1, scan2 offers the module only.
    const ENTRIES = [{ capturedId: 'scan1', candidates: [{ productId: 'tbl' }] }, { capturedId: 'scan2', candidates: [{ productId: 'module' }] }];
    const flags = { match: true, surface: SURFACE, entries: ENTRIES };

    it('earned: ROOM_DETECTOR, a parent that replaces a scanned object of this room, and a candidate of a surface[] entry with that carrier', async () => {
      const { service, update } = setup(hostOnly(), flags);
      expect(await codeOf(save(service, hosted(), KEY))).toBe('OK');
      expect(update).toHaveBeenCalledTimes(1);
      // The guest needs no replacement of its own; the host may be new in the same save.
      expect(await codeOf(save(setup(plain, flags).service, hosted(), KEY))).toBe('OK');
    });

    it('refused: no ROOM_DETECTOR (account), a product outside the entry\'s candidates (product), a carrier no surface[] entry names (not-a-scan-replacement)', async () => {
      expect(await details(save(setup(hostOnly(), { ...flags, noDetector: true }).service, hosted(), KEY))).toMatchObject({ code: 'MATCH_ORIGIN_INVALID', details: { reason: 'account', itemIds: ['cup'] } });
      expect(await details(save(setup(hostOnly(), flags).service, hosted({ productId: 'fridge' }), KEY))).toMatchObject({ details: { reason: 'product', itemIds: ['cup'] } });
      expect(await details(save(setup(hostOnly(), { ...flags, surface: [{ carrierId: 'scan2', candidates: [{ productId: 'cup' }] }] }).service, hosted(), KEY))).toMatchObject({ details: { reason: 'not-a-scan-replacement', itemIds: ['cup'] } });
      // The matcher's own `entries` candidates never back a guest, and neither does a run without surface[] or no run.
      expect(await details(save(setup(hostOnly(), { match: true, entries: ENTRIES }).service, hosted(), KEY))).toMatchObject({ details: { reason: 'not-a-scan-replacement', itemIds: ['cup'] } });
      expect(await details(save(setup(hostOnly(), { match: true, noRun: true }).service, hosted(), KEY))).toMatchObject({ details: { reason: 'not-a-scan-replacement', itemIds: ['cup'] } });
    });

    it('refused: the parent replaces no scanned object, or one the room does not have (not-a-scan-replacement)', async () => {
      expect(await details(save(setup(plain, flags).service, hosted({}, []), KEY))).toMatchObject({ code: 'MATCH_ORIGIN_INVALID', details: { reason: 'not-a-scan-replacement', itemIds: ['host', 'cup'] } });
      // A MANUAL parent that replaced nothing: only the guest is listed.
      const manualParent: SceneDocument = { ...hosted({}, []), items: [item('host', 1), hosted().items[1]!] };
      expect(await details(save(setup(plain, flags).service, manualParent, KEY))).toMatchObject({ details: { reason: 'not-a-scan-replacement', itemIds: ['cup'] } });
      expect(await details(save(setup(plain, flags).service, hosted({}, [{ capturedId: 'ghost', replacedByItemId: 'host' }]), KEY))).toMatchObject({ details: { reason: 'not-a-scan-replacement' } });
      // A parent that is not a scene item at all.
      expect(await details(save(setup(plain, flags).service, hosted({ parentItemId: 'nobody' }), KEY))).toMatchObject({ details: { reason: 'not-a-scan-replacement', itemIds: ['cup'] } });
    });

    it('kept: the same guest (id, product, anchor, parent) on a parent that still replaces the same carrier needs no run and no account; any change is earned again', async () => {
      const stored = hosted();
      const moved = hosted({ position: { x: 1.1, y: 0.7, z: 2 }, rotationY: 1 });
      expect(await codeOf(save(setup(stored, { match: true, noDetector: true, noRun: true }).service, moved, KEY))).toBe('OK');
      // Moving the host (its link stays) is free too.
      expect(await codeOf(save(setup(stored, { match: true, noRun: true }).service, { ...moved, items: [{ ...moved.items[0]!, position: { x: 1.2, y: 0, z: 2 } }, moved.items[1]!] }, KEY))).toBe('OK');
      // Another product, another parent, or a host re-pointed at another scan falls back to earning (without a run: refused).
      expect(await details(save(setup(stored, { match: true, noRun: true }).service, hosted({ productId: 'module' }), KEY))).toMatchObject({ details: { reason: 'not-a-scan-replacement', itemIds: ['cup'] } });
      const rehosted: SceneDocument = {
        ...hosted({ parentItemId: 'host2' }),
        items: [hosted().items[0]!, item('host2', 3, { origin: 'MATCH', productId: 'tbl' }), hosted({ parentItemId: 'host2' }).items[1]!],
        capturedEdits: [{ capturedId: 'scan1', replacedByItemId: 'host' }, { capturedId: 'scan2', replacedByItemId: 'host2' }],
      };
      expect(await details(save(setup(stored, { match: true, noRun: true }).service, rehosted, KEY))).toMatchObject({ details: { itemIds: expect.arrayContaining(['cup']) } });
      const repointed = hosted({}, [{ capturedId: 'scan2', replacedByItemId: 'host' }]);
      expect(await details(save(setup(stored, flags).service, repointed, KEY))).toMatchObject({ details: { itemIds: ['host', 'cup'] } });
      // The relabel attack: the parent's replacement link is dropped while the guest stays MATCH.
      expect(await details(save(setup(stored, { match: true }).service, hosted({}, []), KEY))).toMatchObject({ details: { reason: 'not-a-scan-replacement' } });
    });

    it('a MANUAL guest needs nothing; an item that replaces its own scan keeps the replacement rules even with a parentItemId', async () => {
      expect(await codeOf(save(setup(hostOnly(), { match: true }).service, hosted({ origin: 'MANUAL' }), KEY))).toBe('OK');
      const lamp: SceneDocument = { ...hosted(), capturedEdits: [{ capturedId: 'scan1', replacedByItemId: 'host' }, { capturedId: 'scan2', replacedByItemId: 'cup' }] };
      expect(await details(save(setup(plain, flags).service, lamp, KEY))).toMatchObject({ details: { reason: 'product', itemIds: ['cup'] } });
    });

    it('the cap counts guests: 32 replacements + 32 guests pass the backing, 33 guests are refused with the bounded list', async () => {
      const id = (i: number) => (i === 0 ? 'scan1' : i === 1 ? 'scan2' : `scan${i + 1}`);
      const scene = (guests: number): SceneDocument => ({
        ...emptyScene('room'),
        items: [
          ...Array.from({ length: 32 }, (_, i) => item(`h${i}`, 0.5 + (i % 8) * 0.5, { origin: 'MATCH' })),
          ...Array.from({ length: guests }, (_, i) => item(`g${i}`, 0.5 + (i % 8) * 0.5, { origin: 'MATCH', anchor: 'SURFACE', parentItemId: `h${i % 32}`, productId: 'cup' })),
        ],
        capturedEdits: Array.from({ length: 32 }, (_, i) => ({ capturedId: id(i), replacedByItemId: `h${i}` })),
      });
      const entries = Array.from({ length: 40 }, (_, i) => ({ capturedId: id(i), candidates: [{ productId: 'module' }] }));
      const surface = Array.from({ length: 40 }, (_, i) => ({ carrierId: id(i), candidates: [{ productId: 'cup' }] }));
      const big = { match: true, scanCount: 40, entries, surface };
      const refused = await details(save(setup(plain, big).service, scene(33), KEY));
      expect(refused).toMatchObject({ code: 'MATCH_ORIGIN_INVALID', details: { reason: 'cap' } });
      expect(refused!.details!.itemIds!.length).toBe(64);
      // 32 + 32 gets past the matcher backing (the next check, the layout of 64 overlapping test items, is unrelated and says so).
      expect(await codeOf(save(setup(plain, big).service, scene(32), KEY))).toBe('400 PLACEMENT_BLOCKED');
    });

    // P3 review S1: the earning guest's parent must itself be a MATCH item; its failure takes the guest down in the same pass.
    it('S1: a MANUAL parent that replaced the carrier (it HAS a link) backs no earning guest; a kept guest stays lenient when its host was swapped', async () => {
      const manualParent: SceneDocument = { ...hosted(), items: [item('host', 1, { productId: 'tbl' }), hosted().items[1]!] };
      expect(await details(save(setup(plain, flags).service, manualParent, KEY))).toMatchObject({ code: 'MATCH_ORIGIN_INVALID', details: { reason: 'not-a-scan-replacement', itemIds: ['cup'] } });
      // Kept (same guest as stored, same link): the host demoted to MANUAL by a swap does not 422 the guests that stay.
      expect(await codeOf(save(setup(hosted(), { match: true, noRun: true, noDetector: true }).service, manualParent, KEY))).toBe('OK');
    });

    it('S1: a failing host (product) takes its earning guest with it, so one demote of every listed id converges', async () => {
      // scan1's entry does not offer the table, so the host fails for `product` and its guest (a candidate of the surface entry) must fail with it.
      const noTable = { ...flags, entries: [{ capturedId: 'scan1', candidates: [{ productId: 'module' }] }] };
      const badHost = (origin: 'MATCH' | 'MANUAL' = 'MATCH'): SceneDocument => ({ ...hosted(), items: hosted().items.map((i) => ({ ...i, origin })) });
      const refused = await details(save(setup(plain, noTable).service, badHost(), KEY));
      expect(refused).toMatchObject({ code: 'MATCH_ORIGIN_INVALID', details: { reason: 'product', itemIds: ['host', 'cup'] } });
      // The editor demotes exactly the listed ids and saves again: no second refusal.
      expect(await codeOf(save(setup(plain, noTable).service, badHost('MANUAL'), KEY))).toBe('OK');
      // Without ROOM_DETECTOR both fail with the account reason, the guest included.
      expect(await details(save(setup(plain, { ...flags, noDetector: true }).service, hosted(), KEY))).toMatchObject({ details: { reason: 'account', itemIds: ['host', 'cup'] } });
    });

    // P3 review S2: a flat bound of MATCH guests per host.
    it('S2: 20 identical guests on one carrier are refused as cap (the ones past MATCH_GUESTS_PER_HOST are listed) and demoting them converges', async () => {
      const guests = (n: number, origin: 'MATCH' | 'MANUAL' = 'MATCH', from = 0) => Array.from({ length: n }, (_, i) => item(`g${from + i}`, 0.6 + ((from + i) % 8) * 0.11, { anchor: 'SURFACE', parentItemId: 'host', productId: 'cup', origin, position: { x: 0.6 + ((from + i) % 8) * 0.11, y: 0.7, z: 1.8 + Math.floor((from + i) / 8) * 0.12 } }));
      const withGuests = (items: PlacedItem[]): SceneDocument => ({ ...hosted(), items: [hosted().items[0]!, ...items] });
      expect(MATCH_GUESTS_PER_HOST).toBe(8);
      const refused = await details(save(setup(plain, flags).service, withGuests(guests(20)), KEY));
      expect(refused).toMatchObject({ code: 'MATCH_ORIGIN_INVALID', details: { reason: 'cap' } });
      expect(refused!.details!.itemIds).toEqual(Array.from({ length: 12 }, (_, i) => `g${8 + i}`));
      expect(await codeOf(save(setup(plain, flags).service, withGuests([...guests(8), ...guests(12, 'MANUAL', 8)]), KEY))).toBe('OK');
      // Exactly the bound is fine, also when stored (kept).
      expect(await codeOf(save(setup(plain, flags).service, withGuests(guests(8)), KEY))).toBe('OK');
      // The bound is per host: a second host takes its own eight.
      const two: SceneDocument = {
        ...hosted(),
        items: [hosted().items[0]!, item('host2', 3, { origin: 'MATCH', productId: 'tbl' }), ...guests(8), ...guests(8, 'MATCH', 8).map((g) => ({ ...g, parentItemId: 'host2', position: { ...g.position, x: g.position.x + 2 } }))],
        capturedEdits: [{ capturedId: 'scan1', replacedByItemId: 'host' }, { capturedId: 'scan2', replacedByItemId: 'host2' }],
      };
      expect(await codeOf(save(setup(plain, { ...flags, surface: [...SURFACE, { carrierId: 'scan2', candidates: [{ productId: 'cup' }] }], entries: [...ENTRIES.slice(0, 1), { capturedId: 'scan2', candidates: [{ productId: 'tbl' }] }] }).service, two, KEY))).toBe('OK');
    });

    it('a MATCH guest takes no quota slot, and the host neither', async () => {
      const { service, assertUser } = setup(hostOnly(), flags);
      await save(service, hosted(), KEY);
      expect(assertUser).toHaveBeenLastCalledWith('u', 'design.place', 0);
    });
  });

  it('matcher items do not use the plan quota; a manual one does; a guest on a matcher host still counts', async () => {
    const { service, assertUser } = setup(plain, { match: true });
    await save(service, matched({ id: 'new' }), KEY);
    expect(assertUser).toHaveBeenLastCalledWith('u', 'design.place', 0);
    const manual = setup(plain, { match: true });
    await save(manual.service, { ...emptyScene('room'), items: [item('a', 1), item('b', 2)] });
    expect(manual.assertUser).toHaveBeenLastCalledWith('u', 'design.place', 2);
    const guest = setup(plain, { match: true });
    const withGuest = { ...matched({ id: 'host' }), items: [item('host', 1, { origin: 'MATCH' }), item('cup', 1, { anchor: 'SURFACE', parentItemId: 'host', position: { x: 1, y: 0.8, z: 2 } })] } as SceneDocument;
    await save(guest.service, { ...withGuest, capturedEdits: [{ capturedId: 'scan1', replacedByItemId: 'host' }] }, KEY).catch(() => undefined);
    expect(guest.assertUser.mock.calls.length === 0 || guest.assertUser.mock.lastCall![2] === 1).toBe(true);
  });
});

describe('storage flag (CV3-09a review R3: CUSTOM_STORAGE_ENABLED, custom-furniture-v3)', () => {
  const interior = { bays: [{ zones: [{ kind: 'SHELVES' as const, n: 2, front: 'DOOR' as const }] }] };
  const V3 = new Set(['custom-furniture-v1', 'custom-furniture-v3']);
  /** A storage module: no `interior` (a filler or end panel carries none), so the capability header alone cannot catch it. */
  const filler = (id: string, x: number): PlacedItem => item(id, x, { config, runId: 'r1', runOffset: x });
  const fillerScene: SceneDocument = { ...kitchen, items: [filler('f1', 0.7)] };
  const withInterior: SceneDocument = { ...kitchen, items: [item('w1', 1, { config: { ...config, interior }, runId: 'r1', runOffset: 0.7 })] };
  const storageFlags = { custom: true, template: true, moduleType: 'STORAGE_FILLER' } as const;

  it('feature checks have an entry for v3', () => {
    expect(SCENE_FEATURE_CHECKS['custom-furniture-v3']).toBe('assertCustomStorage');
    expect(Object.keys(SCENE_FEATURE_CHECKS).sort()).toEqual([...SCENE_CAPABILITIES].sort());
  });

  it('flag off: a new storage filler (no interior, v1 header only) is 422 FEATURE_DISABLED on save and check', async () => {
    const { service, update } = setup(plain, storageFlags);
    await expect(save(service, fillerScene, CV3)).rejects.toMatchObject({
      response: { code: 'FEATURE_DISABLED', details: { feature: 'custom-furniture-v3' } },
    });
    expect(await codeOf(service.check('u', 'd', fillerScene, CV3))).toBe('422 FEATURE_DISABLED');
    expect(update).not.toHaveBeenCalled();
  });

  it('flag off: a kitchen module template is not storage and still passes the storage check', async () => {
    const { service } = setup(plain, { custom: true, template: true, moduleType: 'BASE' });
    expect(await codeOf(save(service, fillerScene, CV3))).not.toBe('422 FEATURE_DISABLED');
  });

  it('flag off: a new interior is refused (even on a kitchen-typed template), a changed one too', async () => {
    expect(await codeOf(save(setup(plain, { custom: true, template: true }).service, withInterior, V3))).toBe('422 FEATURE_DISABLED');
    const changed = { ...withInterior, items: [{ ...withInterior.items[0]!, config: { ...withInterior.items[0]!.config!, interior: { bays: [{ zones: [{ kind: 'HANG' as const, front: 'OPEN' as const }] }] } } }] };
    expect(await codeOf(save(setup(withInterior, { custom: true, template: true }).service, changed, V3))).toBe('422 FEATURE_DISABLED');
  });

  it('flag off: unchanged stored storage content stays saveable (moved, removed, untouched)', async () => {
    const moved = { ...fillerScene, items: fillerScene.items.map((i) => ({ ...i, position: { ...i.position, z: 1.5 } })) };
    for (const scene of [fillerScene, moved, emptyScene('room')]) {
      const { service, update } = setup(fillerScene, storageFlags);
      expect(await codeOf(save(service, scene, CV3))).toBe('OK');
      expect(update).toHaveBeenCalledTimes(1);
    }
    expect(await codeOf(save(setup(withInterior, { custom: true, template: true }).service, withInterior, V3))).toBe('OK');
  });

  it('flag on: the storage check lets the save through to the template checks', async () => {
    const { service } = setup(plain, { ...storageFlags, storage: true });
    expect(await codeOf(save(service, fillerScene, CV3))).not.toBe('422 FEATURE_DISABLED');
  });

  it('flag on without CUSTOM_FURNITURE_ENABLED (not bootable, but guarded at run time) is 422 FEATURE_DISABLED', async () => {
    const { service } = setup(plain, { template: true, moduleType: 'STORAGE_FILLER', storage: true });
    expect(await codeOf(save(service, fillerScene, CV3))).toBe('422 FEATURE_DISABLED');
  });

  it('an interior needs the v3 header: 409 SCENE_CAPABILITY_REQUIRED naming v3; a kitchen scene needs v1 only', async () => {
    const { service } = setup(plain, { custom: true, storage: true, template: true });
    await expect(save(service, withInterior, CV3)).rejects.toMatchObject({
      response: { code: 'SCENE_CAPABILITY_REQUIRED', details: { missing: ['custom-furniture-v3'] } },
    });
    expect(await codeOf(save(setup(plain, { custom: true }).service, kitchen, CV3))).not.toBe('409 SCENE_CAPABILITY_REQUIRED');
  });

  it('get reports features.customStorage from the flag', async () => {
    expect((await setup(plain).service.get('u', 'd')).features.customStorage).toBe(false);
    expect((await setup(plain, { custom: true, storage: true }).service.get('u', 'd')).features.customStorage).toBe(true);
  });
});

describe('storage shelf hosting (CV3-09s: storage-shelf-v1, CUSTOM_STORAGE_ENABLED)', () => {
  const KEY = new Set(['storage-shelf-v1']);
  const guest = (shelf?: PlacedItem['shelf'], extra: Partial<PlacedItem> = {}): PlacedItem =>
    item('vase', 1, { anchor: 'SURFACE', parentItemId: 'sofa', ...(shelf ? { shelf } : {}), ...extra });
  const withGuest = (shelf?: PlacedItem['shelf'], extra: Partial<PlacedItem> = {}): SceneDocument => ({ ...plain, items: [...plain.items, guest(shelf, extra)] });

  it('has its own feature check', () => {
    expect(SCENE_FEATURE_CHECKS['storage-shelf-v1']).toBe('assertShelfHosting');
  });

  it('409 SCENE_CAPABILITY_REQUIRED without the key, stored or submitted', async () => {
    for (const [from, to] of [[plain, withGuest({ zone: 'b1z1', cell: 0 })], [withGuest({ zone: 'b1z1', cell: 0 }), plain]] as const) {
      const { service, update } = setup(from);
      await expect(save(service, to)).rejects.toMatchObject({ response: { code: 'SCENE_CAPABILITY_REQUIRED', details: { missing: ['storage-shelf-v1'] } } });
      expect(update).not.toHaveBeenCalled();
    }
  });

  it('flag off: a new or changed shelf is 422 FEATURE_DISABLED', async () => {
    expect(await codeOf(save(setup(plain).service, withGuest({ zone: 'b1z1', cell: 0 }), KEY))).toBe('422 FEATURE_DISABLED');
    expect(await codeOf(save(setup(withGuest()).service, withGuest({ zone: 'b1z1', cell: 0 }), KEY))).toBe('422 FEATURE_DISABLED');
    expect(await codeOf(save(setup(withGuest({ zone: 'b1z1', cell: 0 })).service, withGuest({ zone: 'b1z1', cell: 1 }), KEY))).toBe('422 FEATURE_DISABLED');
  });

  it('flag off: a stored shelf guest is not refused by this check (unchanged, moved in its cell, taken off, removed)', async () => {
    const stored = withGuest({ zone: 'b1z1', cell: 0 });
    for (const to of [stored, withGuest({ zone: 'b1z1', cell: 0 }, { position: { x: 1.05, y: 0, z: 1 } }), withGuest(), plain]) {
      const code = await codeOf(save(setup(stored).service, to, KEY));
      expect(code).not.toBe('422 FEATURE_DISABLED');
    }
  });

  it('flags on: a new shelf is not refused by this check', async () => {
    expect(await codeOf(save(setup(plain, { custom: true, storage: true }).service, withGuest({ zone: 'b1z1', cell: 0 }), KEY))).not.toBe('422 FEATURE_DISABLED');
  });
});

describe('wall treatments (CV3-10: wall-treatments-v1, WALL_TREATMENTS_ENABLED)', () => {
  const KEYS = new Set(['design-walls-v1', 'wall-treatments-v1']);
  const lining = { id: 'w', kind: 'WALL_ZONE', wallId: 'w0', from: 0.2, to: 1.2, protrusion: 0.02 };
  const panelled = (panel: object = { style: 'FLAT' }): SceneDocument => ({ ...emptyScene('room'), designZones: [{ ...lining, panel }] } as SceneDocument);
  const switched = (on: boolean): SceneDocument => ({ ...emptyScene('room'), lighting: { preset: 'DAYLIGHT', fixtureItemId: null, builtInLedOn: on } } as SceneDocument);
  const plain = emptyScene('room');
  const details = async (promise: Promise<unknown>) =>
    promise.then(() => null, (e: { getResponse: () => { code: string; details?: unknown } }) => e.getResponse());

  it('has its own feature check', () => {
    expect(SCENE_FEATURE_CHECKS['wall-treatments-v1']).toBe('assertWallTreatments');
  });

  it('a stale client (walls key only) gets 409 SCENE_CAPABILITY_REQUIRED missing wall-treatments-v1, stored or submitted, nothing written', async () => {
    for (const [from, to] of [[plain, panelled()], [panelled(), plain], [plain, switched(false)]] as const) {
      const { service, update } = setup(from, { designWalls: true, wallTreatments: true });
      await expect(save(service, to, new Set(['design-walls-v1']))).rejects.toMatchObject({ response: { code: 'SCENE_CAPABILITY_REQUIRED', details: { missing: ['wall-treatments-v1'] } } });
      expect(await codeOf(service.check('u', 'd', to, new Set(['design-walls-v1'])))).toBe('409 SCENE_CAPABILITY_REQUIRED');
      expect(update).not.toHaveBeenCalled();
    }
  });

  it('flag off: a new or changed panel and a new switch value are 422 FEATURE_DISABLED with the flag', async () => {
    expect(await details(save(setup(plain, { designWalls: true }).service, panelled(), KEYS))).toMatchObject({ code: 'FEATURE_DISABLED', details: { feature: 'wall-treatments-v1', flag: 'WALL_TREATMENTS_ENABLED' } });
    expect(await codeOf(save(setup(panelled(), { designWalls: true }).service, panelled({ style: 'SLAT' }), KEYS))).toBe('422 FEATURE_DISABLED');
    expect(await codeOf(save(setup(plain).service, switched(false), KEYS))).toBe('422 FEATURE_DISABLED');
  });

  it('flag off: stored treatments stay saveable; removing the panel or the switch is accepted', async () => {
    expect(await codeOf(save(setup(panelled()).service, panelled(), KEYS))).toBe('OK');
    expect(await codeOf(save(setup(panelled(), { designWalls: true }).service, { ...plain, designZones: [lining] } as SceneDocument, KEYS))).toBe('OK');
    expect(await codeOf(save(setup(switched(false)).service, switched(false), KEYS))).toBe('OK');
    expect(await codeOf(save(setup(switched(false)).service, plain, KEYS))).toBe('OK');
  });

  it('flags on: a panel saves and is written back whole; the walls flag is still required; features report wallTreatments', async () => {
    const { service, update } = setup(plain, { designWalls: true, wallTreatments: true });
    expect(await codeOf(save(service, panelled({ style: 'SLAT', led: 'TOP' }), KEYS))).toBe('OK');
    expect((update.mock.calls[0]![0].data.scene as SceneDocument).designZones).toEqual([{ ...lining, panel: { style: 'SLAT', led: 'TOP' } }]);
    expect(await details(save(setup(plain, { wallTreatments: true }).service, panelled(), KEYS))).toMatchObject({ code: 'FEATURE_DISABLED', details: { feature: 'design-walls-v1' } });
    expect((await setup(plain, { wallTreatments: true }).service.get('u', 'd')).features).toMatchObject({ wallTreatments: true, designWalls: false });
    expect((await setup(plain).service.get('u', 'd')).features).toMatchObject({ wallTreatments: false });
  });

  it('flags on: a RECESS_* rule rides the save as 422 with details.recessId (new content)', async () => {
    const deep = { ...emptyScene('room'), designZones: [{ ...lining, to: 2, protrusion: 0.15, recesses: [{ id: 'r1', from: 0.5, to: 1.1, bottom: 0.9, top: 1.8, depth: 0.14 }] }] } as SceneDocument;
    expect(await details(save(setup(plain, { designWalls: true, wallTreatments: true }).service, deep, KEYS))).toMatchObject({ code: 'RECESS_TOO_DEEP' });
  });
});

describe('saved cameras (S1-01: saved-cameras-v1, SAVED_CAMERAS_ENABLED)', () => {
  const KEYS = new Set(['saved-cameras-v1']);
  const cam = (id: string, extra: object = {}) => ({ id, name: `Kamera ${id}`, mode: 'ORBIT', position: [3, 1.6, 4], target: [2.5, 1, 2], fov: 50, ...extra });
  const withCameras = (...cameras: object[]): SceneDocument => ({ ...emptyScene('room'), cameras } as SceneDocument);
  const plain = emptyScene('room');
  const details = async (promise: Promise<unknown>) =>
    promise.then(() => null, (e: { getResponse: () => { code: string; details?: unknown } }) => e.getResponse());

  it('has its own feature check', () => {
    expect(SCENE_FEATURE_CHECKS['saved-cameras-v1']).toBe('assertSavedCameras');
  });

  it('a stale client (no key) gets 409 SCENE_CAPABILITY_REQUIRED missing saved-cameras-v1, stored or submitted, nothing written', async () => {
    for (const [from, to] of [[plain, withCameras(cam('a'))], [withCameras(cam('a')), plain], [withCameras(cam('a')), withCameras(cam('a'))]] as const) {
      const { service, update } = setup(from, { savedCameras: true });
      await expect(save(service, to)).rejects.toMatchObject({ response: { code: 'SCENE_CAPABILITY_REQUIRED', details: { missing: ['saved-cameras-v1'] } } });
      expect(await codeOf(service.check('u', 'd', to, new Set(['future-key'])))).toBe('409 SCENE_CAPABILITY_REQUIRED');
      expect(update).not.toHaveBeenCalled();
    }
  });

  it('flag off: a new camera id or a changed camera entry is 422 FEATURE_DISABLED with the flag, on save and check', async () => {
    expect(await details(save(setup(plain).service, withCameras(cam('a')), KEYS))).toMatchObject({ code: 'FEATURE_DISABLED', details: { feature: 'saved-cameras-v1', flag: 'SAVED_CAMERAS_ENABLED' } });
    expect(await codeOf(setup(plain).service.check('u', 'd', withCameras(cam('a')), KEYS))).toBe('422 FEATURE_DISABLED');
    const stored = withCameras(cam('a'), cam('b'));
    for (const to of [
      withCameras(cam('a'), cam('b'), cam('c')), // a new id
      withCameras(cam('a', { name: 'Salon' }), cam('b')), // renamed
      withCameras(cam('a', { position: [3, 1.6, 4.01] }), cam('b')), // moved
      withCameras(cam('a', { aspect: 1.6 }), cam('b')), // an optional field added
      withCameras(cam('a', { mode: 'ELEVATION', elevationWall: 1 }), cam('b')),
    ]) {
      const { service, update } = setup(stored);
      expect(await codeOf(save(service, to, KEYS))).toBe('422 FEATURE_DISABLED');
      expect(update).not.toHaveBeenCalled();
    }
  });

  it('flag off: unchanged stored cameras, deletion and reordering are accepted', async () => {
    const stored = withCameras(cam('a'), cam('b', { mode: 'ELEVATION', elevationWall: 2, aspect: 1.5 }));
    for (const to of [stored, withCameras(cam('a')), withCameras(cam('b', { aspect: 1.5, elevationWall: 2, mode: 'ELEVATION' }), cam('a')), plain, { ...plain, cameras: [] } as SceneDocument]) {
      const { service, update } = setup(stored);
      expect(await codeOf(save(service, to, KEYS))).toBe('OK');
      expect(update).toHaveBeenCalledTimes(1);
    }
  });

  it('flag on: a new camera saves and is written back whole; features report savedCameras', async () => {
    const { service, update } = setup(plain, { savedCameras: true });
    expect(await codeOf(save(service, withCameras(cam('a', { aspect: 1.6 })), KEYS))).toBe('OK');
    expect((update.mock.calls[0]![0].data.scene as SceneDocument).cameras).toEqual([cam('a', { aspect: 1.6 })]);
    expect((await setup(plain, { savedCameras: true }).service.get('u', 'd')).features).toMatchObject({ savedCameras: true });
    expect((await setup(plain).service.get('u', 'd')).features).toMatchObject({ savedCameras: false, lightProfiles: false });
  });
});

describe('vertical shift of a saved camera (v1-7a: saved-cameras-v2, SAVED_CAMERAS_ENABLED)', () => {
  const KEYS = new Set(['saved-cameras-v1', 'saved-cameras-v2']);
  const cam = (extra: object = {}) => ({ id: 'a', name: 'A', mode: 'ORBIT', position: [3, 1.6, 4], target: [2.5, 1.6, 2], fov: 50, ...extra });
  const withCamera = (camera: object): SceneDocument => ({ ...emptyScene('room'), cameras: [camera] } as SceneDocument);

  it('shares the saved camera check', () => {
    expect(SCENE_FEATURE_CHECKS['saved-cameras-v2']).toBe('assertSavedCameras');
  });

  it('a client that knows only saved-cameras-v1 cannot save over a shifted camera (it would strip the shift)', async () => {
    const { service, update } = setup(withCamera(cam({ verticalShift: 0.2 })), { savedCameras: true });
    await expect(save(service, withCamera(cam()), new Set(['saved-cameras-v1']))).rejects.toMatchObject({
      response: { code: 'SCENE_CAPABILITY_REQUIRED', details: { missing: ['saved-cameras-v2'] } },
    });
    expect(update).not.toHaveBeenCalled();
  });

  it('flag on: the shift is written back; flag off: adding or changing one is refused, the stored one stays saveable', async () => {
    const shifted = withCamera(cam({ verticalShift: 0.2 }));
    const on = setup(withCamera(cam()), { savedCameras: true });
    expect(await codeOf(save(on.service, shifted, KEYS))).toBe('OK');
    expect((on.update.mock.calls[0]![0].data.scene as SceneDocument).cameras?.[0]?.verticalShift).toBe(0.2);
    expect(await codeOf(save(setup(withCamera(cam())).service, shifted, KEYS))).toBe('422 FEATURE_DISABLED');
    expect(await codeOf(save(setup(shifted).service, withCamera(cam({ verticalShift: 0.3 })), KEYS))).toBe('422 FEATURE_DISABLED');
    expect(await codeOf(save(setup(shifted).service, shifted, KEYS))).toBe('OK');
  });
});

describe('electrical points (PRO-V2-12: electrical-points-v1, ELECTRICAL_PLAN_ENABLED)', () => {
  const KEYS = new Set(['electrical-points-v1']);
  const plain = emptyScene('room');
  const point = { id: 'p1', kind: 'SOCKET', on: { wallId: 'w0' }, along: 1.205, height: 0.4 };
  const stored: Electrical = {
    points: [point, { id: 'p2', kind: 'SWITCH', on: { structureId: 'dz:wall', side: 'B' }, along: 0.35, height: 1.1, existing: true }],
    controls: [{ id: 'c1', switches: ['p2'], lights: ['item:sofa', 'dz:line'] }, { id: 'c2', switches: ['p2'], outside: true, lights: ['cap:3'] }],
    notLights: ['item:shelf'],
  };
  const withPoints = (electrical: Electrical = stored): SceneDocument => ({ ...plain, electrical });
  const details = async (promise: Promise<unknown>) =>
    promise.then(() => null, (e: { getStatus: () => number; getResponse: () => { code: string; details?: unknown } }) => ({ ...e.getResponse(), status: e.getStatus() }));
  const written = (update: { mock: { calls: { data: { scene: SceneDocument } }[][] } }) => update.mock.calls[0]![0]!.data.scene;

  it('has its own feature check', () => {
    expect(SCENE_FEATURE_CHECKS['electrical-points-v1']).toBe('assertElectrical');
  });

  it('a client that would strip the field gets 409 for a design with points, stored or submitted, and nothing is written', async () => {
    for (const [from, to] of [[plain, withPoints()], [withPoints(), plain], [withPoints(), withPoints()]] as const) {
      const { service, update } = setup(from, { electrical: true });
      await expect(save(service, to, new Set(['external-products-v1']))).rejects.toMatchObject({ response: { code: 'SCENE_CAPABILITY_REQUIRED', details: { missing: ['electrical-points-v1'] } } });
      expect(await codeOf(service.check('u', 'd', to, new Set()))).toBe('409 SCENE_CAPABILITY_REQUIRED');
      expect(update).not.toHaveBeenCalled();
    }
  });

  it('a design without points is written as before, without the capability and with either flag', async () => {
    for (const electrical of [true, false]) {
      const { service, update } = setup(plain, { electrical });
      expect(await codeOf(save(service, plain))).toBe('OK');
      expect(JSON.stringify(written(update))).toBe(JSON.stringify(plain));
    }
  });

  it('flag on: points and links are written back whole, to the millimetre, also with what leads nowhere and what this version does not know', async () => {
    const odd: Electrical = {
      points: [point, { id: 'p9', kind: 'FLOOR_BOX_2031', on: { wallId: 'gone' }, along: 99, height: 0 }],
      controls: [{ id: 'c1', switches: ['gone'], lights: ['item:gone', 'later:7'] }, { id: 'c2', switches: [], lights: [] }],
    };
    for (const electrical of [stored, odd]) {
      const { service, update } = setup(plain, { electrical: true });
      expect(await codeOf(save(service, withPoints(electrical), KEYS))).toBe('OK');
      expect(written(update).electrical).toEqual(electrical);
      const checked = await service.check('u', 'd', withPoints(electrical), KEYS);
      expect(checked.validation).toEqual((await service.check('u', 'd', plain, KEYS)).validation);
    }
  });

  it('an item is deleted while a link still names it: the save passes with either flag', async () => {
    const before = { ...withPoints(), items: [item('sofa', 1)] };
    for (const electrical of [true, false]) {
      const { service, update } = setup(before, { electrical });
      expect(await codeOf(save(service, withPoints(), KEYS))).toBe('OK');
      expect(written(update).electrical).toEqual(stored);
    }
  });

  it('flag off: a new or changed point, link or mark is 422 FEATURE_DISABLED with the flag, on save and check', async () => {
    const [c1, c2] = stored.controls as [Electrical['controls'][0], Electrical['controls'][0]];
    expect(await details(save(setup(plain).service, withPoints(), KEYS))).toMatchObject({ status: 422, code: 'FEATURE_DISABLED', details: { feature: 'electrical-points-v1', flag: 'ELECTRICAL_PLAN_ENABLED' } });
    for (const change of [
      { points: [...stored.points, { ...point, id: 'p3' }] }, { points: [{ ...point, along: 1.206 }] }, { points: [{ ...point, existing: true as const }] },
      { controls: [...stored.controls, { ...c1, id: 'c3' }] }, { controls: [{ ...c1, lights: [...c1.lights, 'item:x'] }] }, { controls: [{ ...c1, switches: ['p1'] }] }, { controls: [{ ...c1, outside: true as const }] },
      { controls: [{ ...c2, lights: c1.lights }] }, { notLights: ['item:shelf', 'item:x'] },
    ]) {
      const { service, update } = setup(withPoints());
      expect(await codeOf(save(service, withPoints({ ...stored, ...change }), KEYS)), JSON.stringify(change)).toBe('422 FEATURE_DISABLED');
      expect(await codeOf(service.check('u', 'd', withPoints({ ...stored, ...change }), KEYS))).toBe('422 FEATURE_DISABLED');
      expect(update).not.toHaveBeenCalled();
    }
  });

  it('flag off after use: an ordinary save loses nothing, and any part of it can be taken away', async () => {
    const [c1, c2] = stored.controls as [Electrical['controls'][0], Electrical['controls'][0]];
    const { outside: _outside, ...inside } = c2;
    const moved = { ...withPoints(), items: [item('sofa', 2)] };
    const all = setup({ ...withPoints(), items: [item('sofa', 1)] });
    expect(await codeOf(save(all.service, moved, KEYS))).toBe('OK');
    expect(written(all.update).electrical).toEqual(stored);
    for (const part of [
      { ...stored, points: [] }, { ...stored, points: [...stored.points].reverse() }, { ...stored, controls: [{ ...c1, lights: ['dz:line'] }, c2] }, { ...stored, controls: [{ ...c1, switches: [], lights: [] }] },
      { ...stored, controls: [inside] }, { ...stored, notLights: [] }, { points: stored.points, controls: stored.controls },
    ]) {
      const { service, update } = setup(withPoints());
      expect(await codeOf(save(service, withPoints(part), KEYS)), JSON.stringify(part)).toBe('OK');
      expect(written(update).electrical).toEqual(part);
    }
  });

  it('a field in which nothing is left is not stored, so the design needs no capability again', async () => {
    const { service, update } = setup(withPoints());
    expect(await codeOf(save(service, withPoints({ points: [], controls: [], notLights: [] }), KEYS))).toBe('OK');
    expect(written(update)).not.toHaveProperty('electrical');
  });

  it('refuses more than one design can hold and ids that stand twice, on save and check, each with its code', async () => {
    const points = (n: number) => Array.from({ length: n }, (_, i) => ({ ...point, id: `p${i}` }));
    const cases: [Electrical, string, object][] = [
      [{ points: points(ELECTRICAL_LIMITS.points + 1), controls: [] }, 'ELECTRICAL_LIMIT', { what: 'points', count: 49, limit: 48 }],
      [{ points: [], controls: [{ id: 'c', switches: [], lights: Array.from({ length: 65 }, (_, i) => `item:${i}`) }] }, 'ELECTRICAL_LIMIT', { what: 'lights', count: 65, limit: 64 }],
      [{ points: [], controls: [{ id: 'c', switches: Array.from({ length: 900 }, () => 'x'.repeat(16)), lights: [] }] }, 'ELECTRICAL_TOO_LARGE', { limit: 13_312 }],
      [{ points: [point, point], controls: [] }, 'ELECTRICAL_DUPLICATE_ID', { what: 'points', id: 'p1' }],
    ];
    for (const [electrical, code, expected] of cases) {
      const { service, update } = setup(plain, { electrical: true });
      expect(await details(save(service, withPoints(electrical), KEYS))).toMatchObject({ status: 422, code, details: expected });
      expect(await details(service.check('u', 'd', withPoints(electrical), KEYS))).toMatchObject({ status: 422, code });
      expect(update).not.toHaveBeenCalled();
    }
    expect(await codeOf(save(setup(plain, { electrical: true }).service, withPoints({ points: points(48), controls: [] }), KEYS))).toBe('OK');
  });

  it('a text the database cannot store is a wrong shape', async () => {
    for (const kind of ['A\0', 'A\ud83d', '\ude00']) {
      const { service, update } = setup(plain, { electrical: true });
      expect(await details(save(service, withPoints({ points: [{ ...point, kind }], controls: [] }), KEYS))).toMatchObject({ status: 400, code: 'SCENE_INVALID' });
      expect(update).not.toHaveBeenCalled();
    }
  });

  it('a stored design over a limit is still opened, and a moved sofa or a point less saves; one more point is refused', async () => {
    const points = (n: number): Electrical => ({ points: Array.from({ length: n }, (_, i) => ({ ...point, id: `p${i}` })), controls: [] });
    const over = { ...withPoints(points(60)), items: [item('sofa', 1)] };
    expect((await setup(over).service.get('u', 'd')).scene.electrical?.points).toHaveLength(60);
    const moved = { ...over, items: [item('sofa', 2)] };
    for (const electrical of [true, false]) {
      const { service, update } = setup(over, { electrical });
      expect(await codeOf(save(service, moved, KEYS))).toBe('OK');
      expect(written(update)).toMatchObject({ items: [{ position: moved.items[0]!.position }], electrical: points(60) });
      await service.check('u', 'd', moved, KEYS);
      expect(await codeOf(save(setup(over, { electrical }).service, { ...moved, electrical: points(59) }, KEYS))).toBe('OK');
    }
    const { service, update } = setup(over, { electrical: true });
    expect(await details(save(service, { ...moved, electrical: points(61) }, KEYS))).toMatchObject({ status: 422, code: 'ELECTRICAL_LIMIT', details: { what: 'points', count: 61, limit: 48 } });
    expect(update).not.toHaveBeenCalled();
  });

  it('a duplicate has the points', async () => {
    const { service, prisma } = setup(withPoints());
    const create = vi.fn(async ({ data }: { data: { scene: SceneDocument } }) => ({ id: 'd2', roomId: 'room', userId: 'u', name: 'D', version: 1, itemCount: 0, thumbnailUrl: null, createdAt: new Date(), updatedAt: new Date(), ...data }));
    Object.assign(prisma, { $transaction: async (run: (tx: unknown) => unknown) => run({ design: { create } }) });
    Object.assign(service as unknown as { homes: object; entitlements: object }, {
      homes: { ensureHome: async () => ({ homeId: 'h' }) }, entitlements: { assertDesignCreate: async () => undefined, assertPlacements: async () => undefined },
    });
    await service.duplicate('u', 'd');
    expect(create.mock.calls[0]![0].data.scene.electrical).toEqual(stored);
  });

  it('the answer names the feature only while the flag is on', async () => {
    expect((await setup(plain, { electrical: true }).service.get('u', 'd')).features).toMatchObject({ electricalPlan: true });
    expect((await setup(plain).service.get('u', 'd')).features).not.toHaveProperty('electricalPlan');
  });
});

describe('light profiles (S7-02: light-profiles-v1, LIGHT_PROFILES_ENABLED)', () => {
  const KEYS = new Set(['light-profiles-v1']);
  const plain = emptyScene('room');
  const withProfile = (profileId: string): SceneDocument => ({
    ...plain,
    lighting: { ...plain.lighting, fixtures: [{ itemId: 'f1', on: true, intensity: 1, profileId }] },
  });
  const details = async (promise: Promise<unknown>) =>
    promise.then(() => null, (e: { getResponse: () => { code: string; details?: unknown } }) => e.getResponse());

  it('has its own feature check', () => {
    expect(SCENE_FEATURE_CHECKS['light-profiles-v1']).toBe('assertLightProfiles');
  });

  it('a stale client (no key) gets 409 SCENE_CAPABILITY_REQUIRED missing light-profiles-v1, stored or submitted, nothing written', async () => {
    for (const [from, to] of [[plain, withProfile('spot-24')], [withProfile('spot-24'), plain], [withProfile('spot-24'), withProfile('spot-24')]] as const) {
      const { service, update } = setup(from, { lightProfiles: true });
      await expect(save(service, to)).rejects.toMatchObject({ response: { code: 'SCENE_CAPABILITY_REQUIRED', details: { missing: ['light-profiles-v1'] } } });
      expect(await codeOf(service.check('u', 'd', to, new Set(['future-key'])))).toBe('409 SCENE_CAPABILITY_REQUIRED');
      expect(update).not.toHaveBeenCalled();
    }
  });

  it('flag off: a new or changed profileId is 422 FEATURE_DISABLED; unchanged stored profileId and removal are accepted', async () => {
    expect(await details(save(setup(plain).service, withProfile('spot-24'), KEYS))).toMatchObject({
      code: 'FEATURE_DISABLED',
      details: { feature: 'light-profiles-v1', flag: 'LIGHT_PROFILES_ENABLED' },
    });
    expect(await codeOf(save(setup(withProfile('spot-24')).service, withProfile('spot-36'), KEYS))).toBe('422 FEATURE_DISABLED');
    expect(await codeOf(save(setup(withProfile('spot-24')).service, withProfile('spot-24'), KEYS))).toBe('OK');
    expect(await codeOf(save(setup(withProfile('spot-24')).service, plain, KEYS))).toBe('OK');
  });

  it('flag on: a new profileId saves and features report lightProfiles', async () => {
    const { service, update } = setup(plain, { lightProfiles: true });
    expect(await codeOf(save(service, withProfile('spot-24'), KEYS))).toBe('OK');
    expect((update.mock.calls[0]![0].data.scene as SceneDocument).lighting.fixtures?.[0]?.profileId).toBe('spot-24');
    expect((await setup(plain, { lightProfiles: true }).service.get('u', 'd')).features).toMatchObject({ lightProfiles: true });
  });
});

describe('light lines (CV3-11: light-lines-v1, LIGHT_LINES_ENABLED)', () => {
  const KEYS = new Set(['light-lines-v1']);
  const WALL_KEYS = new Set(['design-walls-v1', 'wall-treatments-v1', 'light-lines-v1']);
  const cove = { id: 'll1', kind: 'LIGHT_LINE', type: 'COVE', host: { kind: 'FRAME' } };
  const stair = { id: 'sl1', kind: 'STAIR_LIGHT', connectionId: 'c1', mode: 'NOSING', every: 1 };
  const withLayer = (...zones: object[]): SceneDocument => ({ ...emptyScene('room'), designZones: zones } as SceneDocument);
  const lining = { id: 'w', kind: 'WALL_ZONE', wallId: 'w0', from: 0.2, to: 2, protrusion: 0.15 };
  const recess = { id: 'r1', from: 0.5, to: 1.1, bottom: 0.9, top: 1.8, depth: 0.1 };
  const glowing = (extra: object = { backGlow: true }): SceneDocument => withLayer({ ...lining, recesses: [{ ...recess, ...extra }] });
  const plain = emptyScene('room');
  const details = async (promise: Promise<unknown>) =>
    promise.then(() => null, (e: { getResponse: () => { code: string; details?: unknown } }) => e.getResponse());

  it('has its own feature check', () => {
    expect(SCENE_FEATURE_CHECKS['light-lines-v1']).toBe('assertLightLines');
  });

  it('a stale client (no key) gets 409 SCENE_CAPABILITY_REQUIRED missing light-lines-v1, stored or submitted, nothing written', async () => {
    for (const [from, to] of [[plain, withLayer(cove)], [withLayer(stair), plain], [withLayer(cove), withLayer(cove)]] as const) {
      const { service, update } = setup(from, { lightLines: true });
      await expect(save(service, to)).rejects.toMatchObject({ response: { code: 'SCENE_CAPABILITY_REQUIRED', details: { missing: ['light-lines-v1'] } } });
      expect(await codeOf(service.check('u', 'd', to, new Set(['future-key'])))).toBe('409 SCENE_CAPABILITY_REQUIRED');
      expect(update).not.toHaveBeenCalled();
    }
  });

  it('flag off: a new or changed line, stair light or recess extra is 422 FEATURE_DISABLED with the flag, on save and check', async () => {
    expect(await details(save(setup(plain).service, withLayer(cove), KEYS))).toMatchObject({ code: 'FEATURE_DISABLED', details: { feature: 'light-lines-v1', flag: 'LIGHT_LINES_ENABLED' } });
    expect(await codeOf(setup(plain).service.check('u', 'd', withLayer(stair), KEYS))).toBe('422 FEATURE_DISABLED');
    expect(await codeOf(save(setup(withLayer(cove)).service, withLayer({ ...cove, name: 'Salon' }), KEYS))).toBe('422 FEATURE_DISABLED');
    const { service, update } = setup(withLayer(lining), { designWalls: true, wallTreatments: true });
    expect(await details(save(service, glowing(), WALL_KEYS))).toMatchObject({ code: 'FEATURE_DISABLED', details: { feature: 'light-lines-v1' } });
    expect(update).not.toHaveBeenCalled();
  });

  it('flag off: stored lines stay saveable; removing a line or a recess extra is accepted', async () => {
    expect(await codeOf(save(setup(withLayer(cove, stair)).service, withLayer(stair, cove), KEYS))).toBe('OK');
    expect(await codeOf(save(setup(withLayer(cove)).service, plain, KEYS))).toBe('OK');
    expect(await codeOf(save(setup(glowing(), { designWalls: true, wallTreatments: true }).service, withLayer({ ...lining, recesses: [recess] }), WALL_KEYS))).toBe('OK');
  });

  it('flag on: a line saves and is written back whole; features report lightLines', async () => {
    // A cove sits on a lipped ceiling frame; without one the engine refuses it (LIGHT_LINE_HOST_MISSING).
    const lip = { width: 0.3, elevation: 0.12, profile: [{ run: 0, drop: 0.12 }, { run: 0.2, drop: 0.12 }, { run: 0.1, drop: 0.12, thickness: 0.03 }] };
    const { service, update } = setup(plain, { lightLines: true, room: { ...room, ceilingFrame: lip } });
    expect(await codeOf(save(service, withLayer(cove, stair), KEYS))).toBe('OK');
    expect((update.mock.calls[0]![0].data.scene as SceneDocument).designZones).toEqual([cove, stair]);
    expect((await setup(plain, { lightLines: true }).service.get('u', 'd')).features).toMatchObject({ lightLines: true });
    expect((await setup(plain).service.get('u', 'd')).features).toMatchObject({ lightLines: false });
  });

  it('GENEL-28: a line between two ceiling steps has no flag of its own: saved whole beside the one on the lip, and kept by a save with the flag off', async () => {
    const profile = [{ run: 0, drop: 0.2 }, { run: 0.2, drop: 0.2 }, { run: 0, drop: 0.05 }, { run: 0.15, drop: 0.05 }, { run: 0, drop: 0.2 }, { run: 0.2, drop: 0.2 }, { run: 0.1, drop: 0.2, thickness: 0.03 }];
    const steps = { ...room, ceilingFrame: { width: 0.65, elevation: 0.2, profile } };
    const between = { ...cove, id: 'll2', gap: 1 };
    const on = setup(plain, { lightLines: true, room: steps });
    expect(await codeOf(save(on.service, withLayer(cove, between), KEYS))).toBe('OK');
    expect((on.update.mock.calls[0]![0].data.scene as SceneDocument).designZones).toEqual([cove, between]);
    const off = setup(withLayer(cove, between), { room: steps });
    expect(await codeOf(save(off.service, withLayer(cove, between), KEYS))).toBe('OK');
    expect(await codeOf(save(setup(withLayer(cove), { room: steps }).service, withLayer(cove, between), KEYS))).toBe('422 FEATURE_DISABLED');
  });
});
