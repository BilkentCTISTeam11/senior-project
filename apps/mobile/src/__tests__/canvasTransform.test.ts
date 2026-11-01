import type { Vec2 } from '@keyif/scene-schema';
import { pointInPolygon, wallsOf } from '@keyif/scene-engine';
import {
  arrowHead, canvasMatrix, offsetDimensionPoints, panOffset, pinchScale, screenToPlan, wallBadgePoint, wallBadgeRadius, wallBadgeVisible, wallFocusCamera, wallLabelLayout,
  wallStartArrow,
} from '../rooms/canvasTransform';
import { rectangle, snapPoint, wallAtPoint } from '../rooms/configurator';

const viewport = { width: 360, height: 288, viewBoxWidth: 600, viewBoxHeight: 480 };
const grid = { origin: [0, 0] as Vec2, pixelsPerMetre: 40 };
const identity = { scale: 1, offset: [0, 0] as Vec2 };

test.each([
  [1, 0.1, 0.5], [4, 0.1, 0.5], [1, 10, 4], [3, 2, 4],
  [2, 0.75, 1.5], [0.5, 2, 1], [2, 1, 2],
])('pinch clamps start scale %s × gesture scale %s to %s', (start, gesture, expected) => {
  expect(pinchScale(start!, gesture!)).toBe(expected);
});

test('pan adds screen translation to the gesture start offset without accumulating updates', () => {
  const start: Vec2 = [30, -12];
  expect(panOffset(start, [10, 20])).toEqual([40, 8]);
  expect(panOffset(start, [20, -10])).toEqual([50, -22]);
  expect(start).toEqual([30, -12]);
});

test('SVG matrix zooms about the centre and converts screen pan to viewBox units', () => {
  expect(canvasMatrix(identity, viewport)).toEqual([1, 0, 0, 1, 0, 0]);
  expect(canvasMatrix({ scale: 2, offset: [30, -12] }, viewport)).toEqual([2, 0, 0, 2, -250, -260]);
});

test('untransformed taps cover the full 15 by 12 metre grid', () => {
  expect(screenToPlan([0, 0], identity, viewport, grid)).toEqual([0, 0]);
  expect(screenToPlan([360, 288], identity, viewport, grid)).toEqual([15, 12]);
  expect(screenToPlan([180, 144], { scale: 4, offset: [0, 0] }, viewport, grid)).toEqual([7.5, 6]);
});

test('a tap after zoom and pan maps to the same metres at different canvas sizes', () => {
  const camera = { scale: 2, offset: [30, -12] as Vec2 };
  expect(screenToPlan([138, 84], camera, viewport, grid)).toEqual([6, 5]);
  const smaller = { ...viewport, width: 300, height: 240 };
  expect(screenToPlan([120, 68], camera, smaller, grid)).toEqual([6, 5]);
});

test('zooming out and panning can expose plan coordinates beyond the original viewport', () => {
  expect(screenToPlan([360, 288], { scale: 0.5, offset: [-30, 12] }, viewport, grid)).toEqual([25, 17]);
});

test('tap conversion also accounts for the fitted preview origin and metre scale', () => {
  const point = screenToPlan([81, 186], { scale: 1.5, offset: [-18, 24] }, viewport, { origin: [90, 60], pixelsPerMetre: 100 });
  expect(point[0]).toBeCloseTo(1.2);
  expect(point[1]).toBeCloseTo(2);
});

test('transformed taps snap in metres and select the intended wall', () => {
  const camera = { scale: 2, offset: [30, -12] as Vec2 };
  expect(snapPoint(screenToPlan([143.76, 85.92], camera, viewport, grid))).toEqual([6.1, 5]);
  const walls: Vec2[] = [[4, 5], [10, 5], [10, 8], [4, 8]];
  expect(wallAtPoint(walls, screenToPlan([138, 84], camera, viewport, grid), 0.1)).toBe(0);
});

test('wall labels sit at least 0.35 m outward from horizontal, vertical and diagonal walls', () => {
  const cases: [Vec2, Vec2, Vec2][] = [
    [[0, 0], [200, 0], [0, 1]],
    [[200, 0], [200, 200], [-1, 0]],
    [[0, 0], [200, 200], [-Math.SQRT1_2, Math.SQRT1_2]],
  ];
  for (const [start, end, normal] of cases) {
    const label = wallLabelLayout(start, end, normal, [start, end], 6, 100, 1, 1);
    const outwardDistance = -(label.x - (start[0] + end[0]) / 2) * normal[0] - (label.y - (start[1] + end[1]) / 2) * normal[1];
    expect(outwardDistance).toBeGreaterThanOrEqual(35);
    const textExtent = Math.abs(normal[0]) * label.fontSize * 6 * 0.65 / 2 + Math.abs(normal[1]) * label.fontSize * 1.2 / 2;
    expect(outwardDistance - textExtent).toBeGreaterThanOrEqual(14);
  }
});

test('wall labels retain 14 screen-point text at all zoom levels', () => {
  for (const zoom of [0.5, 1, 4]) {
    const label = wallLabelLayout([0, 0], [200, 0], [0, 1], [], 6, 40, 600 / 360, zoom);
    expect(label.fontSize * zoom * 360 / 600).toBeCloseTo(14);
  }
});

test('short wall and concave corner dots remain outside the label bounds', () => {
  const corners: Vec2[] = [[0, 0], [10, 0], [5, -40], [8, -55]];
  const label = wallLabelLayout(corners[0]!, corners[1]!, [0, 1], corners, 6, 40, 1, 1);
  const halfWidth = 6 * label.fontSize * 0.65 / 2;
  const halfHeight = label.fontSize * 1.2 / 2;
  for (const [x, y] of corners) {
    expect(Math.abs(label.x - x) >= halfWidth + 10 || Math.abs(label.y - y) >= halfHeight + 10).toBe(true);
  }
});

test.each<[Vec2, Vec2, Vec2]>([
  [[80, 280], [80, 80], [1, 0]],
  [[520, 80], [520, 280], [-1, 0]],
  [[80, 10], [280, 10], [0, 1]],
  [[280, 470], [80, 470], [0, -1]],
])('clipped edge labels move inward and remain fully visible: %j to %j', (start, end, normal) => {
  const label = wallLabelLayout(start, end, normal, [start, end], 6, 40, 600 / 360, 1, { left: 0, top: 0, right: 600, bottom: 480 });
  const inwardDistance = (label.x - (start[0] + end[0]) / 2) * normal[0] + (label.y - (start[1] + end[1]) / 2) * normal[1];
  expect(inwardDistance).toBeGreaterThan(0);
  const halfWidth = 6 * label.fontSize * 0.65 / 2;
  const halfHeight = label.fontSize * 1.2 / 2;
  expect(label.x - halfWidth).toBeGreaterThanOrEqual(0);
  expect(label.x + halfWidth).toBeLessThanOrEqual(600);
  expect(label.y - halfHeight).toBeGreaterThanOrEqual(0);
  expect(label.y + halfHeight).toBeLessThanOrEqual(480);
});

test('edge placement uses the visible area after zoom and pan', () => {
  const camera = { scale: 2, offset: [30, -12] as Vec2 };
  const matrix = canvasMatrix(camera, viewport);
  const bounds = { left: -matrix[4] / 2, top: -matrix[5] / 2, right: (600 - matrix[4]) / 2, bottom: (480 - matrix[5]) / 2 };
  const label = wallLabelLayout([140, 280], [140, 180], [1, 0], [], 6, 40, 600 / 360, 2, bounds);
  expect(label.x).toBeGreaterThan(140);
  const screenLeft = ((label.x - 6 * label.fontSize * 0.65 / 2) * 2 + matrix[4]) * 360 / 600;
  expect(screenLeft).toBeGreaterThanOrEqual(4);
});

test('labels clamp inside the viewport if neither side fits', () => {
  const bounds = { left: 0, top: 0, right: 100, bottom: 100 };
  const label = wallLabelLayout([50, 40], [50, 60], [1, 0], [], 6, 40, 1, 1, bounds);
  expect(label.x - 6 * label.fontSize * 0.65 / 2).toBeGreaterThanOrEqual(4);
  expect(label.x + 6 * label.fontSize * 0.65 / 2).toBeLessThanOrEqual(96);
});

describe('P3-2f6a plan helpers', () => {
  const rotate = (polygon: Vec2[], angle: number): Vec2[] => polygon.map(([x, z]) => [
    x * Math.cos(angle) - z * Math.sin(angle) + 3, x * Math.sin(angle) + z * Math.cos(angle) + 1,
  ]);
  // A rotated pentagon (positive signed area): no axis-aligned shortcut can pass these tests.
  const pentagon = rotate([[0, 0], [4, 0], [4, 3], [2, 4.2], [0, 3]], 0.65);
  const segmentDistance = (p: Vec2, a: Vec2, b: Vec2) => {
    const dx = b[0] - a[0], dz = b[1] - a[1];
    const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dz) / (dx * dx + dz * dz)));
    return Math.hypot(p[0] - a[0] - t * dx, p[1] - a[1] - t * dz);
  };
  test('the badge point lies inside a 1.0 m × 4 m room for every wall, and 0.3 m in where there is room', () => {
    const narrow = rectangle(1, 4);
    for (const wall of wallsOf(narrow)) expect(pointInPolygon(wallBadgePoint(wall, narrow), narrow)).toBe(true);
    const wide = wallsOf(rectangle(4, 3))[0]!;
    expect(wallBadgePoint(wide, rectangle(4, 3))).toEqual([2, 0.3]);
    // A 0.4 m deep alcove: half its depth.
    const shallow = wallsOf(rectangle(3, 0.4))[0]!;
    expect(wallBadgePoint(shallow, rectangle(3, 0.4))[1]).toBeCloseTo(0.2, 9);
    // A badge radius above 0.3 m moves it further in.
    expect(wallBadgePoint(wide, rectangle(4, 3), 0.5)[1]).toBeCloseTo(0.5, 9);
  });
  test('badges are hidden on walls shorter than 2.5 badge diameters on screen', () => {
    const svgPerPoint = 600 / 360;
    // 24 pt diameter × 2.5 = 60 pt = 100 SVG units.
    expect(wallBadgeVisible({ length: 2 }, 50, svgPerPoint)).toBe(true);
    expect(wallBadgeVisible({ length: 0.4 }, 50, svgPerPoint)).toBe(false);
    expect(wallBadgeRadius(600 / 300)).toBe(24);
  });
  test('the wall-start arrow tip lies on the wall, 0.25 m from its start (rotated, non-rectangular)', () => {
    for (const wall of wallsOf(pentagon)) {
      const { start, tip } = wallStartArrow(wall);
      expect(start).toEqual(wall.start);
      expect(segmentDistance(tip, wall.start, wall.end)).toBeLessThan(1e-6);
      expect(Math.hypot(tip[0] - start[0], tip[1] - start[1])).toBeCloseTo(0.25, 9);
    }
    const head = arrowHead([1, 1], [1, 0], 0.1, 0.05);
    expect(head).toEqual([[1, 1], [0.9, 1.05], [0.9, 0.95]]);
  });
  test('the offset dimension ends at start + dir · offset + inwardNormal · 0.2; none below 0.02 m or for NaN', () => {
    const wall = wallsOf(pentagon)[3]!;
    const line = offsetDimensionPoints(wall, 1.2)!;
    const expected: Vec2 = [wall.start[0] + wall.dir[0] * 1.2 + wall.inwardNormal[0] * 0.2, wall.start[1] + wall.dir[1] * 1.2 + wall.inwardNormal[1] * 0.2];
    expect(line.to[0]).toBeCloseTo(expected[0], 9);
    expect(line.to[1]).toBeCloseTo(expected[1], 9);
    expect(line.from[0]).toBeCloseTo(wall.start[0] + wall.inwardNormal[0] * 0.2, 9);
    expect(pointInPolygon(line.to, pentagon)).toBe(true);
    expect(offsetDimensionPoints(wall, 0.01)).toBeNull();
    expect(offsetDimensionPoints(wall, Number.NaN)).toBeNull();
  });
});

describe('P3-2f7e: wallFocusCamera', () => {
  const projection = { origin: [40, 30] as Vec2, pixelsPerMetre: 70 };
  const toScreenViewBox = (camera: { scale: number; offset: Vec2 }, p: Vec2): Vec2 => {
    const [sx, , , sy, tx, ty] = canvasMatrix(camera, viewport);
    const svg: Vec2 = [projection.origin[0] + p[0] * projection.pixelsPerMetre, projection.origin[1] + p[1] * projection.pixelsPerMetre];
    return [sx * svg[0] + tx, sy * svg[1] + ty];
  };
  test('the wall midpoint lands on the viewport centre, for a rotated, non-rectangular room', () => {
    const angle = 0.4;
    const rotate = ([x, z]: Vec2): Vec2 => [x * Math.cos(angle) - z * Math.sin(angle) + 2, x * Math.sin(angle) + z * Math.cos(angle) + 0.5];
    const polygon = ([[0, 0], [5, 0], [5, 2], [3, 2], [3, 4], [0, 4]] as Vec2[]).map(rotate);
    for (const wall of wallsOf(polygon)) {
      const camera = wallFocusCamera(wall, projection, viewport);
      const centre = toScreenViewBox(camera, [(wall.start[0] + wall.end[0]) / 2, (wall.start[1] + wall.end[1]) / 2]);
      expect(centre[0]).toBeCloseTo(300, 6);
      expect(centre[1]).toBeCloseTo(240, 6);
      expect(camera.scale).toBeGreaterThanOrEqual(1);
      expect(camera.scale).toBeLessThanOrEqual(4);
    }
  });
  test('zoom 1 for a wall that already fills the view, 4 for a 0.4 m wall in a 6 m room', () => {
    // 6 m at 75 SVG units per metre is 450 + 45 margin: more than 80 % of 600.
    const room = { origin: [75, 60] as Vec2, pixelsPerMetre: 75 };
    expect(wallFocusCamera({ start: [0, 0], end: [6, 0] }, room, viewport).scale).toBe(1);
    expect(wallFocusCamera({ start: [3, 4], end: [3.4, 4] }, room, viewport).scale).toBe(4);
  });
});
