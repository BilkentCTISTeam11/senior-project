import { describe, expect, it } from 'vitest';
import { ceilingFaces, ceilingHolePlanes, extrudeRoom } from '@keyif/scene-engine';
import { emptyScene, type CeilingFrame, type FrameStep, type PlacedItem, type RoomDocument } from '@keyif/scene-schema';
import { frameTopDraw } from './frameTopDraw';

/** LV-8d §10.14: a recess hole on `frame:k` replaces only the tops with ring k; the legacy key `frame` keeps replacing all of them. */
const step = (run: number, drop: number): FrameStep => ({ run, drop });
const frameOf = (profile: FrameStep[]): CeilingFrame => ({ width: profile.reduce((s, e) => s + e.run, 0), elevation: Math.max(...profile.map((e) => e.drop)), profile });
const room = (frame: CeilingFrame): RoomDocument => ({
  schemaVersion: 1, source: 'CONFIGURATOR_RECT', originClass: 'C', floorPolygon: [[0, 0], [8, 0], [8, 8], [0, 8]], ceilingHeight: 3,
  openings: [], capturedObjects: [], raisedAreas: [], ceilingAreas: [], ceilingFrame: frame,
}) as RoomDocument;
const spot = {
  productId: 'rec', width: 0.1, depth: 0.1, height: 0.068, anchorType: 'CEILING' as const, allowedAnchors: ['CEILING' as const], fixtureType: 'SPOT' as const,
  resolvedRecessDepth: 0.065, recessEligible: true, recessShape: 'CIRCLE' as const, recessPlacementReason: null,
};
const guest = (id: string, x: number, z: number): PlacedItem => ({ id, productId: 'rec', variantId: null, assetVersion: 1, anchor: 'CEILING', position: { x, y: 2.9, z }, rotationY: 0, origin: 'MANUAL' });
const feed = (r: RoomDocument, x: number, z: number) => ceilingHolePlanes(r, { ...emptyScene('r'), items: [guest('a', x, z)] }, new Map([['rec', spot]]));

describe('frameTopDraw', () => {
  const SALON = frameOf([step(0.4, 0.2), step(0.8, 0.2)]);
  it('a spot on the flat ledge of the salon profile cuts only band 1: the slope band keeps its four tops, the risers are not touched', () => {
    const r = room(SALON);
    const tops = extrudeRoom(r).ceilingFrameTops;
    expect(tops.map((t) => t.ring)).toEqual([0, 0, 0, 0, 1, 1, 1, 1]);
    const planes = feed(r, 0.8, 4);
    expect([...planes.keys()]).toEqual(['frame:1']);
    const geos = tops.map((_, i) => `top${i}`);
    const draw = frameTopDraw(tops, geos, new Map([['frame:1', 'cut1']]));
    expect(draw.map((d) => d.geo)).toEqual(['top0', 'top1', 'top2', 'top3', 'cut1']); // the four ring-0 slope tops stay; the ring-1 tops are one cut mesh
    expect(draw.map((d) => d.key)).toEqual(['ceiling-frame-top-0', 'ceiling-frame-top-1', 'ceiling-frame-top-2', 'ceiling-frame-top-3', 'ceiling-frame-top-hole-1']);
    // the slope band really is the sloped one
    expect(ceilingFaces(r).filter((f) => f.ring === 0).every((f) => f.kind === 'SLOPE')).toBe(true);
    expect(extrudeRoom(r).ceilingFrameRisers.length).toBeGreaterThan(0); // untouched by the draw list (separate array)
  });

  it('two holes in different bands replace each band once; a band without a hole keeps its tops', () => {
    const r = room(frameOf([step(0, 0.25), step(0.3, 0.25), step(0, 0.12), step(0.3, 0.12)]));
    const tops = extrudeRoom(r).ceilingFrameTops;
    expect(tops.map((t) => t.ring)).toEqual([1, 1, 1, 1, 3, 3, 3, 3]);
    const draw = frameTopDraw(tops, tops.map((_, i) => `top${i}`), new Map([['frame:1', 'cut1'], ['frame:3', 'cut3']]));
    expect(draw.map((d) => d.geo)).toEqual(['cut1', 'cut3']);
    const only3 = frameTopDraw(tops, tops.map((_, i) => `top${i}`), new Map([['frame:3', 'cut3']]));
    expect(only3.map((d) => d.geo)).toEqual(['top0', 'top1', 'top2', 'top3', 'cut3']);
  });

  it('no hole: every top is drawn in order with the keys of today', () => {
    const tops = extrudeRoom(room(SALON)).ceilingFrameTops;
    const draw = frameTopDraw(tops, tops.map((_, i) => i), new Map());
    expect(draw.map((d) => d.geo)).toEqual([0, 1, 2, 3, 4, 5, 6, 7]);
    expect(draw.map((d) => d.key)).toEqual(tops.map((_, i) => `ceiling-frame-top-${i}`));
  });

  it('legacy frame: the key `frame` replaces all the tops with one mesh, as before (a hole on a legacy chamfer frame is pinned)', () => {
    const legacy = room({ width: 0.5, elevation: 0.2, transition: { kind: 'CHAMFER', run: 0.25 } });
    const tops = extrudeRoom(legacy).ceilingFrameTops;
    expect(tops.every((t) => !('ring' in t))).toBe(true);
    const planes = feed(legacy, 0.12, 4);
    expect([...planes.keys()]).toEqual(['frame']);
    const draw = frameTopDraw(tops, tops.map((_, i) => `top${i}`), new Map([['frame', 'cutAll']]));
    expect(draw).toEqual([{ key: 'ceiling-frame-top-holes', geo: 'cutAll', index: 0 }]);
    expect(frameTopDraw(tops, tops.map((_, i) => `top${i}`), new Map()).map((d) => d.geo)).toEqual(tops.map((_, i) => `top${i}`));
  });

  it('a hole on an area or the flat plane never touches the frame tops', () => {
    const tops = extrudeRoom(room(SALON)).ceilingFrameTops;
    const geos = tops.map((_, i) => i);
    expect(frameTopDraw(tops, geos, new Map([['flat', 99], ['area:0', 98]])).map((d) => d.geo)).toEqual(geos);
  });
});
