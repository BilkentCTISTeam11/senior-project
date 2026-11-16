import { describe, expect, it } from 'vitest';
import { RoomType } from '../generated/prisma/client';
import { RoomTypeSchema } from '@keyif/scene-schema';
import { catalogRoomType } from './catalog-room-type';
import { candidateSlotFor } from '../ai/propose/pipeline';

describe('P3-2m catalogue room type', () => {
  it('TERRACE and GARDEN map to OUTDOOR, ENTRANCE to HALLWAY (review L3); every other type is unchanged', () => {
    expect(catalogRoomType('TERRACE')).toBe('OUTDOOR');
    expect(catalogRoomType('GARDEN')).toBe('OUTDOOR');
    expect(catalogRoomType('ENTRANCE')).toBe('HALLWAY');
    for (const t of Object.values(RoomType).filter((x) => x !== 'TERRACE' && x !== 'GARDEN' && x !== 'ENTRANCE')) expect(catalogRoomType(t)).toBe(t);
  });

  it('the Prisma enum and the scene-schema enum agree on the new values', () => {
    expect([...Object.values(RoomType)].sort()).toEqual([...RoomTypeSchema.options].sort());
    for (const t of ['ENTRANCE', 'TERRACE', 'GARDEN'] as const) expect(Object.values(RoomType)).toContain(t);
  });

  it('candidateSlotFor maps an outdoor space type before the category filter', () => {
    const slot = { slotId: 's', category: 'bank', kind: 'OBJECT' } as Parameters<typeof candidateSlotFor>[0];
    const room = {} as Parameters<typeof candidateSlotFor>[2];
    const budget = { slotBudget: 10_000, unitBudget: 10_000 };
    for (const t of ['TERRACE', 'GARDEN'] as const) {
      expect(candidateSlotFor(slot, budget, room, t as never).roomType).toBe('OUTDOOR');
    }
    expect(candidateSlotFor(slot, budget, room, 'ENTRANCE').roomType).toBe('HALLWAY');
    expect(candidateSlotFor(slot, budget, room, 'LIVING').roomType).toBe('LIVING');
    expect(candidateSlotFor(slot, budget, room, undefined).roomType).toBeUndefined();
  });
});
