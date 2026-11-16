import { describe, expect, it } from 'vitest';
import { CaptureQualitySchema, CapturedObjectSchema, RoomDocumentSchema, retypeCapturedObject } from './index';

const quality = { v: 1, score: 0.82, n: 14, size: { w: 'MEASURED', h: 'CLAMPED', d: 'DEFAULT' }, facing: 'NONE' } as const;
const base = { id: 'd1', category: 'decor.plant', source: 'DETECTOR', anchor: 'FLOOR', width: 0.5, depth: 0.5, height: 1, position: { x: 1, y: 0, z: 1 }, rotationY: 0 };

describe('captureQuality v1 (M9-7b S2)', () => {
  it('parses a well-formed value and keeps its members', () => {
    expect(CapturedObjectSchema.parse({ ...base, captureQuality: quality }).captureQuality).toEqual(quality);
    expect(CaptureQualitySchema.parse({ ...quality, preSnap: { baseYM: 0.4 }, fragment: true, tier: 'LOW', box: 'RAY', baseYM: 0.1 })).toMatchObject({ fragment: true, tier: 'LOW' });
  });
  it('is not strict: an unknown member of a v1 value is ignored, not an error', () => {
    expect(CapturedObjectSchema.parse({ ...base, captureQuality: { ...quality, futureField: 7 } }).captureQuality).toEqual(quality);
  });
  it('a future version or any malformed value parses to undefined and NEVER fails the object or the room', () => {
    for (const bad of [{ ...quality, v: 2 }, { ...quality, score: 3 }, { ...quality, n: 0 }, { ...quality, size: { w: 'GUESS', h: 'CLAMPED', d: 'DEFAULT' } }, { v: 1 }, 'x', 7, null, []]) {
      const object = CapturedObjectSchema.safeParse({ ...base, captureQuality: bad });
      expect(object.success, JSON.stringify(bad)).toBe(true);
      expect(object.success && object.data.captureQuality, JSON.stringify(bad)).toBeUndefined();
    }
    const room = RoomDocumentSchema.safeParse({ schemaVersion: 1, source: 'CAPTURE', originClass: 'A', floorPolygon: [[0, 0], [4, 0], [4, 3], [0, 3]], ceilingHeight: 2.6, capturedObjects: [{ ...base, captureQuality: { v: 9 } }, { ...base, id: 'd2', captureQuality: quality }] });
    expect(room.success).toBe(true);
    expect(room.success && room.data.capturedObjects.map((o) => o.captureQuality?.v)).toEqual([undefined, 1]);
  });
  it('a retype deletes it: the quality describes the box as the detector saw it, as the old type', () => {
    const object = CapturedObjectSchema.parse({ ...base, captureQuality: quality });
    const next = retypeCapturedObject(object, 'seating.chair');
    expect(next.category).toBe('seating.chair');
    expect(next).not.toHaveProperty('captureQuality');
  });
});
