import { describe, expect, it, vi } from 'vitest';
import { RoomMatchService } from './room-match.service';

const USER = '0198f1a2-0000-7000-8000-000000000001';
const ROOM = '0198f1a2-0000-7000-8000-000000000002';

const run = (over: Record<string, unknown> = {}) => ({
  id: 'r1', roomId: ROOM, userId: USER, pass: 'SIZE', status: 'READY', docHash: 'x', cropHash: 'none', matcherVersion: 'v', catalogueVersion: null,
  params: null, proposal: { version: 1, entries: [] }, counts: { objects: 0 }, errorCode: null, decisions: {}, attempts: 0,
  createdAt: new Date('2026-11-14T10:00:00Z'), updatedAt: new Date(), finishedAt: new Date('2026-11-14T10:00:05Z'), ...over,
});

function build(opts: { enabled?: boolean; flagged?: boolean; room?: boolean; run?: ReturnType<typeof run> | null } = {}) {
  const prisma = {
    room: { findFirst: vi.fn(async () => (opts.room === false ? null : { id: ROOM })) },
    roomMatchRun: { findFirst: vi.fn(async () => (opts.run === undefined ? run() : opts.run)) },
  };
  const service = new RoomMatchService(prisma as never, { get: () => opts.enabled ?? true } as never, { isFlagged: async () => opts.flagged ?? true } as never);
  return { service, prisma };
}

describe('RoomMatchService.latest', () => {
  it('404 MATCH_DISABLED while the flag is off or the account has no ROOM_DETECTOR, before any room lookup', async () => {
    for (const opts of [{ enabled: false }, { flagged: false }]) {
      const { service, prisma } = build(opts);
      await expect(service.latest(USER, ROOM)).rejects.toMatchObject({ status: 404, response: { code: 'MATCH_DISABLED' } });
      expect(prisma.room.findFirst).not.toHaveBeenCalled();
    }
  });
  it('404 NOT_FOUND for a room that is not the caller\'s', async () => {
    const { service, prisma } = build({ room: false });
    await expect(service.latest(USER, ROOM)).rejects.toMatchObject({ status: 404, response: { code: 'NOT_FOUND' } });
    expect(prisma.room.findFirst).toHaveBeenCalledWith({ where: { id: ROOM, userId: USER, deletedAt: null }, select: { id: true } });
  });
  it('reads the latest run that is not superseded, scoped to the owner', async () => {
    const { service, prisma } = build();
    await service.latest(USER, ROOM);
    expect(prisma.roomMatchRun.findFirst).toHaveBeenCalledWith({ where: { roomId: ROOM, userId: USER, status: { not: 'SUPERSEDED' } }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }] });
  });
  it('answers run: null for a room without a run', async () => {
    expect(await build({ run: null }).service.latest(USER, ROOM)).toEqual({ run: null });
  });
  it('returns the proposal of READY and PARTIAL runs only, never from a queued, running or failed one', async () => {
    for (const status of ['READY', 'PARTIAL']) expect((await build({ run: run({ status }) }).service.latest(USER, ROOM)).run?.proposal).toEqual({ version: 1, entries: [] });
    for (const status of ['QUEUED', 'RUNNING', 'FAILED']) expect((await build({ run: run({ status, proposal: { leaked: true } }) }).service.latest(USER, ROOM)).run?.proposal).toBeNull();
  });
  it('exposes ids, status and codes only (no document or crop hashes)', async () => {
    const out = (await build({ run: run({ status: 'FAILED', errorCode: 'NOT_IMPLEMENTED', proposal: null }) }).service.latest(USER, ROOM)).run!;
    expect(Object.keys(out).sort()).toEqual(['catalogueVersion', 'counts', 'createdAt', 'decisions', 'errorCode', 'finishedAt', 'id', 'matcherVersion', 'pass', 'proposal', 'status']);
    expect(out.errorCode).toBe('NOT_IMPLEMENTED');
  });
});
