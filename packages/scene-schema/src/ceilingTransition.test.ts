import { describe, expect, it } from 'vitest';
import { CeilingAreaSchema, CeilingFrameSchema, CeilingTransitionSchema, RoomDocumentSchema } from './index';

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

describe('ceiling transition schema (LV-5e)', () => {
  it('parses old areas and frames unchanged', () => {
    const area = { id: 'a', x: 1, z: 1, width: 1, depth: 1, elevation: 0.2 };
    const frame = { width: 0.4, elevation: 0.2 };
    const doc = RoomDocumentSchema.parse({ ...room, ceilingAreas: [area], ceilingFrame: frame });
    expect(doc.ceilingAreas[0]).toEqual(area);
    expect(doc.ceilingFrame).toEqual(frame);
  });

  it('round-trips transition on an area and on the frame', () => {
    const area = { id: 'a', x: 1, z: 1, width: 1, depth: 1, elevation: 0.2, transition: { kind: 'CHAMFER', run: 0.5 } };
    expect(CeilingAreaSchema.parse(area)).toEqual(area);
    const frame = { width: 0.4, elevation: 0.2, transition: { kind: 'FULL' } };
    expect(CeilingFrameSchema.parse(frame)).toEqual(frame);
  });

  it('rejects bad runs, unknown kinds and null (the API strips null before parsing)', () => {
    expect(CeilingTransitionSchema.safeParse({ kind: 'CHAMFER', run: 0 }).success).toBe(false);
    expect(CeilingTransitionSchema.safeParse({ kind: 'CHAMFER' }).success).toBe(false);
    expect(CeilingTransitionSchema.safeParse({ kind: 'ROUND' }).success).toBe(false);
    const area = { id: 'a', x: 1, z: 1, width: 1, depth: 1, elevation: 0.2 };
    expect(CeilingAreaSchema.safeParse({ ...area, transition: null }).success).toBe(false);
  });
});

describe('ceiling frame profile schema (LV-8d)', () => {
  const base = { width: 0.7, elevation: 0.2 };
  it('parses a frame without a profile unchanged (no profile key appears)', () => {
    const parsed = CeilingFrameSchema.parse(base);
    expect(parsed).toEqual(base);
    expect('profile' in parsed).toBe(false);
  });

  it('round-trips a profile, the salon and the double tray', () => {
    for (const profile of [
      [{ run: 0.4, drop: 0.2 }, { run: 0.3, drop: 0.2 }],
      [{ run: 0, drop: 0.25 }, { run: 0.3, drop: 0.25 }, { run: 0, drop: 0.12 }, { run: 0.3, drop: 0.12 }],
    ]) {
      const frame = { ...base, profile };
      expect(CeilingFrameSchema.parse(frame)).toEqual(frame);
      expect(RoomDocumentSchema.parse({ ...room, ceilingFrame: frame }).ceilingFrame).toEqual(frame);
    }
  });

  it('is permissive on purpose: no cap on the entry count, empty and all-zero profiles parse (the validator decides)', () => {
    const many = Array.from({ length: 20 }, () => ({ run: 0.1, drop: 0.1 }));
    expect(CeilingFrameSchema.safeParse({ ...base, profile: many }).success).toBe(true);
    expect(CeilingFrameSchema.safeParse({ ...base, profile: [] }).success).toBe(true);
    expect(CeilingFrameSchema.safeParse({ ...base, profile: [{ run: 0, drop: 0 }] }).success).toBe(true);
    // A frame with a profile and a transition parses too; WITH_TRANSITION is a validator reason.
    expect(CeilingFrameSchema.safeParse({ ...base, profile: [{ run: 0.3, drop: 0.2 }], transition: { kind: 'FULL' } }).success).toBe(true);
  });

  it('bounds the numbers: finite and >= 0; both keys required; null is not a profile', () => {
    for (const bad of [
      [{ run: -0.1, drop: 0.2 }],
      [{ run: 0.1, drop: -0.2 }],
      [{ run: Number.NaN, drop: 0.2 }],
      [{ run: 0.1, drop: Number.POSITIVE_INFINITY }],
      [{ run: 0.1 }],
      [{ drop: 0.1 }],
      [{ run: '0.1', drop: 0.2 }],
      [null],
    ])
      expect(CeilingFrameSchema.safeParse({ ...base, profile: bad }).success, JSON.stringify(bad)).toBe(false);
    expect(CeilingFrameSchema.safeParse({ ...base, profile: null }).success).toBe(false); // the API strips null before parsing
  });

  it('entries are loose objects (rev 2 §10.1): unknown keys are kept', () => {
    const parsed = CeilingFrameSchema.parse({ ...base, profile: [{ run: 0.1, drop: 0.2, extra: 1 }] });
    expect(parsed.profile).toEqual([{ run: 0.1, drop: 0.2, extra: 1 }]);
  });
});

describe('slab thickness schema (LV-8d-3)', () => {
  const area = { id: 'a', x: 1, z: 1, width: 1, depth: 1, elevation: 0.3 };
  const base = { width: 0.57, elevation: 0.2 };
  const cove = [{ run: 0, drop: 0.2 }, { run: 0.5, drop: 0.2 }, { run: 0.07, drop: 0.2, thickness: 0.03 }];

  it('absent thickness changes nothing: no key appears on an area, a frame or a profile entry', () => {
    expect('thickness' in CeilingAreaSchema.parse(area)).toBe(false);
    expect('thickness' in CeilingFrameSchema.parse({ ...base, profile: [{ run: 0.3, drop: 0.2 }] }).profile![0]!).toBe(false);
  });

  it('round-trips a positive finite thickness on an area (any value: the range is a validator check) and on a profile entry', () => {
    for (const thickness of [0.05, 0.001, 0.5, 5]) expect(CeilingAreaSchema.parse({ ...area, thickness })).toEqual({ ...area, thickness });
    const frame = { ...base, profile: cove };
    expect(CeilingFrameSchema.parse(frame)).toEqual(frame);
    expect(RoomDocumentSchema.parse({ ...room, ceilingFrame: frame, ceilingAreas: [{ ...area, thickness: 0.05 }] }).ceilingFrame).toEqual(frame);
  });

  it('rejects zero, negative, non-finite, text and null (the API strips a null before parsing)', () => {
    for (const thickness of [0, -0.05, Number.NaN, Number.POSITIVE_INFINITY, '0.05', null, {}]) {
      expect(CeilingAreaSchema.safeParse({ ...area, thickness }).success, String(thickness)).toBe(false);
      expect(CeilingFrameSchema.safeParse({ ...base, profile: [{ run: 0.3, drop: 0.2, thickness }] }).success, String(thickness)).toBe(false);
    }
  });
});
