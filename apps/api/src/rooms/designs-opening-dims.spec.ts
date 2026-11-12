import { emptyScene, rectangularRoomPolygon, type RoomDocument, type SceneDocument } from '@keyif/scene-schema';
import { productDimsOf, slidingDoorIds, validateScene, type ProductDimsSource } from '@keyif/scene-engine';
import { describe, expect, it, vi } from 'vitest';
import type { AppConfigService } from '../config/app-config.service';
import type { EntitlementsService } from '../entitlements/entitlements.service';
import type { PrismaService } from '../prisma/prisma.service';
import { DesignsService } from './designs.service';
import { EmptyModularCatalogProvider } from './modular-catalog.provider';

/**
 * CV2-16g1b-1a-i: the server's catalogue carries `clearWidth`, `clearHeight`, `slideMode` and the availability of an opening product
 * into the engine dims exactly as the web editor does (both go through `productDimsOf`), and a delisted sliding product keeps its swing
 * arc in validation, as the editor does (it draws the procedural leaf for it).
 */
const room: RoomDocument = {
  schemaVersion: 1,
  source: 'CONFIGURATOR_RECT',
  originClass: 'C',
  floorPolygon: rectangularRoomPolygon(4, 3),
  ceilingHeight: 2.7,
  openings: [{ id: 'door', wallIndex: 0, type: 'DOOR', width: 1, height: 2.2, sillHeight: 0, offset: 1, swing: 'INWARD_LEFT' }],
  capturedObjects: [],
  raisedAreas: [],
  ceilingAreas: [],
};
const opening = { productId: 'barn', openingType: 'DOOR', operation: 'SLIDING', clearWidth: 0.9, clearHeight: 2.1, sillHeight: 0, slideDepth: 0.1, stackHint: 'LEFT', slideMode: 'SURFACE' };
const row = (over: Record<string, unknown> = {}) => ({
  id: 'barn',
  kind: 'OBJECT',
  isBundle: false,
  width: 1,
  depth: 0.075,
  height: 2.2,
  anchorType: 'WALL',
  fixtureType: 'NONE',
  categoryId: 'cat-kapi',
  category: { slug: 'kapi', placementRule: { allowedAnchors: ['WALL'], carriesItems: false, acceptsRecessed: false, defaultRecessDepth: null } },
  assets: [],
  opening,
  name: 'Barn',
  price: 10000,
  currency: 'TRY',
  vendor: { id: 'v', slug: 'v', companyName: 'V', status: 'APPROVED', platform: null },
  status: 'ACTIVE',
  deletedAt: null,
  takenDownAt: null,
  variants: [],
  configTemplate: null,
  ...over,
});

const serviceOf = (rows: unknown[]) => {
  const prisma = {
    productConfigTemplate: { findMany: vi.fn(async () => []) },
    productConfigTemplateRev: { findMany: vi.fn(async () => []) },
    configLine: { findMany: vi.fn(async () => []) },
    vendorProfile: { findMany: vi.fn(async () => []) },
    product: { findMany: vi.fn(async ({ where }: { where: { id: { in: string[] } } }) => (rows as { id: string }[]).filter((r) => where.id.in.includes(r.id))) },
  };
  return new DesignsService(
    prisma as unknown as PrismaService,
    { assertUser: vi.fn() } as unknown as EntitlementsService,
    { get: () => false } as unknown as AppConfigService,
    new EmptyModularCatalogProvider(),
    {} as never,
  );
};
const sceneOf = (): SceneDocument => ({
  ...emptyScene('room'),
  openings: [{ openingId: 'door', productId: 'barn' }],
  items: [{ id: 'c', productId: 'crate', variantId: null, assetVersion: 1, position: { x: 1.5, y: 0, z: 0.4 }, rotationY: 0, anchor: 'FLOOR', origin: 'MANUAL' }],
});
const crateRow = row({ id: 'crate', anchorType: 'FLOOR', width: 0.2, depth: 0.2, height: 0.8, opening: null, category: { slug: 'sandik', placementRule: { allowedAnchors: ['FLOOR'], carriesItems: false, acceptsRecessed: false, defaultRecessDepth: null } } });

describe('catalogFor carries the opening spec of a door product (CV2-16g1b-1a-i)', () => {
  it('clearWidth, clearHeight, slideMode and available, equal to the web mapper on the same product', async () => {
    const { dims } = await serviceOf([row(), crateRow]).catalogFor(sceneOf());
    expect(dims.get('barn')!.openingSpec).toEqual({
      openingType: 'DOOR',
      operation: 'SLIDING',
      sillHeight: 0,
      stackHint: 'LEFT',
      slideDepth: 0.1,
      clearWidth: 0.9,
      clearHeight: 2.1,
      slideMode: 'SURFACE',
      available: true,
      width: 1,
      height: 2.2,
    });
    // The web editor maps an EditorProduct (`opening` and `available` as the batch API returns them) with the same function.
    const web = productDimsOf({ id: 'barn', width: 1, depth: 0.075, height: 2.2, anchorType: 'WALL', opening, available: true } as unknown as ProductDimsSource);
    expect(web.openingSpec).toEqual(dims.get('barn')!.openingSpec);
  });

  it('a taken-down (delisted) product reads available: false', async () => {
    const { dims } = await serviceOf([row({ takenDownAt: new Date() }), crateRow]).catalogFor(sceneOf());
    expect(dims.get('barn')!.openingSpec).toMatchObject({ available: false, slideMode: 'SURFACE' });
    const { dims: draft } = await serviceOf([row({ status: 'DRAFT' }), crateRow]).catalogFor(sceneOf());
    expect(draft.get('barn')!.openingSpec).toMatchObject({ available: false });
  });

  it('a null slide mode (an older or vendor sliding row) stays null', async () => {
    const { dims } = await serviceOf([row({ opening: { ...opening, slideMode: null, clearWidth: null, clearHeight: null } }), crateRow]).catalogFor(sceneOf());
    expect(dims.get('barn')!.openingSpec).toMatchObject({ slideMode: null, clearWidth: null, clearHeight: null, available: true });
  });

  it('the swing arc: gone for an available sliding product, kept for a delisted one (server and editor agree)', async () => {
    const scene = sceneOf();
    const live = (await serviceOf([row(), crateRow]).catalogFor(scene)).dims;
    const gone = (await serviceOf([row({ takenDownAt: new Date() }), crateRow]).catalogFor(scene)).dims;
    expect([...slidingDoorIds(room, scene, live)]).toEqual(['door']);
    expect([...slidingDoorIds(room, scene, gone)]).toEqual([]);
    const swing = (dims: typeof live) => validateScene(room, scene, dims, { skipWalkway: true }).issues.filter((i) => i.code === 'DOOR_SWING');
    expect(swing(live)).toEqual([]);
    expect(swing(gone)).toHaveLength(1);
  });
});
