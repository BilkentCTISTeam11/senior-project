import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  DEFAULT_SPOT_DIMS,
  DEFAULT_SPOT_PRODUCT_ID,
  defaultSpotItemId,
  defaultSpotLayout,
} from '@keyif/scene-engine';
import { RoomDocumentSchema, type SceneDocument } from '@keyif/scene-schema';
import {
  adminToken,
  bearer,
  createTestApp,
  pinPlanLimits,
  registerUser,
  registerVendor,
  type TestApp,
  unique,
} from './helpers/app';

/**
 * CV2-16c2 §4.3: the server-enforced placement quota with default spots. The free plan allows 50 counted placements per design;
 * up to the room's default-spot cap, items listed in `lighting.defaultSpotIds` that still show the default spot product do not
 * count (save and share copy); PLACE events skip them; an old client that strips the new keys has its spots counted again.
 * Fixtures are this run's own rows (an approved vendor, the default spot product when absent, an ordinary spot), removed in
 * afterAll. No object storage is written.
 */
describe('default spots and the placement quota (CV2-16c2)', () => {
  let t: TestApp;
  const stamp = unique('cv216c2');
  const emails: string[] = [];
  const productIds: string[] = [];
  let otherSpotId = '';
  let owner: { accessToken: string; email: string };
  let designId = '';
  let version = 1;
  // Written against a free plan of 50 placements per design (the former CI plan env): pinned in beforeAll, restored after.
  let restorePlan = async (): Promise<void> => undefined;
  let base: SceneDocument;
  let spots: [number, number][] = [];
  const CEILING = 2.7;

  const item = (id: string, productId: string, [x, z]: [number, number]) => ({
    id,
    productId,
    variantId: null,
    assetVersion: 1,
    position: { x, y: CEILING - DEFAULT_SPOT_DIMS.height, z },
    rotationY: 0,
    anchor: 'CEILING',
    origin: 'MANUAL',
  });
  const prefix = randomUUID();
  const spotItems = (count = spots.length, productId = DEFAULT_SPOT_PRODUCT_ID) =>
    Array.from({ length: count }, (_, i) =>
      item(defaultSpotItemId(prefix, i), productId, spots[i % spots.length]!),
    );
  /** Ordinary spots on a 0.95 m grid inside the 8×8 room (ceiling items never overlap-check). */
  const others = (count: number, tag = 'o') =>
    Array.from({ length: count }, (_, i) =>
      item(`${tag}-${i}`, otherSpotId, [0.4 + (i % 8) * 0.95, 0.4 + Math.floor(i / 8) * 0.95]),
    );
  const sceneWith = (
    items: ReturnType<typeof item>[],
    lighting: Partial<SceneDocument['lighting']> = {},
  ) => ({
    ...base,
    items,
    lighting: { ...base.lighting, ...lighting },
  });
  const listed = (items: ReturnType<typeof item>[]) => ({
    defaultSpotIds: items.filter((i) => i.productId === DEFAULT_SPOT_PRODUCT_ID).map((i) => i.id),
    defaultSpotsOn: true,
  });
  const save = async (scene: unknown, expected: number) => {
    const res = await t
      .http()
      .put(`/api/v1/designs/${designId}`)
      .set(bearer(owner.accessToken))
      .send({ scene, baseVersion: version })
      .expect(expected);
    if (res.status === 200) version = res.body.version as number;
    return res;
  };

  beforeAll(async () => {
    t = await createTestApp();
    // Per-room 50 and no total limit (S6 §4.5): the suite saves 50 counted placements in one design.
    restorePlan = await pinPlanLimits(t, 'user_free', { placementQuota: 50, placementTotalQuota: null });
    const vendor = await registerVendor(t, `Spot Vendor ${stamp}`);
    emails.push(vendor.email);
    const me = await t.http().get('/api/v1/vendor/me').set(bearer(vendor.accessToken)).expect(200);
    await t
      .http()
      .post(`/api/v1/admin/vendors/${me.body.id}/approve`)
      .set(bearer(await adminToken(t)))
      .send({})
      .expect(201);
    const category = await t.prisma.category.findFirstOrThrow({ where: { slug: 'spot' } });
    const spot = (id: string, slug: string, name: string) => ({
      id,
      vendorId: me.body.id as string,
      categoryId: category.id,
      name,
      slug,
      price: 250,
      width: DEFAULT_SPOT_DIMS.width,
      depth: DEFAULT_SPOT_DIMS.depth,
      height: DEFAULT_SPOT_DIMS.height,
      anchorType: 'CEILING' as const,
      fixtureType: 'SPOT' as const,
      status: 'ACTIVE' as const,
    });
    if (!(await t.prisma.product.findUnique({ where: { id: DEFAULT_SPOT_PRODUCT_ID } }))) {
      await t.prisma.product.create({
        data: spot(
          DEFAULT_SPOT_PRODUCT_ID,
          `varsayilan-spot-${stamp}`,
          'Sıva Üstü İnce LED Spot Ø100',
        ),
      });
      productIds.push(DEFAULT_SPOT_PRODUCT_ID);
    }
    otherSpotId = randomUUID();
    await t.prisma.product.create({ data: spot(otherSpotId, `diger-spot-${stamp}`, 'Diğer Spot') });
    productIds.push(otherSpotId);

    owner = await registerUser(t);
    emails.push(owner.email);
    const room = await t
      .http()
      .post('/api/v1/rooms/rect')
      .set(bearer(owner.accessToken))
      .send({ name: 'Spot room', width: 8, depth: 8, ceilingHeight: CEILING })
      .expect(201);
    spots = defaultSpotLayout(RoomDocumentSchema.parse(room.body.document)).points as [
      number,
      number,
    ][];
    const design = await t
      .http()
      .post('/api/v1/designs')
      .set(bearer(owner.accessToken))
      .send({ roomId: room.body.id, name: 'Spot design' })
      .expect(201);
    designId = design.body.id;
    version = design.body.version;
    base = design.body.scene;
  });

  afterAll(async () => {
    try {
      await restorePlan();
      const users = await t.prisma.user.findMany({
        where: { email: { in: emails } },
        select: { id: true },
      });
      const userIds = users.map((u) => u.id);
      await t.prisma.interactionEvent.deleteMany({
        where: { OR: [{ userId: { in: userIds } }, { productId: { in: productIds } }] },
      });
      await t.prisma.designCopyInvite.deleteMany({
        where: { design: { userId: { in: userIds } } },
      });
      await t.prisma.design.deleteMany({ where: { userId: { in: userIds } } });
      await t.prisma.room.deleteMany({ where: { userId: { in: userIds } } });
      await t.prisma.product.deleteMany({ where: { id: { in: productIds } } });
      await t.prisma.user.deleteMany({ where: { email: { in: emails } } });
    } finally {
      await t.close();
    }
  });

  it('the free plan (pinned to 50) allows 50 placements per design (entitlements response)', async () => {
    const me = await t.http().get('/api/v1/users/me').set(bearer(owner.accessToken)).expect(200);
    expect(me.body.entitlements.placementsPerDesign.limit).toBe(50);
  });

  it('an 8×8 room holds 36 default spots (the cap)', () => {
    expect(spots).toHaveLength(36);
  });

  it('saves 36 default spots + 50 others; one more is QUOTA_EXCEEDED; PLACE events skip the default spots', async () => {
    const before = await t.prisma.product.findUniqueOrThrow({
      where: { id: DEFAULT_SPOT_PRODUCT_ID },
    });
    const items = [...spotItems(), ...others(50)];
    const ok = await save(sceneWith(items, listed(items)), 200);
    expect(ok.body.validation.ok).toBe(true);
    const user = await t.prisma.user.findUniqueOrThrow({ where: { email: owner.email } });
    expect(
      await t.prisma.interactionEvent.count({
        where: { userId: user.id, productId: DEFAULT_SPOT_PRODUCT_ID, type: 'PLACE' },
      }),
    ).toBe(0);
    expect(
      await t.prisma.interactionEvent.count({
        where: { userId: user.id, productId: otherSpotId, type: 'PLACE' },
      }),
    ).toBe(50);
    const after = await t.prisma.product.findUniqueOrThrow({
      where: { id: DEFAULT_SPOT_PRODUCT_ID },
    });
    expect(after.placeCount).toBe(before.placeCount);

    const more = [...spotItems(), ...others(51)];
    const refused = await save(sceneWith(more, listed(more)), 403);
    expect(refused.body.code).toBe('QUOTA_EXCEEDED');
    expect(refused.body.details).toMatchObject({ action: 'design.place', used: 51, limit: 50 });
  });

  it('counts listed items of another product, unlisted default spots and spots above the cap', async () => {
    // Listed ids showing another product: every item counts (36 + 15 = 51).
    const wrong = [...spotItems(36, otherSpotId), ...others(15)];
    const r1 = await save(
      sceneWith(wrong, { defaultSpotIds: wrong.slice(0, 36).map((i) => i.id) }),
      403,
    );
    expect(r1.body.details).toMatchObject({ used: 51, limit: 50 });
    // Above the cap: 37 listed default spots + 49 others = 86 − 36 = 50 is fine; + 50 others is 51.
    const extra = item(`${prefix}-extra`, DEFAULT_SPOT_PRODUCT_ID, [4, 4]);
    const capped = [...spotItems(), extra, ...others(49)];
    await save(sceneWith(capped, listed(capped)), 200);
    const over = [...spotItems(), extra, ...others(50)];
    const r2 = await save(sceneWith(over, listed(over)), 403);
    expect(r2.body.details).toMatchObject({ used: 51, limit: 50 });
  });

  it('an old client strips the new keys: 36 spots + 15 others on limit 50 is QUOTA_EXCEEDED (§5 rollback note)', async () => {
    const items = [...spotItems(), ...others(15)];
    const stripped = sceneWith(items);
    delete (stripped.lighting as Partial<SceneDocument['lighting']>).defaultSpotIds;
    delete (stripped.lighting as Partial<SceneDocument['lighting']>).defaultSpotsOn;
    const res = await save(stripped, 403);
    expect(res.body.code).toBe('QUOTA_EXCEEDED');
    expect(res.body.details).toMatchObject({ used: 51, limit: 50 });
  });

  it('a share copy follows the same rule', async () => {
    const items = [...spotItems(), ...others(50)];
    await save(sceneWith(items, listed(items)), 200);
    const invite = async () =>
      (
        await t
          .http()
          .post(`/api/v1/designs/${designId}/copy-invites`)
          .set(bearer(owner.accessToken))
          .expect(201)
      ).body as {
        code: string;
      };
    const ok = await registerUser(t);
    emails.push(ok.email);
    const accepted = await t
      .http()
      .post(`/api/v1/copy-invites/${(await invite()).code}/accept`)
      .set(bearer(ok.accessToken))
      .expect(201);
    const copy = await t.prisma.design.findUniqueOrThrow({ where: { id: accepted.body.designId } });
    expect((copy.scene as SceneDocument).lighting.defaultSpotIds).toHaveLength(36);

    const more = [...spotItems(), ...others(51)];
    // The owner's own save is refused, so write the over-limit scene directly (as a design saved before a plan change).
    await t.prisma.design.update({
      where: { id: designId },
      data: { scene: sceneWith(more, listed(more)) as never, itemCount: more.length },
    });
    const refused = await registerUser(t);
    emails.push(refused.email);
    const res = await t
      .http()
      .post(`/api/v1/copy-invites/${(await invite()).code}/accept`)
      .set(bearer(refused.accessToken))
      .expect(403);
    expect(res.body.details).toMatchObject({ action: 'design.place', used: 51, limit: 50 });
  });
});
