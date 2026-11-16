import { describe, expect, it } from 'vitest';
import { RoomDocumentSchema, WALL_NICHE_MAX, WALL_THICKNESS_DEFAULT, WALL_THICKNESS_MAX, WALL_THICKNESS_MIN } from './index';

const room = {
  schemaVersion: 1,
  source: 'CONFIGURATOR_RECT',
  originClass: 'C',
  floorPolygon: [
    [0, 0],
    [4, 0],
    [4, 3],
    [0, 3],
  ],
  ceilingHeight: 2.7,
};
const walls = (...ids: string[]) => ids.map((id) => ({ id }));

describe('room wall ids (CV3-01a)', () => {
  it('leaves walls absent on older documents', () => {
    const parsed = RoomDocumentSchema.parse(room);
    expect('walls' in parsed).toBe(false);
  });

  it('keeps one id per polygon edge', () => {
    const ids = walls('a', 'b-2', 'C_3', '7f0c2a1e-4b3d-4c55-9a0e-0b1f2c3d4e5f');
    expect(RoomDocumentSchema.parse({ ...room, walls: ids }).walls).toEqual(ids);
  });

  it('rejects a length that differs from the edge count', () => {
    expect(RoomDocumentSchema.safeParse({ ...room, walls: walls('a', 'b', 'c') }).success).toBe(
      false,
    );
    expect(
      RoomDocumentSchema.safeParse({ ...room, walls: walls('a', 'b', 'c', 'd', 'e') }).success,
    ).toBe(false);
    expect(RoomDocumentSchema.safeParse({ ...room, walls: [] }).success).toBe(false);
  });

  it('rejects repeated ids', () => {
    const result = RoomDocumentSchema.safeParse({ ...room, walls: walls('a', 'b', 'a', 'd') });
    expect(result.success).toBe(false);
    expect(result.error?.issues[0]?.path).toEqual(['walls', 2, 'id']);
  });

  it.each(['', 'x'.repeat(65), 'a b', 'a/b', 'ü', '__proto__.x'])('rejects the id %j', (id) => {
    expect(RoomDocumentSchema.safeParse({ ...room, walls: walls(id, 'b', 'c', 'd') }).success).toBe(
      false,
    );
  });

  it('accepts a 64-character id', () => {
    expect(
      RoomDocumentSchema.safeParse({ ...room, walls: walls('x'.repeat(64), 'b', 'c', 'd') })
        .success,
    ).toBe(true);
  });
});

describe('wall thickness (LV-8k)', () => {
  const thick = (thickness: unknown) => RoomDocumentSchema.safeParse({ ...room, walls: [{ id: 'a', thickness }, { id: 'b' }, { id: 'c' }, { id: 'd' }] });
  it('an optional finite positive number, parsed leniently (the range is not a schema rule); absent stays absent', () => {
    for (const ok of [0.1, 0.25, 0.6, 0.8, 3]) expect(thick(ok).success).toBe(true);
    expect(thick(0.25).data?.walls?.[0]).toEqual({ id: 'a', thickness: 0.25 });
    expect(RoomDocumentSchema.parse({ ...room, walls: walls('a', 'b', 'c', 'd') }).walls?.[1]).not.toHaveProperty('thickness');
  });
  it('rejects zero, negatives, NaN, Infinity and strings', () => {
    for (const bad of [0, -0.1, NaN, Infinity, '0.25', null]) expect(thick(bad).success).toBe(false);
  });
  it('the constants of the range', () => {
    expect([WALL_THICKNESS_DEFAULT, WALL_THICKNESS_MIN, WALL_THICKNESS_MAX, WALL_NICHE_MAX]).toEqual([0.1, 0.1, 0.6, 0.25]);
  });
});
