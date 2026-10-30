import {
  emptyScene,
  rectangularRoomPolygon,
  type PlacedItem,
  type RoomDocument,
  type SceneDocument,
} from '@keyif/scene-schema';
import { describe, expect, it, vi } from 'vitest';
import type { AppConfigService } from '../config/app-config.service';
import type { EntitlementsService } from '../entitlements/entitlements.service';
import type { PrismaService } from '../prisma/prisma.service';
import { DesignsService } from './designs.service';

/** CV3-01a Parts D and E and §9: the scene-capability guard, the custom-furniture flag and the placement count. */
const room: RoomDocument = {
  schemaVersion: 1, source: 'CONFIGURATOR_RECT', originClass: 'C', floorPolygon: rectangularRoomPolygon(5, 4),
  ceilingHeight: 2.7, openings: [], capturedObjects: [], raisedAreas: [], ceilingAreas: [],
};
const config = { templateRev: 1, width: 0.6, height: 0.72, depth: 0.56, options: {} };
const item = (id: string, x: number, extra: Partial<PlacedItem> = {}): PlacedItem => ({
  id, productId: 'module', variantId: null, assetVersion: 1, position: { x, y: 0, z: 2 }, rotationY: 0,
  anchor: 'FLOOR', origin: 'MANUAL', ...extra,
});
const plain: SceneDocument = { ...emptyScene('room'), items: [item('sofa', 1)] };
const kitchen: SceneDocument = {
  ...emptyScene('room'),
  items: [item('m1', 1, { config, runId: 'r1' }), item('m2', 1.6, { config, runId: 'r1' })],
  kitchenRuns: [{ id: 'r1', kind: 'BASE', wall: { wallId: 'w0' }, start: 0, end: 1.2, fixedEnd: 'START' }],
};
const CV3 = new Set(['custom-furniture-v1']);

const setup = (stored: SceneDocument, flags: { custom?: boolean } = {}) => {
  const design = {
    id: 'd', roomId: 'room', userId: 'u', name: 'D', version: 1, scene: stored, itemCount: stored.items.length,
    thumbnailUrl: null, createdAt: new Date(), updatedAt: new Date(),
  };
  const update = vi.fn(async ({ data }: { data: { scene: SceneDocument } }) => ({ ...design, scene: data.scene, version: 2 }));
  const prisma = {
    design: { findFirst: vi.fn(async () => design), update },
    room: { findUniqueOrThrow: vi.fn(async () => ({ document: room })) },
    vendorProfile: { findMany: vi.fn(async () => []) },
    product: {
      findMany: vi.fn(async () => [{
        id: 'module', kind: 'OBJECT', isBundle: false, width: 0.6, depth: 0.56, height: 0.72, anchorType: 'FLOOR',
        category: { slug: 'mutfak-dolabi', placementRule: null }, assets: [], name: 'Modül', price: 0, currency: 'TRY',
        vendor: { id: 'v', slug: 'v', companyName: 'V', status: 'APPROVED' }, status: 'ACTIVE', variants: [],
      }]),
      updateMany: vi.fn(),
    },
    interactionEvent: { createMany: vi.fn() },
    $transaction: vi.fn(async (fn: (tx: unknown) => unknown) => fn(prisma)),
  };
  const assertUser = vi.fn();
  const config = {
    get: (key: string) => (key === 'CUSTOM_FURNITURE_ENABLED' ? flags.custom ?? false : false),
  } as unknown as AppConfigService;
  const service = new DesignsService(prisma as unknown as PrismaService, { assertUser } as unknown as EntitlementsService, config);
  return { service, update, assertUser };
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
    expect((await setup(plain).service.get('u', 'd')).features).toEqual({ customFurniture: false });
    expect((await setup(plain, { custom: true }).service.get('u', 'd')).features).toEqual({ customFurniture: true });
  });
});

describe('placement quota (§9: one kitchen run = one placement)', () => {
  it('counts a run once and its modules and slotted appliances not at all', async () => {
    const modules = Array.from({ length: 20 }, (_, i) => item(`m${i}`, 0.4 + (i % 7) * 0.6, { config, runId: 'r1' }));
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
