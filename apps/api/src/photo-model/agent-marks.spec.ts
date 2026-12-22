import { describe, expect, it } from 'vitest';
import {
  FRONT_RMS_MAX_MM, frontCameraOf, frontCameraOfStored, MARKS_DROPPED, MARKS_MAX_POINTS, marksOfInput, marksOfStored, type MarkPoint,
} from './agent-marks';
import { cameraOf, focalOf, projectPoint, startOf } from './frame-camera';
import type { PhotoFrameView } from './frame-photos';

/**
 * OC-27 D (spec §5.0h): marks read from `measure` and the FRONT photo's camera solved from them. The scene is an armchair-sized
 * box with known points, photographed by known cameras made with the solve's own conventions; marks are their projections in
 * ORIGINAL pixels, with a fixed pattern of errors standing for marks placed by eye. No model call.
 */
const BOX = { W: 770, D: 700, H: 780 };
const SIZE = { width: 1536, height: 2048 };
const ASPECT = SIZE.width / SIZE.height;
const PHOTOS = Array.from({ length: 5 }, () => SIZE);
const boxMm = { width: BOX.W, depth: BOX.D, height: BOX.H };
/** Photo 0 front, 1 diagonal left, 2 diagonal right, 3 side (left), 4 a close-up (not a frame view). */
const VIEWS: PhotoFrameView[] = [{ photo: 0, slot: 'FRONT', aspect: ASPECT }, { photo: 1, slot: 'DIAGONAL_LEFT', aspect: ASPECT }, { photo: 2, slot: 'DIAGONAL_RIGHT', aspect: ASPECT }, { photo: 3, slot: 'SIDE', aspect: ASPECT }];
const CAMS = [cameraOf(startOf(boxMm, 0, 32, 2100), focalOf(26, ASPECT), ASPECT), cameraOf(startOf(boxMm, -50, 35, 2000), focalOf(26, ASPECT), ASPECT),
  cameraOf(startOf(boxMm, 50, 35, 2000), focalOf(26, ASPECT), ASPECT), cameraOf(startOf(boxMm, -90, 28, 2000), focalOf(26, ASPECT), ASPECT)];
/** The points in the box frame (corner origin, y up, the front at z = D) with what the agent says of them. */
const SCENE: { name: string; kind: MarkPoint['kind']; twin: string; touches: MarkPoint['touches']; p: { x: number; y: number; z: number } }[] = [
  { name: 'foot_fl', kind: 'foot', twin: 'foot_fr', touches: [], p: { x: 40, y: 0, z: 660 } },
  { name: 'foot_fr', kind: 'foot', twin: 'foot_fl', touches: [], p: { x: 730, y: 0, z: 660 } },
  { name: 'foot_bl', kind: 'foot', twin: 'foot_br', touches: [], p: { x: 160, y: 0, z: 130 } },
  { name: 'foot_br', kind: 'foot', twin: 'foot_bl', touches: [], p: { x: 610, y: 0, z: 130 } },
  { name: 'post_top_l', kind: 'point', twin: 'post_top_r', touches: ['left', 'front'], p: { x: 0, y: 600, z: 700 } },
  { name: 'post_top_r', kind: 'point', twin: 'post_top_l', touches: ['right', 'front'], p: { x: 770, y: 600, z: 700 } },
  { name: 'back_top', kind: 'point', twin: 'back_top', touches: ['top'], p: { x: 385, y: 780, z: 160 } },
  { name: 'seat_l', kind: 'joint', twin: 'seat_r', touches: [], p: { x: 90, y: 260, z: 670 } },
  { name: 'seat_r', kind: 'joint', twin: 'seat_l', touches: [], p: { x: 680, y: 260, z: 670 } },
];
/** Up to ±6 px of 2048, a fixed pattern (marks placed by eye on a zoom). */
const JITTER = [3, -4, 6, -2, 5, -6, 1, -3, 4, -5, 2, 0];
function marks(options: { frontNoisePx?: number; skipFront?: boolean } = {}): MarkPoint[] {
  let k = 0;
  return SCENE.map((point, index) => {
    const at: MarkPoint['at'] = [];
    CAMS.forEach((cam, photo) => {
      if (photo === 0 && options.skipFront) return;
      const q = projectPoint(cam, point.p);
      const noise = photo === 0 && options.frontNoisePx ? options.frontNoisePx * (index % 2 === 0 ? 1 : -1) : 0;
      const x = q.X * SIZE.height + JITTER[k++ % JITTER.length]! + noise, y = q.Y * SIZE.height + JITTER[k++ % JITTER.length]! - noise;
      if (x > 0 && y > 0 && x < SIZE.width && y < SIZE.height) at.push({ photo, x, y });
    });
    return { name: point.name, kind: point.kind, twin: point.twin, touches: point.touches, near: [point.p.x - BOX.W / 2, BOX.D / 2 - point.p.z, point.p.y], at };
  });
}

describe('OC-27 D: marks read from measure', () => {
  it('keeps each point once with its marks in ORIGINAL pixels; an unreadable entry is left out with a line, never a refusal', () => {
    const read = marksOfInput([
      { point: 'Foot FL', kind: 'FOOT', twin: 'foot_fr', touches: ['front', 'up'], near: [-350, -300, 0], at: [[0, 412.34, 1820], [1, 380, 1790], [0, 1, 1], [9, 5, 5], [1, -4, 10]] },
      { point: 'foot_fl', at: [[0, 1, 1]] },
      { at: [[0, 1, 1]] },
      { point: 'top', at: 'x' },
    ], PHOTOS);
    expect(read.points).toEqual([{ name: 'foot_fl', kind: 'foot', twin: 'foot_fr', touches: ['front'], near: [-350, -300, 0], at: [{ photo: 0, x: 412.3, y: 1820 }, { photo: 1, x: 380, y: 1790 }] }]);
    expect(read.dropped).toEqual([MARKS_DROPPED.outside('foot_fl', 9), MARKS_DROPPED.outside('foot_fl', 1), MARKS_DROPPED.twice(2, 'foot_fl'), MARKS_DROPPED.shape(3), MARKS_DROPPED.shape(4)]);
    expect(marksOfInput('x', PHOTOS)).toEqual({ points: [], dropped: [MARKS_DROPPED.notList] });
    const many = marksOfInput(Array.from({ length: MARKS_MAX_POINTS + 3 }, (_v, i) => ({ point: `p${i}`, at: [[0, 10, 10]] })), PHOTOS);
    expect(many.points).toHaveLength(MARKS_MAX_POINTS);
    expect(many.dropped).toEqual([MARKS_DROPPED.over]);
  });

  it('stored marks and a stored camera read back as they were; a broken one is left out', () => {
    const points = marks();
    expect(marksOfStored(JSON.parse(JSON.stringify(points)))).toEqual(points);
    expect(marksOfStored([{ name: 'Not A Name', at: [{ photo: 0, x: 1, y: 1 }] }, { name: 'ok', at: [] }])).toEqual([]);
    const fit = frontCameraOf(points, VIEWS, PHOTOS, BOX);
    expect('camera' in fit).toBe(true);
    if (!('camera' in fit)) return;
    expect(frontCameraOfStored(JSON.parse(JSON.stringify(fit.camera)))).toEqual(fit.camera);
    expect(frontCameraOfStored({ ...fit.camera, focal: -1 })).toBeNull();
    expect(frontCameraOfStored({ ...fit.camera, at: null })).toBeNull();
  });
});

describe('OC-27 D: the front camera', () => {
  it('is solved from the marks of every frame-view photo and kept for the front photo only, close to the true camera', () => {
    const fit = frontCameraOf(marks(), VIEWS, PHOTOS, BOX);
    if (!('camera' in fit)) throw new Error(fit.why);
    const { camera } = fit;
    expect(camera.photo).toBe(0);
    expect(camera.rmsMm).toBeLessThanOrEqual(FRONT_RMS_MAX_MM);
    expect(Math.abs(camera.yawDeg - CAMS[0]!.yawDeg)).toBeLessThan(2);
    expect(Math.abs(camera.pitchDeg - CAMS[0]!.pitchDeg)).toBeLessThan(2);
    expect(Math.hypot(camera.at.x - CAMS[0]!.at.x, camera.at.y - CAMS[0]!.at.y, camera.at.z - CAMS[0]!.at.z)).toBeLessThan(120);
    // Its projection of the scene's points lands within a few pixels of the true camera's.
    for (const point of SCENE) {
      const a = projectPoint(camera, point.p), b = projectPoint(CAMS[0]!, point.p);
      expect(Math.hypot(a.X - b.X, a.Y - b.Y) * SIZE.height).toBeLessThan(15);
    }
    // Deterministic: the same marks give the same numbers (measure's answer is read twice in a turn).
    expect(frontCameraOf(marks(), VIEWS, PHOTOS, BOX)).toEqual(fit);
  });

  // A uniform offset of every front mark is absorbed by the camera (it turns): undetectable from the marks, recorded in §5.0h.
  it('is not kept when the front photo\'s marks miss it: no camera, a reason', () => {
    const fit = frontCameraOf(marks({ frontNoisePx: 40 }), VIEWS, PHOTOS, BOX);
    expect('camera' in fit).toBe(false);
    if ('why' in fit) expect(fit.why).toMatch(/photo 0|disagree|cameras/);
  });

  it('needs marks in the front photo and a front photo in the set', () => {
    expect(frontCameraOf(marks({ skipFront: true }), VIEWS, PHOTOS, BOX)).toEqual({ why: 'no mark is in the front photo (photo 0)' });
    expect(frontCameraOf(marks(), VIEWS.slice(1), PHOTOS, BOX)).toEqual({ why: 'the photo set has no front photo' });
  });

  it('a point marked in the front photo only cannot place the camera: too few points another photo shares', () => {
    const onlyFront = marks().map((point) => ({ ...point, at: point.at.filter((mark) => mark.photo === 0 || point.name.startsWith('foot')) }));
    const fit = frontCameraOf(onlyFront, VIEWS, PHOTOS, BOX);
    expect('camera' in fit).toBe(false);
  });
});
