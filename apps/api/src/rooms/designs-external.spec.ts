import { emptyScene, externalProductId, rectangularRoomPolygon, type PlacedItem, type RoomDocument, type SceneDocument } from '@keyif/scene-schema';
import { describe, expect, it, vi } from 'vitest';
import type { AppConfigService } from '../config/app-config.service';
import type { EntitlementsService } from '../entitlements/entitlements.service';
import type { PrismaService } from '../prisma/prisma.service';
import { DesignsService, SCENE_FEATURE_CHECKS } from './designs.service';
import { EmptyModularCatalogProvider } from './modular-catalog.provider';

/** PRO-V1-8 part 2 (docs/tasks/pro/PRO-V1-8-external-products.md section 5): off-platform products in a scene save, check and read. */
const uuid = (n: number) => `0a8f3f0e-6a0b-7c1d-8e2f-00000000000${n}`;
const OWN = externalProductId(uuid(1));
const KEYS = new Set(['external-products-v1']);
const room: RoomDocument = {
  schemaVersion: 1, source: 'CONFIGURATOR_RECT', originClass: 'C', floorPolygon: rectangularRoomPolygon(6, 5),
  ceilingHeight: 2.7, openings: [], capturedObjects: [], raisedAreas: [], ceilingAreas: [],
  walls: [{ id: 'w0' }, { id: 'w1' }, { id: 'w2' }, { id: 'w3' }],
};
const box = (id: string, productId = OWN, extra: Partial<PlacedItem> = {}): PlacedItem => ({
  id, productId, variantId: null, assetVersion: 1, position: { x: 2, y: 0, z: 2 }, rotationY: 0, anchor: 'FLOOR', origin: 'MANUAL',
  external: { kind: 'GENERAL', width: 1, depth: 0.5, height: 0.8 }, ...extra,
});
const sofa: PlacedItem = { ...box('s', 'sofa', { position: { x: 4, y: 0, z: 4 } }), external: undefined };
const scene = (...items: PlacedItem[]): SceneDocument => ({ ...emptyScene('room'), items: items.map((i) => JSON.parse(JSON.stringify(i)) as PlacedItem) });
type Row = { id: string; owner: string; projectId: string; name: string; kind: string; anchor: string; width: number; depth: number; height: number; price: number | null };
const row = (over: Partial<Row> = {}): Row => ({ id: uuid(1), owner: 'u', projectId: 'p1', name: 'Mermer sehpa', kind: 'GENERAL', anchor: 'FLOOR', width: 1.2, depth: 0.6, height: 0.7, price: 1500.5, ...over });

function setup(stored: SceneDocument, { flag = true, rows = [row()], linked = 'p1' as string | null } = {}) {
  let current = { id: 'd', roomId: 'room', homeId: 'home', homeDesignId: null, userId: 'u', name: 'D', version: 1, scene: stored, itemCount: stored.items.length, thumbnailUrl: null, createdAt: new Date(), updatedAt: new Date() };
  const update = vi.fn(async ({ data }: { data: { scene: SceneDocument } }) => { current = { ...current, scene: data.scene, version: 2 }; return { count: 1 }; });
  const externalFind = vi.fn(async ({ where }: { where: { id?: { in: string[] }; projectId?: string; project: { userId: string } } }) =>
    rows.filter((r) => (!where.id || where.id.in.includes(r.id)) && (!where.projectId || r.projectId === where.projectId) && r.owner === where.project.userId)
      .map((r) => ({ ...r, supplierName: 'Gizli Tedarikçi', link: null, linkHost: null, photoUrl: null, createdAt: new Date(0), updatedAt: new Date(0) })));
  const productFind = vi.fn(async ({ where }: { where: { id: { in: string[] } } }) => [{
    id: 'sofa', kind: 'OBJECT', isBundle: false, width: 1, depth: 0.5, height: 0.8, anchorType: 'FLOOR', categoryId: 'c', category: { slug: 'kanepe', placementRule: null },
    assets: [], name: 'Kanepe', price: 100, currency: 'TRY', vendor: { id: 'v', slug: 'v', companyName: 'V', status: 'APPROVED', platform: null },
    status: 'ACTIVE', deletedAt: null, takenDownAt: null, variants: [], configTemplate: null, paramSpec: null,
  }].filter((p) => where.id.in.includes(p.id)));
  const events = vi.fn();
  const prisma = {
    design: { findFirst: vi.fn(async () => current), updateMany: update, findUnique: vi.fn(async () => ({ version: 1 })), findUniqueOrThrow: vi.fn(async () => current) },
    room: { findUniqueOrThrow: vi.fn(async () => ({ document: room, updatedAt: new Date(0) })) },
    externalProduct: { findMany: externalFind },
    projectHome: { findFirst: vi.fn(async () => (linked ? { projectId: linked, project: { id: linked, name: 'Proje' } } : null)) },
    productConfigTemplate: { findMany: vi.fn(async () => []) },
    product: { findMany: productFind, updateMany: vi.fn() },
    vendorProfile: { findMany: vi.fn(async () => []) },
    interactionEvent: { createMany: events },
    $queryRaw: vi.fn(async () => []),
    $transaction: vi.fn(async (fn: (tx: unknown) => unknown) => fn(prisma)),
  };
  const config = { get: (key: string) => (key === 'EXTERNAL_PRODUCTS_ENABLED' ? flag : false) } as unknown as AppConfigService;
  const service = new DesignsService(
    prisma as unknown as PrismaService, { assertUser: vi.fn(), assertPlacements: vi.fn() } as unknown as EntitlementsService, config,
    new EmptyModularCatalogProvider(), { get: vi.fn(async () => ({ levels: [], spaces: [], connections: [] })) } as never,
  );
  return { service, update, externalFind, productFind, events, prisma };
}
const save = (s: ReturnType<typeof setup>, next: SceneDocument, keys: ReadonlySet<string> = KEYS) => s.service.save('u', 'd', { scene: next, baseVersion: 1 }, keys);
const codeOf = (p: Promise<unknown>) => p.then(() => 'OK', (e: { getStatus?: () => number; getResponse?: () => { code: string } }) => `${e.getStatus?.()} ${e.getResponse?.().code}`);
const bodyOf = (p: Promise<unknown>) => p.then(() => null, (e: { getResponse: () => unknown }) => e.getResponse());
const written = (s: ReturnType<typeof setup>) => s.update.mock.calls[0]![0].data.scene;

describe('PRO-V1-8: off-platform products in a save', () => {
  it('has its own feature check, and an old client gets 409 with nothing written', async () => {
    expect(SCENE_FEATURE_CHECKS['external-products-v1']).toBe('assertExternalProducts');
    for (const [from, to] of [[scene(), scene(box('a'))], [scene(box('a')), scene()]] as const) {
      const s = setup(from);
      expect(await bodyOf(save(s, to, new Set()))).toMatchObject({ code: 'SCENE_CAPABILITY_REQUIRED', details: { missing: ['external-products-v1'] } });
      expect(await codeOf(s.service.check('u', 'd', to, new Set()))).toBe('409 SCENE_CAPABILITY_REQUIRED');
      expect(s.update).not.toHaveBeenCalled();
    }
  });

  it('places a product of the linked project, stamps the size from the row and gives it a cost group of its own', async () => {
    const s = setup(scene(sofa));
    const result = await save(s, scene(sofa, box('a')));
    expect(written(s).items[1]!.external).toEqual({ kind: 'GENERAL', width: 1.2, depth: 0.6, height: 0.7 });
    expect(result.cost).toMatchObject({ total: 100, itemCount: 1, unpriced: [], external: { subtotal: 1500.5, unpricedCount: 0, lines: [{ productId: OWN, name: 'Mermer sehpa', quantity: 1 }] } });
    expect(JSON.stringify(result)).not.toContain('Gizli');
    // Never in the products query, never a PLACE event (its product_id is a foreign key to products).
    for (const [args] of s.productFind.mock.calls) expect(args.where.id.in).not.toContain(OWN);
    expect(s.events).not.toHaveBeenCalled();
  });

  it('answers every id it may not place with one and the same 422, on save and check', async () => {
    const next = scene(box('a'));
    const bodies: unknown[] = [];
    for (const over of [{ rows: [row({ owner: 'other' })] }, { rows: [] }, { rows: [row({ projectId: 'p2' })] }, { linked: null }]) {
      const s = setup(scene(), over);
      bodies.push(await bodyOf(save(s, next)), await bodyOf(s.service.check('u', 'd', next, KEYS)));
      expect(s.update).not.toHaveBeenCalled();
    }
    expect(bodies[0]).toMatchObject({ code: 'EXTERNAL_PRODUCT_INVALID', details: { itemIds: ['a'] } });
    for (const b of bodies) expect(b).toEqual(bodies[0]);
    expect(await codeOf(save(setup(scene()), scene(box('a', 'external:nope'))))).toBe('422 EXTERNAL_PRODUCT_INVALID');
  });

  it('an id already stored stays savable and may be duplicated without a row, with the stored size', async () => {
    const s = setup(scene(box('a')), { rows: [], linked: null });
    const result = await save(s, scene(box('a', OWN, { external: { kind: 'RUG', width: 9, depth: 9, height: 0.01 } }), box('b', OWN, { position: { x: 4, y: 0, z: 2 } })));
    expect(written(s).items.map((i) => i.external)).toEqual([box('a').external, box('a').external]);
    expect(result.cost.external).toMatchObject({ subtotal: 0, unpricedCount: 2, lines: [{ name: null, unitPrice: null }] });
  });

  it('wrong pairings are a BLOCK, not a parse error', async () => {
    const s = setup(scene(sofa));
    const next = scene({ ...sofa, external: box('a').external });
    expect(await codeOf(save(s, next))).toBe('400 PLACEMENT_BLOCKED');
    expect((await s.service.check('u', 'd', next, KEYS)).validation.issues.map((i) => i.code)).toContain('EXTERNAL_ITEM_INVALID');
    expect(await codeOf(save(setup(scene()), scene(box('a', OWN, { variantId: uuid(9) }))))).toBe('400 PLACEMENT_BLOCKED');
  });

  it('flag off: a new item is refused, a stored one still loads, moves, saves and leaves', async () => {
    const stored = scene(box('a'));
    expect(await bodyOf(save(setup(scene(), { flag: false }), stored))).toMatchObject({ code: 'FEATURE_DISABLED', details: { feature: 'external-products-v1', flag: 'EXTERNAL_PRODUCTS_ENABLED' } });
    expect(await codeOf(save(setup(stored, { flag: false }), scene(box('a'), box('b', OWN, { position: { x: 4, y: 0, z: 2 } }))))).toBe('422 FEATURE_DISABLED');
    expect(await codeOf(save(setup(stored, { flag: false }), scene(box('a', OWN, { position: { x: 3, y: 0, z: 3 } }))))).toBe('OK');
    expect(await codeOf(save(setup(stored, { flag: false }), scene()))).toBe('OK');
    const read = await setup(stored, { flag: false }).service.get('u', 'd');
    expect(read.cost.external?.subtotal).toBe(1500.5);
    expect(read.features).not.toHaveProperty('externalProducts');
    expect((await setup(stored).service.get('u', 'd')).features).toMatchObject({ externalProducts: true });
  });

  it('a grown product blocks the next save until the box is moved or the product shrinks', async () => {
    const stored = scene(box('a', OWN, { position: { x: 0.6, y: 0, z: 2 } }));
    expect(await codeOf(save(setup(stored, { rows: [row({ width: 3 })] }), stored))).toBe('400 PLACEMENT_BLOCKED');
    expect(await codeOf(save(setup(stored, { rows: [row({ width: 3 })] }), scene(box('a', OWN, { position: { x: 3, y: 0, z: 2 } }))))).toBe('OK');
    expect(await codeOf(save(setup(stored, { rows: [row({ width: 1 })] }), stored))).toBe('OK');
    expect(await codeOf(save(setup(stored, { rows: [row({ width: 3 })] }), scene()))).toBe('OK');
  });

  it('a scene without such items reads nothing of them and answers without the new keys', async () => {
    const s = setup(scene(sofa));
    const result = await save(s, scene(sofa), new Set());
    expect(s.externalFind).not.toHaveBeenCalled();
    expect(s.prisma.projectHome.findFirst).not.toHaveBeenCalled();
    expect(result.cost).not.toHaveProperty('external');
    expect(written(s)).toEqual(scene(sofa));
  });
});

describe('PRO-V1-8: loaders without an owner', () => {
  it('know the size and nothing else', async () => {
    const s = setup(scene(box('a')));
    const catalogue = await s.service.catalogFor(scene(box('a')));
    expect(catalogue.dims.get(OWN)).toMatchObject({ width: 1, depth: 0.5, height: 0.8 });
    expect(catalogue.dims.get(OWN)).not.toHaveProperty('name');
    expect(catalogue.priced.has(OWN)).toBe(false);
    expect(catalogue.external).toBeUndefined();
    expect(s.externalFind).not.toHaveBeenCalled();
    const evaluated = await s.service.evaluate('room', scene(box('a')), scene(box('a')));
    expect(evaluated.validation.ok).toBe(true);
    expect(evaluated.cost).not.toHaveProperty('external');
  });

  it('the share keeps the box, without a cost group', async () => {
    const view = await setup(scene(box('a'))).service.shareView('d', scene(box('a')), room, new Set());
    expect(view.cost).not.toHaveProperty('external');
    expect(view.cost.unpriced).toEqual([]);
  });
});

describe('PRO-V1-8: GET /designs/:id/external-products', () => {
  it('lists the linked project\'s products and the placed ones, also of a project the home has left', async () => {
    const moved = row({ id: uuid(2), projectId: 'old', name: 'Eski' });
    const s = setup(scene(box('a', externalProductId(uuid(2)))), { rows: [row(), moved] });
    const view = await s.service.externalProducts('u', 'd');
    expect(view.project).toEqual({ id: 'p1', name: 'Proje' });
    expect(view.placeable.map((p) => p.name)).toEqual(['Mermer sehpa']);
    expect(view.placed.map((p) => p.name)).toEqual(['Eski']);
  });

  it('flag off: placed only; no project: nothing to place', async () => {
    expect(await setup(scene(box('a')), { flag: false }).service.externalProducts('u', 'd')).toMatchObject({ project: null, placeable: [], placed: [{ name: 'Mermer sehpa' }] });
    expect(await setup(scene(), { linked: null }).service.externalProducts('u', 'd')).toEqual({ project: null, placeable: [], placed: [] });
  });
});
