import { describe, expect, it } from 'vitest';
import { buildApplyBody, buildUndoBody, productMaterial, surfaceTargetOfOp, undoPossible } from './bulkFinishOps';
import type { HomeDesignApplyResult } from './homeDesigns.api';

const members = [{ roomId: 'r1', designId: 'd1', version: 3 }, { roomId: 'r2', designId: 'd2', version: 5 }];
const result: HomeDesignApplyResult = {
  homeDesignId: 's', op: 'SET_CEILING', zonesKept: 0,
  rooms: [
    { roomId: 'r1', designId: 'd1', version: 4, created: false, previous: { key: 'ceiling/paint-warm-white' }, zonesKept: 0 },
    { roomId: 'r3', designId: 'd3', version: 1, created: true, previous: null, zonesKept: 0 },
  ],
};

describe('bulk finish ops', () => {
  it('maps ops to catalogue targets and library fallback keys', () => {
    expect(surfaceTargetOfOp('SET_FLOOR')).toBe('FLOOR');
    expect(surfaceTargetOfOp('SET_DEFAULT_WALL')).toBe('WALL');
    expect(surfaceTargetOfOp('SET_BASEBOARD')).toBe('WALL');
    expect(surfaceTargetOfOp('SET_CEILING')).toBe('CEILING');
    expect(productMaterial('SET_FLOOR', 'p').key.startsWith('floor/')).toBe(true);
    expect(productMaterial('SET_CEILING', 'p', 'v')).toEqual({ key: 'ceiling/paint-warm-white', productId: 'p', variantId: 'v' });
  });

  it('base versions only for the target rooms that have a member; a level target is sent as the level', () => {
    expect(buildApplyBody('SET_FLOOR', { key: 'k' }, { levelId: 'l1', roomIds: ['r1', 'r9'] }, members)).toEqual({ op: 'SET_FLOOR', value: { key: 'k' }, target: { levelId: 'l1' }, baseVersions: { d1: 3 } });
    expect(buildApplyBody('SET_FLOOR', { key: 'k' }, { roomIds: ['r2'] }, members).target).toEqual({ roomIds: ['r2'] });
  });

  it('the undo restores every room (null stays null) against the new versions; it is possible only while all of them match', () => {
    expect(buildUndoBody(result)).toEqual({ op: 'SET_CEILING', restore: { r1: { key: 'ceiling/paint-warm-white' }, r3: null }, target: { roomIds: ['r1', 'r3'] }, baseVersions: { d1: 4, d3: 1 } });
    expect(undoPossible(result, [{ designId: 'd1', version: 4 }, { designId: 'd3', version: 1 }])).toBe(true);
    expect(undoPossible(result, [{ designId: 'd1', version: 5 }, { designId: 'd3', version: 1 }])).toBe(false);
    expect(undoPossible(result, [{ designId: 'd1', version: 4 }])).toBe(false);
  });
});
