import { expect, it, vi } from 'vitest';
import { RoomDocumentSchema } from '@keyif/scene-schema';
import { captureChecks } from '@keyif/scene-engine';
import {
  validateRoomCapture,
  sweepPendingCaptures,
  ROOM_CAPTURE_SWEEP_MS,
  type CaptureRow,
} from './room-capture.js';
const room = () =>
  RoomDocumentSchema.parse({
    schemaVersion: 1,
    source: 'CAPTURE',
    originClass: 'A',
    floorPolygon: [
      [0, 0],
      [4, 0],
      [4, 4],
      [0, 4],
    ],
    ceilingHeight: 2,
  });
const row = (): CaptureRow => ({
  document: room(),
  h: 'old-hash',
  capture_report: null,
  capture_status: 'PENDING',
});
const log = { info: vi.fn() };
const job = { type: 'validate-room-capture' as const, roomId: 'room-1' };
it('deleted/non-capture room skipped without writing', async () => {
  const query = vi.fn().mockResolvedValue({ rows: [], rowCount: 0 });
  await validateRoomCapture(job, { query }, log);
  expect(query).toHaveBeenCalledTimes(1);
  expect(query.mock.calls[0]?.[0]).toContain("source = 'CAPTURE'");
});
it('writes report and status using document+report CAS without updated_at', async () => {
  const query = vi
    .fn()
    .mockResolvedValueOnce({ rows: [row()] })
    .mockResolvedValueOnce({ rows: [], rowCount: 1 });
  await validateRoomCapture(job, { query }, log);
  const [sql, values] = query.mock.calls[1]!;
  expect(sql).toContain('md5(document::text) = $4');
  expect(sql).toContain('capture_report IS NOT DISTINCT FROM $5::jsonb');
  expect(sql).not.toContain('updated_at');
  expect(values[1]).toBe('NEEDS_USER');
  expect(values[3]).toBe('old-hash');
  expect(JSON.parse(values[2]).items[0].code).toBe('CEILING_HEIGHT');
});
it('concurrent PATCH defeats stale CAS; re-read writes the newer document', async () => {
  const newer = { ...row(), document: { ...room(), ceilingHeight: 3 }, h: 'new-hash' };
  const query = vi
    .fn()
    .mockResolvedValueOnce({ rows: [row()] })
    .mockResolvedValueOnce({ rowCount: 0 })
    .mockResolvedValueOnce({ rows: [newer] })
    .mockResolvedValueOnce({ rowCount: 1 });
  await validateRoomCapture(job, { query }, log);
  expect(query.mock.calls[3]?.[1][3]).toBe('new-hash');
  expect(query.mock.calls[3]?.[1][1]).toBe('VALIDATED');
});
it('confirm wins report CAS; re-read preserves confirmation and unchanged checked target', async () => {
  const confirmed = captureChecks(room());
  confirmed.items[0]!.confirmedAt = new Date().toISOString();
  const query = vi
    .fn()
    .mockResolvedValueOnce({ rows: [row()] })
    .mockResolvedValueOnce({ rowCount: 0 })
    .mockResolvedValueOnce({ rows: [{ ...row(), capture_report: confirmed }] })
    .mockResolvedValueOnce({ rowCount: 1 });
  await validateRoomCapture(job, { query }, log);
  expect(query.mock.calls[3]?.[1][1]).toBe('VALIDATED');
  expect(JSON.parse(query.mock.calls[3]?.[1][2]).items[0].confirmedAt).toBe(
    confirmed.items[0]!.confirmedAt,
  );
});
it('two CAS losses exit boundedly; DB errors escape for BullMQ retry; malformed document resolves as CHECK_ERROR', async () => {
  const query = vi
    .fn()
    .mockResolvedValueOnce({ rows: [row()] })
    .mockResolvedValueOnce({ rowCount: 0 })
    .mockResolvedValueOnce({ rows: [row()] })
    .mockResolvedValueOnce({ rowCount: 0 });
  await validateRoomCapture(job, { query }, log);
  expect(query).toHaveBeenCalledTimes(4);
  await expect(
    validateRoomCapture(job, { query: vi.fn().mockRejectedValue(new Error('DB')) }, log),
  ).rejects.toThrow('DB');
  const malformed = vi
    .fn()
    .mockResolvedValueOnce({ rows: [{ ...row(), document: {} }] })
    .mockResolvedValueOnce({ rowCount: 1 });
  await validateRoomCapture(job, { query: malformed }, log);
  expect(JSON.parse(malformed.mock.calls[1]?.[1][2]).items[0].code).toBe('CHECK_ERROR');
});
it('sweep recovers PENDING, ignores legacy null rows via SQL, fresh jobs deduplicate and old jobs get unique replacements', async () => {
  const now = Date.now();
  const query = vi
    .fn()
    .mockResolvedValue({ rows: [{ id: 'fresh' }, { id: 'missing' }, { id: 'old' }] });
  const queue = {
    getJobs: vi.fn().mockImplementation(async (states: string[]) => states.includes('active') ? [
      {
        data: { roomId: 'old' },
        timestamp: now - ROOM_CAPTURE_SWEEP_MS - 1,
      },
    ] : [{ data: { roomId: 'fresh' }, timestamp: now }]),
    add: vi.fn(),
  };
  await sweepPendingCaptures({ query }, queue, now);
  expect(query.mock.calls[0]?.[0]).toContain("capture_status = 'PENDING'");
  expect(queue.add).toHaveBeenCalledTimes(2);
  const ids = queue.add.mock.calls.map((call) => call[2].jobId);
  await sweepPendingCaptures({ query }, queue, now);
  expect(queue.add.mock.calls[2]?.[2].jobId).not.toBe(ids[0]);
  expect(queue.add.mock.calls[0]?.[2]).toMatchObject({ attempts: 3, backoff: { delay: 2000 } });
});
it('report revisions advance even when the clock has not passed the previous revision', async () => {
  vi.useFakeTimers();
  try {
    vi.setSystemTime(new Date('2026-10-17T12:00:00.000Z'));
    const previous = captureChecks(room());
    previous.checkedAt = '2026-10-17T12:00:00.005Z';
    const query = vi
      .fn()
      .mockResolvedValueOnce({ rows: [{ ...row(), capture_report: previous }] })
      .mockResolvedValueOnce({ rowCount: 1 });
    await validateRoomCapture(job, { query }, log);
    expect(JSON.parse(query.mock.calls[1]?.[1][2]).checkedAt).toBe('2026-10-17T12:00:00.006Z');
  } finally {
    vi.useRealTimers();
  }
});
it('an unchanged non-PENDING report writes nothing and preserves checkedAt, including confirmations', async () => {
  for (const confirmed of [false, true]) {
    const previous = captureChecks(room());
    if (confirmed) previous.items[0]!.confirmedAt = '2026-10-18T00:00:00.000Z';
    previous.checkedAt = '2026-10-17T12:00:00.000Z';
    const query = vi
      .fn()
      .mockResolvedValueOnce({
        rows: [
          {
            ...row(),
            capture_report: previous,
            capture_status: confirmed ? 'VALIDATED' : 'NEEDS_USER',
          },
        ],
      });
    await validateRoomCapture(job, { query }, log);
    expect(query).toHaveBeenCalledTimes(1);
    expect(previous.checkedAt).toBe('2026-10-17T12:00:00.000Z');
  }
});
it('PENDING, changed rulesVersion, changed items or changed status still write', async () => {
  const previous = captureChecks(room());
  for (const changed of [
    { capture_status: 'PENDING', capture_report: previous },
    { capture_status: 'NEEDS_USER', capture_report: { ...previous, rulesVersion: 0 } },
    { capture_status: 'NEEDS_USER', capture_report: { ...previous, items: [] } },
    { capture_status: 'VALIDATED', capture_report: previous },
  ]) {
    const query = vi
      .fn()
      .mockResolvedValueOnce({ rows: [{ ...row(), ...changed }] })
      .mockResolvedValueOnce({ rowCount: 1 });
    await validateRoomCapture(job, { query }, log);
    expect(query).toHaveBeenCalledTimes(2);
  }
});
it('old waiting, delayed, prioritized and waiting-children jobs prevent duplicate sweeps; age applies only to active', async () => {
  const now = Date.now();
  const states = ['waiting', 'delayed', 'prioritized', 'waiting-children', 'active'];
  const query = vi.fn().mockResolvedValue({ rows: states.map((id) => ({ id })) });
  const queue = {
    getJobs: vi.fn().mockImplementation(async (requested: string[]) =>
      states.filter((state) => requested.includes(state === 'waiting' ? 'wait' : state)).map((state) => ({
        data: { roomId: state },
        timestamp: now - ROOM_CAPTURE_SWEEP_MS - 1,
      })),
    ),
    add: vi.fn(),
  };
  await sweepPendingCaptures({ query }, queue, now);
  expect(queue.add).toHaveBeenCalledTimes(1);
  expect(queue.add.mock.calls[0]?.[1].roomId).toBe('active');
});
