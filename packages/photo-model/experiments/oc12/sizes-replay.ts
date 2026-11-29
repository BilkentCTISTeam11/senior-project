/**
 * OC-12 §22.9 (docs/tasks/capture/OC-12-device-test-5-design.md §2.6, §12 P2.1): the server's sizes replayed on recorded
 * captures read BY PATH (never copied, never committed). It runs `skeletonResultOf`, the entry the skeleton thread runs for
 * the route (`skeleton-thread.ts`), on a capture folder's manifest and its NNN.depth / NNN.conf files (the only files the
 * route accepts: `product-capture.service.ts` refuses any other name, so the phone's NNN.mask never reaches the server).
 *
 * For each capture and each variant of the manifest's size (as recorded; the box and the declared size replaced by the
 * phone's auto box; no declared size at all) it reports: the fused cloud's extents along the box axes (full and 2–98 %),
 * the fitted sizes, `templateMatch`, the aligned and dropped frames and the front's source. Pure: no network, no write
 * unless `out` is given (then one JSON file there).
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseCaptureManifest, type CaptureManifest, type CaptureSize } from '../../src/fit/capture';
import { fit, type FitInput } from '../../src/fit/fit';
import { skeletonResultOf } from '../../src/fit/skeleton';
import type { FitVec3 } from '../../src/fit/primitives';

/** The owner's tape (§9.1 of the design): 50 wide × 60 deep × 101 high, each axis within 2 cm. */
export const OC12_TAPE: CaptureSize = { width: 0.5, depth: 0.6, height: 1.01 };
export const OC12_TAPE_TOLERANCE = 0.02;

export type SizesVariant = 'recorded' | 'auto' | 'undeclared';

export interface AxisExtents { width: number; depth: number; height: number }

export interface SizesRun {
  capture: string;
  variant: SizesVariant;
  stage: string;
  failedReason?: string;
  declared: CaptureSize | null;
  /** The cloud the fit was given (the product frame: x the width, z the depth, y up from the floor). */
  points: number;
  full: AxisExtents | null;
  trimmed: AxisExtents | null;
  fitted: CaptureSize | null;
  /** The fit's own axes report: the points' extent on each axis and whether the axis followed them. */
  axes: Record<keyof CaptureSize, { points: number | null; fitted: number; followsPoints: boolean; source: string }> | null;
  templateMatch: boolean;
  boundSaturated: string[];
  framesRead: number[];
  aligned: number[];
  /** Each aligned frame's fused pose yaw (degrees, the fusion's sign), its candidate and its point count. */
  poses: { index: number; yawDeg: number; candidate: string; points: number }[];
  dropped: { index: number; reason: string }[];
  front: { source: string; labelsDeg: number; depthDeg: number | null; disagreeDeg: number | null } | null;
  /** The fused floor against the manifest box's `floorY` (m). */
  floor: { fused: number | null; box: number | null; used: number | null; source: 'fused' | 'box' | null };
  reason?: string;
}

const quantile = (sorted: readonly number[], q: number) => sorted[Math.min(sorted.length - 1, Math.max(0, Math.round(q * (sorted.length - 1))))]!;

/** The cloud's extents along x, z and y (height from the floor at 0): full, and between the 2nd and 98th percentiles. */
export function cloudExtents(points: readonly FitVec3[], trim = 0): AxisExtents | null {
  if (points.length === 0) return null;
  const axis = (pick: (p: FitVec3) => number) => {
    const values = points.map(pick).sort((a, b) => a - b);
    return quantile(values, 1 - trim) - quantile(values, trim);
  };
  const ys = points.map((p) => p.y).sort((a, b) => a - b);
  return { width: axis((p) => p.x), depth: axis((p) => p.z), height: quantile(ys, 1 - trim) };
}

/** The manifest with the box's size and the declared size replaced (null: no declared size, the box kept). */
export function withSize(manifest: CaptureManifest, size: CaptureSize | null): CaptureManifest {
  if (size === null) return { ...manifest, declared: null };
  return { ...manifest, declared: { ...size }, ...(manifest.box ? { box: { ...manifest.box, size: { ...size } } } : {}) };
}

/** One run of the route's skeleton entry on a capture folder (manifest.json and the depth/confidence files it names). */
export function sizesRun(capture: string, folder: string, variant: SizesVariant, auto: CaptureSize | null): SizesRun {
  const recorded = parseCaptureManifest(readFileSync(join(folder, 'manifest.json'), 'utf8'));
  if (!recorded) throw new Error(`${capture}: the manifest does not parse`);
  if (variant === 'auto' && !auto) throw new Error(`${capture}: no auto size given`);
  const manifest = variant === 'recorded' ? recorded : withSize(recorded, variant === 'auto' ? auto : null);
  const cache = new Map<string, Uint8Array>();
  const bytes = (file: string) => {
    if (!/^[0-9]{3}\.(depth|conf)$/.test(file)) return undefined;
    if (!cache.has(file)) {
      try { cache.set(file, new Uint8Array(readFileSync(join(folder, file)))); } catch { return undefined; }
    }
    return cache.get(file);
  };
  let given: FitInput | null = null;
  const run = skeletonResultOf(manifest, bytes, { fit: (id, input) => { given = input; return fit(id, input); } });
  const points = (given as FitInput | null)?.points ?? [];
  const framesRead = run.framesRead ?? [];
  const indexAt = (position: number) => framesRead[position] ?? -1;
  const report = run.report;
  return {
    capture, variant, stage: run.result.stage,
    ...(run.result.failedReason ? { failedReason: run.result.failedReason } : {}),
    declared: manifest.declared,
    points: points.length,
    full: cloudExtents(points),
    trimmed: cloudExtents(points, 0.02),
    fitted: report ? { width: report.size.width.fitted, depth: report.size.depth.fitted, height: report.size.height.fitted } : null,
    axes: report ? Object.fromEntries((['width', 'depth', 'height'] as const).map((axis) => {
      const a = report.size[axis];
      return [axis, { points: a.points, fitted: a.fitted, followsPoints: a.followsPoints, source: a.source }];
    })) as SizesRun['axes'] : null,
    templateMatch: run.result.templateMatch,
    boundSaturated: report?.boundSaturated ?? [],
    framesRead,
    aligned: (run.fusion?.aligned ?? []).map((a) => indexAt(a.position)),
    poses: (run.fusion?.aligned ?? []).map((a) => ({ index: indexAt(a.position), yawDeg: (a.pose.yaw * 180) / Math.PI, candidate: a.alignment?.candidate ?? 'reference', points: a.points.length })),
    dropped: (run.fusion?.dropped ?? []).map((d) => ({ index: indexAt(d.position), reason: d.reason })),
    floor: { fused: run.fusion?.floorFused ?? null, box: manifest.box?.floorY ?? null, used: run.fusion?.floor ?? null, source: run.fusion?.floorSource ?? null },
    front: run.front ? { source: run.front.source, labelsDeg: run.front.labelsDeg, depthDeg: run.front.depthDeg, disagreeDeg: run.front.disagreeDeg } : null,
    ...(run.reason ? { reason: run.reason } : {}),
  };
}

const cm = (m: number | null | undefined) => (m === null || m === undefined ? '   -  ' : (m * 100).toFixed(1).padStart(6));
const verdict = (m: number | null | undefined, truth: number) => (m === null || m === undefined ? 'n/a ' : Math.abs(m - truth) <= OC12_TAPE_TOLERANCE + 1e-9 ? 'PASS' : 'FAIL');

/**
 * A text table of the runs: per capture, variant and axis the fused extents (full, 2–98 %: a diagnostic, the fit uses the
 * full extent), the fit's size and where it came from. The route sends `fitted` only when `templateMatch` is true; an
 * axis whose fit follows the declared size (`followsPoints` false) echoes the manifest and is marked `decl`, never PASS.
 */
export function sizesTable(runs: readonly SizesRun[]): string {
  const lines = ['capture variant    axis     tape   full  2-98%  fitted(from)  full  fitted  returned'];
  for (const run of runs) {
    for (const axis of ['width', 'depth', 'height'] as const) {
      const truth = OC12_TAPE[axis], a = run.axes?.[axis];
      const from = a ? (a.followsPoints ? 'pts ' : 'decl') : '-   ';
      const fitVerdict = a && !a.followsPoints ? 'decl' : verdict(run.fitted?.[axis], truth);
      const returned = run.stage === 'done' && run.templateMatch ? fitVerdict : 'none';
      lines.push(`${run.capture.padEnd(7)} ${run.variant.padEnd(10)} ${axis.padEnd(6)} ${cm(truth)} ${cm(run.full?.[axis])} ${cm(run.trimmed?.[axis])} ${cm(run.fitted?.[axis])} (${from})  ${verdict(run.full?.[axis], truth)}  ${fitVerdict}    ${returned}`);
    }
    lines.push(`        ${run.stage}${run.failedReason ? ` (${run.failedReason})` : ''} templateMatch ${run.templateMatch}${run.boundSaturated.length ? ` saturated [${run.boundSaturated.join(', ')}]` : ''}; ${run.points} points; floor fused ${run.floor.fused?.toFixed(3) ?? '-'} box ${run.floor.box?.toFixed(3) ?? '-'} used ${run.floor.source ?? '-'}; read [${run.framesRead.join(',')}] aligned [${run.poses.map((p) => `${p.index}@${p.yawDeg.toFixed(1)}°/${p.candidate}/${p.points}`).join(',')}] dropped [${run.dropped.map((d) => `${d.index}:${d.reason}`).join(',')}]; front ${run.front ? `${run.front.source} (labels ${run.front.labelsDeg.toFixed(1)}°, depth ${run.front.depthDeg?.toFixed(1) ?? '-'}°, apart ${run.front.disagreeDeg?.toFixed(1) ?? '-'}°)` : '-'}${run.reason ? `; ${run.reason}` : ''}`);
  }
  return lines.join('\n');
}

/** `name=path` pairs separated by ':' (a bare path is named by its position). */
export function parseCaptures(spec: string): { name: string; path: string }[] {
  return spec.split(':').filter(Boolean).map((entry, i) => {
    const at = entry.indexOf('=');
    return at > 0 ? { name: entry.slice(0, at), path: entry.slice(at + 1) } : { name: `c${i}`, path: entry };
  });
}

/** `name=width,depth,height` (metres) separated by ':': the phone's auto (pre-drag) box per capture. */
export function parseAutoSizes(spec: string): Map<string, CaptureSize> {
  const out = new Map<string, CaptureSize>();
  for (const entry of spec.split(':').filter(Boolean)) {
    const at = entry.indexOf('=');
    const values = entry.slice(at + 1).split(',').map(Number);
    if (at <= 0 || values.length !== 3 || values.some((v) => !(v > 0 && v < 10))) throw new Error(`OC12_SIZES_AUTO: ${entry} is not name=width,depth,height`);
    out.set(entry.slice(0, at), { width: values[0]!, depth: values[1]!, height: values[2]! });
  }
  return out;
}

/** Every capture × variant (the auto variant only for a capture with an auto size); writes `sizes.json` into `out` when given (the git-ignored oc12-experiments-out only). */
export function runSizesReplay(spec: string, auto: ReadonlyMap<string, CaptureSize>, out?: string): { runs: SizesRun[]; table: string } {
  const runs: SizesRun[] = [];
  for (const { name, path } of parseCaptures(spec)) {
    const size = auto.get(name) ?? null;
    for (const variant of ['recorded', 'auto', 'undeclared'] as const) if (variant !== 'auto' || size) runs.push(sizesRun(name, path, variant, size));
  }
  const table = sizesTable(runs);
  if (out) writeFileSync(join(out, 'sizes.json'), `${JSON.stringify({ tape: OC12_TAPE, auto: Object.fromEntries(auto), runs }, null, 2)}\n`);
  return { runs, table };
}
