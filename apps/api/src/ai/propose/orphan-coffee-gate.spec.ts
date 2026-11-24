import { describe, expect, it } from 'vitest';
import type { SceneDocument } from '@keyif/scene-schema';
import { orphanCoffeeSkip } from './pipeline';

/* AI-31 C1: when the orphan coffee table pass stays out of a request (targeted move, bedroom/office). */
const working = { items: [{ id: 'sofa' }, { id: 'coffee' }, { id: 'lamp', parentItemId: 'coffee' }] } as unknown as SceneDocument;
const base = { mode: 'PLACE_ONLY' as const, allowMoveManual: true, working };

describe('orphanCoffeeSkip', () => {
  it('a targeted move (moveItemIds with PLACE_ONLY + allowMoveManual) skips the pass', () => {
    expect(orphanCoffeeSkip({ ...base, moveItemIds: ['sofa'] }, 'LIVING')).toBe('TARGETED_MOVE');
    expect(orphanCoffeeSkip({ ...base, moveItemIds: ['coffee'] }, undefined)).toBe('TARGETED_MOVE');
  });
  it('a rearrange without named items, a full room or a request that may not move manual items runs it', () => {
    expect(orphanCoffeeSkip({ ...base, moveItemIds: [] }, 'LIVING')).toBeNull();
    expect(orphanCoffeeSkip({ ...base }, undefined)).toBeNull();
    expect(orphanCoffeeSkip({ ...base, mode: 'FULL_ROOM', moveItemIds: ['sofa'] }, 'LIVING')).toBeNull();
    expect(orphanCoffeeSkip({ ...base, allowMoveManual: false, moveItemIds: ['sofa'] }, 'LIVING')).toBeNull();
  });
  it('living and unknown room types run the pass; bedroom, office and the rest skip it', () => {
    expect(orphanCoffeeSkip(base, 'LIVING')).toBeNull();
    expect(orphanCoffeeSkip(base, undefined)).toBeNull();
    for (const roomType of ['BEDROOM', 'OFFICE', 'KIDS', 'STUDY', 'DINING'] as const) expect(orphanCoffeeSkip(base, roomType), roomType).toBe('ROOM_TYPE');
  });
});
