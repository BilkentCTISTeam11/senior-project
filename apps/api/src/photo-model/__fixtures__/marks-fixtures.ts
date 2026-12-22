/**
 * OC-27 D (spec §5.0h): `measure` marks of a small table (a square top over a plinth) as the agent would give them, made by
 * known cameras with the solve's own conventions and a fixed pattern of by-eye errors (±6 px). No test framework imported.
 */
import { cameraOf, focalOf, projectPoint, startOf } from '../frame-camera';

/** The photos' sizes and slots: 0 front, 1 diagonal left, 2 side (a narrower phone). */
export const MARK_PHOTOS = [{ width: 1536, height: 2048 }, { width: 1536, height: 2048 }, { width: 1080, height: 1920 }];
export const MARK_SLOTS = ['FRONT', 'DIAGONAL_LEFT', 'SIDE'];
const JITTER = [3, -4, 6, -2, 5, -6, 1, -3, 4, -5, 2, 0];

/** The raw `marks` of a W x D x H table (mm), and the true cameras. */
export function tableMarks(box: { W: number; D: number; H: number }): { marks: Record<string, unknown>[]; cameras: ReturnType<typeof cameraOf>[] } {
  const boxMm = { width: box.W, depth: box.D, height: box.H };
  const cameras = [[0, 30], [-50, 35], [-90, 28]].map(([yaw, pitch], i) => {
    const aspect = MARK_PHOTOS[i]!.width / MARK_PHOTOS[i]!.height;
    return cameraOf(startOf(boxMm, yaw!, pitch!, 2000), focalOf(26, aspect), aspect);
  });
  const { W, D, H } = box;
  const pw = 0.3 * W, pd = 0.3 * D;
  const scene: { point: string; kind: string; twin: string; touches: string[]; p: { x: number; y: number; z: number } }[] = [
    { point: 'top_fl', kind: 'point', twin: 'top_fr', touches: ['left', 'front', 'top'], p: { x: 0, y: H, z: D } },
    { point: 'top_fr', kind: 'point', twin: 'top_fl', touches: ['right', 'front', 'top'], p: { x: W, y: H, z: D } },
    { point: 'top_bl', kind: 'point', twin: 'top_br', touches: ['left', 'back', 'top'], p: { x: 0, y: H, z: 0 } },
    { point: 'top_br', kind: 'point', twin: 'top_bl', touches: ['right', 'back', 'top'], p: { x: W, y: H, z: 0 } },
    { point: 'foot_fl', kind: 'foot', twin: 'foot_fr', touches: [], p: { x: pw, y: 0, z: D - pd } },
    { point: 'foot_fr', kind: 'foot', twin: 'foot_fl', touches: [], p: { x: W - pw, y: 0, z: D - pd } },
    { point: 'foot_bl', kind: 'foot', twin: 'foot_br', touches: [], p: { x: pw, y: 0, z: pd } },
    { point: 'foot_br', kind: 'foot', twin: 'foot_bl', touches: [], p: { x: W - pw, y: 0, z: pd } },
  ];
  let k = 0;
  const marks = scene.map(({ p, ...rest }) => ({
    ...rest,
    near: [p.x - W / 2, D / 2 - p.z, p.y],
    at: cameras.flatMap((cam, photo) => {
      const q = projectPoint(cam, p);
      const size = MARK_PHOTOS[photo]!;
      const x = q.X * size.height + JITTER[k++ % JITTER.length]!, y = q.Y * size.height + JITTER[k++ % JITTER.length]!;
      return x > 0 && y > 0 && x < size.width && y < size.height ? [[photo, x, y]] : [];
    }),
  }));
  return { marks, cameras };
}
