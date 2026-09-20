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
});

describe('elevationCamera', () => {
  it.each([
    [0, [3, 0], [3, 4.8]],
    [1, [6, 2.5], [0.2, 2.5]],
    [2, [3, 5], [3, 0.2]],
    [3, [0, 2.5], [5.8, 2.5]],
  ] as const)('places rectangular wall %d on its far side', (wallIndex, target, position) => {
    const camera = elevationCamera(room(rectangle), wallIndex, 16 / 9);
    expect(camera.target).toEqual([target[0], 1.35, target[1]]);
    expect(camera.position).toMatchObject({ 0: position[0], 1: 1.6, 2: position[1] });
    expect(camera.minDistance).toBe(0.6);
    expect(camera.maxDistance).toBeGreaterThan(camera.minDistance);
  });

  it('finds the actual opposite boundary for concave notch walls', () => {
    const horizontalNotch = elevationCamera(room(lShape), 2, 16 / 9);
    const verticalNotch = elevationCamera(room(lShape), 3, 16 / 9);
    expect(horizontalNotch.position).toMatchObject({ 0: 4.5, 2: 0.2 });
    expect(verticalNotch.position).toMatchObject({ 0: 0.2, 2: 4 });
  });

  it('widens a cramped room no further than the 70 degree cap', () => {
    const tiny = elevationCamera(room([[0, 0], [2, 0], [2, 2], [0, 2]]), 0, 1);
    expect(tiny.fov).toBeGreaterThan(50);
    expect(tiny.fov).toBe(70);
    expect(tiny.position[2]).toBeCloseTo(1.8);
  });

  it('keeps the top of a tall wall in view: the aim point is below mid-height', () => {
    const tall = elevationCamera(room(rectangle, 4.2), 0, 16 / 9);
    const depth = Math.hypot(tall.position[0] - tall.target[0], tall.position[2] - tall.target[2]);
    const halfFov = (tall.fov * Math.PI) / 360;
    expect(tall.fov).toBeLessThanOrEqual(70);
    expect(Math.tan(halfFov)).toBeGreaterThanOrEqual((4.2 - tall.target[1]) / depth);
  });

  it('uses the local raised-floor height and caps it below the ceiling', () => {
    const raised = {
      ...room(rectangle, 2.2),
      raisedAreas: [{ id: 'platform', x: 2, z: 4, width: 2, depth: 0.8, elevation: 0.6 }],
    };
    const camera = elevationCamera(raised, 0, 16 / 9);
    expect(camera.position[1]).toBeCloseTo(1.9); // 2.2 - ceiling clearance
  });
});
