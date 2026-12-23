import { describe, expect, it } from 'vitest';
import { PerspectiveCamera, Vector3 } from 'three';
import { wallsOf } from '@keyif/scene-engine';
import { rectangularRoomPolygon, type AnchorType } from '@keyif/scene-schema';
import type { CameraPose } from './cameraTransition';
import {
  CORNER_WALL_DISTANCE,
  FILL_BAND,
  FILL_TARGET,
  FLOOR_CLEARANCE,
  INSPECT_FOV,
  MAX_INSPECT_DISTANCE,
  MAX_INSPECT_FOV,
  MIN_WINDOW_HEIGHT_PX,
  INSPECT_NEAR,
  POLAR_ANCHOR_LIMITS,
  START_POLAR,
  azimuthOfNormal,
  boxCenter,
  boxFootprint,
  boxRadius,
  cameraOutsideRoom,
  cornerBisectorAzimuth,
  enterPose,
  exitPose,
  fillsOf,
  fitDistance,
  inspectFov,
  inspectVisibleWindow,
  itemBox,
  itemFootprint,
  maxInspectDistance,
  minInspectDistance,
  orbitPosition,
  polarLimits,
  projectPoint,
  projectedRect,
  startAngles,
  unionBox,
  viewOffsetFor,
  wallAzimuthLimits,
  wallDistanceToBox,
  wallDistanceToFootprint,
  wallsCutAway,
  windowPixels,
  type CanvasSize,
  type InspectBox,
  type InspectWall,
  type OrbitState,
  type Vec3,
} from './inspectCamera';
import type { SheetSnap } from '../sheets/sheetSnap';

const DEG = Math.PI / 180;
const ROOM_W = 3;
const ROOM_D = 3;
const ROOM_H = 2.6;
const ROOM_SPAN = 3;
const walls: InspectWall[] = wallsOf(rectangularRoomPolygon(ROOM_W, ROOM_D));

const PHONE: CanvasSize = { width: 390, height: 844 };
const DESKTOP: CanvasSize = { width: 1440, height: 900 };

interface Scenario {
  name: string;
  canvas: CanvasSize;
  snap: SheetSnap | null;
  sheetOpen: boolean;
}
const scenarios: Scenario[] = [
  { name: 'phone, no sheet', canvas: PHONE, snap: null, sheetOpen: false },
  { name: 'phone, small sheet', canvas: PHONE, snap: 'small', sheetOpen: true },
  { name: 'phone, half sheet', canvas: PHONE, snap: 'half', sheetOpen: true },
  { name: 'phone, full sheet', canvas: PHONE, snap: 'full', sheetOpen: true },
  { name: 'desktop, no sheet', canvas: DESKTOP, snap: null, sheetOpen: false },
  { name: 'desktop, sheet card', canvas: DESKTOP, snap: null, sheetOpen: true },
];

interface Subject {
  name: string;
  anchor: AnchorType;
  box: InspectBox;
  wallInwardNormal?: [number, number];
  footprint?: readonly (readonly [number, number])[];
}

const subjects: Subject[] = [
  {
    name: 'cushion 0.45 x 0.45 x 0.15 on a sofa',
    anchor: 'SURFACE',
    box: itemBox({ position: { x: 1.5, y: 0.45, z: 2.2 }, rotationY: 0.4, size: { width: 0.45, depth: 0.45, height: 0.15 } }),
  },
  {
    name: 'dining chair',
    anchor: 'FLOOR',
    box: itemBox({ position: { x: 1.2, y: 0, z: 1.5 }, rotationY: 0.9, size: { width: 0.45, depth: 0.5, height: 0.9 } }),
  },
  {
    name: 'wardrobe 2.0 x 0.6 x 2.4 against a wall',
    anchor: 'FLOOR',
    box: itemBox({ position: { x: 1.5, y: 0, z: 0.3 }, rotationY: 0, size: { width: 2, depth: 0.6, height: 2.4 } }),
  },
  {
    name: 'ceiling spot',
    anchor: 'CEILING',
    box: itemBox({ position: { x: 1.5, y: 2.54, z: 1.5 }, rotationY: 0, size: { width: 0.12, depth: 0.12, height: 0.06 } }),
  },
  {
    name: 'wall shelf',
    anchor: 'WALL',
    wallInwardNormal: [0, 1],
    box: itemBox({ position: { x: 1.5, y: 1.4, z: 0.125 }, rotationY: 0, size: { width: 0.8, depth: 0.25, height: 0.03 } }),
  },
  {
    name: 'corner armchair',
    anchor: 'FLOOR',
    box: itemBox({ position: { x: 0.45, y: 0, z: 0.45 }, rotationY: Math.PI / 4, size: { width: 0.8, depth: 0.8, height: 0.85 } }),
  },
];

const liveCamera: CameraPose = { position: [4, 3, 5], target: [1.5, 0.5, 1.5], fov: INSPECT_FOV };

function enter(subject: Subject, scenario: Scenario) {
  const visible = inspectVisibleWindow(scenario.canvas, scenario.snap, scenario.sheetOpen);
  const entered = enterPose({
    anchor: subject.anchor,
    box: subject.box,
    current: liveCamera,
    currentMode: 'ORBIT',
    canvas: scenario.canvas,
    visible,
    roomSpan: ROOM_SPAN,
    wallInwardNormal: subject.wallInwardNormal,
    walls,
    footprints: subject.footprint ? [subject.footprint] : undefined,
    ceilingHeight: ROOM_H,
  });
  if (!entered) throw new Error(`cannot frame ${subject.name}`);
  return { visible, ...entered };
}

/** What OrbitControls does to the azimuth (three r186, `update()`), for checking the limits we hand it. */
function orbitControlsAzimuth(theta: number, min: number, max: number): number {
  const twoPi = Math.PI * 2;
  let lo = min;
  let hi = max;
  if (lo < -Math.PI) lo += twoPi;
  else if (lo > Math.PI) lo -= twoPi;
  if (hi < -Math.PI) hi += twoPi;
  else if (hi > Math.PI) hi -= twoPi;
  if (lo <= hi) return Math.max(lo, Math.min(hi, theta));
  return theta > (lo + hi) / 2 ? Math.max(lo, theta) : Math.min(hi, theta);
}
const angleDifference = (a: number, b: number) => Math.abs(Math.atan2(Math.sin(a - b), Math.cos(a - b)));

describe('boxes', () => {
  it('turns the footprint by rotationY into a world AABB standing on position.y', () => {
    const box = itemBox({ position: { x: 1, y: 0.2, z: 2 }, rotationY: Math.PI / 2, size: { width: 2, depth: 0.6, height: 1 } });
    expect(box.min[0]).toBeCloseTo(0.7);
    expect(box.max[0]).toBeCloseTo(1.3);
    expect(box.min[2]).toBeCloseTo(1);
    expect(box.max[2]).toBeCloseTo(3);
    expect(box.min[1]).toBeCloseTo(0.2);
    expect(box.max[1]).toBeCloseTo(1.2);
  });

  it('matches the footprint corners of scene-engine for a general angle', () => {
    const rotationY = 0.7;
    const box = itemBox({ position: { x: 0, y: 0, z: 0 }, rotationY, size: { width: 1.2, depth: 0.4, height: 1 } });
    const c = Math.cos(rotationY);
    const s = Math.sin(rotationY);
    const xs = [-0.6, 0.6].flatMap((x) => [-0.2, 0.2].map((z) => x * c + z * s));
    expect(box.max[0]).toBeCloseTo(Math.max(...xs));
    expect(box.min[0]).toBeCloseTo(Math.min(...xs));
  });

  it('unions members into one composition box', () => {
    const a = itemBox({ position: { x: 0, y: 0, z: 0 }, rotationY: 0, size: { width: 1, depth: 1, height: 1 } });
    const b = itemBox({ position: { x: 2, y: 0.5, z: 1 }, rotationY: 0, size: { width: 1, depth: 1, height: 2 } });
    const union = unionBox([a, b]);
    expect(union.min).toEqual([-0.5, 0, -0.5]);
    expect(union.max).toEqual([2.5, 2.5, 1.5]);
    expect(boxCenter(union)).toEqual([1, 1.25, 0.5]);
    expect(boxRadius(a)).toBeCloseTo(Math.sqrt(3) / 2);
    expect(() => unionBox([])).toThrow();
  });
});

describe('projection and the R2 view offset', () => {
  const canvas: CanvasSize = { width: 390, height: 844 };
  const orbit: OrbitState = { target: [1.5, 0.8, 1.5], azimuth: 0.6, polar: 1.1, distance: 3 };
  const points: Vec3[] = [
    [1.5, 0.8, 1.5],
    [2, 1.4, 1],
    [1, 0.1, 2.2],
    [1.7, 2, 1.1],
  ];

  it.each([
    ['no offset', null],
    ['an off-centre window', viewOffsetFor(canvas, { left: 0, right: 1, top: 0.1, bottom: 0.5 })],
    ['a desktop-card window', viewOffsetFor(canvas, { left: 0, right: 0.6, top: 0.12, bottom: 1 })],
  ])('agrees with three.js setViewOffset: %s', (_name, offset) => {
    const camera = new PerspectiveCamera(INSPECT_FOV, canvas.width / canvas.height, INSPECT_NEAR, 200);
    const position = orbitPosition(orbit);
    camera.position.set(...position);
    camera.lookAt(new Vector3(...orbit.target));
    if (offset) camera.setViewOffset(offset.fullWidth, offset.fullHeight, offset.x, offset.y, offset.width, offset.height);
    camera.updateMatrixWorld();
    camera.updateProjectionMatrix();
    for (const point of points) {
      const ndc = new Vector3(...point).project(camera);
      const expected = { x: (ndc.x * 0.5 + 0.5) * canvas.width, y: (0.5 - ndc.y * 0.5) * canvas.height };
      const mine = projectPoint(point, orbit, INSPECT_FOV, canvas, offset);
      expect(mine.x).toBeCloseTo(expected.x, 3);
      expect(mine.y).toBeCloseTo(expected.y, 3);
    }
  });

  it.each(scenarios)('puts the item centre within 1 px of the visible window centre: $name', (scenario) => {
    for (const subject of subjects) {
      const { frame, visible } = enter(subject, scenario);
      const centre = projectPoint(
        frame.target,
        { target: frame.target, azimuth: frame.azimuth, polar: frame.polar, distance: frame.distance },
        frame.pose.fov,
        scenario.canvas,
        frame.viewOffset,
      );
      const window = windowPixels(scenario.canvas, visible);
      expect(Math.abs(centre.x - (window.left + window.right) / 2)).toBeLessThan(1);
      expect(Math.abs(centre.y - (window.top + window.bottom) / 2)).toBeLessThan(1);
    }
  });

  it('puts the centre at the window centre for no, half and full sheets on the same item', () => {
    const subject = subjects[2]!;
    for (const snap of [null, 'half', 'full'] as const) {
      const scenario: Scenario = { name: String(snap), canvas: PHONE, snap, sheetOpen: snap !== null };
      const { frame, visible } = enter(subject, scenario);
      const point = projectPoint(
        frame.target,
        { target: frame.target, azimuth: frame.azimuth, polar: frame.polar, distance: frame.distance },
        frame.pose.fov,
        PHONE,
        frame.viewOffset,
      );
      const window = windowPixels(PHONE, visible);
      expect(point.x).toBeCloseTo((window.left + window.right) / 2, 0);
      expect(point.y).toBeCloseTo((window.top + window.bottom) / 2, 0);
    }
  });

  it('shifts the offset towards the window: a window above the middle gives a positive y offset', () => {
    const offset = viewOffsetFor(canvas, { left: 0, right: 1, top: 0, bottom: 0.5 });
    expect(offset.x).toBeCloseTo(0);
    expect(offset.y).toBeCloseTo(844 / 2 - 844 / 4);
    expect(offset.fullWidth).toBe(390);
    expect(offset.fullHeight).toBe(844);
  });

  it('keeps the visible window inside the canvas and below the pill reserve', () => {
    const half = inspectVisibleWindow(PHONE, 'half', true);
    expect(half.top).toBeGreaterThan(0.08);
    expect(half.bottom).toBeCloseTo(0.5, 2);
    const desktopSheet = inspectVisibleWindow(DESKTOP, 'half', true);
    expect(desktopSheet.right).toBeLessThan(1);
    const none = inspectVisibleWindow(DESKTOP, null, false);
    expect(none.left).toBe(0);
    expect(none.right).toBe(1);
    expect(none.bottom).toBe(1);
  });
});

describe('fit, fills and zoom limits', () => {
  for (const scenario of scenarios) {
    describe(scenario.name, () => {
      it.each(subjects.map((s) => [s.name, s] as const))('fills 45-65 percent at the start pose: %s', (_name, subject) => {
        const { frame, visible } = enter(subject, scenario);
        const rect = projectedRect(
          subject.box,
          { target: frame.target, azimuth: frame.azimuth, polar: frame.polar, distance: frame.distance },
          frame.pose.fov,
          scenario.canvas,
          frame.viewOffset,
        );
        const fills = fillsOf(rect, windowPixels(scenario.canvas, visible));
        expect(fills).toBeGreaterThanOrEqual(FILL_BAND.min);
        expect(fills).toBeLessThanOrEqual(FILL_BAND.max);
        expect(frame.fills).toBeCloseTo(fills, 9);
        // All eight corners inside the visible window.
        const window = windowPixels(scenario.canvas, visible);
        expect(rect!.left).toBeGreaterThanOrEqual(window.left - 1e-6);
        expect(rect!.right).toBeLessThanOrEqual(window.right + 1e-6);
        expect(rect!.top).toBeGreaterThanOrEqual(window.top - 1e-6);
        expect(rect!.bottom).toBeLessThanOrEqual(window.bottom + 1e-6);
      });
    });
  }

  /** The distance at which a sphere of the box's circumscribed radius, centred in the window, fills the target. */
  const sphereFitDistance = (box: InspectBox, scenario: Scenario, fov: number, visible: ReturnType<typeof inspectVisibleWindow>) => {
    const window = windowPixels(scenario.canvas, visible);
    const shorter = Math.min(window.right - window.left, window.bottom - window.top);
    const focal = scenario.canvas.height / 2 / Math.tan((fov * DEG) / 2);
    const r = boxRadius(box);
    return Math.sqrt(r * r + ((2 * focal * r) / (FILL_TARGET * shorter)) ** 2);
  };

  it('solves by projection, not a bounding sphere: the wardrobe stands clearly closer than its sphere fit', () => {
    const scenario = scenarios[0]!;
    const wardrobe = subjects[2]!;
    const { frame, visible } = enter(wardrobe, scenario);
    const sphere = sphereFitDistance(wardrobe.box, scenario, frame.pose.fov, visible);
    expect(frame.distance).toBeLessThan(sphere * 0.9);
    expect(frame.distance).toBeGreaterThanOrEqual(minInspectDistance(wardrobe.box));
  });

  it('a box never fits further than its sphere, and a cube-like one lands close to it', () => {
    const scenario = scenarios[4]!;
    for (const subject of subjects) {
      const { frame, visible } = enter(subject, scenario);
      expect(frame.distance).toBeLessThanOrEqual(sphereFitDistance(subject.box, scenario, frame.pose.fov, visible) + 1e-6);
    }
    const cube: Subject = { name: 'cube', anchor: 'FLOOR', box: itemBox({ position: { x: 1.5, y: 0, z: 1.5 }, rotationY: 0.3, size: { width: 0.6, depth: 0.6, height: 0.6 } }) };
    const { frame, visible } = enter(cube, scenario);
    const ratio = frame.distance / sphereFitDistance(cube.box, scenario, frame.pose.fov, visible);
    expect(ratio).toBeGreaterThan(0.6);
    expect(ratio).toBeLessThanOrEqual(1);
  });

  it('a tiny item (under about 10 cm) stops at the minimum zoom distance and fills LESS than the target', () => {
    const tiny = itemBox({ position: { x: 1, y: 1, z: 1 }, rotationY: 0, size: { width: 0.01, depth: 0.01, height: 0.01 } });
    const visible = inspectVisibleWindow(DESKTOP, null, false);
    const fit = fitDistance(tiny, { azimuth: 0, polar: 1 }, INSPECT_FOV, DESKTOP, visible)!;
    expect(fit.distance).toBeCloseTo(0.25);
    expect(fit.atMinimum).toBe(true);
    expect(fit.fills).toBeLessThan(FILL_TARGET);
    expect(fit.fills).toBeLessThan(FILL_BAND.min);
    // 11 cm is about where it stops applying.
    const small = itemBox({ position: { x: 1, y: 1, z: 1 }, rotationY: 0, size: { width: 0.2, depth: 0.2, height: 0.2 } });
    const fitted = fitDistance(small, { azimuth: 0, polar: 1 }, INSPECT_FOV, DESKTOP, visible)!;
    expect(fitted.atMinimum).toBe(false);
    expect(fitted.fills).toBeCloseTo(FILL_TARGET, 2);
  });

  it('has min = max(r + 2 near, 0.25) and max = min(3 d0, 1.5 span) but never below d0', () => {
    const cushion = subjects[0]!.box;
    expect(minInspectDistance(cushion)).toBeCloseTo(Math.max(boxRadius(cushion) + 0.1, 0.25));
    const wardrobe = subjects[2]!.box;
    expect(minInspectDistance(wardrobe)).toBeCloseTo(boxRadius(wardrobe) + 0.1);
    expect(maxInspectDistance(1, 3)).toBeCloseTo(3);
    expect(maxInspectDistance(2, 3)).toBeCloseTo(4.5);
    // A huge item whose fit lies beyond 1.5 span still has a max equal to its start distance.
    expect(maxInspectDistance(12, 3)).toBe(12);
    for (const subject of subjects) {
      const { frame } = enter(subject, scenarios[2]!);
      expect(frame.limits.minDistance).toBeLessThanOrEqual(frame.distance + 1e-9);
      expect(frame.limits.maxDistance).toBeGreaterThanOrEqual(frame.distance);
    }
  });

  it('re-fits when the sheet snap changes: a taller window gets a closer start pose', () => {
    const subject = subjects[1]!;
    const half = enter(subject, scenarios[2]!);
    const none = enter(subject, scenarios[0]!);
    expect(none.frame.distance).toBeLessThan(half.frame.distance);
  });
});

describe('polar and azimuth limits', () => {
  it('uses the per-anchor minimum and a floor-clamped maximum', () => {
    const floor = polarLimits('FLOOR', 0.5, 2);
    expect(floor.min).toBeCloseTo(15 * DEG);
    expect(floor.max).toBeCloseTo(85 * DEG);
    expect(floor.inverted).toBe(false);
    expect(polarLimits('CEILING', 2.5, 1).min).toBeCloseTo(95 * DEG);
    expect(polarLimits('CEILING', 2.5, 1).max).toBeCloseTo(165 * DEG);
    expect(polarLimits('WALL', 1.4, 1).min).toBeCloseTo(20 * DEG);
    expect(polarLimits('WALL', 1.4, 1).max).toBeCloseTo(160 * DEG);
    // A low centre at a distance: the camera may not go under the floor.
    const low = polarLimits('WALL', 0.3, 1);
    expect(low.max).toBeCloseTo(Math.acos((FLOOR_CLEARANCE - 0.3) / 1));
  });

  it('keeps the camera at least 0.05 m above the floor at every allowed polar and distance', () => {
    const centreHeights = [0.02, 0.1, 0.45, 1.4, 2.54];
    for (const anchor of Object.keys(POLAR_ANCHOR_LIMITS) as AnchorType[]) {
      for (const centreY of centreHeights) {
        for (let distance = 0.25; distance <= 14; distance *= 1.25) {
          const range = polarLimits(anchor, centreY, distance);
          if (range.inverted) continue;
          for (let step = 0; step <= 20; step++) {
            const polar = range.min + ((range.max - range.min) * step) / 20;
            const y = centreY + distance * Math.cos(polar);
            expect(y).toBeGreaterThanOrEqual(FLOOR_CLEARANCE - 1e-9);
          }
        }
      }
    }
  });

  it('R5: clamps the acos argument, so a very low item close up gives a finite polar', () => {
    const rug = itemBox({ position: { x: 1, y: 0, z: 1 }, rotationY: 0, size: { width: 0.5, depth: 0.5, height: 0.04 } });
    const centreY = boxCenter(rug)[1];
    expect(centreY).toBeCloseTo(0.02);
    const range = polarLimits('FLOOR', centreY, minInspectDistance(rug));
    expect(Number.isFinite(range.max)).toBe(true);
    expect(range.max).toBeGreaterThanOrEqual(range.min);
    // Arguments beyond [-1, 1] on both sides stay finite.
    expect(Number.isFinite(polarLimits('CEILING', 2.5, 0.25).max)).toBe(true);
    expect(Number.isFinite(polarLimits('FLOOR', -5, 0.25).max)).toBe(true);
    expect(Number.isFinite(polarLimits('FLOOR', 0.5, 0).max)).toBe(true);
  });

  it('R5: minPolar <= maxPolar for every anchor at the minimum distance', () => {
    const anchorsAndCentres: [AnchorType, number][] = [
      ['FLOOR', 0.02],
      ['FLOOR', 0.45],
      ['SURFACE', 0.55],
      ['SURFACE', 1.2],
      ['CEILING', 2.2],
      ['CEILING', 2.57],
      ['WALL', 0.03],
      ['WALL', 1.4],
      ['WALL', 2.3],
    ];
    for (const [anchor, centreY] of anchorsAndCentres) {
      const box: InspectBox = { min: [0, centreY - 0.05, 0], max: [0.1, centreY + 0.05, 0.1] };
      const range = polarLimits(anchor, centreY, minInspectDistance(box));
      expect(range.min).toBeLessThanOrEqual(range.max);
      expect(range.inverted).toBe(false);
    }
    for (const subject of subjects) {
      const { frame } = enter(subject, scenarios[0]!);
      expect(frame.limits.minPolar).toBeLessThanOrEqual(frame.limits.maxPolar);
      expect(frame.limits.polarInverted).toBe(false);
    }
  });

  it('R5: flags an inverted range and returns max = min instead of passing inverted limits on', () => {
    // A ceiling item seen from far away: the floor clamp pulls the max under the 95 degree minimum.
    const range = polarLimits('CEILING', 2.5, 30);
    expect(range.inverted).toBe(true);
    expect(range.max).toBe(range.min);
  });

  it('keeps the start polar inside its anchor range and the camera above the floor at the start pose', () => {
    for (const scenario of scenarios) {
      for (const subject of subjects) {
        const { frame } = enter(subject, scenario);
        expect(frame.polar).toBeGreaterThanOrEqual(frame.limits.minPolar - 1e-9);
        expect(frame.polar).toBeLessThanOrEqual(frame.limits.maxPolar + 1e-9);
        expect(frame.pose.position[1]).toBeGreaterThanOrEqual(FLOOR_CLEARANCE - 1e-9);
      }
    }
  });

  it('starts at polar 60 (floor, surface), 120 (ceiling) and 80 (wall) when the floor clamp is not in play', () => {
    expect(START_POLAR.FLOOR).toBeCloseTo(60 * DEG);
    expect(START_POLAR.SURFACE).toBeCloseTo(60 * DEG);
    expect(START_POLAR.CEILING).toBeCloseTo(120 * DEG);
    expect(START_POLAR.WALL).toBeCloseTo(80 * DEG);
    const scenario = scenarios[0]!;
    for (const index of [0, 1, 3, 4]) {
      const subject = subjects[index]!;
      expect(enter(subject, scenario).frame.polar).toBeCloseTo(START_POLAR[subject.anchor]);
    }
  });

  it('pulls the start polar down when a far start distance would put the camera under the floor', () => {
    // A very wide ceiling item: the fit lands far away, where the 120 degree start would put the camera under the floor.
    const wide = itemBox({ position: { x: 1.5, y: 2.4, z: 1.5 }, rotationY: 0, size: { width: 2.2, depth: 2.2, height: 0.2 } });
    const { frame } = enterPose({
      anchor: 'CEILING',
      box: wide,
      current: liveCamera,
      currentMode: 'ORBIT',
      canvas: PHONE,
      visible: inspectVisibleWindow(PHONE, null, false),
      roomSpan: 6,
    })!;
    expect(frame.polar).toBeLessThan(START_POLAR.CEILING - 0.01);
    expect(frame.limits.polarInverted).toBe(false);
    expect(frame.pose.position[1]).toBeGreaterThanOrEqual(FLOOR_CLEARANCE - 1e-9);
  });

  describe('wall azimuth limits in the OrbitControls frame', () => {
    const cases: [string, [number, number]][] = [
      ['+Z', [0, 1]],
      ['-Z (the +-pi wrap)', [0, -1]],
      ['+X', [1, 0]],
      ['-X', [-1, 0]],
      ['45 degrees', [Math.SQRT1_2, Math.SQRT1_2]],
      ['-135 degrees', [-Math.SQRT1_2, -Math.SQRT1_2]],
      ['an odd wall at 170 degrees', [Math.sin(170 * DEG), Math.cos(170 * DEG)]],
    ];

    it.each(cases)('wall facing %s: allows centre +- 79, holds centre +- 85 at +-80', (_name, normal) => {
      const limits = wallAzimuthLimits(normal);
      const centre = azimuthOfNormal(normal);
      expect(limits.min).toBeGreaterThanOrEqual(-Math.PI);
      expect(limits.max).toBeLessThanOrEqual(Math.PI);
      for (const offset of [-79, -40, 0, 40, 79]) {
        const theta = Math.atan2(Math.sin(centre + offset * DEG), Math.cos(centre + offset * DEG));
        const out = orbitControlsAzimuth(theta, limits.min, limits.max);
        expect(angleDifference(out, theta)).toBeLessThan(1e-9);
      }
      // Reachable overshoots: a drag moves the azimuth a little at a time, so the first value past a limit is near it.
      for (const [offset, held] of [
        [85, 80],
        [-85, -80],
      ] as const) {
        const theta = Math.atan2(Math.sin(centre + offset * DEG), Math.cos(centre + offset * DEG));
        const out = orbitControlsAzimuth(theta, limits.min, limits.max);
        expect(angleDifference(out, centre + held * DEG)).toBeLessThan(1e-6);
      }
    });

    it('wraps only where the range crosses +-pi', () => {
      expect(wallAzimuthLimits([0, 1]).wraps).toBe(false);
      expect(wallAzimuthLimits([1, 0]).wraps).toBe(false);
      expect(wallAzimuthLimits([-1, 0]).wraps).toBe(false);
      const back = wallAzimuthLimits([0, -1]);
      expect(back.wraps).toBe(true);
      expect(back.min).toBeCloseTo(100 * DEG);
      expect(back.max).toBeCloseTo(-100 * DEG);
      const plusZ = wallAzimuthLimits([0, 1]);
      expect(plusZ.min).toBeCloseTo(-80 * DEG);
      expect(plusZ.max).toBeCloseTo(80 * DEG);
    });

    it('the wall item start azimuth is on the inward normal, inside its own limits', () => {
      const shelf = subjects[4]!;
      const { frame } = enter(shelf, scenarios[0]!);
      expect(frame.startSource).toBe('wall');
      expect(frame.azimuth).toBeCloseTo(azimuthOfNormal([0, 1]));
      expect(frame.limits.azimuth).not.toBeNull();
      expect(orbitControlsAzimuth(frame.azimuth, frame.limits.azimuth!.min, frame.limits.azimuth!.max)).toBeCloseTo(frame.azimuth);
    });
  });
});

describe('start angles', () => {
  const box = subjects[1]!.box;

  it('carries the camera azimuth over for floor, surface and ceiling items away from walls', () => {
    for (const anchor of ['FLOOR', 'SURFACE', 'CEILING'] as const) {
      const angles = startAngles({ anchor, box, currentAzimuth: 1.2, walls });
      expect(angles.azimuth).toBe(1.2);
      expect(angles.source).toBe('camera');
      expect(angles.polar).toBeCloseTo(START_POLAR[anchor]);
    }
  });

  it('a corner item looks along the bisector of its two walls into the room', () => {
    const corner = subjects[5]!.box;
    const angles = startAngles({ anchor: 'FLOOR', box: corner, currentAzimuth: -2, walls });
    expect(angles.source).toBe('corner');
    expect(angles.azimuth).toBeCloseTo(45 * DEG);
    // The far corner of the room, at (3, 3), is where the camera sits relative to the item.
    const camera = orbitPosition({ target: boxCenter(corner), azimuth: angles.azimuth, polar: 1, distance: 2 });
    expect(camera[0]).toBeGreaterThan(boxCenter(corner)[0]);
    expect(camera[2]).toBeGreaterThan(boxCenter(corner)[2]);
    // The other three corners.
    const farCorner = itemBox({ position: { x: ROOM_W - 0.45, y: 0, z: ROOM_D - 0.45 }, rotationY: 0, size: { width: 0.8, depth: 0.8, height: 0.85 } });
    expect(startAngles({ anchor: 'FLOOR', box: farCorner, currentAzimuth: 0, walls }).azimuth).toBeCloseTo(-135 * DEG);
  });

  it('is not a corner when only one wall is within 0.3 m, or the two near walls are parallel', () => {
    expect(cornerBisectorAzimuth(subjects[2]!.box, walls)).toBeNull();
    const narrow = itemBox({ position: { x: 1.5, y: 0, z: 1.5 }, rotationY: 0, size: { width: 3, depth: 0.5, height: 1 } });
    expect(cornerBisectorAzimuth(narrow, walls)).toBeNull();
    const nearButNot = itemBox({ position: { x: 0.45 + CORNER_WALL_DISTANCE + 0.05, y: 0, z: 0.45 }, rotationY: 0, size: { width: 0.8, depth: 0.8, height: 0.85 } });
    expect(cornerBisectorAzimuth(nearButNot, walls)).toBeNull();
  });

  it('a wall item uses its wall normal; surface items still use a corner', () => {
    const wallAngles = startAngles({ anchor: 'WALL', box, currentAzimuth: 2, wallInwardNormal: [1, 0], walls });
    expect(wallAngles.azimuth).toBeCloseTo(90 * DEG);
    expect(wallAngles.polar).toBeCloseTo(80 * DEG);
    const surface = startAngles({ anchor: 'SURFACE', box: subjects[5]!.box, currentAzimuth: 2, walls });
    expect(surface.source).toBe('corner');
  });
});

describe('wall cut-away segment test', () => {
  const centre: Vec3 = [1.5, 0.8, 1.5];

  it('cuts the wall between a camera outside the room and the item', () => {
    // Wall 0 is z = 0 (inward normal +Z); the camera is behind it.
    expect(wallsCutAway([1.5, 1.2, -3], centre, walls, ROOM_H)).toEqual([0]);
    // Behind wall 1, the x = 3 wall.
    expect(wallsCutAway([6, 1.2, 1.5], centre, walls, ROOM_H)).toEqual([1]);
  });

  it('cuts every wall the segment crosses (two thicknesses of wall)', () => {
    const double: InspectWall[] = [
      { index: 1, start: [3, 0], end: [3, 3], inwardNormal: [-1, 0] },
      { index: 7, start: [4.5, 0], end: [4.5, 3], inwardNormal: [-1, 0] },
    ];
    expect(wallsCutAway([6, 1.5, 1.5], centre, double, ROOM_H).sort()).toEqual([1, 7]);
    // Over a room corner the segment enters through one wall only.
    expect(wallsCutAway([5, 1.5, -4], centre, walls, ROOM_H)).toEqual([0]);
    expect(wallsCutAway([6, 1.5, -1], centre, walls, ROOM_H)).toEqual([1]);
  });

  it('cuts nothing for a camera inside the room', () => {
    expect(wallsCutAway([2.5, 1.8, 2.7], centre, walls, ROOM_H)).toEqual([]);
  });

  it('never returns the own wall', () => {
    expect(wallsCutAway([1.5, 1.2, -3], centre, walls, ROOM_H, [0])).toEqual([]);
    const double: InspectWall[] = [
      { index: 1, start: [3, 0], end: [3, 3], inwardNormal: [-1, 0] },
      { index: 7, start: [4.5, 0], end: [4.5, 3], inwardNormal: [-1, 0] },
    ];
    expect(wallsCutAway([6, 1.5, 1.5], centre, double, ROOM_H, [1])).toEqual([7]);
  });

  it('cuts nothing when the segment passes over the wall top or outside its extent', () => {
    // Crosses the plane z = 0 at a height above the wall: 3.5 m camera, centre at 3 m, line crosses at y > 2.6.
    expect(wallsCutAway([1.5, 6, -3], [1.5, 3.2, 1.5], walls, ROOM_H)).toEqual([]);
    // Crosses the plane of wall 0 at x = 4, past the wall's end at x = 3.
    expect(wallsCutAway([5.5, 1.2, -1], [1.5, 0.8, 1.5], walls, ROOM_H, [1, 2, 3])).toEqual([]);
  });

  it('cuts nothing for a segment parallel to a wall, and for one that only ends on the wall plane', () => {
    expect(wallsCutAway([0.5, 1, 1], [2.5, 1, 1], walls.filter((w) => w.index === 0), ROOM_H)).toEqual([]);
    // The target sits on wall 0's plane: it is that wall's own item, not an occluded one.
    expect(wallsCutAway([1.5, 1, 2.5], [1.5, 1.4, 0], walls.filter((w) => w.index === 0), ROOM_H)).toEqual([]);
  });

  it('works for a non-axis-aligned wall', () => {
    const diagonal: InspectWall[] = [{ index: 0, start: [0, 0], end: [4, 4], inwardNormal: [-Math.SQRT1_2, Math.SQRT1_2] }];
    expect(wallsCutAway([3, 1, 0], [0.5, 1, 2.5], diagonal, ROOM_H)).toEqual([0]);
    expect(wallsCutAway([0, 1, 3], [0.5, 1, 2.5], diagonal, ROOM_H)).toEqual([]);
  });
});

describe('enter and exit poses', () => {
  it('returns the live pose and mode exactly, as copies, and the view offset to clear', () => {
    const current: CameraPose = { position: [4.123456, 3.2, 5.7], target: [1.5, 0.5, 1.25], fov: 50 };
    const snapshot = JSON.stringify(current);
    const entered = enterPose({
      anchor: 'FLOOR',
      box: subjects[1]!.box,
      current,
      currentMode: 'DOLLHOUSE',
      canvas: PHONE,
      visible: inspectVisibleWindow(PHONE, 'half', true),
      roomSpan: ROOM_SPAN,
    })!;
    expect(JSON.stringify(current)).toBe(snapshot);
    expect(entered.returnPose).toEqual(current);
    expect(entered.returnPose).not.toBe(current);
    expect(entered.returnPose.position).not.toBe(current.position);
    // v1-7a: the lens of the view inspect came from is part of the way back.
    expect(exitPose({ ...entered, returnPose: { ...entered.returnPose, verticalShift: 0.3 } }).pose.verticalShift).toBe(0.3);
    expect('verticalShift' in exitPose(entered).pose).toBe(false);
    const exited = exitPose(entered);
    expect(exited.mode).toBe('DOLLHOUSE');
    expect(exited.clearViewOffset).toBe(true);
    for (let i = 0; i < 3; i++) {
      expect(exited.pose.position[i]).toBeCloseTo(current.position[i]!, 3);
      expect(exited.pose.target[i]).toBeCloseTo(current.target[i]!, 3);
    }
    expect(exited.pose.fov).toBe(50);
    expect(exited.pose).not.toBe(entered.returnPose);
  });

  it('looks at the box centre from the start angles', () => {
    const subject = subjects[2]!;
    const { frame } = enter(subject, scenarios[2]!);
    expect(frame.target).toEqual(boxCenter(subject.box));
    expect(frame.pose.target).toEqual(boxCenter(subject.box));
    const offset = [
      frame.pose.position[0] - frame.target[0],
      frame.pose.position[1] - frame.target[1],
      frame.pose.position[2] - frame.target[2],
    ];
    expect(Math.hypot(...(offset as [number, number, number]))).toBeCloseTo(frame.distance, 9);
    expect(Math.atan2(offset[0]!, offset[2]!)).toBeCloseTo(frame.azimuth, 9);
    expect(Math.acos(offset[1]! / frame.distance)).toBeCloseTo(frame.polar, 9);
  });

  it('re-fits to a bigger box (a rotated or replaced item) with a larger distance', () => {
    const small = subjects[1]!;
    const bigger = itemBox({ position: { x: 1.2, y: 0, z: 1.5 }, rotationY: 0.9, size: { width: 0.9, depth: 1, height: 1.8 } });
    const a = enter(small, scenarios[0]!).frame;
    const b = enter({ ...small, box: bigger }, scenarios[0]!).frame;
    expect(b.distance).toBeGreaterThan(a.distance);
  });
});

describe('degenerate input and the distance cap', () => {
  const run = (patch: Partial<Parameters<typeof enterPose<string>>[0]> = {}, box: InspectBox = subjects[1]!.box) =>
    enterPose({
      anchor: 'FLOOR',
      box,
      current: liveCamera,
      currentMode: 'ORBIT',
      canvas: PHONE,
      visible: inspectVisibleWindow(PHONE, 'half', true),
      roomSpan: ROOM_SPAN,
      ...patch,
    });
  const chairSize = { width: 0.45, depth: 0.5, height: 0.9 };

  it('returns null (INS-3 skips the enter) for a NaN or infinite size, an inverted box or a missing position', () => {
    for (const bad of [NaN, Infinity, -Infinity]) {
      const box = itemBox({ position: { x: 1, y: 0, z: 1 }, rotationY: 0, size: { ...chairSize, width: bad } });
      expect(run({}, box)).toBeNull();
      expect(fitDistance(box, { azimuth: 0, polar: 1 }, INSPECT_FOV, PHONE, inspectVisibleWindow(PHONE, null, false))).toBeNull();
    }
    expect(run({}, itemBox({ position: { x: NaN, y: 0, z: 1 }, rotationY: 0, size: chairSize }))).toBeNull();
    expect(run({}, itemBox({ position: { x: 1, y: 0, z: 1 }, rotationY: 0, size: { ...chairSize, height: -1 } }))).toBeNull();
  });

  it('returns null for a zero, negative or NaN canvas and for a window with no shorter side', () => {
    expect(run({ canvas: { width: 0, height: 0 }, visible: { left: 0, right: 1, top: 0.1, bottom: 1 } })).toBeNull();
    expect(run({ canvas: { width: 390, height: 0 } })).toBeNull();
    expect(run({ canvas: { width: NaN, height: 844 } })).toBeNull();
    expect(run({ visible: { left: 0.5, right: 0.5, top: 0.1, bottom: 0.9 } })).toBeNull();
    expect(run({ visible: { left: 0, right: 1, top: 0.6, bottom: 0.4 } })).toBeNull();
    expect(run({ visible: { left: 0, right: 1, top: 0.3, bottom: NaN } })).toBeNull();
  });

  it('frames a zero-size box at the minimum distance (a finite fallback), and tolerates a NaN live camera', () => {
    const point = itemBox({ position: { x: 1, y: 1, z: 1 }, rotationY: 0, size: { width: 0, depth: 0, height: 0 } });
    const entered = run({}, point)!;
    expect(entered.frame.distance).toBeCloseTo(0.25);
    expect(entered.frame.fit.atMinimum).toBe(true);
    const nan = run({ current: { position: [NaN, 3, NaN], target: [0, 0, 0], fov: 50 } })!;
    expect(Number.isFinite(nan.frame.azimuth)).toBe(true);
    expect(nan.frame.pose.position.every(Number.isFinite)).toBe(true);
  });

  it('caps the start distance at half the far plane and flags it; a box too large to stand before returns null', () => {
    const huge = itemBox({ position: { x: 0, y: 0, z: 0 }, rotationY: 0, size: { width: 80, depth: 80, height: 3 } });
    const entered = run({ canvas: DESKTOP, visible: inspectVisibleWindow(DESKTOP, null, false), roomSpan: 80 }, huge)!;
    expect(entered.frame.distance).toBeLessThanOrEqual(MAX_INSPECT_DISTANCE);
    expect(entered.frame.limits.maxDistance).toBeLessThanOrEqual(MAX_INSPECT_DISTANCE);
    expect(entered.frame.limits.minDistance).toBeLessThanOrEqual(entered.frame.distance);
    expect(entered.frame.fit.capped).toBe(true);
    expect(entered.frame.fills).toBeGreaterThan(FILL_BAND.max);
    const bigger = itemBox({ position: { x: 0, y: 0, z: 0 }, rotationY: 0, size: { width: 400, depth: 400, height: 3 } });
    expect(run({ canvas: DESKTOP, visible: inspectVisibleWindow(DESKTOP, null, false) }, bigger)).toBeNull();
    expect(minInspectDistance(bigger)).toBeLessThanOrEqual(MAX_INSPECT_DISTANCE);
  });

  it('keeps every start frame finite and inside the distance, polar and pose invariants', () => {
    for (const scenario of scenarios) {
      for (const subject of subjects) {
        const { frame } = enter(subject, scenario);
        for (const value of [frame.distance, frame.polar, frame.azimuth, frame.fills, frame.pose.fov, ...frame.pose.position, ...frame.target])
          expect(Number.isFinite(value)).toBe(true);
        expect(frame.limits.minDistance).toBeLessThanOrEqual(frame.distance + 1e-9);
        expect(frame.distance).toBeLessThanOrEqual(frame.limits.maxDistance + 1e-9);
        expect(frame.limits.maxDistance).toBeLessThanOrEqual(MAX_INSPECT_DISTANCE);
        expect(frame.limits.minDistance).toBeLessThanOrEqual(frame.limits.maxDistance);
      }
    }
  });

  it('R5 through enterPose: an inverted polar range is flagged, max = min, and the start polar is the min', () => {
    const wide = itemBox({ position: { x: 1.5, y: 2.4, z: 1.5 }, rotationY: 0, size: { width: 16, depth: 16, height: 0.2 } });
    const entered = enterPose({
      anchor: 'CEILING',
      box: wide,
      current: liveCamera,
      currentMode: 'ORBIT',
      canvas: PHONE,
      visible: inspectVisibleWindow(PHONE, null, false),
      roomSpan: 6,
    })!;
    expect(entered.frame.limits.polarInverted).toBe(true);
    expect(entered.frame.limits.maxPolar).toBe(entered.frame.limits.minPolar);
    expect(entered.frame.polar).toBe(entered.frame.limits.minPolar);
  });
});

describe('visible window', () => {
  it('is never shorter than max(10 percent, 160 px) of the canvas, in every sheet state', () => {
    for (const scenario of scenarios) {
      const window = inspectVisibleWindow(scenario.canvas, scenario.snap, scenario.sheetOpen);
      const px = (window.bottom - window.top) * scenario.canvas.height;
      expect(px).toBeGreaterThanOrEqual(Math.min(MIN_WINDOW_HEIGHT_PX, scenario.canvas.height * (1 - window.top)) - 1e-6);
      expect(window.bottom - window.top).toBeGreaterThanOrEqual(0.1 - 1e-9);
      expect(window.bottom).toBeLessThanOrEqual(1);
    }
    // A full sheet on a short phone: the sheet maths would leave under 100 px, the floor keeps 160.
    const short = { width: 390, height: 600 };
    const full = inspectVisibleWindow(short, 'full', true);
    expect((full.bottom - full.top) * short.height).toBeGreaterThanOrEqual(MIN_WINDOW_HEIGHT_PX - 1e-6);
  });

  it('uses one top reserve (90 px, the same as the lighting window) with and without a sheet', () => {
    const none = inspectVisibleWindow(PHONE, null, false);
    const half = inspectVisibleWindow(PHONE, 'half', true);
    expect(none.top * PHONE.height).toBeCloseTo(90, 5);
    expect(half.top * PHONE.height).toBeCloseTo(90, 5);
  });
});

describe('field of view on narrow canvases', () => {
  const horizontal = (canvas: CanvasSize, fov: number) => (2 * Math.atan(Math.tan((fov * DEG) / 2) * (canvas.width / canvas.height))) / DEG;

  it('widens the vertical fov so the horizontal fov is at least 50 degrees, up to the cap', () => {
    const fov = inspectFov(PHONE);
    expect(fov).toBeGreaterThan(INSPECT_FOV);
    expect(fov).toBeLessThanOrEqual(MAX_INSPECT_FOV);
    expect(horizontal(PHONE, fov)).toBeGreaterThanOrEqual(50 - 1e-6);
    expect(inspectFov(DESKTOP)).toBe(INSPECT_FOV);
    expect(inspectFov({ width: 900, height: 900 })).toBe(INSPECT_FOV);
    expect(inspectFov({ width: 100, height: 900 })).toBe(MAX_INSPECT_FOV);
    expect(inspectFov({ width: 0, height: 0 })).toBe(INSPECT_FOV);
  });

  it('is carried in the pose, and exit restores the saved fov', () => {
    const current: CameraPose = { position: [4, 3, 5], target: [1.5, 0.5, 1.5], fov: 50 };
    const entered = enterPose({
      anchor: 'FLOOR',
      box: subjects[1]!.box,
      current,
      currentMode: 'ORBIT',
      canvas: PHONE,
      visible: inspectVisibleWindow(PHONE, 'half', true),
      roomSpan: ROOM_SPAN,
    })!;
    expect(entered.frame.pose.fov).toBeCloseTo(inspectFov(PHONE), 9);
    expect(entered.frame.pose.fov).toBeGreaterThan(50);
    expect(entered.returnPose.fov).toBe(50);
    expect(exitPose(entered).pose.fov).toBe(50);
  });
});

describe('start distances (regression table, fov widened on the phone)', () => {
  // Measured, cushion / chair / 2.2 m sofa / wardrobe, camera coming from (4, 3, 5):
  //   phone half sheet   1.94  2.87  5.38  6.44 m
  //   phone no sheet     1.66  2.45  4.62  5.48 m
  //   desktop no sheet   1.84  2.72  5.10  6.09 m
  const furniture: [string, AnchorType, InspectBox, number[]][] = [
    ['cushion', 'SURFACE', subjects[0]!.box, [1.94, 1.66, 1.84]],
    ['chair', 'FLOOR', subjects[1]!.box, [2.87, 2.45, 2.72]],
    ['sofa 2.2 x 0.95 x 0.85', 'FLOOR', itemBox({ position: { x: 1.5, y: 0, z: 2.4 }, rotationY: 0, size: { width: 2.2, depth: 0.95, height: 0.85 } }), [5.38, 4.62, 5.1]],
    ['wardrobe', 'FLOOR', subjects[2]!.box, [6.44, 5.48, 6.09]],
  ];
  const setups: [string, CanvasSize, SheetSnap | null, boolean][] = [
    ['phone half sheet', PHONE, 'half', true],
    ['phone no sheet', PHONE, null, false],
    ['desktop no sheet', DESKTOP, null, false],
  ];
  it.each(furniture)('%s', (_name, anchor, box, expected) => {
    setups.forEach(([, canvas, snap, open], index) => {
      const entered = enterPose({
        anchor,
        box,
        current: liveCamera,
        currentMode: 'ORBIT',
        canvas,
        visible: inspectVisibleWindow(canvas, snap, open),
        roomSpan: ROOM_SPAN,
        walls,
        ceilingHeight: ROOM_H,
      })!;
      expect(entered.frame.distance).toBeGreaterThan(expected[index]! * 0.97);
      expect(entered.frame.distance).toBeLessThan(expected[index]! * 1.03);
      expect(entered.frame.fills).toBeCloseTo(FILL_TARGET, 2);
    });
  });
});

describe('camera outside the room', () => {
  it('detects a camera outside the floor polygon, above the ceiling, and inside', () => {
    expect(cameraOutsideRoom([1.5, 1.5, 1.5], walls, ROOM_H)).toBe(false);
    expect(cameraOutsideRoom([4, 1.5, 1.5], walls, ROOM_H)).toBe(true);
    expect(cameraOutsideRoom([1.5, 1.5, -0.2], walls, ROOM_H)).toBe(true);
    expect(cameraOutsideRoom([1.5, ROOM_H + 0.5, 1.5], walls, ROOM_H)).toBe(true);
    expect(cameraOutsideRoom([1.5, 1.5, 1.5], [], ROOM_H)).toBe(false);
  });

  it('handles an L-shaped room', () => {
    const l = wallsOf([[0, 0], [4, 0], [4, 2], [2, 2], [2, 4], [0, 4]]);
    expect(cameraOutsideRoom([1, 1, 3], l, 2.6)).toBe(false);
    expect(cameraOutsideRoom([3, 1, 3], l, 2.6)).toBe(true);
  });

  it('is reported by enterPose for the start pose, and false when the room is not given', () => {
    // Coming from a camera outside the room, the 5 m wardrobe fit puts the camera outside.
    const { frame } = enter(subjects[2]!, scenarios[2]!);
    expect(frame.cameraOutsideRoom).toBe(cameraOutsideRoom(frame.pose.position, walls, ROOM_H));
    expect(frame.cameraOutsideRoom).toBe(true);
    const inside = enterPose({
      anchor: 'FLOOR',
      box: subjects[2]!.box,
      current: { position: [1.5, 1.5, 2.5], target: [1.5, 0.5, 0.3], fov: 50 },
      currentMode: 'ORBIT',
      canvas: PHONE,
      visible: inspectVisibleWindow(PHONE, 'half', true),
      roomSpan: ROOM_SPAN,
    })!;
    expect(inside.frame.cameraOutsideRoom).toBe(false);
  });
});

describe('wall cut-away over the top box corners', () => {
  it('cuts a wall that only a top corner sees through, which the centre ray clears', () => {
    // A wall at x = 3 ending at z = 1: the centre ray passes beyond its end, a corner ray does not.
    const short: InspectWall[] = [{ index: 4, start: [3, 0], end: [3, 1], inwardNormal: [-1, 0] }];
    const box: InspectBox = { min: [1, 0, 0.9], max: [2, 1, 2] };
    const camera: Vec3 = [6, 2, 1.2];
    const centre = boxCenter(box);
    expect(wallsCutAway(camera, centre, short, ROOM_H)).toEqual([]);
    expect(wallsCutAway(camera, centre, short, ROOM_H, [], box)).toEqual([4]);
  });

  it('the own wall stays out, and a box touching a wall plane is not read as seen through it', () => {
    const wardrobe = subjects[2]!.box; // its back stands on wall 0 (z = 0)
    expect(wallsCutAway([1.5, 2, 2.8], boxCenter(wardrobe), walls, ROOM_H, [], wardrobe)).toEqual([]);
    expect(wallsCutAway([1.5, 2, -3], boxCenter(wardrobe), walls, ROOM_H, [0], wardrobe)).toEqual([]);
    expect(wallsCutAway([1.5, 2, -3], boxCenter(wardrobe), walls, ROOM_H, [], wardrobe)).toEqual([0]);
  });
});

describe('corner detection from the oriented footprint', () => {
  it('measures a turned item from its own quad, not its AABB', () => {
    // A 2.0 x 0.2 plank turned 45 degrees alongside a diagonal wall: its AABB reaches the wall, the plank does not.
    const diagonal: InspectWall = { index: 0, start: [0, 4], end: [4, 0], inwardNormal: [-Math.SQRT1_2, -Math.SQRT1_2] };
    const spec = { position: { x: 1.5, y: 0, z: 1.5 }, rotationY: Math.PI / 4, size: { width: 2, depth: 0.2, height: 0.8 } };
    const box = itemBox(spec);
    const quad = itemFootprint(spec);
    expect(wallDistanceToBox(diagonal, box)).toBe(0);
    expect(wallDistanceToFootprint(diagonal, quad)).toBeGreaterThan(0.55);
    expect(wallDistanceToFootprint(diagonal, quad)).toBeLessThan(0.7);
  });

  it('matches the box for an unturned item and equals the footprint corners of scene-engine', () => {
    const spec = { position: { x: 0.45, y: 0, z: 0.45 }, rotationY: 0, size: { width: 0.8, depth: 0.8, height: 0.85 } };
    const quad = itemFootprint(spec);
    expect(wallDistanceToFootprint(walls[0]!, quad)).toBeCloseTo(wallDistanceToBox(walls[0]!, itemBox(spec)));
    const turned = { ...spec, rotationY: 0.7 };
    const corners = itemFootprint(turned);
    const c = Math.cos(0.7);
    const s = Math.sin(0.7);
    expect(corners[0][0]).toBeCloseTo(0.45 + -0.4 * c + -0.4 * s);
    expect(corners[0][1]).toBeCloseTo(0.45 - -0.4 * s + -0.4 * c);
    expect(boxFootprint(itemBox(spec))).toHaveLength(4);
  });

  it('a turned item that the AABB would call a corner is not one with its oriented footprint', () => {
    // A wedge: the wall x = 0 and a diagonal wall z = x. A 1.2 x 0.3 plank lying along the diagonal, 0.56 m off it: its
    // AABB reaches across the diagonal, the plank itself stays clear of it and touches only the x = 0 wall's 0.3 m zone.
    const wedge: InspectWall[] = [
      { index: 0, start: [0, 4], end: [0, 0], inwardNormal: [1, 0] },
      { index: 1, start: [0, 0], end: [4, 4], inwardNormal: [-Math.SQRT1_2, Math.SQRT1_2] },
    ];
    const spec = { position: { x: 0.8, y: 0, z: 1.8 }, rotationY: -Math.PI / 4, size: { width: 1.2, depth: 0.3, height: 0.5 } };
    const box = itemBox(spec);
    expect(cornerBisectorAzimuth(box, wedge)).not.toBeNull();
    expect(cornerBisectorAzimuth(box, wedge, CORNER_WALL_DISTANCE, [itemFootprint(spec)])).toBeNull();
  });

  it('a real corner item is still a corner with its footprint, and enterPose uses it', () => {
    const spec = { position: { x: 0.45, y: 0, z: 0.45 }, rotationY: Math.PI / 4, size: { width: 0.8, depth: 0.8, height: 0.85 } };
    const footprints = [itemFootprint(spec)];
    expect(cornerBisectorAzimuth(itemBox(spec), walls, CORNER_WALL_DISTANCE, footprints)).toBeCloseTo(45 * DEG);
    const entered = enterPose({
      anchor: 'FLOOR',
      box: itemBox(spec),
      current: liveCamera,
      currentMode: 'ORBIT',
      canvas: PHONE,
      visible: inspectVisibleWindow(PHONE, 'half', true),
      roomSpan: ROOM_SPAN,
      walls,
      footprints,
    })!;
    expect(entered.frame.startSource).toBe('corner');
  });
});
