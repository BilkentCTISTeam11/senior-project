import { getQueueToken } from '@nestjs/bullmq';
import { ROOM_MATCH_QUEUE } from '@keyif/jobs';
import { type Queue } from 'bullmq';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { bearer, createTestApp, registerUser, type TestApp } from './helpers/app';
import { grantConsents } from './helpers/consents';

vi.hoisted(() => {
  process.env.RATE_LIMIT_ENABLED = 'false';
  delete process.env.ROOM_MATCH_ENABLED;
});

/** M9-4 P1a: the default (flag off) queues nothing and hides the read route. Run: node test/run-e2e-m9.cjs test/room-match-off.e2e.ts */
const capture = {
  name: 'M9-4 match',
  consent: true,
  consentVersion: 3,
  floorPolygon: [[0, 0], [6, 0], [6, 5], [0, 5]],
  ceilingHeight: 2.7,
  openings: [],
  capturedObjects: [{ category: 'seating.armchair', source: 'DETECTOR', anchor: 'FLOOR', width: 0.8, depth: 0.8, height: 0.9, position: { x: 1, y: 0, z: 2 }, rotationY: 0, visible: true }],
};

async function account(t: TestApp, opts: { flagged?: boolean } = {}) {
  const u = await registerUser(t);
  const row = await t.prisma.user.update({ where: { email: u.email }, data: opts.flagged === false ? {} : { features: ['ROOM_DETECTOR'] } });
  await t.http().post('/api/v1/users/me/plan').set(bearer(u.accessToken)).send({ planCode: 'user_premium_monthly' }).expect(201);
  if (opts.flagged !== false) await grantConsents(t, u.accessToken);
  return { token: u.accessToken, id: row.id };
}
const save = async (t: TestApp, token: string) => (await t.http().post('/api/v1/rooms/capture').set(bearer(token)).send(capture).expect(201)).body.id as string;
const runs = (t: TestApp, roomId: string) => t.prisma.roomMatchRun.findMany({ where: { roomId }, orderBy: [{ pass: 'asc' }, { createdAt: 'asc' }] });

describe('M9-4 matcher, ROOM_MATCH_ENABLED off (the default)', () => {
  let t: TestApp;
  let queue: Queue;
  beforeAll(async () => {
    t = await createTestApp();
    queue = t.app.get(getQueueToken(ROOM_MATCH_QUEUE));
  });
  afterAll(async () => {
    await queue.obliterate({ force: true }).catch(() => undefined);
    await t.close();
  });

  it('queues nothing even for a flagged account, and the read route answers 404 MATCH_DISABLED', async () => {
    const a = await account(t);
    const roomId = await save(t, a.token);
    expect(await runs(t, roomId)).toHaveLength(0);
    expect(await queue.getJobCounts('wait', 'delayed', 'active')).toEqual({ wait: 0, delayed: 0, active: 0 });
    const res = await t.http().get(`/api/v1/rooms/${roomId}/match`).set(bearer(a.token)).expect(404);
    expect(res.body.code ?? res.body.error?.code).toBe('MATCH_DISABLED');
  });

  it('the P1c claim and review routes answer 404 MATCH_DISABLED too', async () => {
    const a = await account(t);
    const roomId = await save(t, a.token);
    const ids = { designId: '0198a000-0000-7000-8000-000000000001', runId: '0198a000-0000-7000-8000-000000000002' };
    const claim = await t.http().post(`/api/v1/rooms/${roomId}/match/apply`).set(bearer(a.token)).send({ ...ids, designVersion: 1, applyId: '0198a000-0000-7000-8000-000000000003' }).expect(404);
    expect(claim.body.code ?? claim.body.error?.code).toBe('MATCH_DISABLED');
    const decide = await t.http().patch(`/api/v1/rooms/${roomId}/match/decisions`).set(bearer(a.token)).send({ ...ids, entries: [{ capturedId: 'x', state: 'kept' }] }).expect(404);
    expect(decide.body.code ?? decide.body.error?.code).toBe('MATCH_DISABLED');
  });
});
