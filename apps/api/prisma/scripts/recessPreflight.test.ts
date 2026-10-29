import { emptyScene, rectangularRoomPolygon, type PlacedItem, type RoomDocument } from '@keyif/scene-schema';
import { describe, expect, it, vi } from 'vitest';
import { Prisma } from '../../src/generated/prisma/client';
import { databaseNameOf, readOnlyDb, runPreflight, type PreflightDb } from './recessPreflight';

const room: RoomDocument = {
  schemaVersion: 1, source: 'CONFIGURATOR_RECT', originClass: 'C', floorPolygon: rectangularRoomPolygon(6, 6),
  ceilingHeight: 3, openings: [], capturedObjects: [], raisedAreas: [], ceilingAreas: [],
};
const item = (id: string, productId: string, anchor: PlacedItem['anchor'], y: number, parent?: string): PlacedItem => ({
  id, productId, variantId: null, assetVersion: 1, position: { x: 3, y, z: 3 }, rotationY: 0, anchor, origin: 'MANUAL',
  ...(parent ? { parentItemId: parent } : {}),
});
const row = (id: string, anchor: string, size: [number, number, number], rule: Record<string, unknown>, asset: Record<string, unknown>) => ({
  id, kind: 'OBJECT', isBundle: false, name: id, price: new Prisma.Decimal(1), currency: 'TRY', width: size[0], depth: size[1], height: size[2],
  anchorType: anchor, vendor: { id: 'v', slug: 'v', companyName: 'V' }, variants: [],
  category: { slug: id, placementRule: { allowedAnchors: [anchor], carriesItems: true, acceptsRecessed: false, defaultRecessDepth: null, ...rule } },
  assets: [{ id: `${id}-a`, version: 1, isCurrent: true, status: 'VALIDATED', glbUrl: 'x', heightMap: null, boundsWidth: size[0], boundsDepth: size[1], boundsHeight: size[2], recessDepth: null, recessShape: null, ...asset }],
});

function fakeDb(sceneItems: PlacedItem[], hostAccepts: boolean) {
  const writes = vi.fn();
  const products = [
    row('host', 'FLOOR', [2, 0.6, 0.9], { acceptsRecessed: hostAccepts }, {}),
    row('sink', 'SURFACE', [0.3, 0.3, 0.25], {}, { recessDepth: 0.2, recessShape: 'RECTANGLE' }),
  ];
  const db: PreflightDb = {
    room: { findMany: async () => [{ id: 'room', document: room }] },
    design: {
      findMany: async () => [{ id: 'design', roomId: 'room', userId: 'user', scene: { ...emptyScene('room'), items: sceneItems } }],
    },
    product: {
      findMany: (async (args: { where: { id: { in: string[] } } }) => products.filter((p) => args.where.id.in.includes(p.id))) as never,
    },
  };
  return { db, writes };
}

describe('recessPreflight (enable-step dry run)', () => {
  it('lists the ordinary sink that the gate turns into a base-height BLOCK, and nothing else', async () => {
    const { db } = fakeDb([item('h', 'host', 'FLOOR', 0), item('s', 'sink', 'SURFACE', 0.9, 'h')], true);
    const report = await runPreflight(db);
    expect(report.counts).toEqual({ 'BLOCK ANCHOR_SURFACE base-height': 1 });
    expect(report.rows).toEqual([expect.objectContaining({ designId: 'design', userId: 'user', itemIds: ['s', 'h'] })]);
  });
  it('lists the saved sink that only gets the capability WARNING (D5) when its root does not accept recess', async () => {
    const { db } = fakeDb([item('h', 'host', 'FLOOR', 0), item('s', 'sink', 'SURFACE', 0.7, 'h')], false);
    const report = await runPreflight(db);
    expect(report.counts).toEqual({ 'WARNING SURFACE_HOST_NO_LONGER_ALLOWED recess': 1 });
  });
  it('reports a clean design as having no new issues and skips unreadable ones', async () => {
    const { db } = fakeDb([item('h', 'host', 'FLOOR', 0), item('s', 'sink', 'SURFACE', 0.7, 'h')], true);
    expect(await runPreflight(db)).toMatchObject({ designs: 1, designsWithNewIssues: 0, counts: {} });
    const broken: PreflightDb = { ...db, room: { findMany: async () => [] } };
    expect((await runPreflight(broken)).skipped).toEqual([{ designId: 'design', error: 'room missing' }]);
  });
  it('refuses every write path and unknown model on the handle it gives the service', () => {
    const { db } = fakeDb([], true);
    const safe = readOnlyDb(db) as unknown as Record<string, Record<string, unknown>>;
    expect(typeof safe.product!.findMany).toBe('function');
    for (const [model, method] of [['design', 'update'], ['design', 'create'], ['product', 'deleteMany'], ['asset3D', 'findMany'], ['$executeRaw', 'x']] as const)
      expect(() => safe[model]![method]).toThrow(/read-only/);
  });
  it('prints the target database name from the connection string', () => {
    expect(databaseNameOf('postgresql://u:p@localhost:5432/keyif_catalog_e2e?schema=public')).toBe('keyif_catalog_e2e');
  });
});
