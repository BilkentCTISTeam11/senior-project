import { expect, it, vi } from 'vitest';
import type { Queue } from 'bullmq';
import type { ValidateRoomCaptureJob } from '@keyif/jobs';
import { backfillRoomCaptures, parseBackfillArgs } from './room-capture-backfill.js';
const environment = {
  databaseUrl: 'postgres://secret:secret@db:5432/isolated',
  redisUrl: 'redis://secret:secret@redis:6379/5',
};
function stubs(count = 105) {
  const db = {
    query: vi
      .fn()
      .mockResolvedValue({ rows: Array.from({ length: count }, (_, i) => ({ id: `r-${i}` })) }),
    end: vi.fn(),
  };
  const queue = { getJobs: vi.fn().mockResolvedValue([]), getJob: vi.fn().mockResolvedValue(undefined), addBulk: vi.fn().mockImplementation(async (jobs) => jobs), close: vi.fn() };
  const run = (args: string[] = [], env = environment) =>
    backfillRoomCaptures(
      parseBackfillArgs(args),
      db,
      queue as unknown as Pick<Queue<ValidateRoomCaptureJob>, 'getJobs' | 'getJob' | 'addBulk' | 'close'>,
      env,
      vi.fn(),
    );
  return { db, queue, run };
}
it('defaults to a read-only dry run of unchecked captures, ordered and bounded', async () => {
  const { db, queue, run } = stubs();
  expect(await run()).toEqual({ selected: 105, skipped: 0, enqueued: 0 });
  expect(db.query).toHaveBeenCalledWith(
    expect.stringContaining(
      "source = 'CAPTURE' AND deleted_at IS NULL AND capture_status IS NULL ORDER BY id LIMIT $1",
    ),
    [200],
  );
  expect(queue.addBulk).not.toHaveBeenCalled();
  expect(queue.close).toHaveBeenCalled();
  expect(db.end).toHaveBeenCalled();
});
it('apply uses deterministic ids, chunks of 50 and lower priority than live jobs; skips fresh jobs', async () => {
  const { queue, run } = stubs();
  queue.getJobs.mockImplementation(async (states: string[]) => states.includes('active') ? [] : [{ data: { roomId: 'r-0' } }]);
  expect(await run(['--apply'])).toEqual({ selected: 105, skipped: 1, enqueued: 104 });
  expect(queue.addBulk.mock.calls.map(([jobs]) => jobs.length)).toEqual([50, 50, 4]);
  expect(queue.addBulk.mock.calls[0]![0][0]).toMatchObject({
    data: { type: 'validate-room-capture', roomId: 'r-1' },
    opts: { priority: 10, jobId: 'room-capture-backfill-r-1', attempts: 3 },
  });
  await run(['--apply']);
  expect(queue.addBulk.mock.calls[3]![0][0].opts.jobId).toBe('room-capture-backfill-r-1');
});
it('version mode excludes PENDING and selects below the requested rules version', async () => {
  const { db, run } = stubs();
  await run(['--rules-version', '3', '--limit', '12', '--dry-run']);
  expect(db.query).toHaveBeenCalledWith(
    expect.stringContaining(
      "capture_status <> 'PENDING' AND (CASE WHEN capture_report->>'rulesVersion' ~ '^[0-9]{1,9}$' THEN (capture_report->>'rulesVersion')::int ELSE 0 END) < $2",
    ),
    [12, 3],
  );
});
it('refuses production without --yes and closes both resources on any failure', async () => {
  const { db, queue, run } = stubs();
  await expect(
    run(['--apply'], { ...environment, nodeEnv: 'production' } as typeof environment),
  ).rejects.toThrow('requires --yes');
  expect(db.query).not.toHaveBeenCalled();
  expect(queue.close).toHaveBeenCalled();
  expect(db.end).toHaveBeenCalled();
  db.query.mockRejectedValueOnce(Error('DB error'));
  await expect(run()).rejects.toThrow('DB error');
  expect(queue.close).toHaveBeenCalledTimes(2);
  expect(db.end).toHaveBeenCalledTimes(2);
});
it.each([
  ['--limit', '0'],
  ['--rules-version', 'x'],
  ['--limit'],
  ['--unknown'],
  ['--apply', '--dry-run'],
])('rejects invalid args %j', (...args) => {
  expect(() => parseBackfillArgs(args)).toThrow();
});

it.each(['completed', 'failed'])('removes a retained %s deterministic job before adding and reports actual added jobs', async (state) => {
  const { queue, run } = stubs(3);
  const remove = vi.fn();
  queue.getJob.mockImplementation(async (id: string) => id.endsWith('r-0') ? { getState: async () => state, remove }
    : id.endsWith('r-1') ? { getState: async () => 'waiting', remove: vi.fn() } : undefined);
  queue.addBulk.mockImplementation(async (jobs) => { expect(remove).toHaveBeenCalledTimes(1); return jobs; });
  expect(await run(['--apply'])).toEqual({ selected: 3, skipped: 1, enqueued: 2 });
  expect(queue.getJob).toHaveBeenCalledWith('room-capture-backfill-r-0');
  expect(queue.addBulk.mock.calls[0]![0].map((job: { opts: { jobId: string } }) => job.opts.jobId))
    .toEqual(['room-capture-backfill-r-0', 'room-capture-backfill-r-2']);
});
it('dry-run in production prints safe targets without --yes and never removes jobs', async () => {
  const { db, queue } = stubs(1);
  const remove = vi.fn(); const print = vi.fn();
  queue.getJob.mockResolvedValue({ getState: async () => 'completed', remove });
  await backfillRoomCaptures(parseBackfillArgs(['--dry-run']), db, queue as never,
    { ...environment, nodeEnv: 'production' }, print);
  expect(print.mock.calls[0]![0]).toBe('Database db:5432/isolated; Redis redis:6379 db 5');
  expect(print.mock.calls.flat().join(' ')).not.toContain('secret');
  expect(remove).not.toHaveBeenCalled(); expect(queue.addBulk).not.toHaveBeenCalled();
});
it('counts actual addBulk results and reports candidates not added as skipped', async () => {
  const { queue, run } = stubs(3);
  queue.addBulk.mockImplementation(async (jobs) => jobs.slice(0, 2));
  expect(await run(['--apply'])).toEqual({ selected: 3, skipped: 1, enqueued: 2 });
});
