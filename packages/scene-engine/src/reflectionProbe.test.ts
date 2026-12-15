import { describe, expect, it } from 'vitest';
import type { Vec2 } from '@keyif/scene-schema';
import { rotatePlanPoint } from './homeView';
import { pointInPolygon } from './polygon';
import {
  PROBE_HEIGHT_M,
  PROBE_MIN_CLEARANCE_M,
  fromProbeBoxFrame,
  orientedFloorBox,
  planReflectionProbe,
  poleOfInaccessibility,
  probeBoxYaw,
  toProbeBoxFrame,
  type ProbeVec3,
} from './reflectionProbe';

const deg = (d: number) => (d * Math.PI) / 180;
const rect = (w: number, h: number): Vec2[] => [[0, 0], [w, 0], [w, h], [0, h]];
const L: Vec2[] = [[0, 0], [6, 0], [6, 2], [3, 2], [3, 5], [0, 5]];
const turned = (poly: Vec2[], d: number, offset: Vec2 = [0, 0]): Vec2[] =>
  poly.map((p) => {
    const [x, z] = rotatePlanPoint(p, deg(d));
    return [x + offset[0], z + offset[1]];
  });

/** The live shader's box frame (`three/bakedProbe.ts`, GLSL `bakedProbeToBox`), ported verbatim. */
function bakedProbeToBox(v: readonly [number, number, number], c: number, s: number): [number, number, number] {
  return [c * v[0] + s * v[2], v[1], -s * v[0] + c * v[2]];
}

describe('S7-07b probe position: pole of inaccessibility (§8 S4)', () => {
  it('a rectangle gives its centre', () => {
    const pole = poleOfInaccessibility(rect(5, 4))!;
    expect(pole.point[0]).toBeCloseTo(2.5, 2);
    expect(pole.point[1]).toBeCloseTo(2, 2);
    expect(pole.clearance).toBeCloseTo(2, 2);
  });

  it('an L-shape: an interior point of the wider leg, not the (outside) bounding-box centre', () => {
    const pole = poleOfInaccessibility(L)!;
    expect(pointInPolygon(pole.point, L)).toBe(true);
    // The bounding-box centre (3, 2.5) sits on the reflex corner (3, 2), 0.5 m from a wall. The best point is in the
    // corner square where the legs meet, held off by both outer walls and the reflex corner: about 1.54 m of clearance.
    const [x, z] = pole.point;
    expect(pole.clearance).toBeGreaterThan(1.5);
    expect(pole.clearance).toBeLessThan(1.6);
    expect(Math.min(x, z)).toBeGreaterThanOrEqual(pole.clearance - 1e-9);
    expect(Math.hypot(3 - x, 2 - z)).toBeGreaterThanOrEqual(pole.clearance - 1e-9);
    // Deterministic: the same input gives the same point.
    expect(poleOfInaccessibility(L)).toEqual(pole);
  });

  it('a tall item box at the centre pushes the probe out of it; a low table does not', () => {
    const room = rect(5, 4);
    const wardrobe = { min: [2, 0, 1.5] as [number, number, number], max: [3, 2.2, 2.5] as [number, number, number] };
    const moved = planReflectionProbe({ floorPolygon: room, ceilingHeight: 2.7, obstacles: [wardrobe] })!;
    const [x, , z] = moved.position;
    const inside = x >= 2 && x <= 3 && z >= 1.5 && z <= 2.5;
    expect(inside).toBe(false);
    expect(moved.clearance).toBeGreaterThan(0.5);
    expect(pointInPolygon([x, z], room)).toBe(true);
    expect(planReflectionProbe({ floorPolygon: room, ceilingHeight: 2.7, obstacles: [wardrobe] })).toEqual(moved);

    const table = { min: [2, 0, 1.5] as [number, number, number], max: [3, 0.75, 2.5] as [number, number, number] };
    const above = planReflectionProbe({ floorPolygon: room, ceilingHeight: 2.7, obstacles: [table] })!;
    expect(above.position[0]).toBeCloseTo(2.5, 2);
    expect(above.position[2]).toBeCloseTo(2, 2);
  });

  it('items covering the whole interior are ignored (the probe never sits inside an item); a sliver room gets no probe', () => {
    const room = rect(5, 4);
    const boxes = [
      { min: [-1, 0, -1] as ProbeVec3, max: [2.6, 2.4, 5] as ProbeVec3 },
      { min: [2.4, 0, -1] as ProbeVec3, max: [6, 2.4, 5] as ProbeVec3 },
    ];
    const probe = planReflectionProbe({ floorPolygon: room, ceilingHeight: 2.7, obstacles: boxes })!;
    expect(probe).not.toBeNull();
    // Without the items: the room's own pole, 2 m from the walls.
    expect(probe.clearance).toBeCloseTo(2, 2);
    expect(probe.position[0]).toBeCloseTo(2.5, 2);
    expect(probe.position[2]).toBeCloseTo(2, 2);
    // A room only 0.15 m deep: no point is 0.1 m from its walls.
    expect(planReflectionProbe({ floorPolygon: rect(5, 0.15), ceilingHeight: 2.7 })).toBeNull();
    // Items leaving a small but real gap keep the probe out of them (clearance ≥ 0.1 m).
    const gap = planReflectionProbe({
      floorPolygon: room,
      ceilingHeight: 2.7,
      obstacles: [
        { min: [-1, 0, -1], max: [2.1, 2.4, 5] },
        { min: [2.9, 0, -1], max: [6, 2.4, 5] },
      ],
    })!;
    expect(gap.position[0]).toBeCloseTo(2.5, 2);
    expect(gap.clearance).toBeCloseTo(0.4, 2);
    expect(gap.clearance).toBeGreaterThanOrEqual(PROBE_MIN_CLEARANCE_M);
  });

  it('captures at 1.5 m, lower under a low ceiling; refuses degenerate input', () => {
    expect(planReflectionProbe({ floorPolygon: rect(4, 3), ceilingHeight: 2.7 })!.position[1]).toBe(PROBE_HEIGHT_M);
    expect(planReflectionProbe({ floorPolygon: rect(4, 3), ceilingHeight: 2.2 })!.position[1]).toBeCloseTo(1.32, 9);
    expect(planReflectionProbe({ floorPolygon: [[0, 0], [1, 0]], ceilingHeight: 2.7 })).toBeNull();
    expect(planReflectionProbe({ floorPolygon: [[0, 0], [1, 0], [2, 0]], ceilingHeight: 2.7 })).toBeNull();
    expect(planReflectionProbe({ floorPolygon: rect(4, 3), ceilingHeight: 0 })).toBeNull();
  });
});

describe('S7-07b probe box: yaw sign against the live shader (§8 S4, part 1 review note)', () => {
  it('a rotated rectangular room: every corner maps to ±halfExtents through the shader frame, fill 1', () => {
    for (const d of [0, 16, -16, 30, -40, 44, 90, 107]) {
      const room = turned(rect(5, 4), d, [1.3, -0.7]);
      const probe = planReflectionProbe({ floorPolygon: room, ceilingHeight: 2.7 })!;
      const { center, halfExtents, yaw } = probe.box;
      const c = Math.cos(yaw);
      const s = Math.sin(yaw);
      for (const [x, z] of room) {
        for (const y of [0, 2.7]) {
          const local = bakedProbeToBox([x - center[0], y - center[1], z - center[2]], c, s);
          for (let k = 0; k < 3; k++) expect(Math.abs(Math.abs(local[k]!) - halfExtents[k]!)).toBeLessThan(1e-9);
        }
      }
      expect(probe.fill).toBeCloseTo(1, 9);
      // The box is the room, not its axis-aligned bounds: the two half-extents are the room's sides (in some order).
      expect([halfExtents[0], halfExtents[2]].map((h) => Math.round(h * 1e6) / 1e6).sort()).toEqual([2, 2.5]);
      // `BakeProbeRecord.box.yaw`: local +X = (cos yaw, 0, sin yaw) runs along a wall of the room.
      const wall = Math.atan2(room[1]![1] - room[0]![1], room[1]![0] - room[0]![0]);
      const folded = Math.abs(Math.sin(2 * (wall - yaw)));
      expect(folded).toBeLessThan(1e-9);
    }
  });

  it('yaw = −ringsViewAngle: a room turned by +16° has yaw +16° (local +X = atan2(z, x) of its walls), snapped within 1°', () => {
    expect(probeBoxYaw(turned(rect(5, 4), 16))).toBeCloseTo(deg(16), 9);
    expect(probeBoxYaw(turned(rect(5, 4), -30))).toBeCloseTo(deg(-30), 9);
    expect(Object.is(probeBoxYaw(rect(5, 4)), 0)).toBe(true);
    // Within the 1° deadband the yaw snaps to 0, and the box still contains the room (fitted in the snapped frame).
    const nearly = turned(rect(5, 4), 0.5);
    expect(probeBoxYaw(nearly)).toBe(0);
    const box = orientedFloorBox(nearly, 0, 0, 2.7);
    for (const [x, z] of nearly) {
      expect(Math.abs(x - box.center[0])).toBeLessThanOrEqual(box.halfExtents[0] + 1e-9);
      expect(Math.abs(z - box.center[2])).toBeLessThanOrEqual(box.halfExtents[2] + 1e-9);
    }
  });

  it('the frame helpers invert each other and match the shader', () => {
    const yaw = deg(23);
    const [u, w] = toProbeBoxFrame(1.7, -0.4, yaw);
    const shader = bakedProbeToBox([1.7, 0, -0.4], Math.cos(yaw), Math.sin(yaw));
    expect(u).toBeCloseTo(shader[0], 12);
    expect(w).toBeCloseTo(shader[2], 12);
    const back = fromProbeBoxFrame(u, w, yaw);
    expect(back[0]).toBeCloseTo(1.7, 12);
    expect(back[1]).toBeCloseTo(-0.4, 12);
  });

  it('an L-shaped room records its fill ratio (documented limit) and the probe stays inside the box', () => {
    const probe = planReflectionProbe({ floorPolygon: L, ceilingHeight: 2.6 })!;
    // L area 6·2 + 3·3 = 21 m² in a 6 × 5 box.
    expect(probe.fill).toBeCloseTo(21 / 30, 9);
    expect(probe.box.center).toEqual([3, 1.3, 2.5]);
    expect(probe.box.halfExtents).toEqual([3, 1.3, 2.5]);
    expect(probe.box.yaw).toBe(0);
  });
});
