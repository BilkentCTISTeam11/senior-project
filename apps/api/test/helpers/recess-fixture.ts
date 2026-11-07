import { randomUUID } from 'node:crypto';
import {
  emptyScene,
  rectangularRoomPolygon,
  type PlacedItem,
  type RoomDocument,
  type SceneDocument,
} from '@keyif/scene-schema';
import { hashPassword } from '../../src/auth/password';
import { Prisma } from '../../src/generated/prisma/client';
import recessFixtures from '../../../../packages/scene-engine/src/fixtures/recess-support.json';
import { bearer, type TestApp } from './app';

/**
 * CV2-09a2 e2e world: one user, a 6x6 room and design, a worktop root with the real worker-rasterized
 * `counter` map, a 0.3 m basin with a current RECTANGLE asset at depth 0.2, and an ordinary tap. Every row is
 * the run's own (stamped); the existing vendor is a read-only FK reference.
 */
export interface RecessWorld {
  stamp: string;
  headers: Record<string, string>;
  designId: string;
  roomId: string;
  hostProductId: string;
  sinkProductId: string;
  tapProductId: string;
  hostCategoryId: string;
  sinkAssetId: string;
  hostAssetId: string;
  hostProduct: { width: number; depth: number; height: number };
  hostItem: (extra?: Partial<PlacedItem>) => PlacedItem;
  /** A basin at host-local x/z offsets; y defaults to the derived base (host top 0.9 minus depth 0.2). */
  sink: (id: string, lx: number, lz?: number, y?: number) => PlacedItem;
  tap: (id: string, lx: number, lz?: number, y?: number) => PlacedItem;
  scene: (items: PlacedItem[]) => SceneDocument;
  check: (
    scene: SceneDocument,
  ) => Promise<{
    ok: boolean;
    issues: {
      code: string;
      severity: string;
      itemIds: string[];
      details?: { reason?: string; kind?: string };
    }[];
  }>;
  save: (
    scene: SceneDocument,
    baseVersion: number,
  ) => ReturnType<ReturnType<TestApp['http']>['put']>;
  cleanup: () => Promise<void>;
}

/**
 * The suite writes real rows: refuse unless the connection string names an `_e2e` database. The one other
 * accepted target is the throwaway Postgres service container of GitHub Actions CI (database `keyif` on
 * localhost:5432, or 55432 on the self-hosted keyif-ci stack, see .github/workflows/ci.yml and infra/docker-compose.ci.yml), recognised only when GITHUB_ACTIONS and CI are both `true`.
 * Local databases (keyif_catalog, keyif_mobile, keyif_editor, even a local `keyif`) are still refused.
 */
export function assertE2eDatabase(
  url = process.env.DATABASE_URL,
  env: NodeJS.ProcessEnv = process.env,
): string {
  const parsed = url ? new URL(url) : undefined;
  const name = parsed ? decodeURIComponent(parsed.pathname.replace(/^\//, '')) : '';
  if (name.endsWith('_e2e')) return name;
  const ephemeralCi =
    env.GITHUB_ACTIONS === 'true' &&
    env.CI === 'true' &&
    name === 'keyif' &&
    ['localhost', '127.0.0.1'].includes(parsed?.hostname ?? '') &&
    ['5432', '55432'].includes(parsed?.port || '5432');
  if (ephemeralCi) return name;
  throw new Error(
    `recess e2e refuses to run against database "${name}": it must end in _e2e (keyif_catalog_e2e)`,
  );
}

export async function createRecessWorld(
  t: TestApp,
  prefix: string,
  extra: { sinkCategoryDefault?: number } = {},
): Promise<RecessWorld> {
  assertE2eDatabase();
  const db = t.prisma;
  const stamp = `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  const categories: string[] = [];
  const products: string[] = [];
  const created: { designId?: string; roomId?: string; userId?: string } = {};
  // Registered incrementally: a failure half-way through setup removes exactly what exists so far.
  const cleanup = async () => {
    if (created.designId) await db.design.deleteMany({ where: { id: created.designId } });
    if (created.roomId) await db.room.deleteMany({ where: { id: created.roomId } });
    if (products.length) {
      await db.interactionEvent.deleteMany({ where: { productId: { in: products } } });
      await db.asset3D.deleteMany({ where: { productId: { in: products } } });
      await db.product.deleteMany({ where: { id: { in: products } } });
    }
    if (categories.length) {
      await db.categoryPlacementRule.deleteMany({ where: { categoryId: { in: categories } } });
      await db.category.deleteMany({ where: { id: { in: categories } } });
    }
    if (created.userId) await db.user.deleteMany({ where: { id: created.userId } });
  };
  try {
    return await build();
  } catch (error) {
    await cleanup().catch(() => undefined);
    throw error;
  }

  async function build(): Promise<RecessWorld> {
    const vendor = await db.vendorProfile.findFirstOrThrow({
      where: { status: 'APPROVED' },
      select: { id: true },
    });
    const password = `${randomUUID()}-Test1`;
    const user = await db.user.create({
      data: {
        email: `${stamp}@test.local`,
        name: stamp,
        passwordHash: await hashPassword(password),
        role: 'END_USER',
        emailVerified: true,
      },
    });
    const userId = user.id;
    created.userId = userId;
    const login = await t
      .http()
      .post('/api/v1/auth/login')
      .send({ email: user.email, password })
      .expect(200);
    const headers = bearer(login.body.accessToken as string);

    const counter = recessFixtures.fixtures.find((f) => f.name === 'counter')!;
    const mk = async (
      name: 'host' | 'sink' | 'tap',
      rule: {
        anchors: ('FLOOR' | 'WALL' | 'SURFACE')[];
        carries?: boolean;
        accepts?: boolean;
        defaultDepth?: number | null;
      },
      size: { w: number; d: number; h: number },
      asset: Record<string, unknown>,
    ) => {
      const category = await db.category.create({
        data: { name: `${stamp}-${name}`, slug: `${stamp}-${name}`, depth: 0 },
      });
      categories.push(category.id);
      await db.categoryPlacementRule.create({
        data: {
          categoryId: category.id,
          defaultAnchor: rule.anchors[0]!,
          defaultFixture: 'NONE',
          allowedAnchors: rule.anchors,
          carriesItems: rule.carries ?? false,
          acceptsRecessed: rule.accepts ?? false,
          defaultRecessDepth: rule.defaultDepth ?? null,
        },
      });
      const product = await db.product.create({
        data: {
          vendorId: vendor.id,
          categoryId: category.id,
          name: `${stamp}-${name}`,
          slug: `${stamp}-${name}`,
          status: 'ACTIVE',
          price: 10,
          width: size.w,
          depth: size.d,
          height: size.h,
          anchorType: rule.anchors[0]!,
        },
      });
      products.push(product.id);
      const created = await db.asset3D.create({
        data: {
          productId: product.id,
          tier: 'TIER1_TEAM',
          sourceFormat: 'GLB',
          status: 'VALIDATED',
          isCurrent: true,
          glbUrl: `https://example.invalid/${stamp}-${name}.glb`, // inert metadata only; never fetched
          boundsWidth: size.w,
          boundsDepth: size.d,
          boundsHeight: size.h,
          ...asset,
        },
      });
      return { category, product, asset: created };
    };

    const host = await mk(
      'host',
      { anchors: ['FLOOR', 'WALL'], carries: true, accepts: true },
      { w: counter.dimensions.width, d: counter.dimensions.depth, h: counter.dimensions.height },
      { heightMap: counter.heightMap as unknown as Prisma.InputJsonValue },
    );
    const sinkRule = {
      anchors: ['SURFACE' as const],
      defaultDepth: extra.sinkCategoryDefault ?? null,
    };
    const sink = await mk(
      'sink',
      sinkRule,
      { w: 0.3, d: 0.3, h: 0.25 },
      { recessDepth: 0.2, recessShape: 'RECTANGLE' },
    );
    const tap = await mk('tap', { anchors: ['SURFACE'] }, { w: 0.1, d: 0.1, h: 0.2 }, {});

    const room: RoomDocument = {
      schemaVersion: 1,
      source: 'CONFIGURATOR_RECT',
      originClass: 'C',
      floorPolygon: rectangularRoomPolygon(6, 6),
      ceilingHeight: 3,
      openings: [],
      capturedObjects: [],
      raisedAreas: [],
      ceilingAreas: [],
    };
    const createdRoom = await db.room.create({
      data: {
        userId,
        name: `${stamp}-room`,
        source: 'CONFIGURATOR_RECT',
        floorPolygon: room.floorPolygon,
        ceilingHeight: room.ceilingHeight,
        document: room as unknown as Prisma.InputJsonValue,
      },
    });
    const roomId = createdRoom.id;
    created.roomId = roomId;
    const createdDesign = await db.design.create({
      data: {
        userId,
        roomId,
        name: `${stamp}-design`,
        scene: emptyScene(roomId) as unknown as Prisma.InputJsonValue,
      },
    });
    const designId = createdDesign.id;
    created.designId = designId;

    const hostId = `${stamp}-host`;
    const base = { variantId: null, assetVersion: 1, rotationY: 0, origin: 'MANUAL' as const };
    const world: RecessWorld = {
      stamp,
      headers,
      designId,
      roomId,
      hostProductId: host.product.id,
      sinkProductId: sink.product.id,
      tapProductId: tap.product.id,
      hostCategoryId: host.category.id,
      sinkAssetId: sink.asset.id,
      hostAssetId: host.asset.id,
      hostProduct: {
        width: counter.dimensions.width,
        depth: counter.dimensions.depth,
        height: counter.dimensions.height,
      },
      hostItem: (e = {}) => ({
        ...base,
        id: hostId,
        productId: host.product.id,
        anchor: 'FLOOR',
        position: { x: 3, y: 0, z: 3 },
        ...e,
      }),
      sink: (id, lx, lz = 0, y = 0.7) => ({
        ...base,
        id: `${stamp}-${id}`,
        productId: sink.product.id,
        anchor: 'SURFACE',
        parentItemId: hostId,
        position: { x: 3 + lx, y, z: 3 + lz },
      }),
      tap: (id, lx, lz = 0, y = 0.9) => ({
        ...base,
        id: `${stamp}-${id}`,
        productId: tap.product.id,
        anchor: 'SURFACE',
        parentItemId: hostId,
        position: { x: 3 + lx, y, z: 3 + lz },
      }),
      scene: (items) => ({ ...emptyScene(roomId), items }),
      check: async (scene) =>
        (
          await t
            .http()
            .post(`/api/v1/designs/${designId}/check`)
            .set(headers)
            .send({ scene })
            .expect(201)
        ).body.validation,
      save: (scene, baseVersion) =>
        t.http().put(`/api/v1/designs/${designId}`).set(headers).send({ scene, baseVersion }),
      cleanup,
    };
    return world;
  }
}

/**
 * The database the CV3 suites (kitchen-runs, config-line-seed) must run on: `keyif_cv3_e2e` locally, or the
 * throwaway `keyif` Postgres of GitHub Actions CI under the same conditions as {@link assertE2eDatabase}.
 */
export function cv3E2eDatabase(url = process.env.DATABASE_URL, env: NodeJS.ProcessEnv = process.env): string {
  const name = assertE2eDatabase(url, env);
  return name === 'keyif' ? 'keyif' : 'keyif_cv3_e2e';
}
