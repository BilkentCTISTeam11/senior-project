import { emptyScene, rectangularRoomPolygon, type PlacedItem, type RoomDocument, type SceneDocument } from '@keyif/scene-schema';
import { validateScene } from '@keyif/scene-engine';
import { describe, expect, it, vi } from 'vitest';
import type { AppConfigService } from '../config/app-config.service';
import type { EntitlementsService } from '../entitlements/entitlements.service';
import type { PrismaService } from '../prisma/prisma.service';
import { DesignsService } from './designs.service';
import { EmptyModularCatalogProvider } from './modular-catalog.provider';

/**
 * 66-E E4 parity: the draped-bedding validation (rest plane on the seat plane, derived position, rotation) lives in the shared scene-engine
 * and the server reaches it through `catalogFor` -> `productDimsOf`. With `BEDDING_DRAPE_ENABLED` on the draped duvet saved at its origin
 * y = seat is a `base-height` BLOCK and at seat - down it validates; with the flag off the product is flat and judged as before.
 */
const room: RoomDocument = {
  schemaVersion: 1, source: 'CONFIGURATOR_RECT', originClass: 'C', floorPolygon: rectangularRoomPolygon(6, 6),
  ceilingHeight: 3, openings: [], capturedObjects: [], raisedAreas: [], ceilingAreas: [],
};
const BEDDING = ['yatak-ortusu', 'yorgan-nevresim', 'battaniye', 'yastik'];
const DOWN = 0.1;
const SEAT = 0.9 * 0.46; // the low-model seat of a 0.46 m bed
// width = 2 side + refW + 0.025, depth = foot + refL + 0.008 - 0.55, height - down in [0.05, 0.2] (rules table version 4)
const drapeColumns = { drapeVersion: 4, drapeSide: 0.3, drapeFoot: 0.3, drapeDown: DOWN, drapeRefW: 1.6, drapeRefL: 2, foldGlbUrl: 'f.glb', foldMobileGlbUrl: 'fm.glb', foldBoundsWidth: 1.2, foldBoundsDepth: 0.8, foldBoundsHeight: 0.3, foldTriangleCount: 100, foldFileSize: 1000 };
const asset = (extra: Record<string, unknown> = {}, bounds = { w: 2.225, d: 1.758, h: 0.2 }) => ({
  id: 'a', version: 1, isCurrent: true, status: 'VALIDATED', glbUrl: 'x.glb', heightMap: null, boundsWidth: bounds.w, boundsDepth: bounds.d, boundsHeight: bounds.h,
  recessDepth: null, recessShape: null, ...extra,
});
const base = {
  kind: 'OBJECT', isBundle: false, fixtureType: 'NONE', price: 10, currency: 'TRY', status: 'ACTIVE', deletedAt: null, takenDownAt: null,
  vendor: { id: 'v', slug: 'v', companyName: 'V', status: 'APPROVED', platform: null }, variants: [], configTemplate: null,
};
const bedRow = {
  ...base, id: 'bed', name: 'bed', width: 1.65, depth: 2.04, height: 0.46, anchorType: 'FLOOR', categoryId: 'c-bed',
  category: { slug: 'yatak', placementRule: { allowedAnchors: ['FLOOR'], softHostGuests: BEDDING, softHostSeatFraction: 0.45 } },
  assets: [asset({ id: 'ab' }, { w: 1.65, d: 2.04, h: 0.46 })],
};
const duvetRow = {
  ...base, id: 'duvet', name: 'duvet', width: 2.225, depth: 1.758, height: 0.2, anchorType: 'SURFACE', categoryId: 'c-duvet',
  category: { slug: 'yorgan-nevresim', placementRule: { allowedAnchors: ['SURFACE'] } },
  assets: [asset(drapeColumns)],
};
const hostItem: PlacedItem = { id: 'h', productId: 'bed', variantId: null, assetVersion: 1, anchor: 'FLOOR', position: { x: 3, y: 0, z: 3 }, rotationY: 0, origin: 'MANUAL' };
// Foot flush: the support foot edge (bed end 3 + 1.02) = guest z + (depth - foot)/2.
const SPOT_Z = 3 + 1.02 - 1.758 / 2 + 0.3;
const duvetAt = (y: number, extra: Partial<PlacedItem> = {}): PlacedItem =>
  ({ id: 'g', productId: 'duvet', variantId: null, assetVersion: 1, anchor: 'SURFACE', parentItemId: 'h', position: { x: 3, y, z: SPOT_Z }, rotationY: 0, origin: 'MANUAL', ...extra });

function setup(drapeOn: boolean) {
  const stored = { id: 'd', roomId: 'r', userId: 'u', name: 'Drape', scene: emptyScene('r'), version: 1, itemCount: 0, thumbnailUrl: null, createdAt: new Date(), updatedAt: new Date() };
  const prisma = {
    productConfigTemplate: { findMany: vi.fn(async () => []) },
    productConfigTemplateRev: { findMany: vi.fn(async () => []) },
    configLine: { findMany: vi.fn(async () => []) },
    design: { findFirst: vi.fn(async () => stored), findUniqueOrThrow: vi.fn(async () => stored) },
    room: { findUniqueOrThrow: vi.fn(async () => ({ document: room, updatedAt: new Date(0) })) },
    $queryRaw: vi.fn(async () => []),
    vendorProfile: { findMany: vi.fn(async () => []) },
    product: { findMany: vi.fn(async ({ where }: { where: { id: { in: string[] } } }) => [bedRow, duvetRow].filter((r) => where.id.in.includes(r.id))) },
    interactionEvent: { createMany: vi.fn() },
    $transaction: vi.fn(async (fn: (tx: unknown) => unknown) => fn(prisma)),
  };
  const config = { get: (key: string) => (key === 'BEDDING_DRAPE_ENABLED' ? drapeOn : false) } as unknown as AppConfigService;
  return new DesignsService(prisma as unknown as PrismaService, { assertUser: vi.fn() } as unknown as EntitlementsService, config, new EmptyModularCatalogProvider(), {} as never);
}
const DECLARED = new Set(['bedding-drape-v1', 'bedding-fold-v1']);
const sceneOf = (...items: PlacedItem[]): SceneDocument => ({ ...emptyScene('r'), items });
const check = async (drapeOn: boolean, ...items: PlacedItem[]) => (await setup(drapeOn).check('u', 'd', sceneOf(...items), DECLARED)).validation.issues;
const reasons = (issues: { code: string; severity: string; details?: unknown }[], severity = 'BLOCK') =>
  issues.filter((i) => i.code === 'ANCHOR_SURFACE' && i.severity === severity).map((i) => String((i.details as { reason?: string } | undefined)?.reason));

describe('server draped bedding validation parity (66-E E4)', () => {
  it('flag on: a draped duvet at y = seat - down validates', async () => {
    expect(await check(true, hostItem, duvetAt(SEAT - DOWN))).toEqual([]);
  });
  it('flag on: the same guest at y = seat is a base-height BLOCK (rest plane floating `down` above the bed)', async () => {
    expect(reasons(await check(true, hostItem, duvetAt(SEAT)))).toEqual(['base-height']);
  });
  it('flag on: a turned or displaced guest is drape-rotation / drape-offset', async () => {
    expect(reasons(await check(true, hostItem, duvetAt(SEAT - DOWN, { rotationY: Math.PI / 2 })))).toEqual(['drape-rotation']);
    expect(reasons(await check(true, hostItem, duvetAt(SEAT - DOWN, { position: { x: 3.02, y: SEAT - DOWN, z: SPOT_Z } })))).toEqual(['drape-offset']);
  });
  it('flag off: the product is flat; the outer bbox overhangs the 1.65 bed, whatever the y (the 66-D behaviour)', async () => {
    for (const y of [SEAT - DOWN, SEAT]) expect(reasons(await check(false, hostItem, duvetAt(y)))).toEqual(['footprint']);
  });
  it('the server gives the engine its own answer: check() equals validateScene over catalogFor dims', async () => {
    const service = setup(true), scene = sceneOf(hostItem, duvetAt(SEAT));
    const { dims } = await service.catalogFor(scene);
    expect(dims.get('duvet')?.drape).toBeDefined();
    const direct = validateScene(room, scene, dims, {}).issues;
    expect((await service.check('u', 'd', scene, DECLARED)).validation.issues).toEqual(direct);
  });
});
