import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { MeasuredBox, Vec3 } from '../gen-align.js';
import type { GenView } from '../gen-chain.js';

/**
 * Loader of `roomscan-bench-v0.json`: 4 objects (chair, bed, lamp, table; condition clean) of the synthetic room-scan benchmark (Company OS
 * docs/ROOMSCAN_BENCH.md). Derived data only: ground-truth surface samples of ABO catalogue GLBs (CC BY 4.0), surface samples of the
 * recorded fal SAM 3D outputs (SAM License; generated in the bench, no new call), SAM 2.1 masks (4x downsampled) and simulated LiDAR.
 * No mesh, no image, no user data. Tests replay these recordings instead of calling fal.
 */
interface RawObject {
  id: string; cls: string; boxSize: Vec3; boxToWorld: number[]; gt: string; raw: Record<string, string>;
  views: Array<{ slot: string; meta: { azimuthDeg: number; cameraToWorld: number[]; intrinsics: GenView['meta']['intrinsics']; score: number; sharpness: number; visibility: number };
    fullK: GenView['meta']['intrinsics']; mask4: { width: number; height: number; rle: number[] }; lidar: { width: number; height: number; depthMm: string } }>;
}

export interface BenchObject {
  id: string;
  cls: string;
  box: MeasuredBox;
  gt: Float64Array;
  /** Recorded SAM 3D outputs by call tag (`today-gen3`, `correct-gen3`, `multi-gen0`, ...), in the GLB frame. */
  raw: Record<string, Float64Array>;
  views: GenView[];
}

function int16(b64: string): Int16Array {
  const buf = Buffer.from(b64, 'base64');
  return new Int16Array(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.length));
}
const metres = (b64: string) => Float64Array.from(int16(b64), (v) => v / 1000);
function unrle(w: number, h: number, runs: number[]): Uint8Array {
  const out = new Uint8Array(w * h);
  let p = 0, v = 0;
  for (const r of runs) { if (v) out.fill(1, p, p + r); p += r; v ^= 1; }
  return out;
}

export function loadBench(opts: { depth?: boolean } = {}): BenchObject[] {
  const file = fileURLToPath(new URL('./roomscan-bench-v0.json', import.meta.url));
  const json = JSON.parse(readFileSync(file, 'utf8')) as { objects: RawObject[] };
  return json.objects.map((o) => ({
    id: o.id, cls: o.cls, box: { size: o.boxSize, boxToWorld: o.boxToWorld }, gt: metres(o.gt),
    raw: Object.fromEntries(Object.entries(o.raw).map(([k, v]) => [k, metres(v)])),
    views: o.views.map((v) => ({
      index: Number(v.slot.replace('gen', '')), kind: 'GEN' as const, meta: v.meta,
      mask: { width: v.mask4.width, height: v.mask4.height, data: unrle(v.mask4.width, v.mask4.height, v.mask4.rle) },
      ...(opts.depth ? { depth: { width: v.lidar.width, height: v.lidar.height, depth: Float32Array.from(int16(v.lidar.depthMm), (d) => d / 1000), intrinsics: v.fullK } } : {}),
    })),
  }));
}
