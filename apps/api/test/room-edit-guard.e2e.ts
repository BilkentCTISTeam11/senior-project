import type { CaptureReport } from '@keyif/scene-engine';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { bearer, createTestApp, registerUser, type TestApp } from './helpers/app';
let app: TestApp;
let token: string;
beforeAll(async () => {
  app = await createTestApp();
  token = (await registerUser(app)).accessToken;
  await app.http().post('/api/v1/users/me/plan').set(bearer(token)).send({ planCode: 'user_premium_monthly' }).expect(201);
});
afterAll(async () => {
  await app.close();
});
it('stale geometry is rejected without any writes; rename needs no revision', async () => {
  const created = await app
    .http()
    .post('/api/v1/rooms/rect')
    .set(bearer(token))
    .send({ name: 'Guard test', width: 4, depth: 4, ceilingHeight: 3, openings: [{ type: 'DOOR', wallIndex: 0, offset: 1, width: 1, height: 2 }] })
    .expect(201);
  const path = `/api/v1/rooms/${created.body.id}`;
  await app
    .http()
    .patch(path)
    .set(bearer(token))
    .send({ ceilingHeight: 2.8, baseUpdatedAt: created.body.updatedAt })
    .expect(200);
  const before = await app.prisma.room.findUniqueOrThrow({ where: { id: created.body.id } });
  const openingsBefore = await app.prisma.roomOpening.findMany({ where: { roomId: created.body.id }, orderBy: { id: 'asc' } });
  expect(openingsBefore).toHaveLength(1);
  const stale = await app
    .http()
    .patch(path)
    .set(bearer(token))
    .send({ ceilingHeight: 2.6, openings: [], baseUpdatedAt: created.body.updatedAt })
    .expect(409);
  expect(stale.body.code).toBe('ROOM_CHANGED');
  expect(await app.prisma.room.findUniqueOrThrow({ where: { id: created.body.id } })).toEqual(
    before,
  );
  expect(await app.prisma.roomOpening.findMany({ where: { roomId: created.body.id }, orderBy: { id: 'asc' } })).toEqual(openingsBefore);
  await app.http().patch(path).set(bearer(token)).send({ name: 'Renamed' }).expect(200);
  const after = await app.prisma.room.findUniqueOrThrow({ where: { id: created.body.id } });
  expect(after.name).toBe('Renamed');
  expect(after.document).toEqual(before.document);
  await app
    .http()
    .patch(path)
    .set(bearer(token))
    .send({ ceilingHeight: 2.7, baseUpdatedAt: 'not-iso' })
    .expect(400);
});

it('exactly one of two parallel geometry PATCHes using the same revision succeeds', async () => {
  const created = await app.http().post('/api/v1/rooms/rect').set(bearer(token))
    .send({ name: 'Parallel guard', width: 4, depth: 4, ceilingHeight: 3 }).expect(201);
  const path = `/api/v1/rooms/${created.body.id}`;
  const results = await Promise.all([2.8, 2.7].map((ceilingHeight) => app.http().patch(path).set(bearer(token))
    .send({ ceilingHeight, baseUpdatedAt: created.body.updatedAt })));
  expect(results.map((result) => result.status).sort()).toEqual([200, 409]);
  const winner = results.find((result) => result.status === 200)!;
  expect(results.find((result) => result.status === 409)!.body.code).toBe('ROOM_CHANGED');
  const saved = await app.prisma.room.findUniqueOrThrow({ where: { id: created.body.id } });
  expect(saved.ceilingHeight).toBe(winner.body.ceilingHeight);
});
it('capture geometry and confirmation retain the refreshed revision for the next PATCH', async () => {
  const created = await app.http().post('/api/v1/rooms/capture').set(bearer(token)).send({
    name: 'Capture revision', consent: true, consentVersion: 3,
    floorPolygon: [[0, 0], [5, 0], [5, 5], [0, 5]], ceilingHeight: 3,
    openings: [{ type: 'DOOR', wallIndex: 0, offset: 1, width: 0.5, height: 2 }], capturedObjects: [],
  }).expect(201);
  const path = `/api/v1/rooms/${created.body.id}`;
  const patched = await app.http().patch(path).set(bearer(token)).send({ ceilingHeight: 2.9, baseUpdatedAt: created.body.updatedAt }).expect(200);
  let report: CaptureReport | undefined;
  for (let attempt = 0; attempt < 150; attempt++) {
    const ready = await app.http().get(path).set(bearer(token)).expect(200);
    expect(ready.body.updatedAt).toBe(patched.body.updatedAt);
    if (ready.body.captureStatus !== 'PENDING') { report = ready.body.captureReport; break; }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  expect(report).toBeDefined();
  const check = report!.items.find((item) => item.code === 'DOOR_WIDTH')!;
  expect(check).toBeDefined();
  const confirmed = await app.http().post(`${path}/capture-checks/${encodeURIComponent(check.key)}/confirm`).set(bearer(token))
    .send({ checkedAt: report!.checkedAt }).expect(200);
  expect(confirmed.body.updatedAt).toBe(patched.body.updatedAt);
  await app.http().patch(path).set(bearer(token))
    .send({ ceilingHeight: 2.8, baseUpdatedAt: confirmed.body.updatedAt }).expect(200);
});
