import { captureDepthFrames } from '../capture.js';
import { fitToGlb } from '../blueprint.js';
import { productCloud } from '../depth.js';
import { fit } from '../fit.js';
import { syntheticCapture, type SceneBox } from './synthetic-capture.js';

/** The synthetic 0.8 × 0.9 × 0.4 m cabinet seen from four sides, fitted with 2 doors, as the route's GLB. */
export function cabinetGlb(): Buffer {
  const cabinet: SceneBox = { centre: { x: 0, y: 0.45, z: -2 }, size: { w: 0.8, h: 0.9, d: 0.4 }, yaw: 0 };
  const capture = syntheticCapture({ boxes: [cabinet], target: cabinet.centre, declared: { width: 0.8, depth: 0.4, height: 0.9 },
    eyes: [{ x: 0, y: 1.3, z: -0.6 }, { x: -1.4, y: 1.3, z: -2 }, { x: 1.4, y: 1.3, z: -2 }, { x: 0, y: 2.4, z: -1.5 }] });
  const frames = captureDepthFrames(capture.manifest, (name) => capture.files.get(name)).map((entry) => entry.frame);
  const cloud = productCloud(frames, 1, { width: 0.8, depth: 0.4 });
  const report = fit('box_cabinet', { declared: { width: 0.8, depth: 0.4, height: 0.9 }, points: cloud.points, opts: { template: { doors: 2 }, materialHints: { body: 'oak', door: 'oak', plinth: 'black lacquer' } } });
  return fitToGlb(report).glb;
}
