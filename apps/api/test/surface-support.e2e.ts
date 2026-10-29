import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import {
  emptyScene,
  rectangularRoomPolygon,
  type RoomDocument,
  type SceneDocument,
} from '@keyif/scene-schema';
import { Prisma } from '../src/generated/prisma/client';
import { hashPassword } from '../src/auth/password';
import { bearer, createTestApp, type TestApp, unique } from './helpers/app';
import supportFixtures from '../../../packages/scene-engine/src/fixtures/surface-support.json';

/** DRAFT: root-reviewed isolated runner must approve setup/cleanup before this suite is executed. */
it('persists real surface support and trusts only an existing saved relationship', async () => {
  const stamp = unique('cv2-08a2');
  let t: TestApp | undefined;
  const failures: unknown[] = [];
  let userId: string | undefined;
  let roomId: string | undefined;
  let designId: string | undefined;
  const categories: string[] = [],
    products: string[] = [],
    assets: string[] = [];
  try {
    t = await createTestApp();
    const db = t.prisma;
    // Existing vendor is a read-only FK reference, never changed or deleted by this fixture.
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
    userId = user.id;
    const login = await t
      .http()
      .post('/api/v1/auth/login')
      .send({ email: user.email, password })
      .expect(200);
    const headers = bearer(login.body.accessToken as string);
    for (const name of ['host', 'guest']) {
      const category = await db.category.create({
        data: { name: `${stamp}-${name}`, slug: `${stamp}-${name}`, depth: 0 },
      });
      categories.push(category.id);
      await db.categoryPlacementRule.create({
        data: {
          categoryId: category.id,
          defaultAnchor: name === 'host' ? 'FLOOR' : 'SURFACE',
          defaultFixture: 'NONE',
          allowedAnchors: name === 'host' ? ['FLOOR', 'WALL'] : ['SURFACE'],
          carriesItems: name === 'host',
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
          width: name === 'host' ? 2 : 0.4,
          depth: name === 'host' ? 2 : 0.4,
          height: name === 'host' ? 1 : 0.2,
          anchorType: name === 'host' ? 'FLOOR' : 'SURFACE',
        },
      });
      products.push(product.id);
      const asset = await db.asset3D.create({
        data: {
          productId: product.id,
          tier: 'TIER1_TEAM',
          sourceFormat: 'GLB',
          status: 'VALIDATED',
          isCurrent: true,
          glbUrl: `https://example.invalid/${stamp}-${name}.glb`,
          boundsWidth: product.width,
          boundsDepth: product.depth,
          boundsHeight: product.height,
          ...(name === 'host'
            ? { heightMap: supportFixtures.fixtures.find((f) => f.name === 'table')!.heightMap }
            : {}),
        },
      });
      assets.push(asset.id); // inert metadata only; no URL is ever fetched
    }
    const replacement = await db.product.create({
      data: {
        vendorId: vendor.id,
        categoryId: categories[0]!,
        name: `${stamp}-replacement`,
        slug: `${stamp}-replacement`,
        status: 'ACTIVE',
        price: 10,
        width: 2,
        depth: 2,
        height: 1,
        anchorType: 'FLOOR',
      },
    });
    products.push(replacement.id);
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
    roomId = createdRoom.id;
    const createdDesign = await db.design.create({
      data: {
        userId,
        roomId,
        name: `${stamp}-design`,
        scene: emptyScene(roomId) as unknown as Prisma.InputJsonValue,
      },
    });
    designId = createdDesign.id;
    const scene: SceneDocument = {
      ...emptyScene(roomId),
      items: [
        {
          id: `${stamp}-host`,
          productId: products[0]!,
          variantId: null,
          assetVersion: 1,
          position: { x: 3, y: 0, z: 3 },
          rotationY: 0,
          anchor: 'FLOOR',
          origin: 'MANUAL',
        },
        {
          id: `${stamp}-guest`,
          productId: products[1]!,
          variantId: null,
          assetVersion: 1,
          position: { x: 3, y: 1, z: 3 },
          rotationY: 0,
          anchor: 'SURFACE',
          parentItemId: `${stamp}-host`,
          origin: 'MANUAL',
        },
      ],
    };
    const check = (proposed: SceneDocument) =>
      t!
        .http()
        .post(`/api/v1/designs/${designId}/check`)
        .set(headers)
        .send({ scene: proposed })
        .expect(201);
    expect((await check(scene)).body.validation.ok).toBe(true);
    const first = await t
      .http()
      .put(`/api/v1/designs/${designId}`)
      .set(headers)
      .send({ scene, baseVersion: 1 })
      .expect(200);
    expect(first.body).toMatchObject({ scene, version: 2, validation: { ok: true } });
    const get = () => t!.http().get(`/api/v1/designs/${designId}`).set(headers).expect(200);
    expect((await get()).body).toMatchObject({ scene, version: 2, validation: { ok: true } });
    expect((await db.design.findUniqueOrThrow({ where: { id: designId } })).version).toBe(2);

    await db.categoryPlacementRule.update({
      where: { categoryId: categories[0]! },
      data: { carriesItems: false },
    });
    for (const response of [await get(), await check(scene)]) {
      expect(response.body.validation.ok).toBe(true);
      expect(response.body.validation.issues).toEqual([
        expect.objectContaining({ code: 'SURFACE_HOST_NO_LONGER_ALLOWED', severity: 'WARNING' }),
      ]);
    }
    const kept = await t
      .http()
      .put(`/api/v1/designs/${designId}`)
      .set(headers)
      .send({ scene, baseVersion: 2 })
      .expect(200);
    expect(kept.body).toMatchObject({ version: 3, validation: { ok: true } });
    for (const changed of [
      { ...scene, items: [scene.items[0]!, { ...scene.items[1]!, id: `${stamp}-new` }] },
      { ...scene, items: [scene.items[0]!, { ...scene.items[1]!, parentItemId: 'missing' }] },
      { ...scene, items: [{ ...scene.items[0]!, productId: products[2]! }, scene.items[1]!] },
      { ...scene, items: [...scene.items, scene.items[0]!] },
      {
        ...scene,
        items: [{ ...scene.items[0]!, parentItemId: scene.items[1]!.id }, scene.items[1]!],
      },
      {
        ...scene,
        items: [scene.items[0]!, { ...scene.items[1]!, position: { x: 3, y: 1.1, z: 3 } }],
      },
      {
        ...scene,
        items: [scene.items[0]!, { ...scene.items[1]!, position: { x: 4.3, y: 1, z: 3 } }],
      },
    ]) {
      const checked = await check(changed);
      expect(checked.body.validation.ok).toBe(false);
      const blocked = await t
        .http()
        .put(`/api/v1/designs/${designId}`)
        .set(headers)
        .send({ scene: changed, baseVersion: 3 })
        .expect(400);
      expect(blocked.body.code).toBe('PLACEMENT_BLOCKED');
      if (changed.items[0]!.productId === replacement.id) {
        // No unrelated anchor/geometry failure may mask the host-product identity comparator.
        for (const validation of [checked.body.validation, blocked.body.details]) {
          expect(validation.issues).toEqual([
            expect.objectContaining({
              code: 'ANCHOR_SURFACE',
              severity: 'BLOCK',
              details: { reason: 'host-disabled' },
            }),
          ]);
          expect(
            validation.issues.some(
              (issue: { code: string }) => issue.code === 'SURFACE_HOST_NO_LONGER_ALLOWED',
            ),
          ).toBe(false);
        }
      }
    }
    for (const [map, reason] of [
      [{ n: 16, min: Array(256).fill(null), max: Array(256).fill(null) }, 'hole'],
      [supportFixtures.fixtures.find((f) => f.name === 'uneven')!.heightMap, 'uneven'],
    ] as const) {
      await db.asset3D.update({
        where: { id: assets[0]! },
        data: { heightMap: map as unknown as Prisma.InputJsonValue },
      });
      const result = await check(scene);
      expect(result.body.validation.issues).toContainEqual(
        expect.objectContaining({ code: 'ANCHOR_SURFACE', severity: 'BLOCK', details: { reason } }),
      );
      expect((await get()).body.validation.ok).toBe(false); // readable, geometry not grandfathered
      await t
        .http()
        .put(`/api/v1/designs/${designId}`)
        .set(headers)
        .send({ scene, baseVersion: 3 })
        .expect(400);
    }
    expect(await db.design.findUniqueOrThrow({ where: { id: designId } })).toMatchObject({
      scene,
      version: 3,
    });
  } catch (error) {
    failures.push(error);
  } finally {
    if (t) {
      try {
        // Run every owned cleanup step even if an earlier step fails; finally always closes app.
        const clean = async (work: () => Promise<unknown>) => {
          try {
            await work();
          } catch (error) {
            failures.push(error);
          }
        };
        if (userId) await clean(() => t!.prisma.interactionEvent.deleteMany({ where: { userId } }));
        if (assets.length)
          await clean(() => t!.prisma.asset3D.deleteMany({ where: { id: { in: assets } } }));
        if (designId)
          await clean(() => t!.prisma.design.deleteMany({ where: { id: designId, userId } }));
        if (roomId) await clean(() => t!.prisma.room.deleteMany({ where: { id: roomId, userId } }));
        if (products.length)
          await clean(() => t!.prisma.product.deleteMany({ where: { id: { in: products } } }));
        if (categories.length) {
          await clean(() =>
            t!.prisma.categoryPlacementRule.deleteMany({
              where: { categoryId: { in: categories } },
            }),
          );
          await clean(() => t!.prisma.category.deleteMany({ where: { id: { in: categories } } }));
        }
        if (userId) await clean(() => t!.prisma.user.deleteMany({ where: { id: userId } }));
      } finally {
        await t.close().catch((error: unknown) => failures.push(error));
      }
    }
  }
  if (failures.length)
    throw new AggregateError(failures, 'Surface test or owned fixture cleanup failed');
});
