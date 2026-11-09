import { describe, expect, it } from 'vitest';
import {
  type CeilingArea,
  type CeilingFrame,
  type RoomDocument,
  type SceneDocument,
  type Vec2,
  rectangularRoomPolygon,
} from '@keyif/scene-schema';
import { ceilingElevationAt } from './ceilingAreas';
import { ceilingFaces, faceHeightAt, minCeilingOverFootprint } from './ceilingSurface';
import { extrudeRoom, type MeshData } from './extrude';
import { footprintCorners } from './geometry';
import { captureChecks } from './captureChecks';
import { structureWarnings } from './structures';
import { pinnedHeight } from './mountRules';
import { validateScene, type ProductDims } from './validation';
import { reprojectWallItems } from './wallReproject';

const H = 2.7;
const rect: Vec2[] = [[0, 0], [5, 0], [5, 4], [0, 4]];
const room = { floorPolygon: rect, ceilingHeight: H };
const area = (over: Partial<CeilingArea> = {}): CeilingArea =>
  ({ id: 'a', x: 1, z: 1, width: 3, depth: 2, elevation: 0.4, ...over }) as CeilingArea;
const chamferArea = (run = 0.4): CeilingArea =>
  area({ transition: { kind: 'CHAMFER', run } });
const frame = (over: Partial<CeilingFrame> = {}): CeilingFrame =>
  ({ width: 0.6, elevation: 0.3, ...over }) as CeilingFrame;
const at = (areas: CeilingArea[], f: CeilingFrame | undefined, x: number, z: number) =>
  ceilingElevationAt({ ...room, ceilingAreas: areas, ceilingFrame: f }, x, z);
const rectCorners = (x0: number, z0: number, x1: number, z1: number): Vec2[] => [
  [x0, z0], [x1, z0], [x1, z1], [x0, z1],
];

const verts = (m: MeshData) =>
  Array.from({ length: m.positions.length / 3 }, (_, i) => [
    m.positions[i * 3]!, m.positions[i * 3 + 1]!, m.positions[i * 3 + 2]!,
  ] as [number, number, number]);
const polyArea = (p: readonly Vec2[]) =>
  Math.abs(p.reduce((s, [x1, z1], i) => s + x1 * p[(i + 1) % p.length]![1] - p[(i + 1) % p.length]![0] * z1, 0)) / 2;
const meshArea = (m: MeshData) => {
  const p = verts(m);
  let s = 0;
  for (let t = 0; t < m.indices.length; t += 3) {
    const [a, b, c] = [0, 1, 2].map((k) => p[m.indices[t + k]!]!) as [number[], number[], number[]];
    s += Math.abs((b[0]! - a[0]!) * (c[2]! - a[2]!) - (c[0]! - a[0]!) * (b[2]! - a[2]!)) / 2;
  }
  return s;
};

describe('ceilingFaces vs extrude', () => {
  const cases: [string, CeilingArea[], CeilingFrame | undefined][] = [
    ['legacy rect', [area()], undefined],
    ['chamfer', [chamferArea()], undefined],
    ['frame legacy', [], frame()],
    ['frame full', [], frame({ transition: { kind: 'FULL' } })],
    ['frame chamfer', [], frame({ transition: { kind: 'CHAMFER', run: 0.2 } })],
    [
      'full split',
      [area({ x: 0, z: 2, width: 5, depth: 2, polygon: [[0, 2], [5, 2], [5, 4], [0, 4]], split: { a: [0, 2], b: [5, 2], side: 1 }, transition: { kind: 'FULL' }, elevation: 0.3 })],
      undefined,
    ],
  ];
  it.each(cases)('each face matches its mesh (%s)', (_n, areas, f) => {
    const r = { ...room, ceilingAreas: areas, ceilingFrame: f };
    const faces = ceilingFaces(r);
    const g = extrudeRoom(r);
    const meshes = [...g.droppedCeilingTops, ...g.ceilingFrameTops];
    expect(meshes).toHaveLength(faces.length);
    // Areas first, then the frame; extrude pushes in the same order within each list.
    const ordered = [...faces.filter((x) => x.source === 'AREA'), ...faces.filter((x) => x.source === 'FRAME')];
    ordered.forEach((face, i) => {
      expect(meshArea(meshes[i]!)).toBeCloseTo(polyArea(face.outline), 4);
      const mv = verts(meshes[i]!);
      face.outline.forEach(([x, z], k) => {
        const v = mv.find((q) => Math.abs(q[0] - x) < 1e-6 && Math.abs(q[2] - z) < 1e-6);
        expect(v?.[1]).toBeCloseTo(face.y[k]!, 4);
      });
    });
  });
});

describe('ceilingElevationAt', () => {
  it('boundary points of a transition-free room keep the legacy inclusive test', () => {
    const a = area();
    expect(at([a], undefined, 1, 2)).toBeCloseTo(H - 0.4); // x == area.x
    expect(at([a], undefined, 4, 3)).toBeCloseTo(H - 0.4); // far corner
    expect(at([a], undefined, 0.999, 2)).toBe(H);
    const poly = area({ polygon: [[1, 1], [4, 1], [4, 3], [1, 3]] });
    expect(at([poly], undefined, 1, 2)).toBeCloseTo(H - 0.4);
  });

  it('area over frame gives the minimum, without and with a transition (behaviour change)', () => {
    // Area drop 0.1 overlaps the ring (drop 0.3) at the wall corner: the frame is lower there.
    const a = area({ x: 0.2, z: 0.2, width: 1, depth: 1, elevation: 0.1 });
    expect(at([a], frame(), 0.3, 0.3)).toBeCloseTo(H - 0.3);
    // Area drop 0.5 is lower than the ring: the area wins as before.
    const deep = area({ x: 0.2, z: 0.2, width: 1, depth: 1, elevation: 0.5 });
    expect(at([deep], frame(), 0.3, 0.3)).toBeCloseTo(H - 0.5);
    const ft = frame({ transition: { kind: 'FULL' } });
    // Ring FULL: height at distance d from the wall is H - 0.3 + 0.3 * d / 0.6.
    expect(at([a], ft, 0.3, 0.3)).toBeCloseTo(Math.min(H - 0.1, H - 0.3 + 0.3 * 0.3 / 0.6));
    expect(at([deep], ft, 0.3, 0.3)).toBeCloseTo(H - 0.5);
  });

  it('CHAMFER heights: h at the edge, h - e/2 mid slope, h - e in the flat', () => {
    const r = [chamferArea(0.4)];
    expect(at(r, undefined, 1, 2)).toBeCloseTo(H);
    expect(at(r, undefined, 1.2, 2)).toBeCloseTo(H - 0.2);
    expect(at(r, undefined, 2.5, 2)).toBeCloseTo(H - 0.4);
    expect(at(r, undefined, 0.5, 2)).toBe(H);
  });

  it('FULL split: linear along the normal, lowest at the far vertex', () => {
    const a = area({ x: 0, z: 2, width: 5, depth: 2, polygon: [[0, 2], [5, 2], [5, 4], [0, 4]], split: { a: [0, 2], b: [5, 2], side: 1 }, transition: { kind: 'FULL' }, elevation: 0.3 });
    expect(at([a], undefined, 2, 2)).toBeCloseTo(H);
    expect(at([a], undefined, 2, 3)).toBeCloseTo(H - 0.15);
    expect(at([a], undefined, 2, 4)).toBeCloseTo(H - 0.3);
    expect(at([a], undefined, 2, 1)).toBe(H);
  });

  it('frame FULL and CHAMFER ring heights; the open centre stays at h', () => {
    const full = frame({ transition: { kind: 'FULL' } });
    expect(at([], full, 2.5, 0)).toBeCloseTo(H - 0.3);
    expect(at([], full, 2.5, 0.3)).toBeCloseTo(H - 0.15);
    expect(at([], full, 2.5, 2)).toBe(H);
    const ch = frame({ transition: { kind: 'CHAMFER', run: 0.2 } });
    expect(at([], ch, 2.5, 0.2)).toBeCloseTo(H - 0.3); // flat part of the ring (0..0.4)
    expect(at([], ch, 2.5, 0.5)).toBeCloseTo(H - 0.15); // mid slope (0.4..0.6)
    expect(at([], ch, 2.5, 2)).toBe(H);
  });
});

describe('minCeilingOverFootprint', () => {
  it('a long thin footprint across a chamfer kink with every corner on the slope gives h - e', () => {
    const r = { ...room, ceilingAreas: [chamferArea(0.4)] };
    const thin = rectCorners(1.2, 1.99, 3.8, 2.01);
    // Both ends sit on the slope bands, neither corner reaches h - e.
    for (const [x, z] of thin) expect(ceilingElevationAt(r, x, z)).toBeGreaterThan(H - 0.4 + 1e-3);
    expect(minCeilingOverFootprint(r, thin)).toBeCloseTo(H - 0.4);
  });

  it('a footprint straddling a thin flat area with every corner and the centre outside it is caught (behaviour change)', () => {
    const r = { ...room, ceilingAreas: [area({ x: 1.9, z: 1.2, width: 0.2, depth: 0.1, elevation: 0.5 })] };
    const fp = rectCorners(1.5, 1, 2.5, 2);
    for (const [x, z] of [...fp, [2, 1.5] as Vec2]) expect(ceilingElevationAt(r, x, z)).toBe(H);
    expect(minCeilingOverFootprint(r, fp)).toBeCloseTo(H - 0.5);
  });

  it('is h when the footprint touches no face', () => {
    const r = { ...room, ceilingAreas: [area()] };
    expect(minCeilingOverFootprint(r, rectCorners(0, 0, 0.5, 0.5))).toBe(H);
    expect(minCeilingOverFootprint(r, rectCorners(0.5, 3.5, 1, 4))).toBe(H);
  });

  it('a face that only touches the footprint (flush against a step) still counts', () => {
    const r = { ...room, ceilingAreas: [area({ x: 1, z: 1, width: 2, depth: 1.5, elevation: 0.3 })] };
    // Item edge at x = 3 touches the area edge x = 3; a shared edge, no overlap area.
    expect(minCeilingOverFootprint(r, rectCorners(3, 1.5, 4, 2.5))).toBeCloseTo(2.4);
    // Footprint wider than the shared edge: the contact is found through the face vertices.
    expect(minCeilingOverFootprint(r, rectCorners(3, 0.5, 4, 3.5))).toBeCloseTo(2.4);
    // Just clear of it.
    expect(minCeilingOverFootprint(r, rectCorners(3.01, 1.5, 4, 2.5))).toBe(H);
    // Matches the boundary-inclusive point test.
    expect(ceilingElevationAt(r, 3, 2)).toBeCloseTo(2.4);
  });

  it('handles a concave face (an L-shaped dropped polygon)', () => {
    const L: Vec2[] = [[1, 1], [4, 1], [4, 2], [2, 2], [2, 3], [1, 3]];
    const r = { ...room, ceilingAreas: [area({ polygon: L })] };
    // The notch (3, 2.5) is outside the L: the footprint lies wholly in it.
    expect(minCeilingOverFootprint(r, rectCorners(2.6, 2.4, 3.4, 2.9))).toBe(H);
    // Reaching into the arm of the L lowers it.
    expect(minCeilingOverFootprint(r, rectCorners(2.6, 1.5, 3.4, 2.9))).toBeCloseTo(H - 0.4);
  });

  it('under a ring slope: the lowest point is at the wall, not the centre', () => {
    const r = { ...room, ceilingAreas: [], ceilingFrame: frame({ transition: { kind: 'FULL' } }) };
    expect(minCeilingOverFootprint(r, rectCorners(0.1, 1, 0.5, 2))).toBeCloseTo(H - 0.3 + 0.3 * 0.1 / 0.6);
    const faces = ceilingFaces(r);
    expect(faces.every((f) => f.source === 'FRAME' && f.kind === 'SLOPE')).toBe(true);
    expect(faceHeightAt(faces[0]!, 2.5, 0.3)).toBeCloseTo(H - 0.15);
  });
});

describe('readers use the footprint minimum', () => {
  const fullFrame = frame({ transition: { kind: 'FULL' } });
  const mk = (extra: Partial<RoomDocument>): RoomDocument => ({
    schemaVersion: 1,
    source: 'CONFIGURATOR_RECT',
    originClass: 'C',
    floorPolygon: rectangularRoomPolygon(4, 3),
    ceilingHeight: H,
    openings: [],
    capturedObjects: [],
    raisedAreas: [],
    ceilingAreas: [],
    ...extra,
  });
  const scene = (items: SceneDocument['items']): SceneDocument => ({
    schemaVersion: 1,
    roomId: 'r',
    items,
    floor: { key: 'floor/oak-light' },
    defaultWall: { key: 'wall/paint-white' },
    walls: [],
    lighting: { preset: 'DAYLIGHT', fixtureItemId: null },
  });
  const placed = (id: string, productId: string, x: number, z: number, anchor: 'FLOOR' | 'CEILING' | 'WALL' = 'FLOOR', y = 0) => ({
    id, productId, variantId: null, assetVersion: 1, position: { x, y, z }, rotationY: 0, anchor, origin: 'MANUAL' as const,
  });
  const products = (h: number, w = 0.4, d = 0.4) =>
    new Map<string, ProductDims>([['p', { productId: 'p', width: w, depth: d, height: h, anchorType: 'FLOOR' }]]);

  it('validation: an item under a ring slope is blocked by its lowest footprint point', () => {
    const slope = mk({ ceilingFrame: fullFrame });
    // Footprint x 0.1..0.5: the ceiling is 2.45 at x = 0.1, 2.55 at the centre; 2.5 m tall does not fit.
    const tall = validateScene(slope, scene([placed('i', 'p', 0.3, 1.5)]), products(2.5), { skipWalkway: true });
    expect(tall.issues).toContainEqual(expect.objectContaining({ code: 'VERTICAL_BOUNDARY', severity: 'BLOCK' }));
    const fits = validateScene(slope, scene([placed('i', 'p', 0.3, 1.5)]), products(2.4), { skipWalkway: true });
    expect(fits.issues.map((i) => i.code)).not.toContain('VERTICAL_BOUNDARY');
  });

  it('validation: a footprint straddling a thin step with every sample outside it is now blocked (behaviour change)', () => {
    const thin = mk({ ceilingAreas: [area({ x: 1.9, z: 1.2, width: 0.2, depth: 0.1, elevation: 0.5 })] });
    const out = validateScene(thin, scene([placed('i', 'p', 2, 1.5)]), products(2.3, 1, 1), { skipWalkway: true });
    expect(out.issues).toContainEqual(expect.objectContaining({ code: 'VERTICAL_BOUNDARY', severity: 'BLOCK' }));
  });

  it('mountRules: a ceiling item is held to the lowest ceiling under its footprint', () => {
    const slope = mk({ ceilingFrame: fullFrame });
    const product = { width: 0.4, depth: 0.4, height: 0.1, fixtureType: 'SPOT' };
    const y = pinnedHeight(slope, placed('c', 'p', 0.3, 1.5, 'CEILING'), product);
    expect(y).toBeCloseTo(H - 0.3 + 0.3 * 0.1 / 0.6 - 0.1);
  });

  it('wallReproject: a wall item is clamped under the lowest ceiling of its footprint', () => {
    const flat = mk({});
    const slope = mk({ ceilingFrame: fullFrame });
    const dims = new Map<string, ProductDims>([
      ['p', { productId: 'p', width: 0.5, depth: 0.1, height: 2.2, anchorType: 'WALL' }],
    ]);
    // On wall 0 (z = 0..0.1 footprint) the ring is lowest (2.4) at the wall.
    const item = { ...placed('w', 'p', 2, 0.05, 'WALL', 0.3), wallIndex: 0 };
    const out = reprojectWallItems(flat, slope, scene([item]), dims);
    expect(out.items[0]!.position.y).toBeCloseTo(H - 0.3 - 2.2, 6);
  });
});

describe('footprint helper sanity', () => {
  it('matches footprintCorners input', () => {
    const c = footprintCorners({ cx: 2, cz: 2, width: 1, depth: 1, rotationY: 0 });
    expect(minCeilingOverFootprint({ ...room, ceilingAreas: [] }, c)).toBe(H);
  });
});

describe('frame with no open centre', () => {
  it('lowers the whole room, in both paths and the footprint minimum, and extrude draws no ring', () => {
    const wide = frame({ width: 3, elevation: 0.5 });
    const wideT = frame({ width: 3, elevation: 0.5, transition: { kind: 'FULL' } }); // invalid: falls back
    for (const f of [wide, wideT]) {
      const r = { ...room, ceilingAreas: [], ceilingFrame: f };
      expect(ceilingElevationAt(r, 2.5, 2)).toBeCloseTo(2.2);
      expect(minCeilingOverFootprint(r, rectCorners(2, 1.5, 3, 2.5))).toBeCloseTo(2.2);
      const faces = ceilingFaces(r);
      expect(faces).toHaveLength(1);
      expect(faces[0]!.wholeRoom).toBe(true);
      expect(extrudeRoom(r).ceilingFrameTops).toHaveLength(0);
    }
    // With a transition elsewhere (on an area) the faces path agrees.
    const mixed = { ...room, ceilingAreas: [chamferArea()], ceilingFrame: wide };
    expect(ceilingElevationAt(mixed, 2.5, 2)).toBeCloseTo(2.2);
    expect(minCeilingOverFootprint(mixed, rectCorners(2, 1.5, 3, 2.5))).toBeCloseTo(2.2);
  });
});

describe('memoised faces', () => {
  it('reuses faces for the same room and rebuilds when a field is replaced', () => {
    const r = { ...room, ceilingAreas: [area()] as CeilingArea[], ceilingFrame: undefined as CeilingFrame | undefined };
    const a = ceilingFaces(r);
    expect(ceilingFaces(r)).toBe(a);
    r.ceilingAreas = [area({ elevation: 0.2 })];
    expect(ceilingElevationAt(r, 2, 2)).toBeCloseTo(H - 0.2);
    r.ceilingFrame = frame();
    expect(ceilingElevationAt(r, 0.1, 2)).toBeCloseTo(H - 0.3);
  });
});

describe('more coverage', () => {
  const cw = [...rect].reverse();
  it('a clockwise floorPolygon gives the same faces and footprint minimum', () => {
    const f = frame({ transition: { kind: 'FULL' } });
    const ccw = { ...room, ceilingAreas: [chamferArea()], ceilingFrame: f };
    const cwRoom = { ...ccw, floorPolygon: cw };
    expect(ceilingFaces(cwRoom)).toHaveLength(ceilingFaces(ccw).length);
    for (const fp of [rectCorners(0.1, 1.5, 0.5, 2.5), rectCorners(1.2, 1.99, 3.8, 2.01)]) {
      expect(minCeilingOverFootprint(cwRoom, fp)).toBeCloseTo(minCeilingOverFootprint(ccw, fp), 9);
    }
    expect(minCeilingOverFootprint(cwRoom, rectCorners(0.1, 1.5, 0.5, 2.5))).toBeCloseTo(H - 0.3 + 0.3 * 0.1 / 0.6);
  });

  it('a concave room with a frame transition', () => {
    const L: Vec2[] = [[0, 0], [4, 0], [4, 2], [2, 2], [2, 4], [0, 4]];
    const r = { floorPolygon: L, ceilingHeight: H, ceilingAreas: [] as CeilingArea[], ceilingFrame: frame({ width: 0.3, transition: { kind: 'FULL' } }) };
    expect(ceilingFaces(r).every((f) => f.kind === 'SLOPE')).toBe(true);
    expect(ceilingElevationAt(r, 1, 0.15)).toBeCloseTo(H - 0.15);
    expect(ceilingElevationAt(r, 3, 1.85)).toBeCloseTo(H - 0.15);
    expect(ceilingElevationAt(r, 1.85, 3)).toBeCloseTo(H - 0.15);
    expect(ceilingElevationAt(r, 1, 1)).toBe(H);
    expect(minCeilingOverFootprint(r, rectCorners(0.9, 0.05, 1.1, 0.5))).toBeCloseTo(H - 0.3 + 0.05 / 0.3 * 0.3);
  });

  it('a legacy area mixed with a frame transition', () => {
    const f = frame({ transition: { kind: 'FULL' } });
    const mid = area({ x: 1, z: 1, width: 2, depth: 2, elevation: 0.5 });
    expect(at([mid], f, 2, 2)).toBeCloseTo(H - 0.5);
    expect(at([mid], f, 0.3, 2)).toBeCloseTo(H - 0.15);
    const over = area({ x: 0.2, z: 1, width: 1, depth: 1, elevation: 0.1 });
    expect(at([over], f, 0.3, 1.5)).toBeCloseTo(H - 0.15);
    expect(at([over], f, 1, 1.5)).toBeCloseTo(H - 0.1);
  });

  it('captureChecks: opening ceiling follows a slope along the span', () => {
    const mk = (height: number) => ({
      schemaVersion: 1 as const,
      source: 'CAPTURE' as const,
      originClass: 'A' as const,
      floorPolygon: [[0, 0], [5, 0], [5, 5], [0, 5]] as Vec2[],
      ceilingHeight: 3,
      openings: [{ id: 'o', wallIndex: 1, type: 'OPENING' as const, offset: 0.5, width: 4, height, sillHeight: 0, swing: 'NONE' as const }],
      capturedObjects: [],
      raisedAreas: [],
      ceilingAreas: [
        { id: 's', x: 0, z: 0, width: 5, depth: 2.5, elevation: 0.5, polygon: [[0, 0], [5, 0], [5, 2.5], [0, 2.5]] as Vec2[], split: { a: [0, 2.5] as Vec2, b: [5, 2.5] as Vec2, side: -1 as const }, transition: { kind: 'FULL' as const } },
      ],
    });
    const codes = (h: number) => captureChecks(mk(h) as unknown as RoomDocument).items.map((i) => i.code);
    // Along the wall x = 5 the ceiling is 2.5 at z = 0 and 3 at z = 2.5; the span starts at z = 0.5 (2.6).
    expect(codes(2.65)).toContain('OPENING_ABOVE_CEILING');
    expect(codes(2.55)).not.toContain('OPENING_ABOVE_CEILING');
  });

  it('structureWarnings: a hanging wall under a slope is hidden only if every sample is dropped enough', () => {
    const beam = { id: 'b', kind: 'WALL', shape: 'RECT', x: 2.5, z: 0.15, width: 1, depth: 0.2, rotationY: 0 } as const;
    const r = { floorPolygon: rect, ceilingHeight: H, ceilingAreas: [] as CeilingArea[], ceilingFrame: frame({ transition: { kind: 'FULL' } }) };
    const warn = (drop: number) =>
      structureWarnings({ ...r, structures: [{ ...beam, drop }] as unknown as RoomDocument['structures'] }).map((w) => w.code);
    // The ring drops 0.3 at the wall and 0.175 at z = 0.25 (the beam's far face).
    expect(warn(0.15)).toEqual(['STRUCTURE_HIDDEN_BY_CEILING']);
    expect(warn(0.25)).toEqual([]);
  });

  it('structureWarnings: a hanging wall on the slope band of a chamfered area is not hidden by the area drop alone', () => {
    // Area x 1-4, z 1-3, drop 0.4, slope band 0.4 wide. The beam sits on the band along z = 1 (z 1.05-1.25): the
    // ceiling there drops only 0.05-0.25, though the beam lies wholly inside the area outline.
    const beam = { id: 'b', kind: 'WALL', shape: 'RECT', x: 2.5, z: 1.15, width: 1, depth: 0.2, rotationY: 0 } as const;
    const warn = (areas: CeilingArea[], drop: number) =>
      structureWarnings({
        floorPolygon: rect,
        ceilingHeight: H,
        ceilingAreas: areas,
        structures: [{ ...beam, drop }] as unknown as RoomDocument['structures'],
      }).map((w) => w.code);
    expect(warn([chamferArea()], 0.3)).toEqual([]);
    expect(warn([chamferArea()], 0.04)).toEqual(['STRUCTURE_HIDDEN_BY_CEILING']);
    // The same beam under the flat area is hidden, as before.
    expect(warn([area()], 0.3)).toEqual(['STRUCTURE_HIDDEN_BY_CEILING']);
  });
});
