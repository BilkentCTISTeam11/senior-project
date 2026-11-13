import { describe, expect, it } from 'vitest';
import { type CeilingArea, type CeilingFrame, type RoomDocument, type Vec2 } from '@keyif/scene-schema';
import { ceilingElevationAt } from './ceilingAreas';
import { dropOf, localCeilingOver, verticalFit } from './ceilingFit';
import {
  type CeilingMemberLike,
  type CeilingRoomLike,
  ceilingFaces,
  ceilingSurfaceFaces,
  minCeilingOverFootprint,
  minFaceHeightAt,
  obstructionFaces,
} from './ceilingSurface';
import { extrudeRoom } from './extrude';
import { cutCeilingForStairwell } from './roomStairwell';
import { structureWarnings } from './structures';
import { pinnedHeight } from './mountRules';
import { captureChecks } from './captureChecks';

// CV2-23 C0b: the engine surface. `RoomDocument` has no `ceilingMembers` yet, so members are hand-built objects.
const H = 2.7;
const rect: Vec2[] = [[0, 0], [5, 0], [5, 4], [0, 4]];
const base = { floorPolygon: rect, ceilingHeight: H, ceilingAreas: [] as CeilingArea[] };
const area = (over: Partial<CeilingArea> = {}): CeilingArea =>
  ({ id: 'a', x: 1, z: 1, width: 3, depth: 2, elevation: 0.4, ...over }) as CeilingArea;
const frame = (over: Partial<CeilingFrame> = {}): CeilingFrame =>
  ({ width: 0.6, elevation: 0.3, ...over }) as CeilingFrame;
// A 0.2 m wide beam across the room at x 2.4..2.6, hanging 0.3 m.
const beam: CeilingMemberLike = { id: 'm1', outline: [[2.4, 0], [2.6, 0], [2.6, 4], [2.4, 4]], drop: 0.3 };
const withMembers = (r: object, members: readonly CeilingMemberLike[] = [beam]) =>
  ({ ...r, ceilingMembers: members }) as typeof base & { ceilingMembers: readonly CeilingMemberLike[] };

const legacy = (r: CeilingRoomLike, x: number, z: number) => ceilingElevationAt(r, x, z);
const viaFaces = (r: CeilingRoomLike, x: number, z: number) => minFaceHeightAt(ceilingFaces(r), x, z) ?? r.ceilingHeight;

describe('legacy loop vs face parity (no transitions, no members)', () => {
  const fixtures: [string, Partial<CeilingRoomLike>][] = [
    ['flat', {}],
    ['rect area', { ceilingAreas: [area()] }],
    ['polygon area', { ceilingAreas: [area({ polygon: [[1, 1], [4, 1], [4, 2], [2.5, 3], [1, 3]] })] }],
    [
      'split area (no transition)',
      { ceilingAreas: [area({ x: 0, z: 2, width: 5, depth: 2, polygon: [[0, 2], [5, 2], [5, 4], [0, 4]], split: { a: [0, 2], b: [5, 2], side: 1 } })] },
    ],
    ['frame', { ceilingFrame: frame() }],
    ['wholeRoom frame', { ceilingFrame: frame({ width: 3 }) }],
    ['area over frame', { ceilingAreas: [area({ elevation: 0.5 })], ceilingFrame: frame() }],
  ];
  const pts: Vec2[] = [];
  for (let x = 0; x <= 5.0001; x += 0.25) for (let z = 0; z <= 4.0001; z += 0.25) pts.push([x, z]);
  // boundary points of the area, the frame open centre and the room
  pts.push([1, 1], [4, 1], [4, 3], [1, 3], [2.5, 1], [1, 2], [0.6, 0.6], [4.4, 3.4], [0.6, 2], [2.5, 0.6], [5, 4], [0, 0], [2.5, 3]);
  for (const [name, over] of fixtures) {
    it(name, () => {
      const r = { ...base, ...over } as CeilingRoomLike;
      for (const [x, z] of pts) {
        // The frame's open-centre boundary is the one pinned difference (see the next test).
        if (r.ceilingFrame && onFrameOpenBoundary(x, z)) continue;
        expect(viaFaces(r, x, z), `${name} @ ${x},${z}`).toBeCloseTo(legacy(r, x, z), 9);
      }
    });
  }
  // Frame width 0.6 on the 5 x 4 room: the open centre is x 0.6..4.4, z 0.6..3.4.
  const onFrameOpenBoundary = (x: number, z: number) => {
    const eq = (a: number, b: number) => Math.abs(a - b) < 1e-9;
    const inX = x >= 0.6 - 1e-9 && x <= 4.4 + 1e-9;
    const inZ = z >= 0.6 - 1e-9 && z <= 3.4 + 1e-9;
    return (inX && (eq(z, 0.6) || eq(z, 3.4))) || (inZ && (eq(x, 0.6) || eq(x, 4.4)));
  };
  it('PINNED DIFFERENCE: exactly on the frame open-centre boundary the legacy loop reads the open centre (full height), the faces read the ring (lowered)', () => {
    const r = { ...base, ceilingFrame: frame() } as CeilingRoomLike;
    expect(legacy(r, 0.6, 2)).toBe(H);
    expect(viaFaces(r, 0.6, 2)).toBeCloseTo(H - 0.3);
    // Only a room with members (or a transition) takes the faces path, and only on that measure-zero line.
  });
});

describe('byte identity for member-less rooms', () => {
  it('ceilingSurfaceFaces is the ceilingFaces array itself and obstructionFaces is empty', () => {
    for (const over of [{}, { ceilingAreas: [area()] }, { ceilingFrame: frame() }, { ceilingAreas: [area({ transition: { kind: 'CHAMFER', run: 0.4 } })] }]) {
      const r = { ...base, ...over } as CeilingRoomLike;
      expect(ceilingSurfaceFaces(r)).toBe(ceilingFaces(r));
      expect(obstructionFaces(r)).toEqual([]);
    }
    const empty = { ...base, ceilingMembers: [] } as CeilingRoomLike;
    expect(ceilingSurfaceFaces(empty)).toBe(ceilingFaces(empty));
  });

  it('an empty member list does not change point heights or the footprint minimum', () => {
    const r = { ...base, ceilingAreas: [area()] };
    const e = { ...r, ceilingMembers: [] };
    for (const [x, z] of [[2, 2], [0.5, 0.5], [4.5, 3.5]] as Vec2[]) expect(ceilingElevationAt(e, x, z)).toBe(ceilingElevationAt(r, x, z));
    const corners: Vec2[] = [[1, 1], [3, 1], [3, 2], [1, 2]];
    expect(minCeilingOverFootprint(e, corners)).toBe(minCeilingOverFootprint(r, corners));
  });

  it('extrudeRoom ignores ceilingMembers (mesh only)', () => {
    const r = { ...base, ceilingAreas: [area()], wallThickness: 0.1 } as unknown as Parameters<typeof extrudeRoom>[0];
    const a = extrudeRoom(r);
    const b = extrudeRoom({ ...r, ceilingMembers: [beam] } as typeof r);
    expect(JSON.stringify(Array.from(b.ceiling.positions))).toBe(JSON.stringify(Array.from(a.ceiling.positions)));
  });
});

describe('member surface', () => {
  it('a member adds one flat MEMBER face with memberId and y = ceilingHeight - drop', () => {
    const r = withMembers(base);
    const faces = obstructionFaces(r);
    expect(faces).toHaveLength(1);
    expect(faces[0]).toMatchObject({ source: 'MEMBER', memberId: 'm1', kind: 'FLAT' });
    expect(faces[0]!.y.every((v) => Math.abs(v - (H - 0.3)) < 1e-12)).toBe(true);
    expect(ceilingFaces(r)).toHaveLength(0); // mesh list stays member-free
    expect(ceilingSurfaceFaces(r)).toHaveLength(1);
  });

  it('ceilingElevationAt sees the member (member branch) and agrees with the legacy loop elsewhere', () => {
    const r = withMembers({ ...base, ceilingAreas: [area()] });
    expect(ceilingElevationAt(r, 2.5, 3.5)).toBeCloseTo(H - 0.3);
    expect(ceilingElevationAt(r, 2.5, 2)).toBeCloseTo(H - 0.4); // area deeper than the beam
    expect(ceilingElevationAt(r, 0.5, 0.5)).toBe(H);
    const plain = { ...base, ceilingAreas: [area()] };
    for (const [x, z] of [[2, 2], [1, 1], [4, 3], [0.5, 3.5], [3.5, 1.5]] as Vec2[]) {
      if (x >= 2.4 && x <= 2.6) continue;
      expect(ceilingElevationAt(r, x, z)).toBeCloseTo(ceilingElevationAt(plain, x, z), 9);
    }
  });

  it('a 0.2 m strip across a 2 m footprint is caught by the footprint minimum', () => {
    const corners: Vec2[] = [[1.5, 1], [3.5, 1], [3.5, 3], [1.5, 3]];
    expect(minCeilingOverFootprint(base, corners)).toBe(H);
    expect(minCeilingOverFootprint(withMembers(base), corners)).toBeCloseTo(H - 0.3);
    // ... although the centre-only point read of a footprint clear of the beam does not see it
    expect(minCeilingOverFootprint(withMembers(base), [[0.5, 1], [1.5, 1], [1.5, 3], [0.5, 3]])).toBe(H);
  });

  it('cache: same identity while nothing changes; changing an area keeps members but gives new heights (review N1)', () => {
    const r1 = withMembers({ ...base, ceilingAreas: [area({ elevation: 0.4 })] });
    const s1 = ceilingSurfaceFaces(r1);
    expect(ceilingSurfaceFaces(r1)).toBe(s1);
    expect(ceilingFaces(r1)).toBe(ceilingFaces(r1));
    // Same room OBJECT is never mutated by the app; a new object with the same members array and a new area.
    const r2 = { ...r1, ceilingAreas: [area({ elevation: 0.6 })] };
    expect(ceilingSurfaceFaces(r2)).not.toBe(s1);
    expect(ceilingElevationAt(r1, 1.5, 2)).toBeCloseTo(H - 0.4);
    expect(ceilingElevationAt(r2, 1.5, 2)).toBeCloseTo(H - 0.6);
    expect(ceilingElevationAt(r2, 2.5, 3.5)).toBeCloseTo(H - 0.3); // members kept
    // Stale-cache guard on one room object: swap area reference on the same object.
    const r3 = withMembers({ ...base, ceilingAreas: [area({ elevation: 0.4 })] });
    const before = ceilingElevationAt(r3, 1.5, 2);
    (r3 as { ceilingAreas: CeilingArea[] }).ceilingAreas = [area({ elevation: 0.6 })];
    expect(ceilingElevationAt(r3, 1.5, 2)).toBeCloseTo(H - 0.6);
    expect(before).toBeCloseTo(H - 0.4);
    // New members array, same areas: new faces.
    const r4 = { ...r3, ceilingMembers: [{ ...beam, drop: 0.5 }] };
    expect(ceilingElevationAt(r4, 2.5, 3.5)).toBeCloseTo(H - 0.5);
    // ceilingHeight change on the same object
    (r3 as { ceilingHeight: number }).ceilingHeight = 3;
    expect(ceilingElevationAt(r3, 2.5, 3.5)).toBeCloseTo(3 - 0.3);
  });

  it('a transition room with a member: faces plus member', () => {
    const r = withMembers({ ...base, ceilingAreas: [area({ transition: { kind: 'CHAMFER', run: 0.4 } })] });
    expect(ceilingSurfaceFaces(r).length).toBe(ceilingFaces(r).length + 1);
    expect(ceilingElevationAt(r, 2.5, 3.5)).toBeCloseTo(H - 0.3);
    expect(ceilingElevationAt(r, 2.5, 2)).toBeCloseTo(H - 0.4);
  });
});

describe('readers see a test-only member through every entry point', () => {
  const item = { position: { x: 2.5, y: 0, z: 2 }, rotationY: 0, anchor: 'FLOOR' as const };
  const size = { width: 0.4, depth: 0.4, height: 2.6 };
  const r = withMembers({ ...base, raisedAreas: [] });

  it('ceilingFit: localCeilingOver, dropOf, verticalFit', () => {
    expect(localCeilingOver(r, item, size)).toBeCloseTo(H - 0.3);
    expect(dropOf({ ...r }, { ...item, position: { ...item.position, y: 1 } }, { ...size, height: 1 })).toBeCloseTo(H - 0.3 - 2);
    const scene = { lighting: { preset: 'DAYLIGHT', fixtureItemId: null } } as never;
    expect(verticalFit(r, scene, item, size, 0).overflow).toBeCloseTo(2.6 - (H - 0.3));
    expect(verticalFit({ ...base, raisedAreas: [] }, scene, item, size, 0).overflow).toBeLessThanOrEqual(0);
  });

  it('a rebuilt subset that keeps the field still sees the member', () => {
    const subset = {
      floorPolygon: r.floorPolygon,
      ceilingHeight: r.ceilingHeight,
      ceilingAreas: r.ceilingAreas,
      ceilingFrame: undefined,
      ceilingMembers: r.ceilingMembers,
    };
    expect(localCeilingOver(subset, item, size)).toBeCloseTo(H - 0.3);
  });

  it('mountRules: pinnedHeight', () => {
    const product = { width: 0.4, depth: 0.4, height: 0.1, fixtureType: 'SPOT' };
    const y = pinnedHeight(r as unknown as RoomDocument, { position: { x: 2.5, y: 0, z: 2 }, anchor: 'CEILING' }, product);
    expect(y).toBeCloseTo(H - 0.3 - 0.1);
  });

  it('structures: a hanging wall under a beam is hidden when its drop is within the beam drop', () => {
    const wall = { id: 'b', kind: 'WALL', shape: 'RECT', x: 2.5, z: 2, width: 0.1, depth: 1, rotationY: 0 } as const;
    const warn = (room: object, drop: number) =>
      structureWarnings({ ...(room as typeof base), structures: [{ ...wall, drop }] as unknown as RoomDocument['structures'] }).map((w) => w.code);
    expect(warn(base, 0.2)).toEqual([]);
    expect(warn(r, 0.2)).toEqual(['STRUCTURE_HIDDEN_BY_CEILING']);
    expect(warn(r, 0.5)).toEqual([]);
  });

  it('captureChecks: an opening under a beam is held to the beam bottom', () => {
    const mk = (members: boolean, height: number) =>
      ({
        schemaVersion: 1 as const,
        source: 'CAPTURE' as const,
        originClass: 'A' as const,
        floorPolygon: [[0, 0], [5, 0], [5, 5], [0, 5]] as Vec2[],
        ceilingHeight: 3,
        openings: [{ id: 'o', wallIndex: 0, type: 'OPENING' as const, offset: 1, width: 3, height, sillHeight: 0, swing: 'NONE' as const }],
        capturedObjects: [],
        raisedAreas: [],
        ceilingAreas: [],
        ...(members ? { ceilingMembers: [{ id: 'm', outline: [[2, 0], [2.4, 0], [2.4, 5], [2, 5]] as Vec2[], drop: 0.3 }] } : {}),
      }) as unknown as RoomDocument;
    const codes = (m: boolean, h: number) => captureChecks(mk(m, h)).items.map((i) => i.code);
    expect(codes(false, 2.85)).not.toContain('OPENING_ABOVE_CEILING');
    expect(codes(true, 2.85)).toContain('OPENING_ABOVE_CEILING');
  });

  it('roomStairwell (decision R2): a member does NOT refuse the cut in C0b', () => {
    const ring: Vec2[] = [[2.45, 1], [2.55, 1], [2.55, 2], [2.45, 2]];
    const plain = cutCeilingForStairwell(base, [ring]);
    const member = cutCeilingForStairwell(r, [ring]);
    expect(plain).not.toBeNull();
    expect(member).not.toBeNull();
  });
});
