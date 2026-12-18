import { describe, expect, it, vi } from 'vitest';
import { emptyScene, RoomDocumentSchema } from '@keyif/scene-schema';
import { DesignsService, MAX_SCENE_ITEMS } from './designs.service';

const roomDoc = RoomDocumentSchema.parse({
  schemaVersion: 1,
  name: 'Salon',
  source: 'CONFIGURATOR_RECT',
  originClass: 'A',
  ceilingHeight: 2.8,
  floorPolygon: [
    [0, 0],
    [8, 0],
    [8, 6],
    [0, 6],
  ],
  openings: [
    {
      id: 'door-1',
      wallIndex: 0,
      type: 'DOOR',
      width: 0.9,
      height: 2.1,
      sillHeight: 0,
      offset: 0.5,
      swing: 'INWARD_LEFT',
    },
  ],
});

const PRODUCT_ID = '00000000-0000-4000-8000-000000000001';

function makeService() {
  const stored = {
    id: 'd1',
    roomId: 'r1',
    homeId: 'h1',
    homeDesignId: null,
    userId: 'u1',
    name: 'Test',
    version: 1,
    itemCount: 0,
    thumbnailUrl: null,
    scene: emptyScene('r1'),
    createdAt: new Date('2026-10-01T00:00:00Z'),
    updatedAt: new Date('2026-10-01T00:00:00Z'),
  };
  const roomFindUniqueOrThrow = vi.fn().mockResolvedValue({
    id: 'r1',
    document: roomDoc,
    updatedAt: new Date('2026-10-01T00:00:00Z'),
  });
  const productFindMany = vi.fn().mockResolvedValue([
    {
      id: PRODUCT_ID,
      slug: 'koltuk',
      name: 'Koltuk',
      kind: 'OBJECT',
      status: 'ACTIVE',
      deletedAt: null,
      takenDownAt: null,
      isTestListing: false,
      width: 80,
      depth: 80,
      height: 80,
      price: 5000,
      currency: 'TRY',
      anchorType: 'FLOOR',
      fixtureType: 'NONE',
      category: {
        slug: 'koltuk',
        allowedAnchors: ['FLOOR'],
        carriesItems: false,
        acceptsRecessed: false,
      },
      vendor: { id: 'v1', slug: 'v1', companyName: 'Vendor 1', status: 'APPROVED', contactPrefs: null },
      variants: [],
      assets: [],
      surface: null,
      opening: null,
      paramSpec: null,
      curtainSpec: null,
      templateBinding: null,
    },
  ]);

  const prisma = {
    design: { findFirst: vi.fn().mockResolvedValue(stored) },
    room: { findUniqueOrThrow: roomFindUniqueOrThrow },
    product: { findMany: productFindMany },
    productConfigTemplate: { findMany: vi.fn().mockResolvedValue([]) },
  } as unknown as ConstructorParameters<typeof DesignsService>[0];

  const config = { get: vi.fn().mockReturnValue(false) } as unknown as ConstructorParameters<typeof DesignsService>[2];
  const modular = { load: vi.fn().mockResolvedValue(new Map()) } as unknown as ConstructorParameters<typeof DesignsService>[3];
  const service = new DesignsService(prisma, {} as never, config, modular, {} as never);
  return { service, roomFindUniqueOrThrow };
}

describe('POST /designs/:id/check input & output limits (Issue B)', () => {
  it('rejects > MAX_SCENE_ITEMS with 422 SCENE_ITEM_LIMIT before parsing or loading the room', async () => {
    const { service, roomFindUniqueOrThrow } = makeService();
    const oversized = {
      ...emptyScene('r1'),
      items: Array.from({ length: MAX_SCENE_ITEMS + 1 }, (_, i) => ({
        id: `i-${i}`,
        productId: PRODUCT_ID,
        assetVersion: 1,
        anchor: 'FLOOR',
        position: { x: 4, y: 0, z: 3 },
        rotationY: 0,
      })),
    };

    await expect(service.check('u1', 'd1', oversized)).rejects.toMatchObject({
      status: 422,
      response: {
        code: 'SCENE_ITEM_LIMIT',
        details: { count: MAX_SCENE_ITEMS + 1, limit: MAX_SCENE_ITEMS },
      },
    });
    expect(roomFindUniqueOrThrow).not.toHaveBeenCalled();
  });

  it('rejects a huge raw items array (5000 entries) quickly without Zod-parsing every element', async () => {
    const { service, roomFindUniqueOrThrow } = makeService();
    const huge = { items: Array.from({ length: 5000 }, () => ({})) };
    const t0 = performance.now();
    await expect(service.check('u1', 'd1', huge)).rejects.toMatchObject({
      status: 422,
      response: {
        code: 'SCENE_ITEM_LIMIT',
        details: { count: 5000, limit: MAX_SCENE_ITEMS },
      },
    });
    expect(performance.now() - t0).toBeLessThan(100);
    expect(roomFindUniqueOrThrow).not.toHaveBeenCalled();
  });

  it('caps ITEM_OVERLAP issues and response size for 400 overlapping items on /check', async () => {
    const { service } = makeService();
    const scene400 = {
      ...emptyScene('r1'),
      items: Array.from({ length: MAX_SCENE_ITEMS }, (_, i) => ({
        id: `00000000-0000-4000-8000-${String(i + 1).padStart(12, '0')}`,
        productId: PRODUCT_ID,
        assetVersion: 1,
        anchor: 'FLOOR' as const,
        position: { x: 4, y: 0, z: 3 },
        rotationY: 0,
      })),
    };

    const res = await service.check('u1', 'd1', scene400);
    const overlaps = res.validation.issues.filter((i) => i.code === 'ITEM_OVERLAP');
    expect(overlaps.length).toBeLessThanOrEqual(50);
    expect(res.validation.overlapSummary?.truncated).toBe(true);
    expect(Buffer.byteLength(JSON.stringify(res))).toBeLessThan(512 * 1024);
  });
});
