import { describe, expect, it } from 'vitest';
import { type RoomDocument } from '@keyif/scene-schema';
import { defaultSpotLayout } from './defaultSpots';
import {
  nearestWall,
  OVAL_TARGET_OFFSET,
  ovalAim,
  pickDefaultWashers,
  WASH_MAX_WALL_DISTANCE,
  washGeometry,
  washOptics,
} from './washOptics';
import { fluxBoost, OPTIC_TRANSMISSION, spotOptics, WASH_PENUMBRA } from './spotOptics';

const deg = (rad: number) => (rad * 180) / Math.PI;
const rect = (w: number, d: number): RoomDocument => ({
  schemaVersion: 1,
  source: 'CONFIGURATOR_POLYGON',
  originClass: 'C',
  floorPolygon: [
    [0, 0],
    [w, 0],
    [w, d],
    [0, d],
  ],
  ceilingHeight: 2.7,
  openings: [],
  capturedObjects: [],
  raisedAreas: [],
  ceilingAreas: [],
});
const room = rect(6, 5);
const ceiling = { anchor: 'CEILING' };

describe('wash eligibility (spec 6.4)', () => {
  it('is eligible up to 0.9 m from the nearest wall (XZ) and not beyond', () => {
    expect(WASH_MAX_WALL_DISTANCE).toBe(0.9);
    expect(washGeometry(room, ceiling, [0.89, 2.58, 2.5])).not.toBeNull();
    expect(washGeometry(room, ceiling, [0.9, 2.58, 2.5])).not.toBeNull();
    expect(washGeometry(room, ceiling, [0.91, 2.58, 2.5])).toBeNull();
    expect(washGeometry(room, ceiling, [3, 2.58, 2.5])).toBeNull();
  });

  it('only a CEILING item washes', () => {
    for (const anchor of ['FLOOR', 'WALL', 'SURFACE'])
      expect(washGeometry(room, { anchor }, [0.5, 2.58, 2.5])).toBeNull();
  });

  it('ties between two walls go to the lowest wall index (a corner)', () => {
    const corner = washGeometry(room, ceiling, [0.5, 2.58, 0.5])!;
    expect(corner.wallIndex).toBe(0);
    expect(corner.target[0]).toBeCloseTo(0.5, 12);
    expect(corner.target[2]).toBeCloseTo(0, 12);
    // Strictly nearer to the x = 0 wall (index 3) than to the z = 0 wall (index 0).
    expect(washGeometry(room, ceiling, [0.4, 2.58, 0.5])!.wallIndex).toBe(3);
    expect(nearestWall(room, [5.8, 2.5])!.wall.index).toBe(1);
  });

  it('is deterministic: the same position gives the same answer, and a spot moved away and back is not remembered', () => {
    const at = [0.7, 2.58, 1.2] as const;
    const first = washGeometry(room, ceiling, at);
    washGeometry(room, ceiling, [3, 2.58, 2.5]);
    expect(washGeometry(room, ceiling, at)).toEqual(first);
  });

  it('the worked example: wall 0.5 m away, light at 2.58 m: axis 21.2, half-angle 45.2, aim at half height on the wall', () => {
    const g = washGeometry(room, ceiling, [0.5, 2.58, 2.5])!;
    expect(g.wallIndex).toBe(3);
    expect(g.distance).toBeCloseTo(0.5, 12);
    expect(g.axisTiltDeg).toBeCloseTo(21.2, 1);
    expect(g.halfAngleDeg).toBeCloseTo(45.2, 1);
    expect(g.target[0]).toBeCloseTo(0, 12);
    expect(g.target[1]).toBeCloseTo(1.29, 12);
    expect(g.target[2]).toBeCloseTo(2.5, 12);
  });

  it('wall 0.9 m away gives the 42.6 degree half-angle measured in S0', () => {
    const g = washGeometry(room, ceiling, [0.9, 2.58, 2.5])!;
    expect(g.axisTiltDeg).toBeCloseTo(34.9, 1);
    expect(g.halfAngleDeg).toBeCloseTo(42.6, 1);
  });

  it('clamps the half-angle to 30..60', () => {
    expect(washGeometry(room, ceiling, [0.06, 2.58, 2.5])!.halfAngleDeg).toBe(30);
    expect(washGeometry(room, ceiling, [0.9, 20, 2.5])!.halfAngleDeg).toBe(60);
  });

  it('a spot beside the end of a wall aims at the nearest point of the segment (its end), not at an extended line', () => {
    const l: RoomDocument = {
      ...rect(6, 5),
      floorPolygon: [
        [0, 0],
        [6, 0],
        [6, 2],
        [3, 2],
        [3, 5],
        [0, 5],
      ],
    };
    const g = washGeometry(l, ceiling, [2.7, 2.58, 1.7])!;
    expect(g.wallIndex).toBe(2);
    expect(g.target[0]).toBeCloseTo(3, 12);
    expect(g.target[2]).toBeCloseTo(2, 12);
    expect(g.distance).toBeCloseTo(Math.hypot(0.3, 0.3), 12);
  });

  it('washOptics wraps the geometry: cookie wash, the near-hard wash edge, the geometry half-angle; null when not eligible', () => {
    const w = washOptics(room, ceiling, [0.5, 2.58, 2.5])!;
    expect(w.optics.cookie).toBe('wash');
    expect(w.optics.penumbra).toBe(WASH_PENUMBRA);
    expect(deg(w.optics.angle)).toBeCloseTo(w.geometry.halfAngleDeg, 9);
    expect(washOptics(room, ceiling, [3, 2.58, 2.5])).toBeNull();
  });
});

describe('wash guards (20a2 review)', () => {
  it('non-finite positions are never eligible', () => {
    for (const at of [
      [Number.NaN, 2.58, 2.5],
      [0.5, Number.NaN, 2.5],
      [0.5, 2.58, Number.NaN],
      [Number.POSITIVE_INFINITY, 2.58, 2.5],
      [0.5, Number.NEGATIVE_INFINITY, 2.5],
    ] as const)
      expect(washGeometry(room, ceiling, at)).toBeNull();
    expect(nearestWall(room, [Number.NaN, 1])).toBeNull();
    expect(washOptics(room, ceiling, [Number.NaN, 2.58, 2.5])).toBeNull();
  });

  it('nearestWall skips zero-length and non-finite walls', () => {
    const odd: RoomDocument = {
      ...rect(6, 5),
      floorPolygon: [
        [0, 0],
        [0, 0],
        [6, 0],
        [6, 5],
        [0, 5],
      ],
    };
    const near = nearestWall(odd, [0.3, 2.5])!;
    expect(Number.isFinite(near.distance)).toBe(true);
    expect(near.wall.length).toBeGreaterThan(0);
    const broken: RoomDocument = {
      ...rect(6, 5),
      floorPolygon: [
        [0, 0],
        [6, 0],
        [Number.NaN, 5],
        [0, 5],
      ],
    };
    expect(nearestWall(broken, [3, 0.4])!.wall.index).toBe(0);
    expect(washGeometry(broken, ceiling, [3, 2.58, 0.4])!.wallIndex).toBe(0);
  });

  it('a spot within 0.05 m of a wall is not eligible (the aim degenerates); 0.05 m is', () => {
    expect(washGeometry(room, ceiling, [0.049, 2.58, 2.5])).toBeNull();
    expect(washGeometry(room, ceiling, [0.0, 2.58, 2.5])).toBeNull();
    expect(washGeometry(room, ceiling, [0.05, 2.58, 2.5])).not.toBeNull();
  });
});

describe('WASH gain decision (14.16.8): total transmission 2 times the flux boost of the drawn cone', () => {
  // Spec 6.1 says "1.0 x 2.0"; 11.3 P2 and numbers.mjs ("wash") compute the wall with the flux boost on top, and the intensity gain of 2
  // is what lifts the lower wall to the target. Pinned: gain = 2 * fluxBoost(angle), the formula of 6.2 with T = 2.
  const g = washGeometry(room, ceiling, [0.5, 2.58, 2.5])!;
  const o = spotOptics({ beamDeg: 100, optic: 'WASH', wash: { halfAngleDeg: g.halfAngleDeg } });
  const I = 6 * 0.9 * o.gain;
  const att = (d: number) => (1 / (d * d)) * Math.pow(1 - Math.pow(d / 6, 4), 2);
  const E = (drop: number) => {
    const d = Math.hypot(0.5, drop);
    return I * att(d) * (0.5 / d);
  };

  it('is exactly T x fluxBoost with T = 2', () => {
    expect(OPTIC_TRANSMISSION.WASH).toBe(2);
    expect(o.gain).toBeCloseTo(2 * fluxBoost(o.angle), 12);
    expect(o.gain).toBeCloseTo(2.2, 1);
  });

  it('reproduces the P2 wall numbers: the raw wall at 2.0 m below is E 0.66 and at 1.5 m below 1.5 (the cookie then holds 1.0 from 1.5 m up)', () => {
    expect(E(2)).toBeGreaterThan(0.66 * 0.97);
    expect(E(2)).toBeLessThan(0.66 * 1.03);
    expect(E(1.5)).toBeGreaterThan(1.45);
    expect(E(1.5)).toBeLessThan(1.55);
    // Without the factor 2 (T = 1) the lower wall would stay at 0.33 and the P2 range 0.66..1.0 could not be met.
    expect(E(2) / 2).toBeLessThan(0.34);
  });
});

describe('oval axis and target offset (spec 6.3)', () => {
  it("the long axis is the item's local X, (cos yaw, -sin yaw), and the target moves 1e-3 m perpendicular to it", () => {
    for (const yawDeg of [0, 45, 90, 135, 200]) {
      const yaw = (yawDeg * Math.PI) / 180;
      const { longAxis, target } = ovalAim([2, 2.6, 3], yaw);
      expect(Math.hypot(longAxis[0], longAxis[1])).toBeCloseTo(1, 12);
      const dx = target[0] - 2;
      const dz = target[2] - 3;
      expect(Math.hypot(dx, dz)).toBeCloseTo(OVAL_TARGET_OFFSET, 12);
      expect(dx * longAxis[0] + dz * longAxis[1]).toBeCloseTo(0, 12);
      expect(target[1]).toBe(0);
    }
    expect(ovalAim([2, 2.6, 3], 0).longAxis[0]).toBe(1);
    // The sign follows the spike (target = pos - off, off = (sin yaw, cos yaw) * eps): lookAt's u axis is then +(cos yaw, -sin yaw).
    expect(ovalAim([2, 2.6, 3], 0).target).toEqual([2, 0, 3 - OVAL_TARGET_OFFSET]);
    const quarter = ovalAim([2, 2.6, 3], Math.PI / 2);
    expect(quarter.target[0]).toBeCloseTo(2 - OVAL_TARGET_OFFSET, 12);
    expect(quarter.target[2]).toBeCloseTo(3, 12);
    expect(quarter.longAxis[0]).toBeCloseTo(0, 12);
    expect(quarter.longAxis[1]).toBeCloseTo(-1, 12);
    // lookAt (aim d = target - position, up = +y): u = up x (-d) normalised = (dz, 0, -dx) direction; here that must equal the long axis.
    for (const yaw of [0, 0.7, 2, 4]) {
      const { longAxis, target } = ovalAim([2, 2.6, 3], yaw);
      const dx = target[0] - 2;
      const dz = target[2] - 3;
      const len = Math.hypot(dx, dz);
      expect(-dz / len).toBeCloseTo(longAxis[0], 9);
      expect(dx / len).toBeCloseTo(longAxis[1], 9);
    }
  });
});

describe('pickDefaultWashers (14.15.3, P9 wash rule)', () => {
  const layout = defaultSpotLayout(room);
  const points = layout.points as [number, number][];

  it('picks min(cookieSlots, floor(n / 3)) washers, ascending, deterministic', () => {
    expect(points.length).toBe(20);
    expect(pickDefaultWashers(room, points, 2)).toHaveLength(2);
    expect(pickDefaultWashers(room, points, 3)).toHaveLength(3);
    expect(pickDefaultWashers(room, points, 3)).toEqual(pickDefaultWashers(room, points, 3));
    const picked = pickDefaultWashers(room, points, 3);
    expect([...picked].sort((a, b) => a - b)).toEqual(picked);
    expect(pickDefaultWashers(room, points, 0)).toEqual([]);
    for (const slots of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY])
      expect(pickDefaultWashers(room, points, slots)).toEqual([]);
    expect(pickDefaultWashers(room, points, 2.9)).toHaveLength(2); // finite: floored
    expect(pickDefaultWashers(room, points.slice(0, 4), 3)).toEqual([]); // floor(4/3) = 1 allowed, but a 2 x 2 grid has no 3 rows
  });

  it('a washer is a perimeter spot within reach, never a corner, with an inner row behind it', () => {
    for (const index of pickDefaultWashers(room, points, 3)) {
      const p = points[index]!;
      expect(washGeometry(room, ceiling, [p[0], 2.6, p[1]])).not.toBeNull();
      const near = nearestWall(room, p)!;
      const n = near.wall.inwardNormal;
      expect(points.some((q) => (q[0] - p[0]) * n[0] + (q[1] - p[1]) * n[1] > 0.3)).toBe(true);
    }
    for (const index of pickDefaultWashers(room, points, 3)) {
      const p = points[index]!;
      const dists = [p[0], 6 - p[0], p[1], 5 - p[1]];
      expect(dists.filter((d) => d <= WASH_MAX_WALL_DISTANCE).length).toBe(1);
    }
  });

  it('two washers sit far apart (farthest-point spread along the walls)', () => {
    const [a, b] = pickDefaultWashers(room, points, 2).map((i) => points[i]!);
    expect(Math.hypot(a![0] - b![0], a![1] - b![1])).toBeGreaterThan(3);
  });

  it('no wash in a room with fewer than 3 rows or 3 columns', () => {
    const narrow = rect(6, 1.8);
    const narrowPoints = defaultSpotLayout(narrow).points as [number, number][];
    expect(pickDefaultWashers(narrow, narrowPoints, 3)).toEqual([]);
    const small = rect(3, 3);
    expect(
      pickDefaultWashers(small, defaultSpotLayout(small).points as [number, number][], 3),
    ).toEqual([]);
  });

  it('works on the L-shaped template room and never picks a corner spot', () => {
    const l: RoomDocument = {
      ...rect(4.2, 4.5),
      floorPolygon: [
        [0, 0],
        [4.2, 0],
        [4.2, 4.5],
        [1.4, 4.5],
        [1.4, 3.2],
        [0, 3.2],
      ],
    };
    const lp = defaultSpotLayout(l).points as [number, number][];
    const picked = pickDefaultWashers(l, lp, 3);
    expect(picked.length).toBeLessThanOrEqual(3);
    for (const i of picked)
      expect(washGeometry(l, ceiling, [lp[i]![0], 2.6, lp[i]![1]])).not.toBeNull();
  });
});
