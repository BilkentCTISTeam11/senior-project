import type { Vec2 } from '@keyif/scene-schema';
import { pointInPolygon, wallsOf } from '@keyif/scene-engine';
import {
  arrowHead, canvasMatrix, distanceToPolygon, fitCamera, gestureCamera, hitStair, IDENTITY_CAMERA, labelMatrix, offsetDimensionPoints, panOffset, pinchScale, pointInPolygon as stairPointInPolygon, projectPlanPoint, screenToPlan, spanHandleHit, visibleBounds, wallAlongAtScreen, wallBadgePoint, wallBadgeRadius,
  wallBadgeVisible, wallFocusCamera, wallLabelLayout, wallStartArrow, type SpanGeometry,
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

describe('P3-2f8b: labelMatrix', () => {
  type M = [number, number, number, number, number, number];
  const apply = (m: M, p: Vec2): Vec2 => [m[0] * p[0] + m[2] * p[1] + m[4], m[1] * p[0] + m[3] * p[1] + m[5]];
  /** `outer` after `inner`, as nested SVG groups compose. */
  const compose = (outer: M, inner: M): M => [
    outer[0] * inner[0] + outer[2] * inner[1], outer[1] * inner[0] + outer[3] * inner[1],
    outer[0] * inner[2] + outer[2] * inner[3], outer[1] * inner[2] + outer[3] * inner[3],
    outer[0] * inner[4] + outer[2] * inner[5] + outer[4], outer[1] * inner[4] + outer[3] * inner[5] + outer[5],
  ];
  test('maps the label origin onto its layout anchor', () => {
    expect(apply(labelMatrix({ x: 120, y: -30 }, 3), [0, 0])).toEqual([120, -30]);
    expect(labelMatrix({ x: 5, y: 6 }, 4)).toEqual([0.25, 0, 0, 0.25, 5, 6]);
  });
  test.each([[0.5, 262], [1, 262], [4, 262], [0.5, 390], [1, 390], [4, 390]])('at zoom %s on a %s pt canvas the text is 14 pt on screen, at its anchor', (zoom, width) => {
    const view = { width, height: width * 0.8, viewBoxWidth: 600, viewBoxHeight: 480 };
    const camera = { scale: zoom, offset: [12, -7] as Vec2 };
    const fontSize = 14 * 600 / width;
    const anchor = { x: 210, y: 140 };
    const total = compose(canvasMatrix(camera, view), labelMatrix(anchor, zoom));
    // SVG units → screen points: × width / viewBoxWidth.
    expect(total[0] * fontSize * width / 600).toBeCloseTo(14, 9);
    expect(total[3] * fontSize * width / 600).toBeCloseTo(14, 9);
    const screen = apply(total, [0, 0]).map((v, i) => v * (i ? view.height / 480 : width / 600));
    const direct = apply(canvasMatrix(camera, view), [anchor.x, anchor.y]).map((v, i) => v * (i ? view.height / 480 : width / 600));
    expect(screen[0]).toBeCloseTo(direct[0]!, 9);
    expect(screen[1]).toBeCloseTo(direct[1]!, 9);
  });
});

describe('P3-2f8c: spanHandleHit and wallAlongAtScreen', () => {
  // 40 SVG units per metre on a 360 pt canvas: 1 m is 24 pt at zoom 1.
  const geometry = (offset: number, width: number, start: Vec2 = [1, 5]): SpanGeometry => ({
    start, dir: [1, 0], length: 8, offset, width, origin: [0, 0], pixelsPerMetre: 40,
  });
  const toScreen = (g: SpanGeometry, along: number, camera: { scale: number; offset: Vec2 }): Vec2 => {
    const [s, , , , e, f] = canvasMatrix(camera, viewport);
    const x = (g.start[0] + g.dir[0] * along) * 40, z = (g.start[1] + g.dir[1] * along) * 40;
    return [(s * x + e) * 360 / 600, (s * z + f) * 288 / 480];
  };
  test.each([1, 3])('at zoom %s: 20 pt from the start bar is the start, 30 pt is nothing, mid-span is the body', (zoom) => {
    const camera = { scale: zoom, offset: [-40, 30] as Vec2 };
    const g = geometry(2, 4);
    const start = toScreen(g, 2, camera), mid = toScreen(g, 4, camera);
    expect(spanHandleHit([start[0], start[1] + 20], g, camera, viewport, 24)).toBe('start');
    expect(spanHandleHit([start[0] - 20, start[1]], g, camera, viewport, 24)).toBe('start');
    expect(spanHandleHit([start[0], start[1] + 30], g, camera, viewport, 24)).toBeNull();
    expect(spanHandleHit([start[0] - 30, start[1]], g, camera, viewport, 24)).toBeNull();
    expect(spanHandleHit([mid[0], mid[1] - 10], g, camera, viewport, 24)).toBe('body');
    const end = toScreen(g, 6, camera);
    expect(spanHandleHit([end[0] + 5, end[1] - 5], g, camera, viewport, 24)).toBe('end');
  });
  test('two bars closer than 48 pt: the nearer one wins; a touch between them is the nearer bar, not the body', () => {
    const camera = { scale: 1, offset: [0, 0] as Vec2 };
    // 0.5 m = 12 pt apart.
    const g = geometry(2, 0.5);
    const start = toScreen(g, 2, camera), end = toScreen(g, 2.5, camera);
    expect(spanHandleHit([end[0] + 3, end[1]], g, camera, viewport, 24)).toBe('end');
    expect(spanHandleHit([start[0] + 4, start[1]], g, camera, viewport, 24)).toBe('start');
    expect(spanHandleHit([start[0] + 6, start[1] + 10], g, camera, viewport, 24)).toBe('start');
  });
  test('a touch in the reset corner is no handle while the overlay shows', () => {
    const camera = { scale: 1, offset: [0, 0] as Vec2 };
    // The start bar at (14.5, 0.25) m: 348, 6 pt, inside the top-right 48 pt corner.
    const g = geometry(0, 1, [14.5, 0.25]);
    expect(toScreen(g, 0, camera)).toEqual([348, 6]);
    expect(spanHandleHit([348, 6], g, camera, viewport, 24)).toBe('start');
    expect(spanHandleHit([348, 6], g, camera, viewport, 24, 48)).toBeNull();
  });
  test('wallAlongAtScreen projects a screen point onto the wall at any zoom, unclamped', () => {
    const g = geometry(2, 4);
    for (const camera of [{ scale: 1, offset: [0, 0] as Vec2 }, { scale: 3, offset: [-40, 30] as Vec2 }]) {
      const at = toScreen(g, 3.25, camera);
      expect(wallAlongAtScreen([at[0], at[1] + 17], g, camera, viewport)).toBeCloseTo(3.25, 9);
      expect(wallAlongAtScreen(toScreen(g, -0.5, camera), g, camera, viewport)).toBeCloseTo(-0.5, 9);
    }
  });
});

describe('P3-6h3b: pointInPolygon and hitStair', () => {
  const square: [number, number][] = [[1, 1], [3, 1], [3, 2], [1, 2]];
  const projection = { origin: [10, 20] as [number, number], pixelsPerMetre: 50 };
  const viewport = { width: 300, height: 200, viewBoxWidth: 300, viewBoxHeight: 200 };
  const camera = { scale: 1, offset: [0, 0] as [number, number] };
  const screen = (p: [number, number]): [number, number] => [10 + p[0] * 50, 20 + p[1] * 50];
  it('pointInPolygon is true inside and false outside, for either winding and a concave shape', () => {
    expect(stairPointInPolygon([2, 1.5], square)).toBe(true);
    expect(stairPointInPolygon([2, 1.5], [...square].reverse())).toBe(true);
    expect(stairPointInPolygon([0.5, 1.5], square)).toBe(false);
    expect(stairPointInPolygon([2, 2.5], square)).toBe(false);
    const ell: [number, number][] = [[0, 0], [3, 0], [3, 1], [1, 1], [1, 3], [0, 3]];
    expect(stairPointInPolygon([0.5, 2], ell)).toBe(true);
    expect(stairPointInPolygon([2, 2], ell)).toBe(false);
  });
  it('distanceToPolygon measures to the nearest edge', () => {
    expect(distanceToPolygon([0, 1.5], square)).toBeCloseTo(1, 9);
    expect(distanceToPolygon([4, 3], square)).toBeCloseTo(Math.hypot(1, 1), 9);
    expect(distanceToPolygon([2, 1.5], [])).toBe(Infinity);
  });
  it('hitStair: true inside, true within the margin, false beyond it', () => {
    expect(hitStair(screen([2, 1.5]), square, camera, viewport, projection)).toBe(true);
    const edge = screen([3, 1.5]);
    expect(hitStair([edge[0] + 11, edge[1]], square, camera, viewport, projection, 12)).toBe(true);
    expect(hitStair([edge[0] + 13, edge[1]], square, camera, viewport, projection, 12)).toBe(false);
    expect(hitStair([edge[0] + 30, edge[1]], square, camera, viewport, projection, 40)).toBe(true);
  });
  it('hitStair keeps the margin in screen points under zoom and pan, and rejects a degenerate footprint', () => {
    const zoomed = { scale: 2, offset: [30, -10] as [number, number] };
    const [s, , , , e, f] = canvasMatrix(zoomed, viewport);
    const onScreen = (p: [number, number]): [number, number] => { const q = screen(p); return [s * q[0] + e, s * q[1] + f]; };
    const edge = onScreen([3, 1.5]);
    expect(hitStair(onScreen([2, 1.5]), square, zoomed, viewport, projection)).toBe(true);
    expect(hitStair([edge[0] + 11, edge[1]], square, zoomed, viewport, projection, 12)).toBe(true);
    expect(hitStair([edge[0] + 13, edge[1]], square, zoomed, viewport, projection, 12)).toBe(false);
    expect(hitStair(screen([2, 1.5]), [[1, 1], [3, 1]], camera, viewport, projection)).toBe(false);
  });
});

describe('plan aligned to the walls: view angle in the projection', () => {
  const deg = (d: number) => (d * Math.PI) / 180;
  const vp = { width: 300, height: 200, viewBoxWidth: 300, viewBoxHeight: 200 };
  const rotated = { origin: [40, 25] as Vec2, pixelsPerMetre: 50, angle: deg(-16) };
  const cam = { scale: 1.7, offset: [12, -8] as Vec2 };
  /** Plan metres → screen points under `camera` (the inverse of screenToPlan). */
  const toScreen = (p: Vec2, camera: typeof cam, projection: typeof rotated): Vec2 => {
    const svg = projectPlanPoint(p, projection);
    const [s, , , , e, f] = canvasMatrix(camera, vp);
    return [(s * svg[0] + e) * vp.width / vp.viewBoxWidth, (s * svg[1] + f) * vp.height / vp.viewBoxHeight];
  };

  it('screenToPlan inverts the turn: a tap round-trips to the plan point at 16 degrees, with and without camera', () => {
    for (const p of [[0, 0], [2.5, 1.25], [-3, 4.5]] as Vec2[]) {
      for (const camera of [identity, cam]) {
        const back = screenToPlan(toScreen(p, camera, rotated), camera, vp, rotated);
        expect(back[0]).toBeCloseTo(p[0], 9);
        expect(back[1]).toBeCloseTo(p[1], 9);
      }
    }
  });

  it('without an angle (or 0) nothing changes', () => {
    const plain = { origin: [40, 25] as Vec2, pixelsPerMetre: 50 };
    expect(projectPlanPoint([2, 3], plain)).toEqual([140, 175]);
    expect(projectPlanPoint([2, 3], { ...plain, angle: 0 })).toEqual([140, 175]);
    expect(screenToPlan([140, 175], identity, vp, plain)).toEqual([2, 3]);
  });

  it('turns the plan clockwise by the angle: the wall direction (cos16, sin16) lands on the screen x axis', () => {
    const a = projectPlanPoint([0, 0], rotated), b = projectPlanPoint([Math.cos(deg(16)), Math.sin(deg(16))], rotated);
    expect(b[0] - a[0]).toBeCloseTo(50, 9);
    expect(b[1] - a[1]).toBeCloseTo(0, 9);
  });

  it('hitStair uses the turned footprint: the slanted rectangle hits, its screen-box corner does not', () => {
    // A footprint turned with the home: a 1 x 3 m rectangle at 16 degrees (the slanted shape the home frame holds).
    const turn = ([x, z]: Vec2): Vec2 => [x * Math.cos(deg(16)) - z * Math.sin(deg(16)), x * Math.sin(deg(16)) + z * Math.cos(deg(16))];
    const footprint = ([[1, 1], [2, 1], [2, 4], [1, 4]] as Vec2[]).map(turn);
    const centre = turn([1.5, 2.5]);
    expect(hitStair(toScreen(centre, identity, rotated), footprint, identity, vp, rotated)).toBe(true);
    // On screen the rectangle is upright: its corner just outside the upright rectangle misses, a point beside the (home-frame) bounding box does not matter.
    const corner = turn([1, 1]);
    const outside = toScreen(corner, identity, rotated);
    expect(hitStair([outside[0] - 30, outside[1] - 30], footprint, identity, vp, rotated, 12)).toBe(false);
    // The unturned reading of the same screen point would have hit the home-frame bounding box: prove the turn matters.
    const flat = { origin: rotated.origin, pixelsPerMetre: rotated.pixelsPerMetre };
    const edgePoint = toScreen(turn([1.5, 1.0]), identity, rotated);
    expect(hitStair(edgePoint, footprint, identity, vp, rotated, 3)).toBe(true);
    expect(hitStair(edgePoint, footprint, identity, vp, flat, 3)).toBe(false);
  });
});
