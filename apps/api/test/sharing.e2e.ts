import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { emptyScene, RoomDocumentSchema, SceneDocumentSchema } from '@keyif/scene-schema';
import { Prisma } from '../src/generated/prisma/client';
import { hashToken } from '../src/sharing/sharing.views';
import { bearer, createTestApp, pinPlanLimits, registerUser, type TestApp } from './helpers/app';

describe('design sharing', () => {
  let t: TestApp;
  let a: Awaited<ReturnType<typeof registerUser>>;
  let b: Awaited<ReturnType<typeof registerUser>>;
  let ownerId: string;
  let designId: string;
  let roomId: string;
  let productId: string;
  const users: string[] = [];
  const path = '/api/v1';
  const makeUser = async () => {
    const user = await registerUser(t);
    const row = await t.prisma.user.findUniqueOrThrow({ where: { email: user.email } });
    users.push(row.id);
    return user;
  };
  const share = async () =>
    (
      await t
        .http()
        .post(`${path}/designs/${designId}/shares`)
        .set(bearer(a.accessToken))
        .send({})
        .expect(201)
    ).body;
  const invite = async () =>
    (
      await t
        .http()
        .post(`${path}/designs/${designId}/copy-invites`)
        .set(bearer(a.accessToken))
        .expect(201)
    ).body;
  const counts = async (email: string) => {
    const user = await t.prisma.user.findUniqueOrThrow({ where: { email } });
    return [
      await t.prisma.room.count({ where: { userId: user.id } }),
      await t.prisma.design.count({ where: { userId: user.id } }),
    ];
  };

  let restorePlan = async (): Promise<void> => undefined;
  beforeAll(async () => {
    t = await createTestApp();
    // Written against a free plan of one room, one design, 50 placements (the former CI plan env): pinned, restored after.
    restorePlan = await pinPlanLimits(t, 'user_free', { roomQuota: 1, designQuota: 1, placementQuota: 50, placementTotalQuota: null });
    a = await makeUser();
    b = await makeUser();
    ownerId = users[0]!;
    const room = await t
      .http()
      .post(`${path}/rooms/rect`)
      .set(bearer(a.accessToken))
      .send({
        name: 'Shared room',
        width: 8,
        depth: 8,
        ceilingHeight: 3,
        openings: [{ wallIndex: 0, type: 'DOOR', width: 0.9, height: 2.1, offset: 0 }],
      })
      .expect(201);
    roomId = room.body.id;
    const design = await t
      .http()
      .post(`${path}/designs`)
      .set(bearer(a.accessToken))
      .send({ roomId, name: 'Shared design' })
      .expect(201);
    designId = design.body.id;
    const product = await t.prisma.product.findFirstOrThrow({
      where: {
        status: 'ACTIVE',
        deletedAt: null,
        isBundle: false,
        anchorType: 'FLOOR',
        vendor: { status: 'APPROVED' },
      },
    });
    productId = product.id;
    const scene = SceneDocumentSchema.parse({
      ...emptyScene(roomId),
      items: [
        {
          id: 'shared-item',
          productId,
          assetVersion: 1,
          anchor: 'FLOOR',
          position: { x: 4, y: 0, z: 4 },
          rotationY: 0,
        },
      ],
      openings: [{ openingId: room.body.document.openings[0].id, style: 'PANEL', color: 'oak' }],
    });
    await t.prisma.design.update({
      where: { id: designId },
      data: { scene: scene as unknown as Prisma.InputJsonValue, itemCount: 1 },
    });
  });
  afterAll(async () => {
    if (t) {
      try {
        await restorePlan();
        await t.prisma.user.deleteMany({ where: { id: { in: users } } });
      } finally {
        await t.close();
      }
    }
  });

  it('P3-4: zones of the room are not part of the public share view in v1', async () => {
    const zone = { id: 'kitchen', name: 'Gizli Mutfak', roomType: 'KITCHEN', polygon: [[4, 0], [8, 0], [8, 8], [4, 8]], source: 'USER' };
    const patched = await t.http().patch(`${path}/rooms/${roomId}`).set(bearer(a.accessToken)).send({ zones: [zone] }).expect(200);
    expect(patched.body.document.zones).toEqual([zone]);
    try {
      const s = await share();
      const res = await t.http().get(`${path}/public/shares/${s.token}`).expect(200);
      expect(res.body.room.document).not.toHaveProperty('zones');
      expect(JSON.stringify(res.body)).not.toContain('Gizli Mutfak');
    } finally {
      await t.http().patch(`${path}/rooms/${roomId}`).set(bearer(a.accessToken)).send({ zones: [] }).expect(200);
    }
  });

  it('P3-9 S5 guard: the exterior of the room\'s home is not part of the public share view', async () => {
    const space = await t.prisma.homeSpace.findUniqueOrThrow({ where: { roomId }, select: { homeId: true } });
    await t.prisma.home.update({ where: { id: space.homeId }, data: { exterior: { v: 1, roof: { type: 'GABLE', scope: 'TOP' }, plot: { style: 'CITY', seed: 424242 } } } });
    try {
      const s = await share();
      const res = await t.http().get(`${path}/public/shares/${s.token}`).expect(200);
      const text = JSON.stringify(res.body);
      for (const forbidden of ['exterior', '424242', 'GABLE']) expect(text).not.toContain(forbidden);
    } finally {
      await t.prisma.home.update({ where: { id: space.homeId }, data: { exterior: Prisma.DbNull } });
    }
  });

  it('serves explicit anonymous views and current saved state; stores only hashes and returns unique 256-bit tokens', async () => {
    const one = await share(),
      two = await share();
    expect(one.token).toMatch(/^[A-Za-z0-9_-]{43,}$/);
    expect(two.token).not.toBe(one.token);
    expect(one.url).toMatch(new RegExp(`/share/${one.token}$`));
    const row = await t.prisma.designShare.findUniqueOrThrow({ where: { id: one.id } });
    expect(row.tokenHash).toBe(hashToken(one.token));
    expect(JSON.stringify(row)).not.toContain(one.token);
    const res = await t.http().get(`${path}/public/shares/${one.token}`).expect(200);
    expect(Object.keys(res.body).sort()).toEqual(['configLines', 'configRevisions', 'design', 'features', 'products', 'room']);
    expect([res.body.configLines, res.body.configRevisions]).toEqual([[], []]);
    expect(Object.keys(res.body.design).sort()).toEqual([
      'cost',
      'id',
      'name',
      'scene',
      'updatedAt',
    ]);
    expect(Object.keys(res.body.room).sort()).toEqual([
      'area',
      'ceilingHeight',
      'document',
      'id',
      'name',
    ]);
    const text = JSON.stringify(res.body);
    for (const forbidden of [
      a.email,
      a.name,
      ownerId,
      'userId',
      'source',
      'originClass',
      'capturedObjects',
      'thumbnailUrl-source',
    ])
      expect(text).not.toContain(forbidden);
    const batch = await t.http().get(`${path}/products/batch?ids=${productId}`).expect(200);
    expect(res.body.products).toEqual(batch.body);
    const owned = await t
      .http()
      .get(`${path}/designs/${designId}`)
      .set(bearer(a.accessToken))
      .expect(200);
    // The owner's own view also tells which vendors take inquiries (CV2-05g); a shared view never carries that flag.
    const ownedCost = {
      ...owned.body.cost,
      vendors: owned.body.cost.vendors.map(({ acceptsInquiries: _accepts, ...vendor }: Record<string, unknown>) => vendor),
    };
    expect(res.body.design.cost).toEqual(ownedCost);
    await t
      .http()
      .patch(`${path}/designs/${designId}`)
      .set(bearer(a.accessToken))
      .send({ name: 'Latest saved design' })
      .expect(200);
    const latest = await t.http().get(`${path}/public/shares/${one.token}`).expect(200);
    expect(latest.body.design.name).toBe('Latest saved design');
  });

  it('omits unpublished product and vendor details from the entire public payload', async () => {
    const product = await t.prisma.product.findUniqueOrThrow({ where: { id: productId } });
    await makeUser();
    const sourceVendor = await t.prisma.vendorProfile.findUniqueOrThrow({ where: { id: product.vendorId } });
    const vendor = await t.prisma.vendorProfile.create({
      data: {
        userId: users[users.length - 1]!,
        companyName: 'Private sharing fixture vendor',
        slug: `sharing-vendor-${Date.now()}`,
        taxId: 'sharing-fixture-tax',
        planId: sourceVendor.planId,
        status: 'APPROVED',
      },
    });
    const draft = await t.prisma.product.create({
      data: {
        vendorId: vendor.id,
        categoryId: product.categoryId,
        name: 'Unpublished sharing fixture',
        slug: `sharing-draft-${Date.now()}`,
        price: 100,
        width: 1,
        depth: 1,
        height: 1,
        status: 'ACTIVE',
      },
    });
    const original = await t.prisma.design.findUniqueOrThrow({ where: { id: designId } });
    try {
      const scene = SceneDocumentSchema.parse(original.scene);
      scene.items.push({ ...scene.items[0]!, id: 'unpublished-item', productId: draft.id });
      await t.prisma.design.update({
        where: { id: designId },
        data: { scene: scene as unknown as Prisma.InputJsonValue, itemCount: 2 },
      });
      await t.prisma.product.update({ where: { id: draft.id }, data: { status: 'DRAFT' } });
      const s = await share();
      const response = await t.http().get(`${path}/public/shares/${s.token}`).expect(200);
      expect(response.body.products.map((p: { id: string }) => p.id)).toEqual([productId]);
      expect(response.body.design.scene.items.map((i: { productId: string }) => i.productId)).toEqual([productId]);
      expect(response.body.design.cost.lines.map((line: { productId: string }) => line.productId)).toEqual([productId]);
      expect(response.body.design.cost.vendors.map((v: { vendorId: string }) => v.vendorId)).toEqual([product.vendorId]);
      expect(response.body.design.cost.unpriced).toEqual(['unpublished-item']);
      const publicText = JSON.stringify(response.body);
      for (const secret of [draft.id, draft.name, vendor.id, vendor.companyName, vendor.slug])
        expect(publicText).not.toContain(secret);
      const owned = await t.http().get(`${path}/designs/${designId}`).set(bearer(a.accessToken)).expect(200);
      expect(owned.body.cost.lines.map((line: { productId: string }) => line.productId)).toContain(draft.id);
      expect(owned.body.scene.items).toHaveLength(2);
    } finally {
      await t.prisma.design.update({
        where: { id: designId },
        data: { scene: original.scene as Prisma.InputJsonValue, itemCount: original.itemCount },
      });
      await t.prisma.product.delete({ where: { id: draft.id } });
      await t.prisma.vendorProfile.delete({ where: { id: vendor.id } });
    }
  });

  it('drops a taken-down product from an already shared link until it is restored', async () => {
    const s = await share();
    const before = await t.http().get(`${path}/public/shares/${s.token}`).expect(200);
    expect(before.body.products.map((p: { id: string }) => p.id)).toContain(productId);
    await t.prisma.product.update({ where: { id: productId }, data: { takenDownAt: new Date(), takedownReason: 'sharing e2e' } });
    try {
      const down = await t.http().get(`${path}/public/shares/${s.token}`).expect(200);
      expect(down.body.products.map((p: { id: string }) => p.id)).not.toContain(productId);
      expect(down.body.design.scene.items.map((i: { productId: string }) => i.productId)).not.toContain(productId);
      expect(down.body.design.cost.lines.map((line: { productId: string }) => line.productId)).not.toContain(productId);
    } finally {
      await t.prisma.product.update({ where: { id: productId }, data: { takenDownAt: null, takedownReason: null } });
    }
    const after = await t.http().get(`${path}/public/shares/${s.token}`).expect(200);
    expect(after.body.products.map((p: { id: string }) => p.id)).toContain(productId);
  });

  it('uses the same 404 body for revoked, expired, unknown and deleted-design shares', async () => {
    const s = await share();
    await t.http().delete(`${path}/shares/${s.id}`).set(bearer(a.accessToken)).expect(204);
    await t.http().delete(`${path}/shares/${s.id}`).set(bearer(a.accessToken)).expect(204);
    const revoked = await t.http().get(`${path}/public/shares/${s.token}`).expect(404);
    const expired = await share();
    await t.prisma.designShare.update({
      where: { id: expired.id },
      data: { expiresAt: new Date(0) },
    });
    expect((await t.http().get(`${path}/public/shares/${expired.token}`).expect(404)).body).toEqual(
      revoked.body,
    );
    expect((await t.http().get(`${path}/public/shares/random-token`).expect(404)).body).toEqual(
      revoked.body,
    );
    const deleted = await share();
    await t.prisma.design.update({ where: { id: designId }, data: { deletedAt: new Date() } });
    expect((await t.http().get(`${path}/public/shares/${deleted.token}`).expect(404)).body).toEqual(
      revoked.body,
    );
    await t.prisma.design.update({ where: { id: designId }, data: { deletedAt: null } });
    await t.prisma.room.update({ where: { id: roomId }, data: { deletedAt: new Date() } });
    expect((await t.http().get(`${path}/public/shares/${deleted.token}`).expect(404)).body).toEqual(
      revoked.body,
    );
    await t.prisma.room.update({ where: { id: roomId }, data: { deletedAt: null } });
  });

  it('returns uniform 404 for malformed share tokens and invite codes', async () => {
    const s = await share();
    await t.http().delete(`${path}/shares/${s.id}`).set(bearer(a.accessToken)).expect(204);
    const missing = (await t.http().get(`${path}/public/shares/${s.token}`).expect(404)).body;
    for (const invalid of ['short', 'a'.repeat(42), 'a'.repeat(44), '!'.repeat(43)]) {
      expect((await t.http().get(`${path}/public/shares/${invalid}`).expect(404)).body).toEqual(missing);
      expect((await t.http().get(`${path}/copy-invites/${invalid}`).set(bearer(b.accessToken)).expect(404)).body).toEqual(missing);
      expect((await t.http().post(`${path}/copy-invites/${invalid}/accept`).set(bearer(b.accessToken)).expect(404)).body).toEqual(missing);
    }
  });

  it('rejects IDOR with 404 and lists metadata without secrets', async () => {
    const s = await share(),
      i = await invite();
    for (const endpoint of ['shares', 'copy-invites']) {
      await t
        .http()
        .get(`${path}/designs/${designId}/${endpoint}`)
        .set(bearer(b.accessToken))
        .expect(404);
      await t
        .http()
        .post(`${path}/designs/${designId}/${endpoint}`)
        .set(bearer(b.accessToken))
        .send({})
        .expect(404);
      const list = await t
        .http()
        .get(`${path}/designs/${designId}/${endpoint}`)
        .set(bearer(a.accessToken))
        .expect(200);
      for (const row of list.body) {
        expect(Object.keys(row).sort()).toEqual(
          endpoint === 'shares'
            ? ['active', 'createdAt', 'expiresAt', 'id', 'revokedAt']
            : ['active', 'createdAt', 'expiresAt', 'id', 'usedAt'],
        );
      }
    }
    await t.http().delete(`${path}/shares/${s.id}`).set(bearer(b.accessToken)).expect(404);
    await t.http().delete(`${path}/copy-invites/${i.id}`).set(bearer(b.accessToken)).expect(404);
    await t.http().get(`${path}/copy-invites/${i.code}`).expect(401);
    await t.http().post(`${path}/copy-invites/${i.code}/accept`).expect(401);
  });

  it('validates expiry and enforces the active share limit under parallel creation', async () => {
    for (const expiresInDays of [0, 366, 1.5, null])
      await t
        .http()
        .post(`${path}/designs/${designId}/shares`)
        .set(bearer(a.accessToken))
        .send({ expiresInDays })
        .expect(400);
    await t.prisma.designShare.updateMany({ where: { designId }, data: { revokedAt: new Date() } });
    for (let j = 0; j < 19; j++) await share();
    const parallel = await Promise.all(
      [0, 1].map(() =>
        t
          .http()
          .post(`${path}/designs/${designId}/shares`)
          .set(bearer(a.accessToken))
          .send({ expiresInDays: 1 }),
      ),
    );
    expect(parallel.map((r) => r.status).sort()).toEqual([201, 409]);
    expect(parallel.find((r) => r.status === 409)!.body.code).toBe('SHARE_LIMIT');
    const created = parallel.find((r) => r.status === 201)!.body;
    expect(
      new Date(created.expiresAt).getTime() - new Date(created.createdAt).getTime(),
    ).toBeCloseTo(86_400_000, -3);
    await t.http().delete(`${path}/shares/${created.id}`).set(bearer(a.accessToken)).expect(204);
    await share();
  });

  it('previews without owner data and accepts a copy with new room/opening ids; prevents reuse and own acceptance', async () => {
    const i = await invite();
    expect(i.code).toMatch(/^[A-Za-z0-9_-]{43,}$/);
    expect(i.url).toMatch(new RegExp(`/invite/${i.code}$`));
    const stored = await t.prisma.designCopyInvite.findUniqueOrThrow({ where: { id: i.id } });
    expect(stored.codeHash).toBe(hashToken(i.code));
    expect(stored.expiresAt.getTime() - stored.createdAt.getTime()).toBeCloseTo(7 * 86_400_000, -3);
    const preview = await t
      .http()
      .get(`${path}/copy-invites/${i.code}`)
      .set(bearer(b.accessToken))
      .expect(200);
    expect(preview.body).toEqual({
      designName: 'Latest saved design',
      roomName: 'Shared room',
      itemCount: 1,
      expiresAt: i.expiresAt,
    });
    const own = await t
      .http()
      .post(`${path}/copy-invites/${i.code}/accept`)
      .set(bearer(a.accessToken))
      .expect(409);
    expect(own.body.code).toBe('OWN_DESIGN');
    const accepted = await t
      .http()
      .post(`${path}/copy-invites/${i.code}/accept`)
      .set(bearer(b.accessToken))
      .expect(201);
    const copied = await t
      .http()
      .get(`${path}/designs/${accepted.body.designId}`)
      .set(bearer(b.accessToken))
      .expect(200);
    expect(copied.body.scene.roomId).toBe(accepted.body.roomId);
    expect(copied.body.version).toBe(1);
    expect(copied.body.name).toBe('Latest saved design');
    expect(copied.body.scene.items).toHaveLength(1);
    const newRoom = await t
      .http()
      .get(`${path}/rooms/${accepted.body.roomId}`)
      .set(bearer(b.accessToken))
      .expect(200);
    const original = await t.prisma.room.findUniqueOrThrow({ where: { id: roomId } });
    const originalDoc = RoomDocumentSchema.parse(original.document);
    expect(newRoom.body.document.openings[0].id).not.toBe(originalDoc.openings[0]!.id);
    expect(copied.body.scene.openings[0]).toEqual({
      openingId: newRoom.body.document.openings[0].id,
      style: 'PANEL',
      color: 'oak',
    });
    // P3-0 §5.2: the copy is a new one-room home of the recipient and the copied design belongs to it.
    expect(newRoom.body.homeId).toEqual(expect.any(String));
    expect(copied.body.homeId).toBe(newRoom.body.homeId);
    const copiedSpace = await t.prisma.homeSpace.findUniqueOrThrow({ where: { roomId: accepted.body.roomId }, include: { home: true } });
    expect(copiedSpace.homeId).toBe(newRoom.body.homeId);
    expect(copiedSpace.id).toBe(newRoom.body.spaceId);
    expect(copiedSpace.home.userId).not.toBe(ownerId);
    await t.http().get(`${path}/designs/${designId}`).set(bearer(b.accessToken)).expect(404);
    await t
      .http()
      .get(`${path}/designs/${accepted.body.designId}`)
      .set(bearer(a.accessToken))
      .expect(404);
    await t
      .http()
      .post(`${path}/copy-invites/${i.code}/accept`)
      .set(bearer(b.accessToken))
      .expect(404);
    await t.http().get(`${path}/copy-invites/${i.code}`).set(bearer(b.accessToken)).expect(404);
    expect(await counts(b.email)).toEqual([1, 1]);
  });

  it('rolls back quota failures without consuming the invite or creating anything', async () => {
    const i = await invite();
    const before = await counts(b.email);
    const res = await t
      .http()
      .post(`${path}/copy-invites/${i.code}/accept`)
      .set(bearer(b.accessToken))
      .expect(403);
    expect(res.body.code).toBe('QUOTA_EXCEEDED');
    expect(res.body.details).toMatchObject({ action: 'room.create', used: 2, limit: 1, scope: 'room' });
    expect(await counts(b.email)).toEqual(before);
    expect(
      (await t.prisma.designCopyInvite.findUniqueOrThrow({ where: { id: i.id } })).usedAt,
    ).toBeNull();
  });

  it('checks design and placement quotas before writes', async () => {
    const c = await makeUser();
    const id = users[users.length - 1]!;
    // A design can remain after a soft-deleted room; it still consumes the design quota.
    const r = await t.prisma.room.create({
      data: {
        userId: id,
        name: 'Deleted room',
        source: 'CONFIGURATOR_RECT',
        floorPolygon: [
          [0, 0],
          [3, 0],
          [3, 3],
          [0, 3],
        ],
        ceilingHeight: 3,
        document: {},
        deletedAt: new Date(),
      },
    });
    await t.prisma.design.create({
      data: {
        userId: id,
        roomId: r.id,
        name: 'Existing',
        scene: emptyScene(r.id) as unknown as Prisma.InputJsonValue,
      },
    });
    const i = await invite();
    const before = await counts(c.email);
    const designQuota = await t
      .http()
      .post(`${path}/copy-invites/${i.code}/accept`)
      .set(bearer(c.accessToken))
      .expect(403);
    expect(designQuota.body.details.action).toBe('design.create');
    expect(await counts(c.email)).toEqual(before);
    const d = await makeUser();
    const row = await t.prisma.design.findUniqueOrThrow({ where: { id: designId } });
    const scene = SceneDocumentSchema.parse(row.scene);
    await t.prisma.design.update({
      where: { id: designId },
      data: {
        scene: {
          ...scene,
          items: Array.from({ length: 51 }, (_, j) => ({ ...scene.items[0]!, id: `many-${j}` })),
        } as unknown as Prisma.InputJsonValue,
        itemCount: 51,
      },
    });
    const placementQuota = await t
      .http()
      .post(`${path}/copy-invites/${i.code}/accept`)
      .set(bearer(d.accessToken))
      .expect(403);
    expect(placementQuota.body.details).toMatchObject({
      action: 'design.place',
      used: 51,
      limit: 50,
      scope: 'perRoom',
    });
    expect(await counts(d.email)).toEqual([0, 0]);
    // S6 §4.5: the copy's placements count toward the recipient's total too (31 under the per-room 50, over a total of 30).
    await t.prisma.design.update({
      where: { id: designId },
      data: { scene: { ...scene, items: Array.from({ length: 31 }, (_, j) => ({ ...scene.items[0]!, id: `many-${j}` })) } as unknown as Prisma.InputJsonValue, itemCount: 31 },
    });
    await t.prisma.planDefinition.update({ where: { code: 'user_free' }, data: { placementTotalQuota: 30 } });
    try {
      const total = await t.http().post(`${path}/copy-invites/${i.code}/accept`).set(bearer(d.accessToken)).expect(403);
      expect(total.body.details).toMatchObject({ action: 'design.place', used: 31, limit: 30, scope: 'total' });
      expect(await counts(d.email)).toEqual([0, 0]);
    } finally {
      await t.prisma.planDefinition.update({ where: { code: 'user_free' }, data: { placementTotalQuota: null } });
    }
    await t.prisma.design.update({
      where: { id: designId },
      data: { scene: row.scene as Prisma.InputJsonValue, itemCount: 1 },
    });
  });

  it('allows exactly one parallel acceptance', async () => {
    const c = await makeUser(),
      d = await makeUser();
    const i = await invite();
    const responses = await Promise.all(
      [c, d].map((u) =>
        t.http().post(`${path}/copy-invites/${i.code}/accept`).set(bearer(u.accessToken)),
      ),
    );
    expect(responses.map((r) => r.status).sort()).toEqual([201, 404]);
    const totals = [await counts(c.email), await counts(d.email)];
    expect(totals.sort()).toEqual([
      [0, 0],
      [1, 1],
    ]);
  });

  it('serialises different invites into the same account to enforce its quota', async () => {
    const c = await makeUser();
    const first = await invite(),
      second = await invite();
    const responses = await Promise.all(
      [first, second].map((i) =>
        t.http().post(`${path}/copy-invites/${i.code}/accept`).set(bearer(c.accessToken)),
      ),
    );
    expect(responses.map((r) => r.status).sort()).toEqual([201, 403]);
    expect(responses.find((r) => r.status === 403)!.body.code).toBe('QUOTA_EXCEEDED');
    expect(await counts(c.email)).toEqual([1, 1]);
  });

  it('invalidates revoked, expired, deleted-design and deleted-room invites', async () => {
    const i = await invite();
    await t.http().delete(`${path}/copy-invites/${i.id}`).set(bearer(a.accessToken)).expect(204);
    await t.http().delete(`${path}/copy-invites/${i.id}`).set(bearer(a.accessToken)).expect(204);
    const expired = await invite();
    await t.prisma.designCopyInvite.update({
      where: { id: expired.id },
      data: { expiresAt: new Date(0) },
    });
    for (const code of [i.code, expired.code, 'unknown']) {
      await t.http().get(`${path}/copy-invites/${code}`).set(bearer(b.accessToken)).expect(404);
      await t
        .http()
        .post(`${path}/copy-invites/${code}/accept`)
        .set(bearer(b.accessToken))
        .expect(404);
    }
    const deleted = await invite();
    for (const model of [t.prisma.design, t.prisma.room]) {
      const id = model === t.prisma.design ? designId : roomId;
      if (model === t.prisma.design)
        await t.prisma.design.update({ where: { id }, data: { deletedAt: new Date() } });
      else await t.prisma.room.update({ where: { id }, data: { deletedAt: new Date() } });
      await t
        .http()
        .get(`${path}/copy-invites/${deleted.code}`)
        .set(bearer(b.accessToken))
        .expect(404);
      await t
        .http()
        .post(`${path}/copy-invites/${deleted.code}/accept`)
        .set(bearer(b.accessToken))
        .expect(404);
      if (model === t.prisma.design)
        await t.prisma.design.update({ where: { id }, data: { deletedAt: null } });
      else await t.prisma.room.update({ where: { id }, data: { deletedAt: null } });
    }
  });

  it('enforces 20 unused unexpired invites and frees a slot on revocation', async () => {
    await t.prisma.designCopyInvite.updateMany({
      where: { designId },
      data: { expiresAt: new Date(0) },
    });
    for (let j = 0; j < 19; j++) await invite();
    const parallel = await Promise.all(
      [0, 1].map(() =>
        t.http().post(`${path}/designs/${designId}/copy-invites`).set(bearer(a.accessToken)),
      ),
    );
    expect(parallel.map((r) => r.status).sort()).toEqual([201, 409]);
    expect(parallel.find((r) => r.status === 409)!.body.code).toBe('INVITE_LIMIT');
    await t
      .http()
      .delete(`${path}/copy-invites/${parallel.find((r) => r.status === 201)!.body.id}`)
      .set(bearer(a.accessToken))
      .expect(204);
    await invite();
  });
});
