/**
 * RS-03: replays the room-scan benchmark's recorded SAM 3D outputs (no fal call) through gen-align / visual-hull and prints metric
 * Chamfer per variant, to check the TypeScript port against docs/ROOMSCAN_BENCH.md. Offline tool, not part of CI:
 *   node --import tsx src/roomscan/bench/replay.ts <dir with clean__<id>.json exports>
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pointMetrics } from '../geometry-metrics.js';
import { alignLegacy, alignMeasured, type MeasuredBox, type Vec3 } from '../gen-align.js';
import { carveHull, type PosedView } from '../visual-hull.js';

interface Exported {
  id: string; cls: string; boxSize: Vec3; boxToWorld: number[];
  views: Array<{ slot: string; meta: { azimuthDeg: number; cameraToWorld: number[]; intrinsics: PosedView['intrinsics']; score: number; sharpness: number; visibility: number };
    fullK: PosedView['intrinsics']; mask4: { width: number; height: number; rle: number[] }; lidar: { width: number; height: number; depth: number[]; conf: number[] } }>;
  pts: Record<string, number[]>; raw: Record<string, number[]>;
}

const unrle = (w: number, h: number, runs: number[]) => {
  const out = new Uint8Array(w * h); let p = 0, v = 0;
  for (const r of runs) { if (v) out.fill(1, p, p + r); p += r; v ^= 1; }
  return out;
};
export function posedViews(o: Exported, withDepth: boolean): PosedView[] {
  return o.views.map((v) => ({
    cameraToWorld: v.meta.cameraToWorld, intrinsics: v.meta.intrinsics, mask: { width: v.mask4.width, height: v.mask4.height, data: unrle(v.mask4.width, v.mask4.height, v.mask4.rle) },
    ...(withDepth ? { depth: { width: v.lidar.width, height: v.lidar.height, depth: Float32Array.from(v.lidar.depth), confidence: Uint8Array.from(v.lidar.conf), intrinsics: v.fullK } } : {}),
  }));
}

const dir = process.argv[2]!;
const rows: Record<string, number[]> = {};
const add = (k: string, v: number) => (rows[k] ??= []).push(v * 100);
for (const f of readdirSync(dir).filter((x) => x.endsWith('.json')).sort()) {
  const o = JSON.parse(readFileSync(join(dir, f), 'utf8')) as Exported;
  const box: MeasuredBox = { size: o.boxSize, boxToWorld: o.boxToWorld };
  const gt = Float64Array.from(o.pts.gt!);
  const ch = (p: Float64Array) => pointMetrics(p, gt).chamfer;
  const benchMeasured = Float64Array.from(o.pts.hull4_depth_sam2!.length >= 90 ? o.pts.hull4_depth_sam2! : o.pts.depth4!);
  const benchHull = Float64Array.from(o.pts.hull4_sam2!);
  const t0 = Date.now();
  const tsHullDepth = carveHull(box, posedViews(o, true), { cells: 96 });
  const tsHull = carveHull(box, posedViews(o, false), { cells: 96 });
  const hullMs = Date.now() - t0;
  add('box', ch(Float64Array.from(o.pts.box!)));
  add('bench hull4_sam2', ch(benchHull));
  add('bench hull4_depth_sam2', ch(Float64Array.from(o.pts.hull4_depth_sam2!)));
  add('TS hull (sam2 masks/4)', ch(tsHull.points));
  add('TS hull+depth', ch(tsHullDepth.points));
  add('bench sam3d_today', ch(Float64Array.from(o.pts.sam3d_today!)));
  add('bench sam3d_multi', ch(Float64Array.from(o.pts.sam3d_multi!)));
  const tags = Object.keys(o.raw);
  const viewOf = (tag: string) => o.views.find((v) => v.slot === tag.split('-')[1])!;
  for (const tag of tags) {
    const raw = Float64Array.from(o.raw[tag]!);
    const v = viewOf(tag);
    if (tag.startsWith('today')) {
      add('TS legacy (today call)', ch(alignLegacy({ points: raw, box, view: { azimuthDeg: v.meta.azimuthDeg } }).world));
      add('TS measured (today call, bench measured pts)', ch(alignMeasured({ points: raw, box, measured: benchMeasured }).world));
      add('TS measured (today call, hull only, no depth)', ch(alignMeasured({ points: raw, box, measured: benchHull.length >= 90 ? benchHull : benchMeasured }).world));
    }
    if (tag.startsWith('correct')) add('TS measured (correct call)', ch(alignMeasured({ points: raw, box, measured: benchMeasured }).world));
  }
  const pool = tags.filter((t) => !t.startsWith('today'));
  for (const [name, measured] of [['bench measured', benchMeasured], ['TS hull+depth', tsHullDepth.points], ['TS hull only', tsHull.points]] as const) {
    if (measured.length < 90) continue;
    const best = pool.map((t) => alignMeasured({ points: Float64Array.from(o.raw[t]!), box, measured })).sort((a, b) => a.residual! - b.residual!)[0]!;
    add(`TS best-of-${pool.length} (${name})`, ch(best.world));
    if (name === 'bench measured') add('residual best (cm)', best.residual!);
  }
  console.error(o.id.slice(0, 8), o.cls, `hull ${hullMs} ms`, tags.join(','));
}
for (const [k, v] of Object.entries(rows)) console.log(`${k.padEnd(48)} n=${v.length} mean ${(v.reduce((a, b) => a + b, 0) / v.length).toFixed(2)} cm`);
