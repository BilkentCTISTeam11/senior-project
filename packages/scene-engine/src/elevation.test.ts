import { describe, expect, it } from 'vitest';
import { type RoomDocument, type Vec2 } from '@keyif/scene-schema';
import { elevationCamera } from './elevation';

const rectangle: Vec2[] = [
  [0, 0],
  [6, 0],
  [6, 5],
  [0, 5],
];
const lShape: Vec2[] = [
  [0, 0],
  [6, 0],
  [6, 3],
  [3, 3],
  [3, 5],
  [0, 5],
];
const room = (floorPolygon: Vec2[], ceilingHeight = 2.7): RoomDocument => ({
  schemaVersion: 1,
  source: 'CONFIGURATOR_RECT',
  originClass: 'C',
  floorPolygon,
  ceilingHeight,
  openings: [],
  capturedObjects: [],
  raisedAreas: [],
  ceilingAreas: [],
});

/** The distance at which a wall of the given half-size fills 1/margin of a view: the spec, spelled out. */
function distanceToShow(halfLength: number, halfHeight: number, aspect: number, fovDeg: number, margin: number) {
  const vertical = (fovDeg * Math.PI) / 360;
  const horizontal = Math.atan(Math.tan(vertical) * aspect);
  return Math.max(halfLength / Math.tan(horizontal), halfHeight / Math.tan(vertical)) * margin;
}
const distanceFromWall = (camera: { position: number[]; target: number[] }) =>
  Math.hypot(camera.position[0]! - camera.target[0]!, camera.position[2]! - camera.target[2]!);

describe('elevationCamera', () => {
  it.each([
    // wall, aim point, x / z of the far boundary side
    [0, [3, 0], 'z', 5],
    [1, [6, 2.5], 'x', 0],
    [2, [3, 5], 'z', 0],
    [3, [0, 2.5], 'x', 6],
  ] as const)('stands on the far side of rectangular wall %d, at eye height, aimed at its middle', (wallIndex, target, axis, far) => {
    const camera = elevationCamera(room(rectangle), wallIndex, 16 / 9);
    expect(camera.target).toEqual([target[0], 1.35, target[1]]);
    expect(camera.position[1]).toBe(1.6);
    // On the wall's inward line through its middle...
    if (axis === 'z') expect(camera.position[0]).toBeCloseTo(3);
    else expect(camera.position[2]).toBeCloseTo(2.5);
    // ...at least across the room, to within 0.2 m of the far boundary.
    const across = Math.abs(far - (axis === 'z' ? target[1] : target[0])) - 0.2;
    expect(distanceFromWall(camera)).toBeGreaterThanOrEqual(across - 1e-6);
    expect(camera.minDistance).toBe(0.6);
  });

  it('stays at the far end of a room that is deep enough (0.2 m from the far boundary)', () => {
    // Walls 1 and 3 of the 6 x 5 room are 5 m long and the room 6 m deep across them.
    const first = elevationCamera(room(rectangle), 1, 16 / 9).position;
    expect(first[0]).toBeCloseTo(0.2);
    expect(first[2]).toBeCloseTo(2.5);
    const second = elevationCamera(room(rectangle), 3, 16 / 9).position;
    expect(second[0]).toBeCloseTo(5.8);
    expect(second[2]).toBeCloseTo(2.5);
  });

  it('steps back behind the far wall when the room is too shallow to show the wall comfortably', () => {
    // Wall 0 is 6 m long but the room only 5 m deep: 4.8 m across is less than the 4.86 m the wall needs
    // to fill about three quarters of a 16:9 view at a 50 degree field of view.
    const camera = elevationCamera(room(rectangle), 0, 16 / 9);
    const needed = distanceToShow(3, 1.35, 16 / 9, 50, 1.35);
    expect(needed).toBeGreaterThan(4.8);
    expect(distanceFromWall(camera)).toBeCloseTo(needed, 6);
    expect(camera.position[2]).toBeCloseTo(needed);
    expect(camera.fov).toBe(50);
  });

  it('shows the whole wall with room to spare at the default field of view', () => {
    for (const [wallIndex, length] of [[0, 6], [1, 5]] as const) {
      const camera = elevationCamera(room(rectangle), wallIndex, 16 / 9);
      const halfWidth = distanceFromWall(camera) * Math.tan(Math.atan(Math.tan((camera.fov * Math.PI) / 360) * (16 / 9)));
      // The wall fills at most 1/1.35 of the width: clearly inside the view, not edge to edge.
      expect(length / 2).toBeLessThanOrEqual(halfWidth / 1.35 + 1e-6);
    }
  });

  it('reaches across a concave room to the real opposite boundary, and beyond it if the wall needs it', () => {
    // L-shape notch walls are short (3 m and 2 m): the camera crosses the room and stands behind the
    // far boundary at z = 0 / x = 0.
    const horizontalNotch = elevationCamera(room(lShape), 2, 16 / 9);
    expect(horizontalNotch.position[0]).toBeCloseTo(4.5);
    expect(horizontalNotch.position[2]).toBeLessThan(0.2);
    expect(distanceFromWall(horizontalNotch)).toBeCloseTo(distanceToShow(1.5, 1.35, 16 / 9, 50, 1.35), 6);
    const verticalNotch = elevationCamera(room(lShape), 3, 16 / 9);
    expect(verticalNotch.position[2]).toBeCloseTo(4);
    expect(verticalNotch.position[0]).toBeLessThan(0.2);
  });

  it('never stands inside or right against another wall: it shifts along the wall instead (L-shape wall 0)', () => {
    // Wall 0's middle (x = 3) lines up with the notch wall from (3, 3) to (3, 5): straight out from the
    // middle would run along that wall, and step back onto it.
    const l = room(lShape);
    const camera = elevationCamera(l, 0, 16 / 9);
    const distanceToEdge = (i: number) => {
      const a = lShape[i]!;
      const b = lShape[(i + 1) % lShape.length]!;
      const edge = [b[0] - a[0], b[1] - a[1]];
      const t = Math.max(0, Math.min(1, ((camera.position[0] - a[0]) * edge[0] + (camera.position[2] - a[1]) * edge[1]) / (edge[0] ** 2 + edge[1] ** 2)));
      return Math.hypot(camera.position[0] - (a[0] + edge[0] * t), camera.position[2] - (a[1] + edge[1] * t));
    };
    // Edge 3 is the notch wall (3, 3) - (3, 5); edge 4 is the one at z = 5 the camera stands next to.
    expect(distanceToEdge(3)).toBeGreaterThanOrEqual(0.3 - 1e-6);
    expect(camera.position[0]).not.toBeCloseTo(3);
    // Only a few degrees off square: it still looks at the wall's middle.
    expect(camera.target[0]).toBeCloseTo(3);
    expect(Math.abs(camera.position[0] - 3)).toBeLessThanOrEqual(1);
  });

  it('keeps every wall of the sample rooms clear of the walls around the camera', () => {
    for (const polygon of [rectangle, lShape]) {
      const r = room(polygon);
      for (let wallIndex = 0; wallIndex < polygon.length; wallIndex++) {
        const camera = elevationCamera(r, wallIndex, 16 / 9);
        // Not on top of a wall body: at least 0.1 m from every edge except the far one it stands by, and
        // 0.3 m from all others.
        const distances = polygon.map((a, i) => {
          const b = polygon[(i + 1) % polygon.length]!;
          const edge = [b[0] - a[0], b[1] - a[1]];
          const t = Math.max(0, Math.min(1, ((camera.position[0] - a[0]) * edge[0] + (camera.position[2] - a[1]) * edge[1]) / (edge[0] ** 2 + edge[1] ** 2)));
          return Math.hypot(camera.position[0] - (a[0] + edge[0] * t), camera.position[2] - (a[1] + edge[1] * t));
        });
        const near = distances.filter((d) => d < 0.3 - 1e-6);
        expect(near.length, `wall ${wallIndex} of ${polygon.length}-gon`).toBeLessThanOrEqual(1);
      }
    }
  });

  it('caps how far it steps back, and only then widens the field of view (never past 70 degrees)', () => {
    // A 20 m wall in a 2 m deep room needs far more than the 3 m the camera may step out.
    const long = elevationCamera(room([[0, 0], [20, 0], [20, 2], [0, 2]]), 0, 16 / 9);
    expect(distanceFromWall(long)).toBeCloseTo(1.8 + 3, 6);
    expect(long.fov).toBe(70);
    // A modest room simply steps back instead: the field of view stays.
    const small = elevationCamera(room([[0, 0], [2, 0], [2, 2], [0, 2]]), 0, 1);
    expect(small.fov).toBe(50);
    expect(distanceFromWall(small)).toBeGreaterThan(1.8);
    expect(distanceFromWall(small)).toBeLessThanOrEqual(1.8 + 3 + 1e-6);
  });

  it('keeps the top of a tall wall in view: the aim point is below mid-height', () => {
    const tall = elevationCamera(room(rectangle, 4.2), 0, 16 / 9);
    const halfFov = (tall.fov * Math.PI) / 360;
    expect(tall.fov).toBeLessThanOrEqual(70);
    expect(Math.tan(halfFov)).toBeGreaterThanOrEqual((4.2 - tall.target[1]) / distanceFromWall(tall));
  });

  it('uses the local raised-floor height under the camera and caps it below the ceiling', () => {
    const raised = {
      ...room(rectangle, 2.2),
      // The camera for wall 0 stands at z of about 4.86: on this platform.
      raisedAreas: [{ id: 'platform', x: 2, z: 4.4, width: 2, depth: 0.6, elevation: 0.6 }],
    };
    const camera = elevationCamera(raised, 0, 16 / 9);
    expect(camera.position[2]).toBeGreaterThan(4.4);
    expect(camera.position[1]).toBeCloseTo(1.9); // 2.2 - ceiling clearance
  });
});
