import { RoomDocumentSchema } from '@keyif/scene-schema';
import { describe, expect, it } from 'vitest';
import { MATCH_LIMITS, runMatch } from './engine.js';

describe('matcher engine seam (P1a stub)', () => {
  it('fails deterministically with NOT_IMPLEMENTED so the run ends FAILED without a retry', async () => {
    const room = RoomDocumentSchema.parse({ schemaVersion: 1, source: 'CAPTURE', originClass: 'A', floorPolygon: [[0, 0], [4, 0], [4, 4], [0, 4]], ceilingHeight: 2.6 });
    const input = { run: { id: 'r', roomId: 'room', userId: 'u', pass: 'SIZE' as const, docHash: 'd', cropHash: 'none', matcherVersion: 'v' }, room, crops: [], limits: MATCH_LIMITS };
    expect(await runMatch(input, { crops: undefined })).toEqual({ kind: 'failed', errorCode: 'NOT_IMPLEMENTED' });
  });
  it('carries the per-room budget of the spec', () => {
    expect(MATCH_LIMITS).toEqual({ maxCropsPerObject: 8, maxObjects: 64, maxCandidates: 3 });
  });
});
