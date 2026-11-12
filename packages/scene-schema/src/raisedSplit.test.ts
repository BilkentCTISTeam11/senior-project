import { describe, expect, it } from 'vitest';
import { AreaSplitSchema, CeilingSplitSchema, RaisedAreaSchema, RoomDocumentSchema } from './index';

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

describe('raised side schema (LV-4m)', () => {
  it('keeps CeilingSplitSchema as the shared split schema', () => {
    expect(CeilingSplitSchema).toBe(AreaSplitSchema);
  });

  it('parses an old raised rectangle unchanged', () => {
    const area = { id: 'r', x: 1, z: 1, width: 1, depth: 1, elevation: 0.2 };
    const parsed = RoomDocumentSchema.parse({ ...room, raisedAreas: [area] });
    expect(parsed.raisedAreas[0]).toEqual(area);
  });

  it('round-trips split and polygon on a raised area', () => {
    const area = {
      id: 'side',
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
    expect(RaisedAreaSchema.parse(area)).toEqual(area);
    expect(RoomDocumentSchema.parse({ ...room, raisedAreas: [area] }).raisedAreas[0]).toEqual(area);
  });

  it('rejects a split with a bad side', () => {
    const area = { id: 's', x: 0, z: 0, width: 1, depth: 1, elevation: 0.2, split: { a: [0, 0], b: [1, 1], side: 0 } };
    expect(RaisedAreaSchema.safeParse(area).success).toBe(false);
  });
});
