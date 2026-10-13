import { describe, expect, it } from 'vitest';
import { ColorHexSchema, isColorHex, RoomDocumentSchema } from './index';
const legacy = { schemaVersion: 1, source: 'CAPTURE', originClass: 'A', floorPolygon: [[0, 0], [4, 0], [4, 3], [0, 3]], ceilingHeight: 2.7 };
describe('capture colours', () => {
  it('requires lowercase six-digit sRGB', () => {
    expect(ColorHexSchema.parse('#aabbcc')).toBe('#aabbcc');
    for (const value of ['#AABBCC', '#fff', '#aabbccff', 'aabbcc', null, 4, '#aabbcc\n']) expect(isColorHex(value)).toBe(false);
  });
  it('keeps legacy documents and enforces unique polygon edge indices', () => {
    const before = RoomDocumentSchema.parse(legacy);
    expect(before).not.toHaveProperty('surfaceColors');
    expect(RoomDocumentSchema.parse(before)).toEqual(before);
    expect(RoomDocumentSchema.parse({ ...legacy, surfaceColors: { floor: '#123456' } }).surfaceColors).toEqual({ floor: '#123456' });
    for (const walls of [[{ wallIndex: 4, colorHex: '#123456' }], [{ wallIndex: 0, colorHex: '#123456' }, { wallIndex: 0, colorHex: '#ffffff' }]]) {
      expect(RoomDocumentSchema.safeParse({ ...legacy, surfaceColors: { walls } }).success).toBe(false);
    }
  });
});
