import { describe, expect, it } from 'vitest';
import { CeilingAreaSchema, RaisedAreaSchema, RoomDocumentSchema } from './index';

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
const base = { id: 'a', x: 0, z: 0, width: 2, depth: 2, elevation: 0.15 };
const split = { a: [1, 0] as [number, number], b: [1, 3] as [number, number], side: 1 as const };

describe('LV-8a area shape fields (permissive)', () => {
  it('parses documents without the new fields unchanged', () => {
    const parsed = RoomDocumentSchema.parse({ ...room, raisedAreas: [base], ceilingAreas: [base] });
    expect(parsed.raisedAreas[0]).toEqual(base);
    expect(parsed.ceilingAreas[0]).toEqual(base);
  });

  it('round-trips bandSplit, holes, groupId and preset on a raised area', () => {
    const area = {
      ...base,
      bandSplit: { first: split, second: { a: [2, 0] as [number, number], b: [2, 3] as [number, number], side: -1 as const } },
      holes: [[[0.5, 0.5], [1, 0.5], [1, 1]] as [number, number][]],
      groupId: 'g1',
      preset: { kind: 'SOMETHING_NEW', params: { n: 3, label: 'x', anchor: [1, 2] as [number, number] } },
    };
    expect(RaisedAreaSchema.parse(area)).toEqual(area);
    expect(CeilingAreaSchema.parse(area)).toEqual(area);
  });

  it('keeps polygon at 64 vertices but does not cap holes, hole vertices or preset size in zod', () => {
    const ring = (n: number) => Array.from({ length: n }, (_, i) => [Math.cos(i), Math.sin(i)] as [number, number]);
    expect(RaisedAreaSchema.safeParse({ ...base, polygon: ring(65) }).success).toBe(false);
    const wide = {
      ...base,
      holes: Array.from({ length: 20 }, () => ring(40)),
      groupId: 'not a valid id!!',
      preset: { kind: 'lowercase-unknown', params: Object.fromEntries(Array.from({ length: 40 }, (_, i) => [`p${i}`, i])) },
    };
    expect(RaisedAreaSchema.safeParse(wide).success).toBe(true);
  });

  it('a preset with a boolean or nested param parses (types are a validator check)', () => {
    const area = { ...base, groupId: 'g', preset: { kind: 'NEWER', params: { flag: true, nested: { a: [1, 2] }, list: [1, 2, 3] } } };
    expect(RaisedAreaSchema.safeParse(area).success).toBe(true);
    expect(CeilingAreaSchema.safeParse(area).success).toBe(true);
  });

  it('rejects null for the new keys (the API strips null before parsing)', () => {
    expect(RaisedAreaSchema.safeParse({ ...base, groupId: null }).success).toBe(false);
    expect(RaisedAreaSchema.safeParse({ ...base, preset: null }).success).toBe(false);
    expect(RaisedAreaSchema.safeParse({ ...base, bandSplit: null }).success).toBe(false);
    expect(RaisedAreaSchema.safeParse({ ...base, holes: null }).success).toBe(false);
  });
});

describe('LV-3s area origin', () => {
  const origin = { source: 'SCAN', confidence: 'LOW', scanElevation: 0.3, analysis: 'lv2-1' } as const;
  it('accepts a valid origin on raised areas, ceiling areas and the frame, and stays absent when absent', () => {
    expect(RaisedAreaSchema.parse({ ...base, origin }).origin).toEqual(origin);
    expect(CeilingAreaSchema.parse({ ...base, origin: { source: 'USER' } }).origin).toEqual({ source: 'USER' });
    expect(CeilingAreaSchema.parse(base)).not.toHaveProperty('origin');
    const doc = RoomDocumentSchema.parse({ ...room, ceilingFrame: { width: 0.3, elevation: 0.1, origin } });
    expect(doc.ceilingFrame?.origin).toEqual(origin);
    expect(RoomDocumentSchema.parse({ ...room, ceilingFrame: { width: 0.3, elevation: 0.1 } }).ceilingFrame).not.toHaveProperty('origin');
  });
  it('rejects a bad source, confidence, out-of-range scanElevation and a bad analysis', () => {
    for (const bad of [
      { source: 'CLOUD' },
      { source: 'SCAN', confidence: 'HUGE' },
      { source: 'SCAN', scanElevation: 5.1 },
      { source: 'SCAN', scanElevation: -5.1 },
      { source: 'SCAN', scanElevation: Number.NaN },
      { source: 'SCAN', analysis: 'LV2' },
      { source: 'SCAN', analysis: '' },
      { source: 'SCAN', analysis: 'a'.repeat(25) },
      {},
    ]) {
      expect(RaisedAreaSchema.safeParse({ ...base, origin: bad }).success, JSON.stringify(bad)).toBe(false);
    }
    expect(RoomDocumentSchema.safeParse({ ...room, ceilingFrame: { width: 0.3, elevation: 0.1, origin: { source: 'X' } } }).success).toBe(false);
  });
});
