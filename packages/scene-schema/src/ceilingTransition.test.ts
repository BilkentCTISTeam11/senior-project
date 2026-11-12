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
