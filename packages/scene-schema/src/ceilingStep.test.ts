import { describe, expect, it } from 'vitest';
import { CeilingAreaSchema, CeilingSplitSchema, RaisedAreaSchema, RoomDocumentSchema } from './index';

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

describe('ceiling step schema (LV-5c)', () => {
  it('parses old documents unchanged', () => {
    const area = { id: 'a', x: 1, z: 1, width: 1, depth: 1, elevation: 0.2 };
    const parsed = RoomDocumentSchema.parse({ ...room, raisedAreas: [area], ceilingAreas: [area] });
    expect(parsed.ceilingAreas[0]).toEqual(area);
    expect(parsed.raisedAreas[0]).toEqual(area);
    expect(RoomDocumentSchema.parse(room).ceilingAreas).toEqual([]);
  });

  it('round-trips polygon and split', () => {
    const area = {
      id: 'step',
      x: 0,
      z: 0,
      width: 4,
      depth: 3,
      elevation: 0.3,
      polygon: [
        [0, 0],
        [4, 3],
        [0, 3],
      ],
      split: { a: [0, 0], b: [4, 3], side: -1 },
    };
    expect(CeilingAreaSchema.parse(area)).toEqual(area);
    expect(RoomDocumentSchema.parse({ ...room, ceilingAreas: [area] }).ceilingAreas[0]).toEqual(area);
  });

  it('bounds the polygon and the split side', () => {
    const base = { id: 'a', x: 0, z: 0, width: 1, depth: 1, elevation: 0.2 };
    expect(
      CeilingAreaSchema.safeParse({ ...base, polygon: [[0, 0], [1, 0]] }).success,
    ).toBe(false);
    expect(
      CeilingAreaSchema.safeParse({
        ...base,
        polygon: Array.from({ length: 65 }, (_, i) => [i, i % 2]),
      }).success,
    ).toBe(false);
    expect(CeilingSplitSchema.safeParse({ a: [0, 0], b: [1, 1], side: 0 }).success).toBe(false);
    expect(CeilingSplitSchema.safeParse({ a: [0, 0], b: [1, 1], side: 2 }).success).toBe(false);
  });

  it('accepts split on raised areas since LV-4m', () => {
    const parsed = RaisedAreaSchema.parse({
      id: 'r',
      x: 0,
      z: 0,
      width: 1,
      depth: 1,
      elevation: 0.2,
      split: { a: [0, 0], b: [1, 1], side: 1 },
    });
    expect(parsed.split).toEqual({ a: [0, 0], b: [1, 1], side: 1 });
  });
});
