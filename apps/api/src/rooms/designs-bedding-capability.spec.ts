import {
  emptyScene,
  rectangularRoomPolygon,
  requiredSceneCapabilities,
  type PlacedItem,
  type RoomDocument,
  type SceneDocument,
} from '@keyif/scene-schema';
import { describe, expect, it, vi } from 'vitest';
import type { AppConfigService } from '../config/app-config.service';
import type { EntitlementsService } from '../entitlements/entitlements.service';
import type { PrismaService } from '../prisma/prisma.service';
import { drapedBeddingItemIds } from '@keyif/scene-engine';
import { DesignsService } from './designs.service';
import { EmptyModularCatalogProvider } from './modular-catalog.provider';

/**
 * 66-E E1: the `bedding-fold-v1` and `bedding-drape-v1` scene capabilities and the `BEDDING_DRAPE_ENABLED` flag. A scene with a `fold`
 * needs the first key (stored or submitted) and the flag for a new or changed value; a scene holding a draped duvet (the catalogue
 * decides, flag on) needs the second. An undeclaring client gets 409 SCENE_CAPABILITY_REQUIRED; with the flag off no product resolves a
 * drape; every scene without fold and drape guests needs neither key.
 */
const room: RoomDocument = {
  schemaVersion: 1,
  source: 'CONFIGURATOR_RECT',
  originClass: 'C',
  floorPolygon: rectangularRoomPolygon(5, 4),
  ceilingHeight: 2.7,
  openings: [],
  capturedObjects: [],
  raisedAreas: [],
  ceilingAreas: [],
};
const guest = (id: string, productId: string, extra: Partial<PlacedItem> = {}): PlacedItem => ({
  id,
  productId,
  variantId: null,
  assetVersion: 1,
  position: { x: 2, y: 0.5, z: 2 },
  rotationY: 0,
  anchor: 'SURFACE',
  origin: 'MANUAL',
  ...extra,
});
const floorGuest = (id: string, productId: string, extra: Partial<PlacedItem> = {}): PlacedItem => guest(id, productId, { anchor: 'FLOOR', position: { x: 2, y: 0, z: 2 }, ...extra });
const sceneOf = (...items: PlacedItem[]): SceneDocument => ({ ...emptyScene('room'), items });
const plainScene = sceneOf(floorGuest('g', 'plain'));
const drapedScene = sceneOf(guest('g', 'duvet'));
const foldedPlain = sceneOf(floorGuest('g', 'plain', { fold: true }));
const foldedDraped = sceneOf(guest('g', 'duvet', { fold: true }));

// width = 2 side + refW + 0.025, depth = foot + refL + 0.008 - 0.55, height - down in [0.05, 0.2] (rules table version 4)
const drapeColumns = { drapeVersion: 4, drapeSide: 0.3, drapeFoot: 0.3, drapeDown: 0.1, drapeRefW: 1.6, drapeRefL: 2, foldGlbUrl: 'f.glb', foldMobileGlbUrl: 'fm.glb', foldBoundsWidth: 1.2, foldBoundsDepth: 0.8, foldBoundsHeight: 0.3, foldTriangleCount: 100, foldFileSize: 1000 };
const baseRow = {
  id: 'plain',
  kind: 'OBJECT',
  isBundle: false,
  width: 2.225,
  depth: 1.758,
  height: 0.2,
  anchorType: 'SURFACE',
  fixtureType: 'NONE',
  categoryId: 'cat-plain',
  category: { slug: 'dekorasyon', placementRule: null },
  assets: [{ id: 'a0', version: 1, isCurrent: true, status: 'VALIDATED', glbUrl: 'x.glb', heightMap: null, boundsWidth: 2.225, boundsDepth: 1.758, boundsHeight: 0.2, recessDepth: null, recessShape: null }],
  name: 'Duvet',
  price: 250,
  currency: 'TRY',
  vendor: { id: 'v', slug: 'v', companyName: 'V', status: 'APPROVED', platform: null },
  status: 'ACTIVE',
  deletedAt: null,
  takenDownAt: null,
  variants: [],
  configTemplate: null,
};
const plainRow = { ...baseRow, anchorType: 'FLOOR', width: 0.5, depth: 0.5, height: 0.5, assets: [{ ...baseRow.assets[0]!, boundsWidth: 0.5, boundsDepth: 0.5, boundsHeight: 0.5 }] };
const duvetRow = { ...baseRow, id: 'duvet', categoryId: 'cat-duvet', category: { slug: 'yorgan-nevresim', placementRule: null }, assets: [{ ...baseRow.assets[0]!, id: 'a1', ...drapeColumns }] };

// A soft bed host and a flat cover (leaf with no drape metadata): the SURFACE branch of validation, not the FLOOR items above.
const bedRow = { ...baseRow, id: 'bed', anchorType: 'FLOOR', width: 1.65, depth: 2.04, height: 0.46, category: { slug: 'yatak', placementRule: { allowedAnchors: ['FLOOR'], softHostGuests: ['yorgan-nevresim'], softHostSeatFraction: 0.45 } }, assets: [{ ...baseRow.assets[0]!, id: 'ab', boundsWidth: 1.65, boundsDepth: 2.04, boundsHeight: 0.46 }] };
const coverRow = { ...baseRow, id: 'cover', width: 1.6, depth: 1.8, height: 0.1, category: { slug: 'yorgan-nevresim', placementRule: { allowedAnchors: ['SURFACE'] } }, assets: [{ ...baseRow.assets[0]!, id: 'ac', boundsWidth: 1.6, boundsDepth: 1.8, boundsHeight: 0.1 }] };
const bedItem = floorGuest('bed-1', 'bed', { position: { x: 2.5, y: 0, z: 2 } });
const foldedSurfaceScene = sceneOf(bedItem, guest('g', 'cover', { parentItemId: 'bed-1', fold: true, position: { x: 2.5, y: 0.414, z: 2 } }));

const setup = (stored: SceneDocument, drapeOn: boolean) => {
  const design = { id: 'd', roomId: 'room', userId: 'u', name: 'D', version: 1, scene: stored, itemCount: stored.items.length, thumbnailUrl: null, createdAt: new Date(), updatedAt: new Date() };
  const prisma = {
    productConfigTemplate: { findMany: vi.fn(async () => []) },
    productConfigTemplateRev: { findMany: vi.fn(async () => []) },
    configLine: { findMany: vi.fn(async () => []) },
    design: {
      findFirst: vi.fn(async () => design),
      updateMany: vi.fn(async () => ({ count: 1 })),
      findUnique: vi.fn(async () => ({ version: 1 })),
      findUniqueOrThrow: vi.fn(async () => design),
    },
    room: { findUniqueOrThrow: vi.fn(async () => ({ document: room, updatedAt: new Date(0) })) },
    vendorProfile: { findMany: vi.fn(async () => []) },
    product: {
      findMany: vi.fn(async ({ where }: { where: { id: { in: string[] } } }) => [plainRow, duvetRow, bedRow, coverRow].filter((row) => where.id.in.includes(row.id))),
      updateMany: vi.fn(),
    },
    interactionEvent: { createMany: vi.fn() },
    $queryRaw: vi.fn(async () => []),
    $transaction: vi.fn(async (fn: (tx: unknown) => unknown) => fn(prisma)),
  };
  const config = { get: (key: string) => (key === 'BEDDING_DRAPE_ENABLED' ? drapeOn : false) } as unknown as AppConfigService;
  const service = new DesignsService(prisma as unknown as PrismaService, { assertUser: vi.fn(), assertPlacements: vi.fn() } as unknown as EntitlementsService, config, new EmptyModularCatalogProvider(), {} as never);
  return { service, prisma };
};
const codeOf = async (promise: Promise<unknown>) =>
  promise.then(
    () => 'OK',
    (e: { getStatus?: () => number; getResponse?: () => { code: string; details?: unknown } }) => `${e.getStatus?.()} ${e.getResponse?.().code}`,
  );
const refusal = async (promise: Promise<unknown>) =>
  promise.then(
    () => null,
    (e: { getResponse: () => { code: string; details?: { missing?: string[]; feature?: string } } }) => e.getResponse(),
  );
const DRAPE = new Set(['bedding-drape-v1']);
const FOLD = new Set(['bedding-fold-v1']);
const BOTH = new Set(['bedding-fold-v1', 'bedding-drape-v1']);

describe('bedding-drape-v1 (66-E E1)', () => {
  it('catalogFor marks the draped duvet only while BEDDING_DRAPE_ENABLED is on', async () => {
    const on = await setup(drapedScene, true).service.catalogFor(drapedScene);
    expect([...drapedBeddingItemIds(drapedScene, on.dims)]).toEqual(['g']);
    expect(requiredSceneCapabilities(drapedScene, new Set(), drapedBeddingItemIds(drapedScene, on.dims))).toEqual(['bedding-drape-v1']);
    const off = await setup(drapedScene, false).service.catalogFor(drapedScene);
    expect([...drapedBeddingItemIds(drapedScene, off.dims)]).toEqual([]);
    expect([...drapedBeddingItemIds(plainScene, on.dims)]).toEqual([]);
  });

  it.each([
    ['stored only', drapedScene, plainScene],
    ['submitted only', plainScene, drapedScene],
    ['both', drapedScene, drapedScene],
  ])('409 SCENE_CAPABILITY_REQUIRED for a client that does not declare the key (%s), save and check, nothing written', async (_label, stored, submitted) => {
    const { service, prisma } = setup(stored, true);
    expect(await refusal(service.save('u', 'd', { scene: submitted, baseVersion: 1 }, new Set(['custom-furniture-v1'])))).toMatchObject({
      code: 'SCENE_CAPABILITY_REQUIRED',
      details: { missing: ['bedding-drape-v1'] },
    });
    expect(prisma.design.updateMany).not.toHaveBeenCalled();
    expect(await codeOf(service.check('u', 'd', submitted))).toBe('409 SCENE_CAPABILITY_REQUIRED');
  });

  it('a client that declares the key passes the guard; a scene without a drape guest needs nothing; flag off requires nothing (rollback)', async () => {
    expect(await codeOf(setup(drapedScene, true).service.check('u', 'd', drapedScene, DRAPE))).toBe('OK');
    expect(await codeOf(setup(plainScene, true).service.check('u', 'd', plainScene))).toBe('OK');
    expect(await codeOf(setup(drapedScene, false).service.check('u', 'd', drapedScene))).toBe('OK');
  });
});

describe('bedding-fold-v1 (66-E E1)', () => {
  it('409 without the key, stored or submitted, flag on or off; nothing written', async () => {
    for (const on of [true, false])
      for (const [stored, submitted] of [[foldedPlain, plainScene], [plainScene, foldedPlain], [foldedPlain, foldedPlain]] as const) {
        const { service, prisma } = setup(stored, on);
        expect(await refusal(service.save('u', 'd', { scene: submitted, baseVersion: 1 }, new Set()))).toMatchObject({
          code: 'SCENE_CAPABILITY_REQUIRED',
          details: { missing: ['bedding-fold-v1'] },
        });
        expect(await codeOf(service.check('u', 'd', submitted))).toBe('409 SCENE_CAPABILITY_REQUIRED');
        expect(prisma.design.updateMany).not.toHaveBeenCalled();
      }
  });

  it('flag on and the key declared: a new fold is saved; a folded draped duvet needs both keys', async () => {
    const { service, prisma } = setup(plainScene, true);
    expect(await codeOf(service.save('u', 'd', { scene: foldedPlain, baseVersion: 1 }, FOLD))).toBe('OK');
    expect(prisma.design.updateMany).toHaveBeenCalledTimes(1);
    expect(await refusal(setup(drapedScene, true).service.check('u', 'd', foldedDraped, FOLD))).toMatchObject({ details: { missing: ['bedding-drape-v1'] } });
    expect(await codeOf(setup(drapedScene, true).service.check('u', 'd', foldedDraped, BOTH))).toBe('OK');
  });

  it('flag off with the key declared: a new or changed fold is 422 FEATURE_DISABLED (save and check), nothing written', async () => {
    for (const [label, stored, submitted] of [['new', plainScene, foldedPlain], ['changed', foldedPlain, sceneOf(floorGuest('g', 'plain', { fold: false }))]] as const) {
      const { service, prisma } = setup(stored, false);
      expect(await refusal(service.save('u', 'd', { scene: submitted, baseVersion: 1 }, FOLD)), label).toMatchObject({
        code: 'FEATURE_DISABLED',
        details: { feature: 'bedding-fold-v1', flag: 'BEDDING_DRAPE_ENABLED' },
      });
      expect(await codeOf(service.check('u', 'd', submitted, FOLD)), label).toBe('422 FEATURE_DISABLED');
      expect(prisma.design.updateMany).not.toHaveBeenCalled();
    }
  });

  it('flag off: an unchanged stored fold stays saveable and removing it is no change', async () => {
    const { service } = setup(foldedPlain, false);
    expect(await codeOf(service.save('u', 'd', { scene: foldedPlain, baseVersion: 1 }, FOLD))).toBe('OK');
    expect(await codeOf(setup(foldedPlain, false).service.save('u', 'd', { scene: plainScene, baseVersion: 1 }, FOLD))).toBe('OK');
  });

  it('assertBeddingFold, flag off: unchanged stored fold passes, a stripped (removed) fold passes, a new or changed one is refused', async () => {
    const assertFold = (service: unknown, stored: SceneDocument, scene: SceneDocument) =>
      (service as { assertBeddingFold: (a: SceneDocument, b: SceneDocument) => void }).assertBeddingFold(stored, scene);
    const { service } = setup(plainScene, false);
    expect(() => assertFold(service, foldedPlain, foldedPlain)).not.toThrow(); // unchanged stored fold
    expect(() => assertFold(service, foldedPlain, plainScene)).not.toThrow(); // stripped: removing is no change
    expect(() => assertFold(service, plainScene, foldedPlain)).toThrow(); // new
    expect(() => assertFold(service, foldedPlain, sceneOf(floorGuest('g', 'plain', { fold: false })))).toThrow(); // changed
    const on = setup(plainScene, true).service;
    expect(() => assertFold(on, plainScene, foldedPlain)).not.toThrow(); // flag on: anything goes
  });

  it('flag off: an unchanged stored SURFACE fold stays saveable (no dims.fold: a warning under the saved binding, never a 422)', async () => {
    expect(await codeOf(setup(foldedSurfaceScene, false).service.save('u', 'd', { scene: foldedSurfaceScene, baseVersion: 1 }, FOLD))).toBe('OK');
  });

  it('a scene without fold and without drape guests needs neither key (byte-identical for existing scenes)', async () => {
    for (const on of [true, false]) expect(await codeOf(setup(plainScene, on).service.save('u', 'd', { scene: plainScene, baseVersion: 1 }, new Set()))).toBe('OK');
  });
});
