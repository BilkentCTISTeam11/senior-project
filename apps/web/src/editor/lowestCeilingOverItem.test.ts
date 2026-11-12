import { describe, expect, it } from 'vitest';
import type { RoomDocument, Vec2 } from '@keyif/scene-schema';
import { lowestCeilingOverItem } from './lowestCeilingOverItem';

// CV2-23 C0b: the widened room argument carries (future) ceiling members through to the engine surface.
const rect: Vec2[] = [[0, 0], [5, 0], [5, 4], [0, 4]];
const room = { floorPolygon: rect, ceilingHeight: 2.7, ceilingAreas: [] as RoomDocument['ceilingAreas'], ceilingFrame: undefined };
const beam = { id: 'm1', outline: [[2.4, 0], [2.6, 0], [2.6, 4], [2.4, 4]] as Vec2[], drop: 0.3 };
const item = { anchor: 'FLOOR' as const, rotationY: 0, position: { x: 2.5, z: 2 } };

describe('lowestCeilingOverItem with ceiling members', () => {
  it('sees a member and is unchanged without one', () => {
    expect(lowestCeilingOverItem(room, item, { width: 0.4, depth: 0.4 })).toBe(2.7);
    expect(lowestCeilingOverItem({ ...room, ceilingMembers: [beam] }, item, { width: 0.4, depth: 0.4 })).toBeCloseTo(2.4);
  });
});
