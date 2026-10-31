import { describe, expect, it } from 'vitest';
import type { RoomOpening, Vec2 } from '@keyif/scene-schema';
import { walkwayClearance } from './walkway';

const room: Vec2[] = [[0, 0], [4, 0], [4, 3], [0, 3]];
const opening = (id: string, wallIndex: number, extra: Partial<RoomOpening> = {}): RoomOpening => ({
  id, wallIndex, type: 'DOOR', width: 0.9, height: 2.1, sillHeight: 0, offset: 1, swing: 'NONE', ...extra,
});
// A wall across the middle (z 1.4–1.6) that leaves no gap: the two halves are not connected.
const divider: Vec2[] = [[0, 1.4], [4, 1.4], [4, 1.6], [0, 1.6]];

describe('walkwayClearance entrance (P3-2f4)', () => {
  it('skips folding glazing when picking the entrance door', () => {
    const glazing = opening('g', 0, { kind: 'FOLDING_GLAZING' });
    const door = opening('d', 2);
    const window = opening('w', 2, { type: 'WINDOW', offset: 2.5, width: 0.6, sillHeight: 0.9, height: 1 });
    // From the door (wall 2, far side) the folding glazing on wall 0 is cut off by the divider.
    expect(walkwayClearance(room, [glazing, door, window], [divider], 0.6)).toEqual(['g']);
    // A plain door on wall 0 is the entrance: the far side is the blocked one.
    expect(walkwayClearance(room, [opening('e', 0), door, window], [divider], 0.6).sort()).toEqual(['d', 'w']);
  });
  it('a sliding door is the entrance; only folding glazing doors means no entrance', () => {
    expect(walkwayClearance(room, [opening('s', 0, { kind: 'SLIDING_DOOR' }), opening('d', 2)], [divider], 0.6)).toEqual(['d']);
    expect(walkwayClearance(room, [opening('g', 0, { kind: 'FOLDING_GLAZING' }), opening('w', 2, { type: 'WINDOW', sillHeight: 0.9, height: 1 })], [divider], 0.6)).toEqual([]);
  });
});
