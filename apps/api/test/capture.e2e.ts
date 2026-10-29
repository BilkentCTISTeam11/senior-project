import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { RoomDocumentSchema } from '@keyif/scene-schema';
import {
  adminToken,
  bearer,
  createTestApp,
  registerUser,
  registerVendor,
  type TestApp,
} from './helpers/app';

const input = () => ({
  name: 'Scanned room',
  ceilingHeight: 2.7,
  floorPolygon: [
    [0, 0],
    [5, 0],
    [5, 4],
    [0, 4],
  ],
  openings: [{ type: 'DOOR', wallIndex: 0, width: 0.9, height: 2.1, offset: 0.5 }],
  capturedObjects: [
    {
      category: 'sofa',
      width: 2,
      depth: 0.8,
      height: 0.9,
      position: { x: 2, y: 0, z: 3 },
      rotationY: 0.2,
      visible: true,
      userCorrected: true,
    },
  ],
});
describe('normalized room capture', () => {
  let t: TestApp;
  beforeAll(async () => {
    t = await createTestApp();
  });
  afterAll(async () => {
    await t.close();
  });
  async function premium() {
    const user = await registerUser(t);
    await t
      .http()
      .post('/api/v1/users/me/plan')
      .set(bearer(user.accessToken))
      .send({ planCode: 'user_premium_monthly' })
      .expect(201);
    const row = await t.prisma.user.findUniqueOrThrow({ where: { email: user.email } });
    return { ...user, id: row.id };
  }
  const capture = (token: string, body: object) =>
    t.http().post('/api/v1/rooms/capture').set(bearer(token)).send(body);
  it('stores consent, provenance, server ids and corrected furniture; reuse, withdrawal and regrant', async () => {
    const user = await premium();
    const first = await capture(user.accessToken, { ...input(), consent: true }).expect(201);
    expect(first.body.source).toBe('CAPTURE');
    expect(first.body.originClass).toBe('A');
    expect(first.body.document.capturedObjects[0]).toMatchObject(input().capturedObjects[0]!);
    for (const item of [...first.body.document.capturedObjects, ...first.body.document.openings])
      expect(item.id).toMatch(/^[0-9a-f-]{36}$/);
    expect(RoomDocumentSchema.safeParse(first.body.document).success).toBe(true);
    const stored = await t.prisma.room.findUniqueOrThrow({ where: { id: first.body.id } });
    expect(stored.source).toBe('CAPTURE');
    expect(stored.originClass).toBe('A');
    expect(stored.document).toEqual(first.body.document);
    expect(
      await t.prisma.userConsent.count({
        where: { userId: user.id, type: 'CAPTURE', withdrawnAt: null },
      }),
    ).toBe(1);
    const second = await capture(user.accessToken, input()).expect(201);
    expect(second.body.document.capturedObjects[0].id).not.toBe(
      first.body.document.capturedObjects[0].id,
    );
    expect(second.body.document.openings[0].id).not.toBe(first.body.document.openings[0].id);
    for (let i = 0; i < 2; i++)
      await t
        .http()
        .post('/api/v1/users/me/consents/capture/withdraw')
        .set(bearer(user.accessToken))
        .expect(204);
    expect((await capture(user.accessToken, input()).expect(400)).body.code).toBe(
      'CAPTURE_CONSENT_REQUIRED',
    );
    await t.http().get(`/api/v1/rooms/${first.body.id}`).set(bearer(user.accessToken)).expect(200);
    await capture(user.accessToken, { ...input(), consent: true }).expect(201);
    expect(await t.prisma.userConsent.count({ where: { userId: user.id, type: 'CAPTURE' } })).toBe(
      2,
    );
    const me = await t.http().get('/api/v1/users/me').set(bearer(user.accessToken)).expect(200);
    expect(
      me.body.consents.filter(
        (c: { type: string; withdrawnAt: string | null }) => c.type === 'CAPTURE' && !c.withdrawnAt,
      ),
    ).toHaveLength(1);
  });
  it('checks DTO then entitlement then consent, before quota and geometry', async () => {
    const free = await registerUser(t);
    expect(
      (await capture(free.accessToken, { ...input(), ceilingHeight: 7 }).expect(400)).body.code,
    ).toBe('VALIDATION_FAILED');
    expect((await capture(free.accessToken, input()).expect(403)).body.code).toBe(
      'FEATURE_NOT_IN_PLAN',
    );
    const user = await premium();
    expect(
      (
        await capture(user.accessToken, {
          ...input(),
          floorPolygon: [
            [0, 0],
            [2, 2],
            [2, 0],
            [0, 2],
          ],
        }).expect(400)
      ).body.code,
    ).toBe('CAPTURE_CONSENT_REQUIRED');
  });
  it('rejects geometry with the existing codes and atomically writes neither room nor consent', async () => {
    const user = await premium();
    for (const [body, code] of [
      [
        {
          ...input(),
          floorPolygon: [
            [0, 0],
            [2, 2],
            [2, 0],
            [0, 2],
          ],
        },
        'POLYGON_INVALID',
      ],
      [{ ...input(), openings: [{ ...input().openings[0], wallIndex: 9 }] }, 'OPENING_WALL'],
      [{ ...input(), openings: [{ ...input().openings[0], offset: 4.5 }] }, 'OPENING_TOO_WIDE'],
    ] as const) {
      expect(
        (await capture(user.accessToken, { ...body, consent: true }).expect(400)).body.code,
      ).toBe(code);
      expect(
        await t.prisma.userConsent.count({ where: { userId: user.id, type: 'CAPTURE' } }),
      ).toBe(0);
      expect(await t.prisma.room.count({ where: { userId: user.id } })).toBe(0);
    }
    await capture(user.accessToken, {
      ...input(),
      consent: true,
      floorPolygon: [
        [10, 20],
        [15, 20],
        [15, 24],
        [10, 24],
      ],
      capturedObjects: [{ ...input().capturedObjects[0], position: { x: 12, y: 0, z: 23 } }],
    })
      .expect(201)
      .then((r) =>
        expect(r.body.document.capturedObjects[0].position).toEqual({ x: 2, y: 0, z: 3 }),
      );
  });
  it('validates all bounded arrays, object sizes, finite coordinates and forbidden client fields', async () => {
    const user = await premium();
    const body = input(),
      object = body.capturedObjects[0]!;
    const invalid = [
      { ceilingHeight: 1.9 },
      { ceilingHeight: 6.1 },
      {
        floorPolygon: [
          [0, 0],
          [1, 1],
        ],
      },
      { floorPolygon: Array.from({ length: 41 }, (_, i) => [i, i]) },
      {
        floorPolygon: [
          [0, 0],
          [5, 0],
          [5, null],
          [0, 4],
        ],
      },
      {
        floorPolygon: [
          [0, 0, 1],
          [5, 0],
          [5, 4],
          [0, 4],
        ],
      },
      { openings: Array(21).fill(body.openings[0]) },
      { capturedObjects: Array(151).fill(object) },
      ...[
        { width: 0.04 },
        { depth: 10.01 },
        { height: 0 },
        { category: 'x'.repeat(41) },
        { position: { x: null, y: 0, z: 0 } },
        { position: undefined },
        { rotationY: null },
        { id: 'client' },
        { textureUrl: 'https://example.org/image' },
      ].map((o) => ({ capturedObjects: [{ ...object, ...o }] })),
      ...[
        { width: 0.2 },
        { height: 6.1 },
        { sillHeight: 3.1 },
        { offset: -1 },
        { id: 'client' },
      ].map((o) => ({ openings: [{ ...body.openings[0], ...o }] })),
      { source: 'CAPTURE' },
      { originClass: 'B' },
      { images: [] },
      { capturedObjects: [{ ...object, visible: 'true' }] },
      { capturedObjects: [{ ...object, userCorrected: 'false' }] },
    ];
    expect(
      (await capture(user.accessToken, { ...body, consent: 'false' }).expect(400)).body.code,
    ).toBe('VALIDATION_FAILED');
    for (const bad of invalid)
      expect(
        (await capture(user.accessToken, { ...body, ...bad, consent: true }).expect(400)).body.code,
      ).toBe('VALIDATION_FAILED');
  });
  it('retains the quota error and rolls back consent on a quota failure', async () => {
    const user = await premium();
    const plan = await t.prisma.planDefinition.create({
      data: {
        code: `capture-quota-${user.id}`,
        name: 'Capture quota',
        audience: 'END_USER',
        period: 'MONTHLY',
        price: 1,
        captureEnabled: true,
        roomQuota: 0,
      },
    });
    await t.prisma.userSubscription.updateMany({
      where: { userId: user.id },
      data: { planId: plan.id },
    });
    const response = await capture(user.accessToken, {
      ...input(),
      consent: true,
      floorPolygon: [
        [0, 0],
        [2, 2],
        [2, 0],
        [0, 2],
      ],
    }).expect(403);
    expect(response.body.code).toBe('QUOTA_EXCEEDED');
    expect(response.body.details.action).toBe('room.create');
    expect(await t.prisma.userConsent.count({ where: { userId: user.id, type: 'CAPTURE' } })).toBe(
      0,
    );
  });
  it('denies vendor and admin before DTO validation', async () => {
    const vendor = await registerVendor(t),
      admin = await adminToken(t);
    for (const token of [vendor.accessToken, admin]) {
      await capture(token, {}).expect(403);
      await t
        .http()
        .post('/api/v1/users/me/consents/capture/withdraw')
        .set(bearer(token))
        .expect(403);
    }
  });
});
