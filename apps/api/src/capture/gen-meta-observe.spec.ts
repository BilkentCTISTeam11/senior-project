import { describe, expect, it } from 'vitest';
import { checkGenMeta, GEN_DQ_RULES, observeGenManifest, projectBoxRect, rectIou } from './gen-meta-observe';

type V3 = [number, number, number];
const sub = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const cross = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const norm = (a: V3): V3 => { const l = Math.hypot(...a); return [a[0] / l, a[1] / l, a[2] / l]; };

/** Upright camera (x right, y up, looking along -z) at `eye` looking at `target`, column-major. */
function lookAt(eye: V3, target: V3): number[] {
  const back = norm(sub(eye, target));
  const right = norm(cross([0, 1, 0], back));
  const up = cross(back, right);
  return [...right, 0, ...up, 0, ...back, 0, ...eye, 1];
}

function yawBox(yaw: number, centre: V3): number[] {
  const c = Math.cos(yaw), s = Math.sin(yaw);
  return [c, 0, -s, 0, 0, 1, 0, 0, s, 0, c, 0, ...centre, 1];
}

/**
 * The phone's GEN pipeline in miniature (RoomCropGen.swift, landscape, no quarter turn): full-frame projection of the box, the region
 * (+8 % padding, +30 % on the upright top, clamped, even), the resize to <= 1536 px, and the crop intrinsics (cx - x0) * s, fx * s.
 * `bug` re-creates the H3 failure modes the server-side check must catch.
 */
function genMeta(bug: 'none' | 'no-offset' | 'no-scale' = 'none', camera: V3 = [0.6, 1.4, 2.6], aim: V3 = [0, 0.45, 0]) {
  const K = { fx: 1450, fy: 1450, cx: 960, cy: 720, width: 1920, height: 1440 };
  const cameraToWorld = lookAt(camera, aim);
  const boxToWorld = yawBox(0.4, [0, 0.45, 0]);
  const boxSize = [1.6, 0.9, 0.8];
  const full = projectBoxRect(cameraToWorld, boxToWorld, boxSize, K)!;
  const [bx, by, bw, bh] = [full[0] * K.width, full[1] * K.height, full[2] * K.width, full[3] * K.height];
  const x0f = Math.max(0, bx - 0.08 * bw), x1f = Math.min(K.width, bx + bw + 0.08 * bw);
  const y0f = Math.max(0, by - 0.08 * bh - 0.3 * bh), y1f = Math.min(K.height, by + bh + 0.08 * bh);
  const x0 = Math.floor(x0f / 2) * 2, y0 = Math.floor(y0f / 2) * 2, x1 = Math.ceil(x1f / 2) * 2, y1 = Math.ceil(y1f / 2) * 2;
  const w = x1 - x0, h = y1 - y0;
  const scale = Math.min(1, 1536 / Math.max(w, h));
  const tw = Math.floor((w * scale) / 2) * 2, th = Math.floor((h * scale) / 2) * 2;
  const sx = tw / w, sy = th / h;
  const intrinsics = {
    fx: K.fx * (bug === 'no-scale' ? 1 : sx), fy: K.fy * (bug === 'no-scale' ? 1 : sy),
    cx: (K.cx - (bug === 'no-offset' ? 0 : x0)) * sx, cy: (K.cy - (bug === 'no-offset' ? 0 : y0)) * sy, width: tw, height: th,
  };
  const objectRectInCrop = [(bx - x0) / w, (by - y0) / h, bw / w, bh / h];
  const meta = {
    kind: 'GEN', quadrant: 0, azimuthDeg: 45.0, matrixOrder: 'column-major', cameraToWorld, boxToWorld, boxSize, intrinsics, objectRectInCrop,
    lightEstimate: { ambientIntensity: null, colorTemperature: null }, frameTime: 1, sharpness: 2, visibility: 0.8, score: 1.2, cameraDistance: 2.7, fitApplied: true,
  };
  return { meta, stored: { width: tw, height: th, bytes: 600_000 } };
}

describe('GEN metadata observation (RS-01)', () => {
  it('a consistent GEN view is clean and its box re-projects onto objectRectInCrop', () => {
    const { meta, stored } = genMeta();
    const r = checkGenMeta(meta, stored);
    expect(r.rules).toEqual([]);
    expect(r.iou).toBeGreaterThan(0.98);
  });

  it('an off-centre object (principal point outside the crop) is clean and DQ-07 still runs', () => {
    const { meta, stored } = genMeta('none', [0.6, 1.4, 3.6], [1.3, 0.6, 0]); // the box sits in the left part of the frame
    expect(meta.intrinsics.cx < 0 || meta.intrinsics.cx > meta.intrinsics.width || meta.intrinsics.cy < 0 || meta.intrinsics.cy > meta.intrinsics.height).toBe(true);
    const r = checkGenMeta(meta, stored);
    expect(r.rules).toEqual([]);
    expect(r.iou).toBeGreaterThan(0.98);
  });

  it('DQ-06 allows the phone rounding azimuthDeg to 0.1 deg at a quadrant edge', () => {
    const { meta } = genMeta();
    expect(checkGenMeta({ ...meta, quadrant: 0, azimuthDeg: 90.0 }).rules).toEqual([]);
    expect(checkGenMeta({ ...meta, quadrant: 3, azimuthDeg: 360.0 }).rules).toEqual([]);
    expect(checkGenMeta({ ...meta, quadrant: 0, azimuthDeg: 90.2 }).rules).toEqual(['DQ06_azimuth_quadrant']);
  });

  it('H3 negative tests: intrinsics not shifted by the crop offset or not scaled by the resize are caught by DQ-07', () => {
    // no-offset: a camera whose region does not start at the frame corner; no-scale: close enough that the region is longer than
    // 1536 px, so the resize scale is below 1 (a region at the frame corner or a crop that is not resized hides these bugs).
    const cameras: Record<string, V3> = { 'no-offset': [0.6, 1.4, 2.6], 'no-scale': [0.3, 1.0, 1.7] };
    for (const bug of ['no-offset', 'no-scale'] as const) {
      const { meta, stored } = genMeta(bug, cameras[bug]);
      if (bug === 'no-scale') expect(Math.max(stored.width, stored.height)).toBe(1536);
      const r = checkGenMeta(meta, stored);
      expect(r.rules, bug).toContain('DQ07_reprojection');
      expect(r.iou!, bug).toBeLessThan(0.9);
    }
  });

  it('flags missing fields, row-major or non-rigid matrices, bad intrinsics, rect and size drift', () => {
    const base = genMeta();
    expect(checkGenMeta({ ...base.meta, cameraToWorld: undefined }).rules).toContain('DQ01_missing');
    const rowMajor = [0, 1, 2, 3].flatMap((r) => [0, 1, 2, 3].map((c) => base.meta.cameraToWorld[c * 4 + r]!));
    expect(checkGenMeta({ ...base.meta, cameraToWorld: rowMajor }).rules).toContain('DQ02_matrix');
    expect(checkGenMeta({ ...base.meta, matrixOrder: 'row-major' }).rules).toContain('DQ02_matrix');
    expect(checkGenMeta({ ...base.meta, intrinsics: { ...base.meta.intrinsics, fx: -1 } }).rules).toContain('DQ03_intrinsics');
    expect(checkGenMeta({ ...base.meta, intrinsics: { ...base.meta.intrinsics, width: 2000, height: 1700 } }).rules).toContain('DQ03_intrinsics');
    expect(checkGenMeta(base.meta, { ...base.stored, width: base.stored.width / 2 }).rules).toEqual(['DQ03b_intrinsics_size']);
    expect(checkGenMeta({ ...base.meta, objectRectInCrop: [0.5, 0.5, 0.7, 0.2] }).rules).toContain('DQ04_object_rect');
    expect(checkGenMeta({ ...base.meta, azimuthDeg: 200 }).rules).toEqual(['DQ06_azimuth_quadrant']);
    expect(checkGenMeta({ ...base.meta, depthMap: 'x' }).rules).toEqual(['DQ09_unknown_keys']);
    expect(checkGenMeta(base.meta, { ...base.stored, bytes: 1_040_000 }).rules).toEqual(['DQ10_over_device_cap']);
  });

  it('a box behind the camera is its own rule, not an IoU', () => {
    const { meta } = genMeta();
    const turned = { ...meta, cameraToWorld: lookAt([0.6, 1.4, 2.6], [1.2, 2.35, 5.2]) };
    const r = checkGenMeta(turned);
    expect(r.rules).toContain('DQ07_behind_camera');
    expect(r.iou).toBeNull();
  });

  it('never throws, whatever the metadata is', () => {
    for (const junk of [null, undefined, 'x', 42, [], { intrinsics: 'x' }, { cameraToWorld: [1, 2] }]) {
      const r = checkGenMeta(junk);
      expect(r.rules).toContain('DQ01_missing');
    }
  });

  it('counts per manifest: clean crops, rule counts, quadrant repeats (DQ-05) and the IoU distribution; MATCH rows are ignored', () => {
    const a = genMeta(), b = genMeta('none', [-1.8, 1.2, 1.6]), c = genMeta('no-offset');
    const ref = 'AAAAAAAA-0000-4000-8000-000000000001';
    const obs = observeGenManifest(
      [
        { objectRef: ref, crops: [{ kind: 'GEN', index: 0, meta: a.meta }, { kind: 'GEN', index: 1, meta: { ...b.meta, quadrant: 3, azimuthDeg: 300 } }, { index: 0, meta: { score: 1 } }] },
        { objectRef: 'other', crops: [{ kind: 'GEN', index: 0, meta: c.meta }, { kind: 'GEN', index: 1, meta: { ...a.meta, quadrant: 0 } }] },
      ],
      new Map([[`${ref.toLowerCase()}/0`, a.stored], [`${ref.toLowerCase()}/1`, b.stored], ['other/0', c.stored], ['other/1', a.stored]]),
    );
    expect(obs.crops).toBe(4);
    expect(obs.unstored).toBe(0);
    expect(obs.clean).toBe(2);
    expect(obs.rules).toEqual({ DQ07_reprojection: 1, DQ05_quadrant_repeat: 2 });
    expect(obs.iouMin).toBeLessThan(0.9);
    expect(obs.iouP50).toBeGreaterThan(0.9);
    expect(Object.keys(obs.rules).every((k) => (GEN_DQ_RULES as readonly string[]).includes(k))).toBe(true);
  });

  it('manifest entries without a stored row are counted as unstored and not checked', () => {
    const a = genMeta();
    const obs = observeGenManifest([{ objectRef: 'x', crops: [{ kind: 'GEN', index: 0, meta: a.meta }, { kind: 'GEN', index: 2, meta: {} }] }], new Map([['x/0', a.stored]]));
    expect(obs).toMatchObject({ crops: 1, unstored: 1, clean: 1, rules: {} });
  });

  it('rectIou basics', () => {
    expect(rectIou([0, 0, 1, 1], [0, 0, 1, 1])).toBe(1);
    expect(rectIou([0, 0, 0.5, 0.5], [0.5, 0.5, 0.5, 0.5])).toBe(0);
    expect(rectIou([0, 0, 0.5, 1], [0, 0, 1, 1])).toBeCloseTo(0.5);
  });
});
