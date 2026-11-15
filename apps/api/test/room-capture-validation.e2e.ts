import { getQueueToken } from '@nestjs/bullmq';
import {
  ROOM_CAPTURE_QUEUE,
  ROOM_CAPTURE_JOB_OPTIONS,
  type ValidateRoomCaptureJob,
} from '@keyif/jobs';
import type { CaptureReport } from '@keyif/scene-engine';
import { Queue } from 'bullmq';
import { randomUUID } from 'node:crypto';
import { Client } from 'pg';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { bearer, createTestApp, registerUser, type TestApp } from './helpers/app';
import { perfBudget } from '../src/testing/perfBudget';
let t: TestApp;
let token: string;
let other: string;
let id: string;
let queue: Queue<ValidateRoomCaptureJob>;
const read = () => t.http().get(`/api/v1/rooms/${id}`).set(bearer(token)).expect(200);
async function ready() {
  for (let n = 0; n < 150; n++) {
    const result = await read();
    if (result.body.captureStatus !== 'PENDING')
      return result.body as {
        captureStatus: string;
        captureReport: CaptureReport;
        updatedAt: string;
        document: { openings: { id: string }[]; capturedObjects: { id: string }[] };
      };
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error('Capture worker did not finish in 15s');
}
const confirm = (key: string, checkedAt: string, auth = token, roomId = id) =>
  t
    .http()
    .post(`/api/v1/rooms/${roomId}/capture-checks/${encodeURIComponent(key)}/confirm`)
    .set(bearer(auth))
    .send({ checkedAt });
beforeAll(async () => {
  t = await createTestApp();
  token = (await registerUser(t)).accessToken;
  other = (await registerUser(t)).accessToken;
  queue = t.app.get(getQueueToken(ROOM_CAPTURE_QUEUE));
  await t
    .http()
    .post('/api/v1/users/me/plan')
    .set(bearer(token))
    .send({ planCode: 'user_premium_monthly' })
    .expect(201);
});
afterAll(async () => {
  await queue?.resume();
  await t?.close();
});
it('capture commits PENDING, stale confirm conflicts, worker writes advisory report without changing updatedAt', async () => {
  await queue.pause();
  try {
    const saved = await t
      .http()
      .post('/api/v1/rooms/capture')
      .set(bearer(token))
      .send({
        name: 'M8-17',
        consent: true,
        consentVersion: 3,
        floorPolygon: [
          [0, 0],
          [5, 0],
          [5, 5],
          [0, 5],
        ],
        ceilingHeight: 3,
        openings: [{ type: 'DOOR', wallIndex: 0, offset: 1, width: 0.5, height: 2 }],
        capturedObjects: [
          {
            category: 'seating.sofa',
            width: 1,
            depth: 1,
            height: 1,
            position: { x: 2, y: 0, z: 2 },
            rotationY: 0,
            visible: true,
          },
        ],
      })
      .expect(201);
    id = saved.body.id;
    expect(saved.body.captureStatus).toBe('PENDING');
    expect(saved.body).not.toHaveProperty('captureReport');
    expect((await confirm('anything', new Date().toISOString()).expect(409)).body.code).toBe(
      'CAPTURE_REPORT_CHANGED',
    );
    await queue.resume();
    const checked = await ready();
    expect(checked.captureStatus).toBe('NEEDS_USER');
    expect(checked.updatedAt).toBe(saved.body.updatedAt);
    expect(checked.captureReport.items).toHaveLength(1);
    expect(checked.captureReport.items[0]?.code).toBe('DOOR_WIDTH');
    const list = await t.http().get('/api/v1/rooms').set(bearer(token)).expect(200);
    expect(list.body.find((r: { id: string }) => r.id === id)).toMatchObject({
      captureStatus: 'NEEDS_USER',
    });
    expect(list.body.find((r: { id: string }) => r.id === id)).not.toHaveProperty('captureReport');
  } finally {
    await queue.resume();
  }
});
it('ownership, checkedAt, confirmation no-op and updatedAt invariance', async () => {
  const checked = await ready();
  const item = checked.captureReport.items[0]!;
  await confirm(item.key, checked.captureReport.checkedAt, other).expect(404);
  await confirm(item.key, '2020-01-01T00:00:00.000Z').expect(409);
  await confirm('missing', checked.captureReport.checkedAt).expect(404);
  const result = await confirm(item.key, checked.captureReport.checkedAt).expect(200);
  expect(result.body.captureStatus).toBe('VALIDATED');
  expect(result.body.updatedAt).toBe(checked.updatedAt);
  expect(result.body).not.toHaveProperty('captureReport');
  const confirmedAt = (await read()).body.captureReport.items[0].confirmedAt;
  expect(confirmedAt).toBeTruthy();
  await confirm(item.key, checked.captureReport.checkedAt).expect(200);
  expect((await read()).body.captureReport.items[0].confirmedAt).toBe(confirmedAt);
});
it('rename never enqueues; confirmation survives re-run; changed target drops confirmation; PATCH re-enqueues', async () => {
  const add = vi.spyOn(queue, 'add');
  try {
    const before = await ready();
    await t
      .http()
      .patch(`/api/v1/rooms/${id}`)
      .set(bearer(token))
      .send({ name: 'Renamed' })
      .expect(200);
    expect(add).not.toHaveBeenCalled();
    await queue.pause();
    const saved = await t
      .http()
      .patch(`/api/v1/rooms/${id}`)
      .set(bearer(token))
      .send({ ceilingHeight: 2.9 })
      .expect(200);
    expect(saved.body.captureStatus).toBe('PENDING');
    expect(add).toHaveBeenCalledTimes(1);
    await queue.resume();
    // Door geometry is unchanged; its confirmation survives an unrelated ceiling edit.
    expect((await ready()).captureStatus).toBe('VALIDATED');
    const checked = await ready();
    await confirm(checked.captureReport.items[0]!.key, checked.captureReport.checkedAt).expect(200);
    const rerun = await queue.add(
      'validate-room-capture',
      { type: 'validate-room-capture', roomId: id },
      { ...ROOM_CAPTURE_JOB_OPTIONS, jobId: `room-capture-${id}-${randomUUID()}` },
    );
    await vi.waitFor(
      async () => {
        expect(await rerun.getState()).toBe('completed');
      },
      { timeout: perfBudget(15000), interval: 100 },
    );
    expect((await ready()).captureStatus).toBe('VALIDATED');
    expect((await read()).body.captureReport.checkedAt).toBe(checked.captureReport.checkedAt);
    await confirm(checked.captureReport.items[0]!.key, checked.captureReport.checkedAt).expect(200);
    expect(before.captureReport.items[0]?.key).toBe(checked.captureReport.items[0]?.key);
    const openingId = checked.document.openings[0]!.id;
    await queue.pause();
    const updated = await t
      .http()
      .patch(`/api/v1/rooms/${id}`)
      .set(bearer(token))
      .send({
        openings: [
          { id: openingId, type: 'DOOR', wallIndex: 0, offset: 1, width: 0.51, height: 2 },
        ],
      })
      .expect(200);
    expect(updated.body.captureStatus).toBe('PENDING');
    await queue.resume();
    expect((await ready()).captureStatus).toBe('NEEDS_USER');
  } finally {
    add.mockRestore();
    await queue.resume();
  }
});
it('re-enqueue while a worker is active retains both unique jobs', async () => {
  const client = new Client({ connectionString: process.env.DATABASE_URL });
  await client.connect();
  try {
    // A real pending validation must write; unchanged completed reports now intentionally skip UPDATE.
    await t.prisma.$executeRaw`UPDATE rooms SET capture_status = 'PENDING' WHERE id = ${id}`;
    await client.query('BEGIN');
    await client.query('SELECT id FROM rooms WHERE id = $1 FOR UPDATE', [id]);
    const first = await queue.add(
      'validate-room-capture',
      { type: 'validate-room-capture', roomId: id },
      { ...ROOM_CAPTURE_JOB_OPTIONS, jobId: `room-capture-${id}-${randomUUID()}` },
    );
    await vi.waitFor(
      async () => {
        expect(await first.getState()).toBe('active');
      },
      { timeout: perfBudget(10000), interval: 50 },
    );
    const second = await queue.add(
      'validate-room-capture',
      { type: 'validate-room-capture', roomId: id },
      { ...ROOM_CAPTURE_JOB_OPTIONS, jobId: `room-capture-${id}-${randomUUID()}` },
    );
    expect(second.id).not.toBe(first.id);
    expect(await queue.getJob(second.id!)).toBeTruthy();
    await client.query('COMMIT');
    await vi.waitFor(
      async () => {
        expect(await first.getState()).toBe('completed');
        expect(await second.getState()).toBe('completed');
      },
      { timeout: perfBudget(15000), interval: 100 },
    );
  } finally {
    await client.query('ROLLBACK');
    await client.end();
  }
});
it('non-capture null fields and no enqueue; confirm is 404', async () => {
  const add = vi.spyOn(queue, 'add');
  try {
    const result = await t
      .http()
      .post('/api/v1/rooms/rect')
      .set(bearer(token))
      .send({ name: 'Configurator', width: 3, depth: 3, ceilingHeight: 3 })
      .expect(201);
    expect(result.body.captureStatus).toBeNull();
    const read = await t
      .http()
      .get(`/api/v1/rooms/${result.body.id}`)
      .set(bearer(token))
      .expect(200);
    expect(read.body.captureReport).toBeNull();
    await t
      .http()
      .patch(`/api/v1/rooms/${result.body.id}`)
      .set(bearer(token))
      .send({ ceilingHeight: 2.8 })
      .expect(200);
    expect(add).not.toHaveBeenCalled();
    await confirm('check', new Date().toISOString(), token, result.body.id).expect(404);
  } finally {
    add.mockRestore();
  }
});

it('retype queues validation after its transaction and an unchanged retype never requeues', async () => {
  const before = await ready();
  const objectId = before.document.capturedObjects[0]!.id;
  const add = vi.spyOn(queue, 'add');
  await queue.pause();
  try {
    const result = await t
      .http()
      .patch(`/api/v1/rooms/${id}/captured-objects/${objectId}`)
      .set(bearer(token))
      .send({ category: 'lighting.chandelier' })
      .expect(200);
    expect(result.body.captureStatus).toBe('PENDING');
    expect(add).toHaveBeenCalledTimes(1);
    await t
      .http()
      .patch(`/api/v1/rooms/${id}/captured-objects/${objectId}`)
      .set(bearer(token))
      .send({ category: 'lighting.chandelier' })
      .expect(200);
    expect(add).toHaveBeenCalledTimes(1);
    await queue.resume();
    expect((await ready()).captureReport.items.map((i) => i.code)).toContain('OBJECT_ANCHOR');
  } finally {
    add.mockRestore();
    await queue.resume();
  }
});
it('INFO confirm is a no-op and legacy unchecked captures remain null on rename', async () => {
  await queue.pause();
  try {
    await t
      .http()
      .patch(`/api/v1/rooms/${id}`)
      .set(bearer(token))
      .send({
        openings: [
          { type: 'WINDOW', wallIndex: 0, offset: 1, width: 1, height: 0.5, sillHeight: 1.6 },
        ],
      })
      .expect(200);
    await queue.resume();
    const checked = await ready();
    const info = checked.captureReport.items.find((i) => i.code === 'WINDOW_SILL')!;
    const unchanged = await confirm(info.key, checked.captureReport.checkedAt).expect(200);
    expect((await read()).body.captureReport).toEqual(checked.captureReport);
    expect(unchanged.body.updatedAt).toBe(checked.updatedAt);
    await t.prisma
      .$executeRaw`UPDATE rooms SET capture_status = NULL, capture_report = NULL WHERE id = ${id}`;
    const add = vi.spyOn(queue, 'add');
    try {
      const renamed = await t
        .http()
        .patch(`/api/v1/rooms/${id}`)
        .set(bearer(token))
        .send({ name: 'Legacy capture' })
        .expect(200);
      expect(renamed.body.captureStatus).toBeNull();
      expect((await read()).body.captureReport).toBeNull();
      expect(add).not.toHaveBeenCalled();
    } finally {
      add.mockRestore();
    }
  } finally {
    await queue.resume();
  }
});
