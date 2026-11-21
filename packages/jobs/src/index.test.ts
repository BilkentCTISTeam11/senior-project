import { describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import {
  canMoveRoomMatchRun, MATCHER_VERSION, repairJobId, ROOM_MATCH_JOB_OPTIONS, ROOM_MATCH_NO_CROPS, ROOM_MATCH_STATUSES,
  roomMatchCropSetHash, roomMatchFallbackJobId, roomMatchJobId,
} from './index.js';

describe('repairJobId', () => {
  it('keeps the v1 id unchanged, with and without the explicit version', () => {
    expect(repairJobId('child')).toBe('repair-child-heuristic-v1');
    expect(repairJobId('child', 'heuristic-v1')).toBe('repair-child-heuristic-v1');
  });
  it('gives v2 its own id', () => {
    expect(repairJobId('child', 'heuristic-v2')).toBe('repair-child-heuristic-v2');
    expect(repairJobId('child', 'heuristic-v2')).not.toBe(repairJobId('child'));
  });
});

describe('room-match contracts (M9-4 P1a)', () => {
  const docHash = 'd41d8cd98f00b204e9800998ecf8427e';

  it('builds a deterministic job id without ":" for both passes', () => {
    const size = roomMatchJobId({ roomId: 'r1', pass: 'SIZE', docHash, cropHash: ROOM_MATCH_NO_CROPS });
    expect(size).toBe(`room-match-r1-SIZE-${docHash}-none-${MATCHER_VERSION}`);
    expect(size).not.toContain(':');
    expect(roomMatchJobId({ roomId: 'r1', pass: 'SIZE', docHash, cropHash: ROOM_MATCH_NO_CROPS })).toBe(size);
    expect(roomMatchJobId({ roomId: 'r1', pass: 'PHOTO', docHash, cropHash: 'abc' })).not.toBe(size);
  });
  it('changes the id with the document, the crops and the matcher version', () => {
    const base = { roomId: 'r1', pass: 'PHOTO' as const, docHash, cropHash: 'c1' };
    const ids = new Set([
      roomMatchJobId(base),
      roomMatchJobId({ ...base, docHash: 'f'.repeat(32) }),
      roomMatchJobId({ ...base, cropHash: 'c2' }),
      roomMatchJobId({ ...base, version: 'zz.test' }),
    ]);
    expect(ids.size).toBe(4);
  });
  it('refuses an id part BullMQ would reject', () => {
    expect(() => roomMatchJobId({ roomId: 'r:1', pass: 'SIZE', docHash, cropHash: 'none' })).toThrow();
    expect(() => roomMatchJobId({ roomId: 'r1', pass: 'SIZE', docHash, cropHash: 'none', version: 'a:b' })).toThrow();
    expect(() => roomMatchFallbackJobId({ roomId: 'r1', docHash: 'x y' })).toThrow();
  });
  it('gives the PHOTO fallback an id that cannot collide with a crop-set PHOTO id', () => {
    const fallback = roomMatchFallbackJobId({ roomId: 'r1', docHash });
    expect(fallback).toBe(`room-match-r1-PHOTO-fallback-${docHash}-${MATCHER_VERSION}`);
    expect(fallback).not.toContain(':');
    expect(fallback).not.toBe(roomMatchJobId({ roomId: 'r1', pass: 'PHOTO', docHash, cropHash: 'fallback' }));
  });
  it('hashes the crop set independent of row order and by code-unit order', () => {
    const a = { storageKey: 'u/1/rooms/2/crops/b/0.jpg', sha256: 'aa' };
    const b = { storageKey: 'u/1/rooms/2/crops/a/0.jpg', sha256: 'bb' };
    expect(roomMatchCropSetHash([a, b])).toBe(roomMatchCropSetHash([b, a]));
    expect(roomMatchCropSetHash([a, b])).toMatch(/^[0-9a-f]{32}$/);
    expect(roomMatchCropSetHash([a, b])).not.toBe(roomMatchCropSetHash([a, { ...b, sha256: 'cc' }]));
    // Upper case sorts before lower case in code-unit order; a locale collation would not.
    const upper = { storageKey: 'B', sha256: '1' };
    const lower = { storageKey: 'a', sha256: '1' };
    expect(roomMatchCropSetHash([lower, upper])).toBe(createHash('md5').update('B:1::null\na:1::null').digest('hex'));
  });
  it('a revised manifest (meta) or azimuth bin changes the crop-set hash, key order of meta does not', () => {
    const base = { storageKey: 'k', sha256: 's' };
    const h = roomMatchCropSetHash([{ ...base, meta: { a: 1, b: { c: 2, d: 3 } }, azimuthBin: 1 }]);
    expect(roomMatchCropSetHash([{ ...base, meta: { b: { d: 3, c: 2 }, a: 1 }, azimuthBin: 1 }])).toBe(h);
    expect(roomMatchCropSetHash([{ ...base, meta: { a: 2, b: { c: 2, d: 3 } }, azimuthBin: 1 }])).not.toBe(h);
    expect(roomMatchCropSetHash([{ ...base, meta: { a: 1, b: { c: 2, d: 3 } }, azimuthBin: 2 }])).not.toBe(h);
    expect(roomMatchCropSetHash([{ ...base, azimuthBin: 1 }])).not.toBe(roomMatchCropSetHash([{ ...base, azimuthBin: 1, meta: {} }]));
  });
  it('only allows the documented status moves', () => {
    expect(canMoveRoomMatchRun('QUEUED', 'RUNNING')).toBe(true);
    expect(canMoveRoomMatchRun('RUNNING', 'READY')).toBe(true);
    expect(canMoveRoomMatchRun('RUNNING', 'PARTIAL')).toBe(true);
    expect(canMoveRoomMatchRun('RUNNING', 'FAILED')).toBe(true);
    expect(canMoveRoomMatchRun('FAILED', 'QUEUED')).toBe(true);
    expect(canMoveRoomMatchRun('READY', 'SUPERSEDED')).toBe(true);
    expect(canMoveRoomMatchRun('READY', 'RUNNING')).toBe(false);
    expect(canMoveRoomMatchRun('PARTIAL', 'READY')).toBe(false);
    expect(canMoveRoomMatchRun('QUEUED', 'READY')).toBe(false);
    for (const to of ROOM_MATCH_STATUSES) expect(canMoveRoomMatchRun('SUPERSEDED', to)).toBe(to === 'QUEUED');
  });
  it('retries three times with exponential backoff', () => {
    expect(ROOM_MATCH_JOB_OPTIONS.attempts).toBe(3);
    expect(ROOM_MATCH_JOB_OPTIONS.backoff).toEqual({ type: 'exponential', delay: 5_000 });
  });
});
