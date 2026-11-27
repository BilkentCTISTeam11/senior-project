/**
 * OC-12 S7a test helper: a synthetic guided capture (manifest v2 plus its depth files) of boxes standing on a floor at
 * y = 0, rendered by ray casting as the depth test does (`depth.test.ts`). Test-only; nothing here ships.
 */
import type { CaptureBox, CaptureFrame, CaptureManifest, CaptureSize, CaptureTemplateId } from '../capture.js';
import type { FitVec3 } from '../primitives.js';

export interface SceneBox { centre: FitVec3; size: { w: number; h: number; d: number }; yaw: number }

const sub = (a: FitVec3, b: FitVec3): FitVec3 => ({ x: a.x - b.x, y: a.y - b.y, z: a.z - b.z });
const norm = (a: FitVec3): FitVec3 => { const l = Math.hypot(a.x, a.y, a.z); return { x: a.x / l, y: a.y / l, z: a.z / l }; };
const cross = (a: FitVec3, b: FitVec3): FitVec3 => ({ x: a.y * b.z - a.z * b.y, y: a.z * b.x - a.x * b.z, z: a.x * b.y - a.y * b.x });

/** Camera to world, column-major, looking from `eye` at `target` (camera −z forward, +y up). */
export function lookAt(eye: FitVec3, target: FitVec3): number[] {
  const f = norm(sub(target, eye));
  const x = norm(cross(f, { x: 0, y: 1, z: 0 }));
  const y = cross(x, f);
  return [x.x, x.y, x.z, 0, y.x, y.y, y.z, 0, -f.x, -f.y, -f.z, 0, eye.x, eye.y, eye.z, 1];
}

function hitBox(o: FitVec3, d: FitVec3, box: SceneBox): number {
  const c = Math.cos(-box.yaw), s = Math.sin(-box.yaw);
  const turn = (p: FitVec3) => ({ x: p.x * c + p.z * s, y: p.y, z: -p.x * s + p.z * c });
  const lo = turn(sub(o, box.centre));
  const ld = turn(d);
  const half = { x: box.size.w / 2, y: box.size.h / 2, z: box.size.d / 2 };
  let t0 = -Infinity, t1 = Infinity;
  for (const k of ['x', 'y', 'z'] as const) {
    if (Math.abs(ld[k]) < 1e-12) { if (Math.abs(lo[k]) > half[k]) return Infinity; continue; }
    const a = (-half[k] - lo[k]) / ld[k], b = (half[k] - lo[k]) / ld[k];
    t0 = Math.max(t0, Math.min(a, b)); t1 = Math.min(t1, Math.max(a, b));
  }
  return t1 >= t0 && t0 > 0 ? t0 : Infinity;
}

export const DEPTH_W = 128;
export const DEPTH_H = 96;
/** fx, fy, cx, cy of the 1920 × 1440 still, and the same in depth pixels. */
const IMAGE_K = [1500, 1500, 960, 720] as const;
const DEPTH_K = [100, 100, 64, 48] as const;

/** A seeded uniform generator in [0, 1) (mulberry32): the same seed gives the same noise. */
function seededRandom(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** A seeded standard normal generator (Box–Muller on `seededRandom`). */
function seededGaussian(seed: number): () => number {
  const uniform = seededRandom(seed);
  return () => Math.sqrt(-2 * Math.log(1 - uniform())) * Math.cos(2 * Math.PI * uniform());
}

/** OC-12 §21.10: iid Gaussian depth noise, `sigma` metres, from `seed` (each frame gets its own stream). */
export interface DepthNoise { sigma: number; seed: number }

/**
 * One depth map (little-endian Float32 metres) of `boxes` and the floor from `eye`; `scale` 2 renders ARKit's own
 * 256 × 192 (the same field of view). `noise` adds iid Gaussian depth noise to every pixel that hit something.
 */
export function renderDepth(boxes: readonly SceneBox[], eye: FitVec3, target: FitVec3, scale = 1, noise?: DepthNoise): { bytes: Uint8Array; transform: number[] } {
  const sigma = noise?.sigma ?? 0;
  const gaussian = noise && sigma > 0 ? seededGaussian(noise.seed) : null;
  const transform = lookAt(eye, target);
  const w = DEPTH_W * scale, h = DEPTH_H * scale;
  const k = DEPTH_K.map((value) => value * scale);
  const bytes = new Uint8Array(w * h * 4);
  const view = new DataView(bytes.buffer);
  for (let v = 0; v < h; v++) {
    for (let u = 0; u < w; u++) {
      const cam = { x: (u + 0.5 - k[2]!) / k[0]!, y: -((v + 0.5 - k[3]!) / k[1]!), z: -1 };
      const dir = {
        x: transform[0]! * cam.x + transform[4]! * cam.y + transform[8]! * cam.z,
        y: transform[1]! * cam.x + transform[5]! * cam.y + transform[9]! * cam.z,
        z: transform[2]! * cam.x + transform[6]! * cam.y + transform[10]! * cam.z,
      };
      let t = Math.min(...boxes.map((box) => hitBox(eye, dir, box)));
      if (dir.y < 0) t = Math.min(t, -eye.y / dir.y);
      if (Number.isFinite(t) && gaussian) t = Math.max(0.05, t + sigma * gaussian());
      view.setFloat32((v * w + u) * 4, Number.isFinite(t) ? t : 0, true);
    }
  }
  return { bytes, transform };
}

export interface SyntheticCapture { manifest: CaptureManifest; files: Map<string, Uint8Array> }

/** §21.3: `boxes` turned together by `angle` (radians, right-handed about +y, as `SceneBox.yaw`) about `pivot` (x, z). */
export function turnBoxes(boxes: readonly SceneBox[], angle: number, pivot: { x: number; z: number }): SceneBox[] {
  const c = Math.cos(angle), s = Math.sin(angle);
  return boxes.map((box) => {
    const dx = box.centre.x - pivot.x, dz = box.centre.z - pivot.z;
    return { ...box, centre: { x: pivot.x + dx * c + dz * s, y: box.centre.y, z: pivot.z - dx * s + dz * c }, yaw: box.yaw + angle };
  });
}

/** The optional v3 fields of one frame (§21.2–21.4). */
export type FrameFields = Pick<CaptureFrame, 'face' | 'faceConfidence' | 'productYaw' | 'turnEpoch' | 'productShift' | 'turnPivot' | 'turnUnresolved'>;

/** A manifest v2 with one view frame per eye (all looking at `target`), and its depth files. */
export function syntheticCapture(options: {
  boxes: readonly SceneBox[];
  eyes: readonly FitVec3[];
  target: FitVec3;
  templateId?: CaptureTemplateId;
  declared: CaptureSize | null;
  declaredUnseen?: CaptureManifest['declaredUnseen'];
  bottomVisible?: boolean;
  /** §21.3: the scene of each eye (a product turned between stills); `boxes` for the eyes it does not cover. */
  scenes?: readonly (readonly SceneBox[] | undefined)[];
  /** §21.3: what each eye looks at; `target` for the eyes it does not cover. */
  targets?: readonly (FitVec3 | undefined)[];
  /** §21.2–21.4: the optional v3 fields of each frame. */
  fields?: readonly (FrameFields | undefined)[];
  box?: CaptureBox | null;
  /** §21.9: the manifest's optional `captureMode`. */
  captureMode?: CaptureManifest['captureMode'];
  /** 2: ARKit's 256 × 192 depth instead of 128 × 96. */
  depthScale?: number;
  /** §21.10: iid Gaussian depth noise (frame i uses seed + 7919·i). */
  noise?: DepthNoise;
}): SyntheticCapture {
  const scale = options.depthScale ?? 1;
  const files = new Map<string, Uint8Array>();
  const frames = options.eyes.map((eye, index) => {
    const name = String(index).padStart(3, '0');
    const { bytes, transform } = renderDepth(options.scenes?.[index] ?? options.boxes, eye, options.targets?.[index] ?? options.target, scale,
      options.noise ? { sigma: options.noise.sigma, seed: options.noise.seed + 7919 * index } : undefined);
    files.set(`${name}.depth`, bytes);
    return {
      index, segment: 0, role: 'view' as const, target: 'manual' as const, part: null,
      image: { file: `${name}.jpg`, width: 1920, height: 1440, source: 'high_resolution' as const },
      depth: { file: `${name}.depth`, width: DEPTH_W * scale, height: DEPTH_H * scale, intrinsics: DEPTH_K.map((value) => value * scale) as [number, number, number, number], transform, timestamp: index },
      confidence: null, mask: null, intrinsics: [...IMAGE_K] as [number, number, number, number], transform,
      light: null, exposure: null, sharpness: 100, timestamp: index, auto: true,
      ...(options.fields?.[index] ?? {}),
    };
  });
  const manifest: CaptureManifest = {
    schemaVersion: 2, captureId: '7d1e5c3a-2b4f-4e6a-8c9d-0a1b2c3d4e5f', createdAt: '2026-11-26T12:00:00.000Z',
    templateId: options.templateId ?? 'box_cabinet', device: { model: 'iPhone15,3' }, declared: options.declared,
    againstWall: false, bottomVisible: options.bottomVisible ?? false, materialHints: {}, declaredUnseen: options.declaredUnseen ?? [],
    notShot: [], box: options.box ?? null, frames,
    ...(options.captureMode ? { captureMode: options.captureMode } : {}),
  };
  return { manifest, files };
}
