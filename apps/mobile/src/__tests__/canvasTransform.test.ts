import type { Vec2 } from '@keyif/scene-schema';
import { canvasMatrix, fitCamera, gestureCamera, IDENTITY_CAMERA, panOffset, pinchScale, screenToPlan, visibleBounds, wallLabelLayout } from '../rooms/canvasTransform';
import { snapPoint, wallAtPoint } from '../rooms/configurator';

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

describe('fitCamera', () => {
  const screenOf = (camera: { scale: number; offset: Vec2 }, [x, y]: Vec2): Vec2 => {
    const m = canvasMatrix(camera, viewport);
    return [(m[0] * x + m[4]) * 360 / 600, (m[3] * y + m[5]) * 288 / 480];
  };

  test('centres a top-left 9.73 × 5.70 m plan and fits it inside the padding', () => {
    const bounds = { left: 0, top: 0, right: 9.73 * 40, bottom: 5.7 * 40 };
    const camera = fitCamera(bounds, viewport, [60, 40]);
    expect(camera.scale).toBeCloseTo(Math.min(480 / 389.2, 400 / 228));
    const [l, t] = screenOf(camera, [bounds.left, bounds.top]);
    const [r, b] = screenOf(camera, [bounds.right, bounds.bottom]);
    expect((l + r) / 2).toBeCloseTo(180);
    expect((t + b) / 2).toBeCloseTo(144);
    expect(l).toBeCloseTo(36); // 60 view-box units of padding at 360/600
    expect(r).toBeCloseTo(324);
  });

  test('the fitted view does not depend on the canvas width', () => {
    const bounds = { left: 100, top: 50, right: 300, bottom: 200 };
    const small = { ...viewport, width: 300, height: 240 };
    const a = canvasMatrix(fitCamera(bounds, viewport, [20, 20]), viewport);
    const b = canvasMatrix(fitCamera(bounds, small, [20, 20]), small);
    a.forEach((value, i) => expect(b[i]).toBeCloseTo(value));
  });

  test('zoom stays within the pinch limits and an empty box keeps the identity view', () => {
    expect(fitCamera({ left: 0, top: 0, right: 10, bottom: 10 }, viewport, [0, 0]).scale).toBe(4);
    expect(fitCamera({ left: 0, top: 0, right: 6000, bottom: 4800 }, viewport, [0, 0]).scale).toBe(0.5);
    expect(fitCamera({ left: 5, top: 5, right: 5, bottom: 9 }, viewport, [0, 0])).toEqual(IDENTITY_CAMERA);
    expect(fitCamera({ left: 0, top: 0, right: NaN, bottom: 9 }, viewport, [0, 0])).toEqual(IDENTITY_CAMERA);
  });

  test('visibleBounds is the drawing area the camera shows', () => {
    expect(visibleBounds(IDENTITY_CAMERA, viewport)).toEqual({ left: 0, top: 0, right: 600, bottom: 480 });
    const camera = { scale: 2, offset: [30, -12] as Vec2 };
    const bounds = visibleBounds(camera, viewport);
    const [l, t] = screenOf(camera, [bounds.left, bounds.top]);
    const [r, b] = screenOf(camera, [bounds.right, bounds.bottom]);
    [l, t, r, b].forEach((value, i) => expect(value).toBeCloseTo([0, 0, 360, 288][i]!));
  });
});

describe('gestureCamera', () => {
  const screenOf = (camera: { scale: number; offset: Vec2 }, [x, y]: Vec2): Vec2 => {
    const m = canvasMatrix(camera, viewport);
    return [(m[0] * x + m[4]) * 360 / 600, (m[3] * y + m[5]) * 288 / 480];
  };
  const start = { scale: 0.9, offset: [57.8, 30] as Vec2 };

  test('zoom keeps the drawing point under the focal point fixed, for any start offset', () => {
    for (const focal of [[180, 144], [20, 260], [300, 10]] as Vec2[]) {
      const point = screenToPlan(focal, start, viewport, grid).map((v) => v * 40) as Vec2;
      for (const factor of [0.6, 1.7, 3]) {
        const [x, y] = screenOf(gestureCamera(start, factor, focal, [0, 0], viewport), point);
        expect(x).toBeCloseTo(focal[0]);
        expect(y).toBeCloseTo(focal[1]);
      }
    }
  });

  test('clamps the zoom and then adds the pan translation', () => {
    const camera = gestureCamera(start, 100, [180, 144], [12, -7], viewport);
    expect(camera.scale).toBe(4);
    expect(camera.offset[0]).toBeCloseTo(57.8 * 4 / 0.9 + 12);
    expect(camera.offset[1]).toBeCloseTo(30 * 4 / 0.9 - 7);
    expect(gestureCamera(start, 1, [5, 5], [3, 4], viewport)).toEqual({ scale: 0.9, offset: [60.8, 34] });
  });
});
