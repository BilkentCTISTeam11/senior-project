import { describe, expect, it, vi } from 'vitest';
import { emptyScene, RoomDocumentSchema, SceneDocumentSchema } from '@keyif/scene-schema';
import type { PrismaService } from '../prisma/prisma.service';
import type { AppConfigService } from '../config/app-config.service';
import type { EntitlementsService } from '../entitlements/entitlements.service';
import type { HomesService } from '../homes/homes.service';
import { DesignsService } from './designs.service';
import { EmptyModularCatalogProvider } from './modular-catalog.provider';

const scene = SceneDocumentSchema.parse({ ...emptyScene('room'), items: [{
  id: 'item', productId: 'product', variantId: null, assetVersion: 1,
  position: { x: 2, y: 0, z: 2 }, rotationY: 0, anchor: 'FLOOR', origin: 'MANUAL',
}] });
const room = RoomDocumentSchema.parse({ schemaVersion: 1, source: 'CONFIGURATOR_RECT', originClass: 'C', floorPolygon: [[0, 0], [4, 0], [4, 4], [0, 4]], ceilingHeight: 2.7 });
const object = () => ({
  id: 'product', kind: 'OBJECT', name: 'Object', width: 1, depth: 0.5, height: 0.5, anchorType: 'FLOOR',
  status: 'INACTIVE', price: 12, currency: 'TRY', deletedAt: null, vendor: { id: 'vendor', slug: 'vendor', companyName: 'Vendor' },
  category: { slug: 'cabinet' }, variants: [], assets: [],
});
function setup(product: unknown, stored = emptyScene('room')) {
  const design = { id: 'design', roomId: 'room', name: 'Design', version: 1, scene: stored, itemCount: 0,
    createdAt: new Date(), updatedAt: new Date(), thumbnailUrl: null };
  const prisma = {
    productConfigTemplate: { findMany: vi.fn(async () => []) },
    product: { findMany: vi.fn().mockResolvedValue([product]), updateMany: vi.fn() },
    room: { findUniqueOrThrow: vi.fn().mockResolvedValue({ document: room }) },
    $queryRaw: vi.fn(async () => []), // 61-H: the save transaction's room row lock (no row: no recheck)
    design: {
      findFirst: vi.fn().mockResolvedValue(design),
      updateMany: vi.fn().mockResolvedValue({ count: 1 }),
      findUniqueOrThrow: vi.fn().mockResolvedValue({ ...design, scene, itemCount: 1, version: 2 }),
    },
    interactionEvent: { createMany: vi.fn() },
    $transaction: vi.fn(async (callback: (tx: unknown) => unknown) => callback(prisma)),
  };
  const entitlements = { assertUser: vi.fn(), assertPlacements: vi.fn() };
  return { prisma, service: new DesignsService(prisma as unknown as PrismaService, entitlements as unknown as EntitlementsService, { get: () => false } as unknown as AppConfigService, new EmptyModularCatalogProvider(), {} as HomesService) };
}

describe('furniture scene identity and numeric boundary', () => {
  it('a SURFACE id among the placed items has no dims (unknown product, BLOCK) and prices only while publicly visible', async () => {
    const surface = (over: Record<string, unknown> = {}) => ({
      ...object(), kind: 'SURFACE', status: 'ACTIVE', takenDownAt: null, vendor: { id: 'vendor', slug: 'vendor', companyName: 'Vendor', status: 'APPROVED' },
      surface: { targets: ['FLOOR'], priceUnit: 'M2', repeatWidth: 1, repeatHeight: 1 }, ...over,
    });
    const { service, prisma } = setup(surface());
    const maps = await service.catalogFor(scene);
    expect(maps.dims.size).toBe(0);
    expect(maps.priced.get('product')?.surface).toBeDefined();
    const checked = await service.check('user', 'design', scene);
    expect(checked.validation.ok).toBe(false);
    expect(checked.validation.issues).toContainEqual(expect.objectContaining({ code: 'UNKNOWN_PRODUCT', severity: 'BLOCK' }));
    await expect(service.save('user', 'design', { scene, baseVersion: 1 })).rejects.toMatchObject({ response: { code: 'PLACEMENT_BLOCKED' } });
    expect(prisma.design.updateMany).not.toHaveBeenCalled();
    // CV2-03r: a taken-down surface, or one of an unapproved vendor, is still named in an old design but no longer priced as a surface.
    for (const over of [{ takenDownAt: new Date() }, { vendor: { id: 'vendor', slug: 'vendor', companyName: 'Vendor', status: 'SUSPENDED' } }]) {
      const gone = await setup(surface(over)).service.catalogFor(scene);
      expect(gone.priced.get('product')?.surface).toBeUndefined();
    }
  });

  it('GENEL-25: an unavailable OBJECT that the stored design does not hold is unknown to it (no name, no price)', async () => {
    const { service, prisma } = setup(object());
    const checked = await service.check('user', 'design', scene);
    expect(checked.validation.issues).toContainEqual(expect.objectContaining({ code: 'UNKNOWN_PRODUCT', severity: 'BLOCK' }));
    expect(checked.cost.total).toBe(0);
    await expect(service.save('user', 'design', { scene, baseVersion: 1 })).rejects.toMatchObject({ response: { code: 'PLACEMENT_BLOCKED' } });
    expect(prisma.design.updateMany).not.toHaveBeenCalled();
  });

  it('retains undeleted unavailable OBJECT geometry and price of a stored item, in reads and saves', async () => {
    const { service, prisma } = setup(object(), scene);
    const maps = await service.catalogFor(scene);
    expect(maps.dims.get('product')).toMatchObject({ width: 1, depth: 0.5, height: 0.5, anchorType: 'FLOOR' });
    expect(maps.priced.get('product')?.price).toBe(12);
    const checked = await service.check('user', 'design', scene);
    expect(checked.validation.ok).toBe(true); expect(checked.cost.total).toBe(12);
    const saved = await service.save('user', 'design', { scene, baseVersion: 1 });
    expect(saved.version).toBe(2); expect(saved.cost.total).toBe(12);
    expect(prisma.design.updateMany).toHaveBeenCalledOnce(); expect(prisma.interactionEvent.createMany).not.toHaveBeenCalled(); // it was placed before
  });
});
