import { describe, expect, it } from 'vitest';
import {
  emptyScene,
  parseRoomDocument,
  type CeilingFrame,
  type FrameStep,
  type PlacedItem,
  type RoomDocument,
  type RoomStructure,
  type Vec2,
} from '@keyif/scene-schema';
import { captureChecks } from './captureChecks';
import { ceilingElevationAt, ceilingFrameOpenPolygon, validateCeilingAreas } from './ceilingAreas';
import { ceilingHolePlanes } from './ceilingHoles';
import { ceilingFaces, minCeilingOverFootprint } from './ceilingSurface';
import { railLocalCeiling } from './curtainRails';
import { defaultSpotLayout, DEFAULT_SPOT_CLEARANCE } from './defaultSpots';
import { extrudeRoom, type MeshData } from './extrude';
import {
  frameBands,
  frameMaxDrop,
  frameOpenOf,
  frameProfileGeometry,
  frameRisers,
  frameTotalRun,
  legacyFrameOf,
  usesCeilingFaces,
  validateFrameProfile,
} from './frameProfile';
import { distancePointToSegment } from './geometry';
import { pointInPolygon, signedArea } from './polygon';
import { openingMeetsNonFlatCeiling } from './ceilingOpenings';
import { ceilingRecessGeometry, ceilingRecessHostAt, ceilingRecessModelOf } from './recessCeiling';
import { structureWarnings } from './structures';
import type { ProductDims } from './validation';

const H = 2.7;
const RECT: Vec2[] = [[0, 0], [5, 0], [5, 4], [0, 4]];
const L: Vec2[] = [[0, 0], [6, 0], [6, 2.5], [3, 2.5], [3, 5], [0, 5]];

const step = (run: number, drop: number): FrameStep => ({ run, drop });
/** A stored frame as the server writes it: width and elevation derived from the profile. */
const frameOf = (profile: FrameStep[]): CeilingFrame => ({
  width: profile.reduce((s, e) => s + e.run, 0),
  elevation: Math.max(...profile.map((e) => e.drop)),
  profile,
});
const SALON = [step(0.4, 0.2), step(0.3, 0.2)];
const DOUBLE = [step(0, 0.25), step(0.3, 0.25), step(0, 0.12), step(0.3, 0.12)];
const roomOf = (floorPolygon: Vec2[], ceilingFrame?: CeilingFrame, extra: Partial<RoomDocument> = {}) =>
  ({ floorPolygon, ceilingHeight: H, ceilingAreas: [], raisedAreas: [], ...(ceilingFrame ? { ceilingFrame } : {}), ...extra }) as RoomDocument;
const salon = (floor = RECT) => roomOf(floor, frameOf(SALON));
const double = (floor = RECT) => roomOf(floor, frameOf(DOUBLE));

const h = (room: RoomDocument, x: number, z: number) => ceilingElevationAt(room, x, z);
const issuesOf = (room: RoomDocument) => validateCeilingAreas(room);
const profileReason = (profile: FrameStep[], floor = RECT, ceilingHeight = H) => {
  const found = issuesOf({ ...roomOf(floor, frameOf(profile)), ceilingHeight }).filter((i) => i.code === 'CEILING_FRAME_PROFILE_INVALID');
  return found.map((i) => i.reason);
};

describe('frame profile rules (LV-8d §2, §10.2)', () => {
  it('accepts the salon, the double tray and the §1 table rows', () => {
    for (const profile of [SALON, DOUBLE, [step(0, 0.2), step(0.3, 0.2)], [step(0, 0.2), step(0.25, 0.2), step(0.25, 0)], [step(0, 0.25), step(0.5, 0)]]) {
      expect(issuesOf(roomOf(RECT, frameOf(profile))), JSON.stringify(profile)).toEqual([]);
    }
  });

  it('reports every reason on CEILING_FRAME_PROFILE_INVALID', () => {
    const cases: [string, FrameStep[]][] = [
      ['EMPTY', []],
      ['TOO_MANY', Array.from({ length: 9 }, (_, i) => step(0.1, 0.1 * ((i % 2) + 1)))],
      ['RUN_RANGE', [step(0.01, 0.2), step(0.3, 0.2)]],
      ['NO_WIDTH', [step(0, 0.2)]],
      ['NO_DROP', [step(0.3, 0.01)]],
      ['DOUBLE_RISER', [step(0, 0.2), step(0, 0.4), step(0.3, 0.4)]],
      ['ZERO_RISER', [step(0, 0.2), step(0.3, 0.2), step(0, 0.21), step(0.3, 0.21)]],
      ['TRAILING_RISER', [step(0.3, 0.2), step(0, 0.4)]],
      ['FLAT_AT_CEILING', [step(0.3, 0), step(0.3, 0.2)]],
      ['SLOPE_ANGLE', [step(1, 0.05), step(0.3, 0.05)]], // 2.9 degrees
    ];
    for (const [reason, profile] of cases) expect(profileReason(profile), reason).toEqual([reason]);
  });

  it('measures the slope angle on the delta between consecutive drops, the first entry from 0', () => {
    expect(profileReason([step(0.4, 0.2), step(0.3, 0.2)])).toEqual([]); // 26.6 degrees from 0
    expect(profileReason([step(0.1, 0.2), step(0.3, 0.2)])).toEqual([]); // 63.4 degrees
    // The same 0.3 m run is fine as a flat step but a delta of 0.01 m over it is 1.9 degrees.
    expect(profileReason([step(0, 0.2), step(0.3, 0.21)])).toEqual(['SLOPE_ANGLE']);
    expect(profileReason([step(0, 0.2), step(0.3, 0.2)])).toEqual([]);
  });

  it('SLOPE_ANGLE is 5 to 85 degrees (the LV-5e range) for a falling and a rising entry', () => {
    // 0 -> 0.5 over 0.1 m is 78.7 degrees: allowed. 0 -> 0.5 over 0.04 m is 85.4: refused.
    expect(profileReason([step(0.1, 0.5), step(0.3, 0.5)])).toEqual([]);
    expect(profileReason([step(0.04, 0.5), step(0.3, 0.5)])).toEqual(['SLOPE_ANGLE']);
    // Rising after a drop: 0.4 -> 0.3 over 2 m is 2.9 degrees (refused), over 0.5 m is 11.3 (allowed).
    expect(profileReason([step(0, 0.4), step(0.3, 0.4), step(2, 0.3), step(0.3, 0.3)])).toEqual(['SLOPE_ANGLE']);
    expect(profileReason([step(0, 0.4), step(0.3, 0.4), step(0.5, 0.3), step(0.3, 0.3)])).toEqual([]);
  });

  it('a profile cannot also carry a transition', () => {
    const frame: CeilingFrame = { ...frameOf(SALON), transition: { kind: 'FULL' } };
    expect(issuesOf(roomOf(RECT, frame)).map((i) => i.reason)).toContain('WITH_TRANSITION');
  });

  it('typed reason for an all-zero or empty profile, not a generic failure (NO_WIDTH / NO_DROP)', () => {
    expect(profileReason([step(0, 0)])).toEqual(['NO_WIDTH']);
    expect(profileReason([step(0.3, 0)])).toEqual(['NO_DROP']);
  });

  it('headroom and the drop range use the MAX drop of the profile, never the stored elevation', () => {
    const ok = issuesOf(roomOf(RECT, { ...frameOf(SALON), elevation: 5, width: 99 }));
    expect(ok).toEqual([]); // the dummy width / elevation are ignored
    const deep = [step(0.4, 0.95), step(0.3, 0.95)];
    expect(issuesOf({ ...roomOf(RECT, frameOf(deep)), ceilingHeight: 2.7 }).map((i) => i.code)).toContain('CEILING_FRAME_HEADROOM');
    expect(issuesOf({ ...roomOf(RECT, frameOf(deep)), ceilingHeight: 3 }).map((i) => i.code)).toEqual([]);
    expect(issuesOf({ ...roomOf(RECT, frameOf([step(0.4, 1.05), step(0.3, 1.05)])), ceilingHeight: 3.5 }).map((i) => i.code)).toContain('CEILING_FRAME_ELEVATION_RANGE');
    // A deep SECOND entry decides, whatever the first one drops.
    expect(issuesOf({ ...roomOf(RECT, frameOf([step(0.4, 0.2), step(0.3, 0.95)])), ceilingHeight: 2.7 }).map((i) => i.code)).toContain('CEILING_FRAME_HEADROOM');
  });

  it('frameMaxDrop and frameTotalRun read the profile, else the legacy fields', () => {
    expect(frameMaxDrop(frameOf(DOUBLE))).toBe(0.25);
    expect(frameTotalRun(frameOf(DOUBLE))).toBeCloseTo(0.6, 12);
    expect(frameMaxDrop({ width: 1, elevation: 0.3 })).toBe(0.3);
    expect(frameTotalRun({ width: 1, elevation: 0.3 })).toBe(1);
    expect(frameMaxDrop({ width: 1, elevation: 0.3, profile: [] })).toBe(0);
  });

  it('usesCeilingFaces keeps every clause', () => {
    const base = { ceilingAreas: [] as { transition?: unknown }[] };
    expect(usesCeilingFaces(base)).toBe(false);
    expect(usesCeilingFaces({ ...base, ceilingFrame: { width: 1, elevation: 0.2 } })).toBe(false);
    expect(usesCeilingFaces({ ...base, ceilingFrame: frameOf(SALON) })).toBe(true);
    expect(usesCeilingFaces({ ...base, ceilingFrame: { width: 1, elevation: 0.2, transition: { kind: 'FULL' } } })).toBe(true);
    expect(usesCeilingFaces({ ceilingAreas: [{ transition: { kind: 'FULL' } }] })).toBe(true);
    expect(usesCeilingFaces({ ...base, ceilingMembers: [{}] })).toBe(true);
  });
});

describe('frame profile rings (CEILING_FRAME_TOO_WIDE reasons, §10.6)', () => {
  const ringReason = (floor: Vec2[], profile: FrameStep[]) => {
    const r = frameProfileGeometry(floor, frameOf(profile));
    return r.ok ? 'OK' : `${r.code}:${r.reason}`;
  };
  it('the last ring is the open centre and every ring is nested', () => {
    const r = frameProfileGeometry(RECT, frameOf(DOUBLE));
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.rings).toHaveLength(4);
    expect(r.rings[0]).toEqual(r.poly); // entry 0 is a vertical step on the outline
    expect(r.rings[2]).toBe(r.rings[1]); // entry 2 is a vertical step on ring 1: it reuses it
    expect(r.open).toBe(r.rings[3]);
    // Entry 1 is 0.3 in, entry 3 another 0.3: the open centre is the room inset by 0.6.
    const xs = r.open.map((p) => p[0]);
    expect(Math.min(...xs)).toBeCloseTo(0.6, 9);
    expect(Math.max(...xs)).toBeCloseTo(4.4, 9);
  });

  it('NESTING when the profile leaves no open centre', () => {
    expect(ringReason(RECT, [step(2, 0.2), step(0.5, 0.2)])).toBe('CEILING_FRAME_TOO_WIDE:NESTING');
    expect(issuesOf(roomOf(RECT, frameOf([step(2, 0.2), step(0.5, 0.2)]))).map((i) => [i.code, i.reason])).toEqual([['CEILING_FRAME_TOO_WIDE', 'NESTING']]);
  });

  it('MITRE_TOO_LONG in a narrow room or at a short leg (stricter than a legacy tray)', () => {
    const narrow: Vec2[] = [[0, 0], [1, 0], [1, 4], [0, 4]];
    expect(ringReason(narrow, [step(0.8, 0.2), step(0.1, 0.2)])).toBe('CEILING_FRAME_TOO_WIDE:MITRE_TOO_LONG');
    // The legacy frame still accepts that width of 0.9 (it does not check this); the profile is stricter.
    expect(ceilingFrameOpenPolygon(narrow, { width: 0.4 })).not.toBeNull();
  });

  it('DEGENERATE for a polygon with a zero-length edge, PARALLEL for a reversing join', () => {
    expect(ringReason([[0, 0], [5, 0], [5, 0], [5, 4], [0, 4]], SALON)).toBe('CEILING_FRAME_TOO_WIDE:DEGENERATE');
    expect(ringReason([[0, 0], [4, 0], [1, 0], [0, 3]], SALON)).toBe('CEILING_FRAME_TOO_WIDE:PARALLEL');
  });

  it('a profile rule failure wins over the rings and no ring is built', () => {
    const r = frameProfileGeometry(RECT, frameOf([]));
    expect(r).toMatchObject({ ok: false, code: 'CEILING_FRAME_PROFILE_INVALID', reason: 'EMPTY' });
  });

  it('no TOO_WIDE is reported while the profile itself is invalid', () => {
    expect(issuesOf(roomOf(RECT, frameOf([step(3, 0.2), step(0, 0.4)]))).map((i) => i.reason)).toEqual(['TRAILING_RISER']);
  });
});

// Faces, canonical: the sorted "x,z,y" of every vertex (mm), so the order of vertices and faces does not matter.
const canon = (room: RoomDocument) =>
  ceilingFaces(room)
    .map((f) => f.outline.map(([x, z], i) => `${Math.round(x * 1000)},${Math.round(z * 1000)},${Math.round(f.y[i]! * 1000)}`).sort().join('|'))
    .sort();

describe('frame profile faces', () => {
  it('the legacy-equivalent rows of the §1 table give the legacy faces, heights and meshes (rectangle and L room)', () => {
    const W = 0.5;
    const rows: [string, FrameStep[], CeilingFrame][] = [
      ['tray', [step(0, 0.2), step(W, 0.2)], { width: W, elevation: 0.2 }],
      ['chamfer', [step(0, 0.2), step(0.25, 0.2), step(0.25, 0)], { width: W, elevation: 0.2, transition: { kind: 'CHAMFER', run: 0.25 } }],
      ['full', [step(0, 0.25), step(W, 0)], { width: W, elevation: 0.25, transition: { kind: 'FULL' } }],
    ];
    for (const floor of [RECT, L]) {
      for (const [name, profile, legacy] of rows) {
        const a = roomOf(floor, frameOf(profile));
        const b = roomOf(floor, legacy);
        expect(canon(a), `${name} faces`).toEqual(canon(b));
        const inside: Vec2[] = floor === RECT ? [[0.1, 0.1], [0.3, 2], [0.55, 2], [2, 0.2], [2, 2], [4.9, 3.9], [0.2, 3.5]] : [[0.1, 0.1], [0.3, 2], [0.55, 2], [2, 0.2], [2, 2], [5.9, 0.2], [3.2, 2.3], [2.8, 2.4], [1, 4.7]];
        for (const [x, z] of inside)
          expect(h(a, x, z), `${name} ${x},${z}`).toBeCloseTo(h(b, x, z), 3);
        const ma = extrudeRoom(a);
        const mb = extrudeRoom(b);
        const sig = (ms: MeshData[]) => ms.map((m) => Array.from(m.positions, (v) => Math.round(v * 1000)).join(',')).sort();
        expect(sig(ma.ceilingFrameTops), `${name} tops`).toEqual(sig(mb.ceilingFrameTops));
        expect(sig(ma.ceilingFrameRisers), `${name} risers`).toEqual(sig(mb.ceilingFrameRisers));
      }
    }
  });

  it('the salon is a slope from the wall then a flat ledge: 8 faces, rings 0 and 1, kinds and heights', () => {
    const faces = ceilingFaces(salon());
    expect(faces).toHaveLength(8);
    expect(faces.filter((f) => f.ring === 0).map((f) => f.kind)).toEqual(['SLOPE', 'SLOPE', 'SLOPE', 'SLOPE']);
    expect(faces.filter((f) => f.ring === 1).map((f) => f.kind)).toEqual(['FLAT', 'FLAT', 'FLAT', 'FLAT']);
    const slope = faces.find((f) => f.ring === 0)!;
    expect(slope.y.map((v) => Math.round(v * 1000) / 1000)).toEqual([2.7, 2.7, 2.5, 2.5]); // the first face starts on the wall at the full height
    expect(faces.find((f) => f.ring === 1)!.y).toEqual([2.5, 2.5, 2.5, 2.5]);
    expect(faces.every((f) => f.source === 'FRAME')).toBe(true);
  });

  it('salon heights at sample points on a rectangle: slope, ledge, open centre', () => {
    const r = salon();
    expect(h(r, 0.001, 2)).toBeCloseTo(2.7, 2); // at the wall
    expect(h(r, 0.2, 2)).toBeCloseTo(2.6, 9); // half way down the slope
    expect(h(r, 0.4, 2)).toBeCloseTo(2.5, 9); // foot of the slope
    expect(h(r, 0.55, 2)).toBeCloseTo(2.5, 9); // on the ledge
    expect(h(r, 0.71, 2)).toBeCloseTo(2.7, 9); // past the ledge: the open centre
    expect(h(r, 2.5, 2)).toBeCloseTo(2.7, 9);
    expect(h(r, 0.2, 0.2)).toBeCloseTo(2.6, 9); // a corner: both faces agree on the diagonal
    expect(h(r, 0.5, 0.1)).toBeCloseTo(2.65, 9); // the bottom wall's slope, not the left wall's ledge
    expect(h(r, 4.9, 3.9)).toBeCloseTo(2.65, 9); // 0.1 from the right wall
    expect(h(r, 6, 6)).toBe(2.7); // outside every face
  });

  it('salon heights on an L room, concave corner included', () => {
    const r = salon(L);
    expect(h(r, 3.2, 2.3)).toBeCloseTo(2.6, 9); // 0.2 below the wall at z = 2.5
    expect(h(r, 2.9, 2.3)).toBeCloseTo(2.6, 9); // the wall z = 2.5's face (0.2 from its line)
    expect(h(r, 2.9, 2.6)).toBeCloseTo(2.65, 9); // the wall x = 3's face (0.1 from its line)
    expect(h(r, 2.9, 2.4)).toBeCloseTo(2.65, 9); // on the mitre diagonal of the concave corner: both faces agree
    expect(h(r, 1.5, 4.9)).toBeCloseTo(2.65, 9);
    expect(h(r, 1.5, 1.5)).toBeCloseTo(2.7, 9);
  });

  it('the double tray: two flat bands at their own heights, 8 faces', () => {
    const r = double();
    expect(ceilingFaces(r)).toHaveLength(8);
    expect(ceilingFaces(r).map((f) => f.ring).sort()).toEqual([1, 1, 1, 1, 3, 3, 3, 3]);
    expect(ceilingFaces(r).every((f) => f.kind === 'FLAT')).toBe(true);
    expect(h(r, 0.15, 2)).toBeCloseTo(2.45, 9); // D1 = 0.25
    expect(h(r, 0.45, 2)).toBeCloseTo(2.58, 9); // D2 = 0.12
    expect(h(r, 0.65, 2)).toBeCloseTo(2.7, 9);
    const l = double(L);
    expect(h(l, 3.15, 2.3)).toBeCloseTo(2.45, 9); // 0.2 from the wall z = 2.5 is band 1
    expect(h(l, 3.15, 2.1)).toBeCloseTo(2.58, 9); // 0.4 from it is band 3
    expect(h(l, 1.5, 1.5)).toBeCloseTo(2.7, 9);
  });

  it('minCeilingOverFootprint and the headroom follow the faces', () => {
    const r = salon();
    expect(minCeilingOverFootprint(r, [[0.1, 1.9], [0.3, 1.9], [0.3, 2.1], [0.1, 2.1]])).toBeCloseTo(2.55, 9); // lowest = the slope at x = 0.3 is 2.55, at 0.1 is 2.65
    expect(minCeilingOverFootprint(r, [[0.45, 1.9], [0.6, 1.9], [0.6, 2.1], [0.45, 2.1]])).toBeCloseTo(2.5, 9);
    expect(minCeilingOverFootprint(r, [[1, 1], [2, 1], [2, 2], [1, 2]])).toBeCloseTo(2.7, 9);
  });

  it('a stale profile that carries other width/elevation is drawn from the profile alone', () => {
    const a = roomOf(RECT, { ...frameOf(SALON), width: 9, elevation: 0.01 });
    expect(canon(a)).toEqual(canon(salon()));
  });
});

const bbox = (m: MeshData) => {
  const xs: number[] = [];
  const ys: number[] = [];
  const zs: number[] = [];
  for (let i = 0; i < m.positions.length; i += 3) {
    xs.push(m.positions[i]!);
    ys.push(m.positions[i + 1]!);
    zs.push(m.positions[i + 2]!);
  }
  const r = (v: number[]) => [Math.round(Math.min(...v) * 1000) / 1000, Math.round(Math.max(...v) * 1000) / 1000];
  return { x: r(xs), y: r(ys), z: r(zs), normal: [Math.round(m.normals[0]! * 1000) / 1000 + 0, Math.round(m.normals[2]! * 1000) / 1000 + 0] };
};
/** The normal the triangle winding gives, to check it agrees with the stored normal (the riser faces that way). */
const windingNormal = (m: MeshData): [number, number, number] => {
  const p = (i: number): [number, number, number] => [m.positions[i * 3]!, m.positions[i * 3 + 1]!, m.positions[i * 3 + 2]!];
  const [a, b, c] = [p(m.indices[0]!), p(m.indices[1]!), p(m.indices[2]!)];
  const u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
  const v = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
  const n: [number, number, number] = [u[1]! * v[2]! - u[2]! * v[1]!, u[2]! * v[0]! - u[0]! * v[2]!, u[0]! * v[1]! - u[1]! * v[0]!];
  const len = Math.hypot(...n);
  return [n[0] / len, n[1] / len, n[2] / len];
};
/** The risers standing on the vertical line x = `x` (the left wall's ring), as bounding boxes. */
const onX = (ms: MeshData[], x: number) => ms.map(bbox).filter((b) => Math.abs(b.x[0]! - x) < 1e-6 && Math.abs(b.x[1]! - x) < 1e-6);

describe('frame profile meshes (risers, lip, winding)', () => {
  it('a profile that starts with a slope has no lip and a closing riser facing the open centre', () => {
    const geo = extrudeRoom(salon());
    expect(geo.ceilingFrameTops).toHaveLength(8);
    expect(geo.ceilingFrameTops.map((t) => t.ring).sort()).toEqual([0, 0, 0, 0, 1, 1, 1, 1]);
    expect(geo.ceilingFrameRisers).toHaveLength(4); // only the closing riser on the last ring, none at the wall
    const left = onX(geo.ceilingFrameRisers, 0.7);
    expect(left).toHaveLength(1);
    expect(left[0]!.y).toEqual([2.5, 2.7]);
    expect(left[0]!.normal).toEqual([1, 0]); // toward the open centre
    expect(onX(geo.ceilingFrameRisers, 0.02)).toEqual([]); // no lip at the wall
    // "no gap between the wall top and the first face": the first face starts on the wall line at the full height.
    const first = ceilingFaces(salon()).find((f) => f.ring === 0)!;
    expect(first.y[0]).toBe(2.7);
    expect(first.outline[0]).toEqual([0, 0]);
  });

  it('a profile that starts with a vertical entry has the lip at the wall, from h to h - drop(0)', () => {
    const geo = extrudeRoom(double());
    const lip = onX(geo.ceilingFrameRisers, 0.02);
    expect(lip).toHaveLength(1);
    expect(lip[0]!.y).toEqual([2.45, 2.7]);
    expect(lip[0]!.normal).toEqual([1, 0]); // facing into the room
    expect(geo.ceilingFrameRisers).toHaveLength(12); // lip 4 + step 4 + closing 4
  });

  it('a step whose drop FALLS inward faces the open centre, from the lower to the upper height', () => {
    const risers = extrudeRoom(double()).ceilingFrameRisers;
    const step1 = onX(risers, 0.3); // D1 0.25 -> D2 0.12
    expect(step1).toHaveLength(1);
    expect(step1[0]!.y).toEqual([2.45, 2.58]);
    expect(step1[0]!.normal).toEqual([1, 0]);
    const close = onX(risers, 0.6);
    expect(close[0]!.y).toEqual([2.58, 2.7]);
    expect(close[0]!.normal).toEqual([1, 0]);
  });

  it('a step whose drop GROWS inward faces the wall (the higher ceiling is on that side)', () => {
    const grows = roomOf(RECT, frameOf([step(0, 0.12), step(0.3, 0.12), step(0, 0.25), step(0.3, 0.25)]));
    expect(issuesOf(grows)).toEqual([]);
    const risers = extrudeRoom(grows).ceilingFrameRisers;
    const step1 = onX(risers, 0.3);
    expect(step1).toHaveLength(1);
    expect(step1[0]!.y).toEqual([2.45, 2.58]);
    expect(step1[0]!.normal).toEqual([-1, 0]); // toward the wall
    // The opposite walls face the same way relative to their own side.
    const right = extrudeRoom(grows).ceilingFrameRisers.map(bbox).filter((b) => Math.abs(b.x[0]! - 4.7) < 1e-6 && Math.abs(b.x[1]! - 4.7) < 1e-6);
    expect(right).toHaveLength(1);
    expect(right[0]!.normal).toEqual([1, 0]);
  });

  it('every riser normal agrees with its triangle winding, per sign of the drop change', () => {
    for (const room of [double(), salon(), double(L), roomOf(RECT, frameOf([step(0, 0.12), step(0.3, 0.12), step(0, 0.25), step(0.3, 0.25)]))]) {
      for (const m of extrudeRoom(room).ceilingFrameRisers) {
        const n = windingNormal(m);
        expect(n[0]).toBeCloseTo(m.normals[0]!, 5);
        expect(n[2]).toBeCloseTo(m.normals[2]!, 5);
        expect(Math.abs(n[1])).toBeLessThan(1e-6);
      }
    }
  });

  it('the band tops face down; risers and faces never disagree about ring and height', () => {
    const geo = extrudeRoom(double());
    for (const top of geo.ceilingFrameTops) {
      for (let i = 1; i < top.normals.length; i += 3) expect(top.normals[i]).toBeLessThan(0);
    }
    const bands = frameBands(frameProfileGeometry(RECT, frameOf(DOUBLE)) as Extract<ReturnType<typeof frameProfileGeometry>, { ok: true }>);
    expect(bands.map((b) => [b.k, b.dropOuter, b.dropInner])).toEqual([[1, 0.25, 0.25], [3, 0.12, 0.12]]);
    const risers = frameRisers(frameProfileGeometry(RECT, frameOf(DOUBLE)) as Extract<ReturnType<typeof frameProfileGeometry>, { ok: true }>);
    expect(risers.map((r) => [r.topDrop, r.bottomDrop, r.facing])).toEqual([[0.12, 0.25, 'INWARD'], [0, 0.12, 'INWARD']]);
  });

  it('a legacy frame carries no ring key on its faces or tops', () => {
    const legacy = roomOf(RECT, { width: 0.4, elevation: 0.2 });
    expect(ceilingFaces(legacy).every((f) => !('ring' in f))).toBe(true);
    expect(extrudeRoom(legacy).ceilingFrameTops.every((t) => !('ring' in t))).toBe(true);
  });
});

const SPOT: ProductDims = {
  productId: 'rec',
  width: 0.1,
  depth: 0.1,
  height: 0.068,
  anchorType: 'CEILING',
  allowedAnchors: ['CEILING'],
  fixtureType: 'SPOT',
  resolvedRecessDepth: 0.065,
  recessEligible: true,
  recessShape: 'CIRCLE',
  recessPlacementReason: null,
};
const guest = (id: string, x: number, z: number): PlacedItem => ({
  id,
  productId: 'rec',
  variantId: null,
  assetVersion: 1,
  anchor: 'CEILING',
  position: { x, y: 2.9, z },
  rotationY: 0,
  origin: 'MANUAL',
});
const geometryAt = (room: RoomDocument, x: number, z: number) => ceilingRecessGeometry(room, guest('g', x, z), SPOT);

describe('frame profile readers', () => {
  it('recess: a plane per band (frame:k), the flat ledge hosts a spot, the slope refuses it', () => {
    const big: RoomDocument = { ...roomOf([[0, 0], [8, 0], [8, 8], [0, 8]], frameOf([step(0.4, 0.2), step(0.8, 0.2)])), ceilingHeight: 3 };
    expect(ceilingRecessHostAt(big, 0.2, 4)).toMatchObject({ planeKey: 'frame:0' });
    expect(ceilingRecessHostAt(big, 0.8, 4)).toMatchObject({ planeKey: 'frame:1', planeY: 2.8 });
    expect(ceilingRecessHostAt(big, 4, 4)).toMatchObject({ planeKey: 'flat', planeY: 3 });
    const onLedge = geometryAt(big, 0.8, 4);
    expect(onLedge).toMatchObject({ supported: true, planeKey: 'frame:1' });
    const onSlope = geometryAt(big, 0.2, 4);
    expect(onSlope).toMatchObject({ supported: false, reason: 'recess-margin' });
    // 3 cm margin from the foot of the slope (ring 0 at x = 0.4) and from the ledge's end (x = 1.2).
    expect(geometryAt(big, 0.4 + 0.05 + 0.03 + 0.001, 4).supported).toBe(true);
    expect(geometryAt(big, 0.4 + 0.05, 4).supported).toBe(false);
    expect(geometryAt(big, 1.2 - 0.05 - 0.03 - 0.001, 4).supported).toBe(true);
    expect(geometryAt(big, 1.2 - 0.05, 4)).toMatchObject({ supported: false, reason: 'recess-margin' });
    // The model's region segments of the ledge plane are the edges of both rings.
    const segs = ceilingRecessModelOf(big).segments.get('frame:1')!;
    const ringXs = new Set(segs.filter(([a, b]) => a[0] === b[0]).map(([a]) => Math.round(a[0] * 1000)));
    expect(ringXs.has(400)).toBe(true);
    expect(ringXs.has(1200)).toBe(true);
  });

  it('recess: two bands of a double tray are two planes; the ceiling plane above the open centre stays flat', () => {
    const big: RoomDocument = { ...roomOf([[0, 0], [8, 0], [8, 8], [0, 8]], frameOf(DOUBLE)), ceilingHeight: 3 };
    expect(ceilingRecessHostAt(big, 0.15, 4)).toMatchObject({ planeKey: 'frame:1', planeY: 2.75 });
    expect(ceilingRecessHostAt(big, 0.45, 4)).toMatchObject({ planeKey: 'frame:3', planeY: 2.88 });
    expect(ceilingRecessHostAt(big, 0.65, 4)).toMatchObject({ planeKey: 'flat' });
  });

  it('holes: a guest on band k cuts only that band (ring k - 1 outside, ring k inside); a legacy frame keeps the key frame', () => {
    const room: RoomDocument = { ...roomOf([[0, 0], [8, 0], [8, 8], [0, 8]], frameOf([step(0.4, 0.2), step(0.8, 0.2)])), ceilingHeight: 3 };
    const dims = new Map([['rec', SPOT]]);
    const planes = ceilingHolePlanes(room, { ...emptyScene('r'), items: [guest('a', 0.8, 4), guest('b', 4, 4)] }, dims);
    expect([...planes.keys()].sort()).toEqual(['flat', 'frame:1']);
    const band = planes.get('frame:1')!;
    expect(band.holes.map((x) => x.guestId)).toEqual(['a']);
    expect(band.planeY).toBeCloseTo(2.8, 9);
    const xs = band.outline.map((p) => p[0]);
    expect(Math.min(...xs)).toBeCloseTo(0.4, 9); // ring 0 is the outer outline of band 1
    expect(band.innerHoles).toHaveLength(1);
    expect(Math.min(...band.innerHoles[0]!.map((p) => p[0]))).toBeCloseTo(1.2, 9); // ring 1 is the opening
    const legacy = ceilingHolePlanes(
      { ...roomOf([[0, 0], [8, 0], [8, 8], [0, 8]], { width: 0.6, elevation: 0.15 }), ceilingHeight: 3 },
      { ...emptyScene('r'), items: [guest('ring', 0.3, 4)] },
      dims,
    );
    expect([...legacy.keys()]).toEqual(['frame']);
  });

  it('pins today\'s behaviour for a legacy chamfer frame with a spot: one `frame` plane, the whole ring minus the open centre is the hole plane', () => {
    // A pre-existing flaw (§10.14), noted and not fixed here: the `frame` hole plane spans the slope too, only the open centre is excluded.
    const room: RoomDocument = { ...roomOf([[0, 0], [8, 0], [8, 8], [0, 8]], { width: 0.5, elevation: 0.2, transition: { kind: 'CHAMFER', run: 0.25 } }), ceilingHeight: 3 };
    expect(geometryAt(room, 0.12, 4)).toMatchObject({ supported: true, planeKey: 'frame', planeY: 2.8 });
    const planes = ceilingHolePlanes(room, { ...emptyScene('r'), items: [guest('a', 0.12, 4)] }, new Map([['rec', SPOT]]));
    expect([...planes.keys()]).toEqual(['frame']);
    expect(planes.get('frame')!.innerHoles).toHaveLength(1);
    expect(Math.min(...planes.get('frame')!.innerHoles[0]!.map((p) => p[0]))).toBeCloseTo(0.5, 9);
  });

  it('default spots keep clear of every ring of the profile, not only the open centre', () => {
    const roomDoc = parseRoomDocument({
      schemaVersion: 1,
      source: 'TEMPLATE',
      originClass: 'C',
      floorPolygon: [[0, 0], [6, 0], [6, 5], [0, 5]],
      ceilingHeight: 2.7,
      ceilingFrame: frameOf([step(0, 0.25), step(0.5, 0.25), step(0, 0.12), step(0.5, 0.12)]),
    });
    const layout = defaultSpotLayout(roomDoc);
    expect(layout.points.length).toBeGreaterThan(0);
    const geo = frameProfileGeometry(roomDoc.floorPolygon, roomDoc.ceilingFrame!);
    expect(geo.ok).toBe(true);
    if (!geo.ok) return;
    const clear = DEFAULT_SPOT_CLEARANCE.footprintRadius + DEFAULT_SPOT_CLEARANCE.ceilingEdge;
    for (const p of layout.points)
      for (const ring of [geo.rings[1]!, geo.rings[3]!])
        for (let i = 0; i < ring.length; i++)
          expect(distancePointToSegment(p, ring[i]!, ring[(i + 1) % ring.length]!)).toBeGreaterThanOrEqual(clear - 1e-9);
  });

  it('a curtain rail across a step reads the lowest ceiling it crosses', () => {
    // Rod on wall 0 at the 22 cm standoff. Band 1 (z < 0.15) is D1 = 0.25, band 3 (0.15 < z < 0.45) is D2 = 0.12.
    const room = roomOf(RECT, frameOf([step(0, 0.25), step(0.15, 0.25), step(0, 0.12), step(0.3, 0.12)]));
    expect(railLocalCeiling({ wallIndex: 0, offset: 0.05, length: 0.9 }, room)).toBeCloseTo(2.45, 9); // starts inside the left wall's deep band
    expect(railLocalCeiling({ wallIndex: 0, offset: 0.5, length: 0.9 }, room)).toBeCloseTo(2.58, 9); // all on the shallow band
    expect(railLocalCeiling({ wallIndex: 0, offset: 1.5, length: 1 }, roomOf(RECT))).toBeCloseTo(2.7, 9);
    // Never higher than the height surface it samples.
    for (const t of [0, 0.3, 0.7, 1]) expect(railLocalCeiling({ wallIndex: 0, offset: 0.05, length: 0.9 }, room)).toBeLessThanOrEqual(h(room, 0.05 + 0.9 * t, 0.22) + 1e-9);
  });

  it('capture checks read the faces: a window above the tray at the wall asks', () => {
    const base = parseRoomDocument({
      schemaVersion: 1,
      source: 'CONFIGURATOR_RECT',
      originClass: 'C',
      floorPolygon: RECT,
      ceilingHeight: 2.7,
      openings: [{ id: 'o', wallIndex: 0, type: 'WINDOW', width: 1, height: 0.8, sillHeight: 1.7, offset: 1, swing: 'NONE' }],
      ceilingFrame: frameOf(DOUBLE),
    });
    const codes = (r: RoomDocument) => captureChecks(r).items.map((i) => i.code);
    expect(codes(base)).toContain('OPENING_ABOVE_CEILING'); // top 2.5 > 2.45 at the wall
    expect(codes({ ...base, openings: [{ ...base.openings[0]!, sillHeight: 1.6 }] })).not.toContain('OPENING_ABOVE_CEILING');
    // The salon starts at the full height on the wall line: the same window is fine there.
    expect(codes({ ...base, ceilingFrame: frameOf(SALON) })).not.toContain('OPENING_ABOVE_CEILING');
  });

  it('structures: a hanging wall is hidden by the profile only where it really is lower', () => {
    const hanging = (drop: number): RoomStructure => ({ id: 's', kind: 'WALL', shape: 'RECT', x: 2.5, z: 0.15, width: 2, depth: 0.1, rotationY: 0, drop }) as RoomStructure;
    const room = (drop: number, frame: CeilingFrame) => ({ ...roomOf(RECT, frame), structures: [hanging(drop)] });
    // z 0.10 to 0.20 under the salon slope: the drop there is only 0.05 to 0.10.
    expect(structureWarnings(room(0.2, frameOf(SALON))).map((w) => w.code)).toEqual([]);
    expect(structureWarnings(room(0.04, frameOf(SALON))).map((w) => w.code)).toEqual(['STRUCTURE_HIDDEN_BY_CEILING']);
    expect(structureWarnings(room(0.2, frameOf(DOUBLE))).map((w) => w.code)).toEqual(['STRUCTURE_HIDDEN_BY_CEILING']); // flat 0.25 tray
  });

  it('openings: the whole frame band counts as non-flat, the open centre does not', () => {
    const r = salon();
    const box = (x0: number, z0: number, x1: number, z1: number): Vec2[] => [[x0, z0], [x1, z0], [x1, z1], [x0, z1]];
    expect(openingMeetsNonFlatCeiling(r, box(2, 1.5, 3, 2.5))).toBe(false);
    expect(openingMeetsNonFlatCeiling(r, box(0.5, 1.5, 1.5, 2.5))).toBe(true);
    expect(openingMeetsNonFlatCeiling(r, box(0.72, 1.5, 1.5, 2.5))).toBe(false); // clear of the last ring (0.7) by 2 cm
  });

  it('frameOpenOf: the exact last ring for a profile, the lenient inset for any other frame', () => {
    const open = frameOpenOf(RECT, frameOf(SALON))!;
    expect(Math.min(...open.map((p) => p[0]))).toBeCloseTo(0.7, 9);
    const legacy = { width: 0.4, elevation: 0.2 };
    expect(frameOpenOf(RECT, legacy)).toEqual(ceilingFrameOpenPolygon(RECT, legacy));
    expect(frameOpenOf(RECT, { ...legacy, transition: { kind: 'FULL' } })).toEqual(ceilingFrameOpenPolygon(RECT, legacy));
  });
});

describe('frame profile fallback (§10.9): never a throw, never an empty ceiling', () => {
  const bad: [string, CeilingFrame][] = [
    ['empty', { width: 0.5, elevation: 0.2, profile: [] }],
    ['all-zero', { width: 0.5, elevation: 0.2, profile: [step(0, 0)] }],
    ['trailing riser', { width: 0.5, elevation: 0.2, profile: [step(0.3, 0.2), step(0, 0.4)] }],
    ['garbage entries', { width: 0.5, elevation: 0.2, profile: [null, { run: 'x' }] as unknown as FrameStep[] }],
    ['stale transition', { ...frameOf(SALON), transition: { kind: 'FULL' } }],
    ['no longer fits', frameOf([step(2, 0.2), step(0.5, 0.2)])],
  ];
  const sceneDims = new Map([['rec', SPOT]]);
  const scene = { ...emptyScene('r'), items: [guest('a', 1, 1), guest('b', 3, 2)] };
  it('every reader survives', () => {
    for (const [name, frame] of bad) {
      const room = roomOf(RECT, frame);
      const fn = () => {
        ceilingFaces(room);
        extrudeRoom(room);
        h(room, 0.2, 2);
        h(room, 2.5, 2);
        minCeilingOverFootprint(room, [[1, 1], [2, 1], [2, 2], [1, 2]]);
        issuesOf(room);
        ceilingRecessGeometry(room, guest('g', 1, 1), SPOT);
        ceilingHolePlanes(room, scene, sceneDims);
        defaultSpotLayout(room as RoomDocument);
        railLocalCeiling({ wallIndex: 0, offset: 0.2, length: 1 }, room);
        captureChecks({ ...room, openings: [], capturedObjects: [] } as unknown as RoomDocument);
        structureWarnings({ ...room, structures: [] });
        openingMeetsNonFlatCeiling(room, [[1, 1], [2, 1], [2, 2], [1, 2]]);
        frameOpenOf(RECT, frame);
      };
      expect(fn, name).not.toThrow();
    }
  });

  it('an unusable profile is drawn as the flat band of the total run at the max drop, and validation reports it', () => {
    const trailing = roomOf(RECT, { width: 0.5, elevation: 0.2, profile: [step(0.3, 0.2), step(0, 0.4)] });
    // total run 0.3, max drop 0.4: the legacy flat band
    expect(h(trailing, 0.15, 2)).toBeCloseTo(2.3, 9);
    expect(h(trailing, 0.35, 2)).toBeCloseTo(2.7, 9);
    expect(ceilingFaces(trailing)).toHaveLength(4);
    expect(ceilingFaces(trailing).every((f) => f.ring === undefined && f.kind === 'FLAT')).toBe(true);
    expect(extrudeRoom(trailing).ceilingFrameTops).toHaveLength(4);
    expect(issuesOf(trailing).map((i) => i.reason)).toEqual(['TRAILING_RISER']);
    expect(legacyFrameOf(trailing.ceilingFrame!)).toEqual({ width: 0.3, elevation: 0.4 });
    // The recess plane of the fallback band is the legacy key.
    expect(ceilingRecessHostAt(trailing, 0.15, 2).planeKey).toBe('frame');
  });

  it('a profile that no longer fits the outline lowers the whole room like the legacy frame with no open centre', () => {
    const tooWide = roomOf(RECT, frameOf([step(0, 0.2), step(2.5, 0.2), step(0.5, 0.2)]));
    expect(ceilingFaces(tooWide)).toHaveLength(1);
    expect(ceilingFaces(tooWide)[0]).toMatchObject({ wholeRoom: true, source: 'FRAME', kind: 'FLAT' });
    expect(h(tooWide, 2.5, 2)).toBeCloseTo(2.5, 9);
    expect(extrudeRoom(tooWide).ceilingFrameTops).toHaveLength(0);
    expect(issuesOf(tooWide).map((i) => [i.code, i.reason])).toEqual([['CEILING_FRAME_TOO_WIDE', 'NESTING']]);
  });

  it('a profile with no effect (nothing to draw) leaves the ceiling flat', () => {
    for (const frame of [bad[0]![1], bad[1]![1]]) {
      const room = roomOf(RECT, frame);
      expect(ceilingFaces(room)).toEqual([]);
      expect(h(room, 0.1, 2)).toBe(2.7);
      expect(extrudeRoom(room).ceilingFrameTops).toEqual([]);
      expect(extrudeRoom(room).ceilingFrameRisers).toEqual([]);
    }
  });

  it('the same profile edited to fit again is drawn from the profile', () => {
    const fits = roomOf([[0, 0], [8, 0], [8, 7], [0, 7]], frameOf([step(0, 0.2), step(2.5, 0.2), step(0.5, 0.2)]));
    expect(ceilingFaces(fits).map((f) => f.ring)).toEqual([1, 1, 1, 1, 2, 2, 2, 2]);
    const shrunk = { ...fits, floorPolygon: RECT.map(([x, z]) => [x, z] as Vec2) };
    expect(ceilingFaces(shrunk).map((f) => f.ring)).toEqual([undefined]);
  });
});

describe('frame profile validation of the legacy transition frame is untouched', () => {
  it('validateFrameProfile is a no-op for a frame without a profile', () => {
    expect(validateFrameProfile({ width: 0.4, elevation: 0.2 })).toBeNull();
    expect(issuesOf(roomOf(RECT, { width: 3, elevation: 0.2 })).map((i) => [i.code, i.reason])).toEqual([['CEILING_FRAME_TOO_WIDE', undefined]]);
  });
});

// Property: the lenient legacy inset (`ceilingFrameOpenPolygon`, per-vertex mitre) against the exact last ring.
describe('lenient open polygon vs the exact last ring (fuzz; documents where they differ)', () => {
  let seed = 20261115;
  const rand = () => {
    seed = (seed * 1664525 + 1013904223) % 4294967296;
    return seed / 4294967296;
  };
  const randomPolygon = (): Vec2[] => {
    // A star-shaped polygon around a random centre: sorted angles, random radii. Simple, mostly convex-ish with some reflex vertices.
    const n = 4 + Math.floor(rand() * 5);
    const angles = Array.from({ length: n }, () => rand() * Math.PI * 2).sort((a, b) => a - b);
    return angles.map((a) => {
      const r = 2 + rand() * 3;
      return [Math.cos(a) * r, Math.sin(a) * r] as Vec2;
    });
  };
  it('where the exact ring exists the lenient vertex is the same unless its mitre was capped (longer than 2 x the width)', () => {
    let exactOk = 0;
    let lenientOnly = 0;
    let exactOnly = 0;
    let capped = 0;
    let sameCount = 0;
    for (let i = 0; i < 600; i++) {
      const poly = randomPolygon();
      const w = 0.1 + rand() * 0.8;
      const frame = frameOf([step(w, 0.2)]);
      const exact = frameProfileGeometry(poly, frame);
      const lenient = ceilingFrameOpenPolygon(poly, { width: w });
      if (!exact.ok) {
        if (lenient) lenientOnly++; // the lenient inset accepts a ring the exact test refuses (MITRE_TOO_LONG at a sharp corner or a short leg)
        continue;
      }
      exactOk++;
      if (!lenient) {
        exactOnly++;
        continue;
      }
      const ccw = exact.poly;
      exact.open.forEach((e, k) => {
        const mitre = Math.hypot(e[0] - ccw[k]![0], e[1] - ccw[k]![1]);
        const l = lenient[k]!;
        const along = Math.hypot(l[0] - ccw[k]![0], l[1] - ccw[k]![1]);
        if (mitre <= 2 * w + 1e-9) {
          sameCount++;
          expect(Math.hypot(l[0] - e[0], l[1] - e[1])).toBeLessThan(1e-6);
        } else {
          // Capped: the lenient vertex lies on the same ray from the corner, at exactly 2 x the width (sharp corners only).
          capped++;
          expect(along).toBeCloseTo(2 * w, 6);
        }
      });
    }
    expect(exactOk).toBeGreaterThan(50);
    expect(sameCount).toBeGreaterThan(100);
    expect(capped).toBeGreaterThan(0); // the fuzz does reach sharp corners
    // Documented: the lenient test never refuses a ring the exact one builds (for this seed); it accepts some the exact one refuses.
    expect(exactOnly).toBe(0);
    expect(lenientOnly).toBeGreaterThan(0);
  });
});

describe('LV-8d review fixes', () => {
  const dims = new Map([['rec', SPOT]]);
  const asRoom = (floor: Vec2[], frame: CeilingFrame, ceilingHeight = 2.7) =>
    parseRoomDocument({ schemaVersion: 1, source: 'TEMPLATE', originClass: 'C', floorPolygon: floor, ceilingHeight, ceilingFrame: frame });
  const SIX_BY_FIVE: Vec2[] = [[0, 0], [6, 0], [6, 5], [0, 5]];

  it('default spots: a wide legacy CHAMFER frame keeps today\'s layout (pinned, slopes are a profile-only rule)', () => {
    // Recorded from the untouched code: with a wide CHAMFER (flat 0..1 m, slope 1..2 m) six spots sit on the slope. That is the
    // existing behaviour and is NOT changed for legacy frames; only a profile frame forbids its slopes.
    const room = asRoom(SIX_BY_FIVE, { width: 2, elevation: 0.2, transition: { kind: 'CHAMFER', run: 1 } });
    const points = defaultSpotLayout(room).points;
    expect(points).toEqual(LEGACY_CHAMFER_SPOTS);
    const slopes = ceilingFaces(room).filter((f) => f.kind === 'SLOPE');
    expect(points.filter(([x, z]) => slopes.some((f) => pointInPolygon([x, z], f.outline)))).toHaveLength(6);
  });

  it('default spots: none on a SLOPE face of a profile, and those on the flat ledge are accepted by the recess rules', () => {
    const frame = frameOf([step(0.6, 0.2), step(0.9, 0.2)]);
    const room = asRoom(SIX_BY_FIVE, frame);
    expect(issuesOf(room)).toEqual([]);
    const layout = defaultSpotLayout(room);
    expect(layout.points.length).toBeGreaterThan(0);
    const faces = ceilingFaces(room);
    for (const [x, z] of layout.points) {
      for (const f of faces.filter((f) => f.kind === 'SLOPE')) expect(pointInPolygon([x, z], f.outline), `${x},${z} on a slope`).toBe(false);
    }
    const onLedge = layout.points.filter(([x, z]) => faces.some((f) => f.kind === 'FLAT' && pointInPolygon([x, z], f.outline)));
    for (const [x, z] of onLedge) expect(ceilingRecessGeometry(room, guest('g', x, z), SPOT), `${x},${z}`).toMatchObject({ supported: true });
    // A profile whose ledge is wider than the spot margin really puts spots on it (the rule is not just emptying the layout).
    const wide = asRoom([[0, 0], [8, 0], [8, 6], [0, 6]], frameOf([step(0.6, 0.2), step(2.4, 0.2)]));
    expect(defaultSpotLayout(wide).points.some(([x, z]) => ceilingFaces(wide).some((f) => f.kind === 'FLAT' && pointInPolygon([x, z], f.outline)))).toBe(true);
  });

  it('a degenerate stored profile is no frame in the recess model and the holes: no `frame` key, the main ceiling is cut', () => {
    const big = (frame: CeilingFrame): RoomDocument => ({ ...roomOf([[0, 0], [8, 0], [8, 8], [0, 8]], frame), ceilingHeight: 3 });
    for (const profile of [[], [step(0, 0)], [step(0.3, 0)], [step(0, 0.2)]]) {
      const room = big({ width: 0.5, elevation: 0.2, profile });
      expect(ceilingRecessHostAt(room, 0.15, 4)).toMatchObject({ planeKey: 'flat', planeY: 3 });
      expect([...ceilingRecessModelOf(room).planeY.keys()]).toEqual(['flat']);
      expect(geometryAt(room, 0.15, 4).supported).toBe(true); // 15 cm from the wall, flat ceiling
      const planes = ceilingHolePlanes(room, { ...emptyScene('r'), items: [guest('a', 0.15, 4)] }, dims);
      expect([...planes.keys()]).toEqual(['flat']);
      expect(planes.get('flat')!.holes.map((hole) => hole.guestId)).toEqual(['a']);
    }
  });

  it('a profile with a mid vertical step and a last band sloping to drop 0 has recess keys per band', () => {
    const profile = [step(0, 0.25), step(0.3, 0.25), step(0, 0.12), step(0.3, 0.12), step(0.4, 0)];
    const room: RoomDocument = { ...roomOf([[0, 0], [8, 0], [8, 8], [0, 8]], frameOf(profile)), ceilingHeight: 3 };
    expect(issuesOf(room)).toEqual([]);
    expect(ceilingRecessHostAt(room, 0.15, 4)).toMatchObject({ planeKey: 'frame:1', planeY: 2.75 });
    expect(ceilingRecessHostAt(room, 0.45, 4)).toMatchObject({ planeKey: 'frame:3', planeY: 2.88 });
    expect(ceilingRecessHostAt(room, 0.8, 4)).toMatchObject({ planeKey: 'frame:4' }); // the slope
    expect(ceilingRecessHostAt(room, 1.2, 4)).toMatchObject({ planeKey: 'flat', planeY: 3 }); // the open centre (last ring at 1.0)
    expect([...ceilingRecessModelOf(room).planeY.keys()].sort()).toEqual(['flat', 'frame:1', 'frame:3', 'frame:4']);
    expect(geometryAt(room, 0.8, 4)).toMatchObject({ supported: false, reason: 'recess-margin' });
    expect(geometryAt(room, 0.45, 4)).toMatchObject({ supported: true, planeKey: 'frame:3' });
    // The ceiling over the slope end meets the main ceiling: no closing riser (last drop 0).
    expect(extrudeRoom(room).ceilingFrameRisers).toHaveLength(8); // lip 4 + the step on ring 1, 4
  });

  it('memo freshness: replacing the frame object with a changed profile gives fresh issues and faces', () => {
    const room = salon();
    expect(issuesOf(room)).toEqual([]);
    const before = ceilingFaces(room);
    expect(before).toHaveLength(8);
    // Same room object, a new frame object (as the editor does): the memos must not return the old answer.
    const edited = Object.assign(room, { ceilingFrame: frameOf([step(0.4, 0.2), step(0.3, 0.3)]) });
    expect(ceilingFaces(edited)).not.toBe(before);
    expect(ceilingFaces(edited).find((f) => f.ring === 1)!.y[2]).toBeCloseTo(2.4, 9);
    expect(h(edited, 0.55, 2)).toBeCloseTo(2.45, 9); // half way down the second slope
    Object.assign(room, { ceilingFrame: frameOf([step(0.4, 0.2), step(0, 0.2)]) });
    expect(issuesOf(room).map((i) => i.reason)).toEqual(['TRAILING_RISER']);
    Object.assign(room, { ceilingFrame: frameOf(SALON) });
    expect(issuesOf(room)).toEqual([]);
    expect(ceilingFaces(room)).toHaveLength(8);
  });

  it('one issue for a bad profile: no range, headroom or ring issue next to CEILING_FRAME_PROFILE_INVALID', () => {
    const issues = issuesOf({ ...roomOf(RECT, frameOf([step(0.4, 1.4), step(0, 1.8)])), ceilingHeight: 2.7 });
    expect(issues.map((i) => i.code)).toEqual(['CEILING_FRAME_PROFILE_INVALID']);
    expect(issuesOf(roomOf(RECT, frameOf([step(0.3, 0)]))).map((i) => i.code)).toEqual(['CEILING_FRAME_PROFILE_INVALID']);
  });

  it('holes on frame:k in a clockwise-wound room: outline CCW, the ring as a clockwise opening', () => {
    const cw: Vec2[] = [[0, 0], [0, 8], [8, 8], [8, 0]];
    const room: RoomDocument = { ...roomOf(cw, frameOf([step(0.4, 0.2), step(0.8, 0.2)])), ceilingHeight: 3 };
    const planes = ceilingHolePlanes(room, { ...emptyScene('r'), items: [guest('a', 0.8, 4)] }, dims);
    expect([...planes.keys()]).toEqual(['frame:1']);
    const band = planes.get('frame:1')!;
    expect(band.holes.map((x) => x.guestId)).toEqual(['a']);
    expect(signedArea(band.outline)).toBeGreaterThan(0);
    expect(signedArea(band.innerHoles[0]!)).toBeLessThan(0);
    expect(Math.min(...band.outline.map((p) => p[0]))).toBeCloseTo(0.4, 9);
    expect(Math.min(...band.innerHoles[0]!.map((p) => p[0]))).toBeCloseTo(1.2, 9);
  });
});

const LEGACY_CHAMFER_SPOTS: Vec2[] = [[0.4, 0.4], [1.7, 0.4], [3, 0.4], [4.3, 0.4], [5.6, 0.4], [0.4, 1.8], [1.7, 1.8], [3, 1.8], [4.3, 1.8], [5.6, 1.8], [0.4, 3.2], [1.7, 3.2], [3, 3.2], [4.3, 3.2], [5.6, 3.2], [0.4, 4.6], [1.7, 4.6], [3, 4.6], [4.3, 4.6], [5.6, 4.6]];
