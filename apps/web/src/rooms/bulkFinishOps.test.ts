import { describe, expect, it } from 'vitest';
import { buildApplyBody, buildUndoBody, canApply, keptParts, productMaterial, roomState, sumKept, surfaceTargetOfOp, undoPossible } from './bulkFinishOps';
import type { HomeDesignApplyPreviewRoom, HomeDesignApplyResult } from './homeDesigns.api';

const none = { zones: 0, walls: 0, structures: 0, baseboardOverrides: 0 };
const row = (over: Partial<HomeDesignApplyPreviewRoom> = {}): HomeDesignApplyPreviewRoom => ({ roomId: 'r', designId: 'd', changed: true, created: false, kept: none, block: null, ...over });

const members = [{ roomId: 'r1', designId: 'd1', version: 3 }, { roomId: 'r2', designId: 'd2', version: 5 }];
const result: HomeDesignApplyResult = {
  homeDesignId: 's', op: 'SET_CEILING', zonesKept: 0,
  rooms: [
    { roomId: 'r1', designId: 'd1', version: 4, created: false, previous: { key: 'ceiling/paint-warm-white' }, zonesKept: 0, kept: none },
    { roomId: 'r3', designId: 'd3', version: 1, created: true, previous: null, zonesKept: 0, kept: none },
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

  it('dry-run rows: blocked wins over changed, an unchanged room is "same"; Uygula needs a full answer, no block and one change', () => {
    expect(roomState(row())).toBe('changes');
    expect(roomState(row({ changed: false }))).toBe('same');
    expect(roomState(row({ block: { code: 'PLACEMENT_BLOCKED', message: 'x' } }))).toBe('blocked');
    expect(canApply(undefined)).toBe(false);
    expect(canApply([])).toBe(false);
    expect(canApply([row(), row({ changed: false })])).toBe(true);
    expect(canApply([row({ changed: false })])).toBe(false);
    expect(canApply([row(), row({ block: { code: 'QUOTA_EXCEEDED', message: 'x' } })])).toBe(false);
  });

  it('kept parts list only what is non-zero, in a fixed order; sums add up per kind', () => {
    const t = (key: string, o?: Record<string, unknown>) => `${key.split('.').pop()}:${o?.count}`;
    expect(keptParts(t, { zones: 1, walls: 2, structures: 0, baseboardOverrides: 3 })).toEqual(['walls:2', 'zones:1', 'baseboardOverrides:3']);
    expect(keptParts(t, none)).toEqual([]);
    expect(sumKept([{ kept: { ...none, walls: 1 } }, { kept: { ...none, walls: 2, zones: 1 } }])).toEqual({ zones: 1, walls: 3, structures: 0, baseboardOverrides: 0 });
  });
});
