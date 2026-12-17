import { describe, expect, it } from 'vitest';
import validJson from './__fixtures__/skeleton-result.json';
import failedJson from './__fixtures__/skeleton-result.failed.json';
import invalidJson from './__fixtures__/skeleton-result.invalid.json';
import { captureManifestOf } from './capture';
import { syntheticCapture, type SceneBox } from './__fixtures__/synthetic-capture';
import {
  CaptureDepthError, SKELETON_FAILED_REASONS, SKELETON_MIN_ALIGNED_FRAMES, SKELETON_MIN_POINTS, SKELETON_TEMPLATE, skeletonFramesSelected, skeletonFramesWithin, skeletonResultOf, skeletonResultValue,
} from './skeleton';
import synthetic from './__fixtures__/skeleton-result.synthetic.json';

const VALID = validJson as Record<string, unknown>;
type Case = { name: string; patch?: Record<string, unknown>; remove?: string; value?: unknown };
const INVALID = invalidJson as Case[];
const mutated = (c: Case): unknown => {
  if ('value' in c) return c.value;
  const out: Record<string, unknown> = { ...VALID, ...(c.patch ?? {}) };
  if (c.remove) delete out[c.remove];
  return out;
};

/** A cabinet 0.8 × 0.9 × 0.4 m, its front facing +z (towards the first camera), on the floor. */
const CABINET: SceneBox = { centre: { x: 0, y: 0.45, z: -2 }, size: { w: 0.8, h: 0.9, d: 0.4 }, yaw: 0 };
const TARGET = CABINET.centre;
const FRONT = { x: 0, y: 1.3, z: -0.6 };
const LEFT = { x: -1.4, y: 1.3, z: -2 }; // the viewer's left when facing the front: −x
const RIGHT = { x: 1.4, y: 1.3, z: -2 };
const BACK = { x: 0, y: 1.3, z: -3.4 };
const ABOVE = { x: 0, y: 2.4, z: -1.5 };
const DECLARED = { width: 0.8, depth: 0.4, height: 0.9 };
const bytesOf = (files: Map<string, Uint8Array>) => (file: string) => files.get(file);

describe('OC-12 S7 E1: the SkeletonResult contract', () => {
  it('accepts the shared fixture unchanged', () => {
    expect(skeletonResultValue(VALID)).toEqual(VALID);
  });
  it('§21.4: alignedFrames, droppedFrames and estimatedSides are optional; absent stays absent, zero and empty are kept', () => {
    const { alignedFrames: _a, droppedFrames: _d, estimatedSides: _e, droppedSides: _s, ...older } = VALID;
    expect(skeletonResultValue(older)).toEqual(older);
    expect(skeletonResultValue(older)).not.toHaveProperty('alignedFrames');
    expect(skeletonResultValue({ ...older, alignedFrames: 0, droppedFrames: 0, estimatedSides: [] })).toEqual({ ...older, alignedFrames: 0, droppedFrames: 0, estimatedSides: [] });
  });
  it('§22.3 W1.5: droppedSides is optional; the reader takes any horizontal side in unseen, empty, in any order', () => {
    const { droppedSides: _s, ...without } = VALID;
    expect(skeletonResultValue(without)).toEqual(without);
    expect(skeletonResultValue(without)).not.toHaveProperty('droppedSides');
    // The server sends only front and back in wave 1, never an empty list; the reader stays open for wave 2's sides.
    for (const droppedSides of [[], ['right'], ['back', 'right'], ['right', 'back']]) {
      expect(skeletonResultValue({ ...VALID, droppedSides })).toEqual({ ...VALID, droppedSides });
    }
  });
  it('§23 P1.9: failedReason is optional, only on a failed run, one of the closed codes; the shared failed fixture passes', () => {
    const FAILED = failedJson as Record<string, unknown>;
    expect(skeletonResultValue(FAILED)).toEqual(FAILED);
    const { failedReason: _r, ...older } = FAILED;
    expect(skeletonResultValue(older)).toEqual(older);
    expect(skeletonResultValue(older)).not.toHaveProperty('failedReason');
    for (const failedReason of SKELETON_FAILED_REASONS) expect(skeletonResultValue({ ...FAILED, failedReason })).toEqual({ ...FAILED, failedReason });
    expect(SKELETON_FAILED_REASONS).toEqual(['too_few_aligned', 'no_depth', 'template_mismatch', 'other']);
    // The invalid cases' failed base, without the bad failedReason, is valid: each case fails only on failedReason.
    expect(skeletonResultValue({ ...VALID, stage: 'failed', failedAt: 'measured', fitted: null })).not.toBeNull();
  });
  it.each(INVALID.map((c) => [c.name, c] as const))('refuses: %s', (_name, c) => {
    expect(skeletonResultValue(mutated(c))).toBeNull();
  });
  it('the core output of a synthetic capture passes the reader, and the synthetic manifest passes the manifest reader', () => {
    const capture = syntheticCapture({ boxes: [CABINET], eyes: [FRONT, LEFT, BACK, ABOVE], target: TARGET, declared: DECLARED });
    // Compared after one JSON round trip on both sides (JSON writes −0 as 0).
    const sent: unknown = JSON.parse(JSON.stringify(capture.manifest));
    expect(captureManifestOf(sent)).toEqual(sent);
    const run = skeletonResultOf(capture.manifest, bytesOf(capture.files));
    expect(skeletonResultValue(JSON.parse(JSON.stringify(run.result)))).toEqual(run.result);
  });
});

describe('OC-12 S7 E2/E3: mapping and side names', () => {
  it('right not shot: the cabinet is fitted within 1 cm, right is unseen and left is not, the bottom never listed', () => {
    const capture = syntheticCapture({ boxes: [CABINET], eyes: [FRONT, LEFT, BACK, ABOVE], target: TARGET, declared: DECLARED });
    const run = skeletonResultOf(capture.manifest, bytesOf(capture.files));
    console.info(`[skeleton] right not shot: points=${run.pointCount} unseen=[${run.result.unseen.join(',')}] fit-unseen=[${run.report?.unseen.join(',')}] fitted=${JSON.stringify(run.result.fitted)} saturated=[${run.report?.boundSaturated.join(',')}]`);
    expect(run.result.stage).toBe('done');
    expect(run.result.templateMatch).toBe(true);
    expect(run.result.unseen).toContain('right');
    expect(run.result.unseen).not.toContain('left');
    expect(run.result.unseen).not.toContain('bottom');
    expect(run.report?.unseen).toContain('bottom');
    expect(Math.abs(run.result.fitted!.width - 0.8)).toBeLessThan(0.01);
    expect(Math.abs(run.result.fitted!.depth - 0.4)).toBeLessThan(0.01);
    expect(Math.abs(run.result.fitted!.height - 0.9)).toBeLessThan(0.01);
    expect(run.result.declaredDisagrees).toBe(false);
  });

  it('the mirror case, left not shot: left is unseen and right is not', () => {
    const capture = syntheticCapture({ boxes: [CABINET], eyes: [FRONT, RIGHT, BACK, ABOVE], target: TARGET, declared: DECLARED });
    const run = skeletonResultOf(capture.manifest, bytesOf(capture.files));
    console.info(`[skeleton] left not shot: unseen=[${run.result.unseen.join(',')}]`);
    expect(run.result.unseen).toContain('left');
    expect(run.result.unseen).not.toContain('right');
  });

  it('no declared size: the cloud extent is used, declared is null and it never disagrees', () => {
    const capture = syntheticCapture({ boxes: [CABINET], eyes: [FRONT, LEFT, RIGHT, BACK, ABOVE], target: TARGET, declared: null });
    const run = skeletonResultOf(capture.manifest, bytesOf(capture.files));
    expect(run.result.stage).toBe('done');
    expect(run.result.declared).toBeNull();
    expect(run.result.declaredDisagrees).toBe(false);
    expect(Math.abs(run.result.fitted!.height - 0.9)).toBeLessThan(0.02);
  });

  it('a declared size 20 % off disagrees; declaredUnseen and bottomVisible are passed through', () => {
    const capture = syntheticCapture({ boxes: [CABINET], eyes: [FRONT, LEFT, RIGHT, BACK, ABOVE], target: TARGET,
      declared: { width: 0.8, depth: 0.4, height: 0.72 }, declaredUnseen: ['back'], bottomVisible: true });
    const run = skeletonResultOf(capture.manifest, bytesOf(capture.files));
    expect(run.result.declaredDisagrees).toBe(true);
    expect(run.result.declaredUnseen).toEqual(['back']);
    expect(run.result.bottomVisible).toBe(true);
  });

  it('a saturated fit is "template does not match" and its sizes are not sent (§12.4)', () => {
    // A 0.8 m wide flat slab declared as a cantilever chair: the chair's parameters run onto their bounds.
    const slab: SceneBox = { centre: { x: 0, y: 0.05, z: -2 }, size: { w: 0.8, h: 0.1, d: 0.8 }, yaw: 0 };
    const capture = syntheticCapture({ boxes: [slab], eyes: [FRONT, LEFT, RIGHT, BACK, ABOVE], target: slab.centre, templateId: 'cantilever_chair',
      declared: { width: 0.8, depth: 0.8, height: 0.1 } });
    const run = skeletonResultOf(capture.manifest, bytesOf(capture.files));
    console.info(`[skeleton] slab as chair: stage=${run.result.stage} saturated=[${run.report?.boundSaturated.join(',')}]`);
    expect(run.report?.template).toBe('cantilever_chair_v2');
    expect(run.report?.boundSaturated.length).toBeGreaterThan(0);
    expect(run.result.templateMatch).toBe(false);
    expect(run.result.fitted).toBeNull();
    expect(skeletonResultValue(run.result)).toEqual(run.result);
  });

  it('maps the manifest templates to the fit templates', () => {
    expect(SKELETON_TEMPLATE).toEqual({ cantilever_chair: 'cantilever_chair_v2', four_leg_chair: 'four_leg_chair', box_cabinet: 'box_cabinet', armchair: 'armchair' });
  });
});

describe('OC-12 §21.4: a v3 manifest (face labels) on a walk around the product, and the older manifest', () => {
  const walk = (fields?: Parameters<typeof syntheticCapture>[0]['fields']) =>
    syntheticCapture({ boxes: [CABINET], eyes: [FRONT, LEFT, BACK, ABOVE], target: TARGET, declared: DECLARED, depthScale: 2, ...(fields ? { fields } : {}) });
  const labels = [{ face: 'front', faceConfidence: 0.9 }, { face: 'left', faceConfidence: 0.85 }, { face: 'back', faceConfidence: 0.8 }, { face: 'top', faceConfidence: 0.7 }] as const;

  it('an older manifest (no face, faceConfidence or productYaw) is read as before: no fusion, none of the new keys', () => {
    const run = skeletonResultOf(walk().manifest, bytesOf(walk().files));
    expect(run.fusion).toBeUndefined();
    for (const key of ['alignedFrames', 'droppedFrames', 'estimatedSides']) expect(run.result).not.toHaveProperty(key);
  });

  it('the same walk with face labels and no productYaw: the phone\'s poses kept, all 4 counted aligned, the same fitted size', () => {
    const before = skeletonResultOf(walk().manifest, bytesOf(walk().files)).result;
    const capture = walk(labels.map((l) => ({ ...l })));
    const run = skeletonResultOf(capture.manifest, bytesOf(capture.files));
    expect(run.fusion).toBeUndefined();
    expect(run.result).toMatchObject({ stage: 'done', alignedFrames: 4, droppedFrames: 0, estimatedSides: [] });
    expect(run.result.fitted).toEqual(before.fitted);
    expect(run.result.unseen).toContain('right');
  });

  it('§21.9 finding 2: a walk in both mode (absent or explicit) with productYaw 0 on the first still is not fused: the same run as without the field', () => {
    const plain = walk(labels.map((l) => ({ ...l })));
    const before = skeletonResultOf(plain.manifest, bytesOf(plain.files));
    expect(before.result.stage).toBe('done');
    for (const captureMode of [undefined, 'both'] as const) {
      const capture = walk(labels.map((l, i) => ({ ...l, ...(i === 0 ? { productYaw: 0 } : {}) })));
      const manifest = captureMode ? { ...capture.manifest, captureMode } : capture.manifest;
      const run = skeletonResultOf(manifest, bytesOf(capture.files));
      expect(run.fusion).toBeUndefined();
      expect(run).toEqual(before);
    }
  });

  it('§21.9 finding 2: a turn under 5° in both mode is no turn (not fused); walk mode never fuses, whatever the yaws', () => {
    const plain = walk(labels.map((l) => ({ ...l })));
    const before = skeletonResultOf(plain.manifest, bytesOf(plain.files));
    const small = walk(labels.map((l, i) => ({ ...l, productYaw: [0, 0.03, -0.04, 0.08][i]!, productShift: [0, 0] as [number, number] })));
    expect(skeletonResultOf({ ...small.manifest, captureMode: 'both' }, bytesOf(small.files))).toEqual(before);
    const turned = walk(labels.map((l, i) => ({ ...l, productYaw: [0, 0.5, 1, 1.5][i]! })));
    expect(skeletonResultOf({ ...turned.manifest, captureMode: 'walk' }, bytesOf(turned.files))).toEqual(before);
  });

  it('§21.9 finding 2: turn mode always fuses; a walk read as a turn still aligns on the identity (ARKit) pose', () => {
    const capture = walk(labels.map((l, i) => ({ ...l, ...(i === 0 ? { productYaw: 0 } : {}) })));
    const run = skeletonResultOf({ ...capture.manifest, captureMode: 'turn' }, bytesOf(capture.files));
    console.info(`[skeleton] walk in turn mode: ${JSON.stringify(run.result)} ${JSON.stringify(run.fusion?.aligned.map((a) => [a.position, a.alignment?.candidate, a.alignment?.verified]))}`);
    expect(run.fusion).toBeDefined();
    expect(run.result).toMatchObject({ stage: 'done', alignedFrames: 4, droppedFrames: 0 });
    for (const a of run.fusion!.aligned) expect(Math.abs(a.pose.yaw) + Math.hypot(a.pose.tx, a.pose.tz)).toBeLessThan(0.01);
  });

  it('estimatedSides: right not in the cloud but a sharp still labelled right at ≥ 0.6 → seen, geometry estimated', () => {
    const capture = walk([...labels.map((l) => ({ ...l })), { face: 'right', faceConfidence: 0.8 }]);
    const add = (confidence: number, sharpness = 150) => {
      const right = { ...capture.manifest.frames[0]!, index: 4, image: { ...capture.manifest.frames[0]!.image, file: '004.jpg' }, depth: null, confidence: null, face: 'right' as const, faceConfidence: confidence, sharpness };
      return { ...capture.manifest, frames: [...capture.manifest.frames.slice(0, 4), right] };
    };
    const seen = skeletonResultOf(add(0.8), bytesOf(capture.files)).result;
    expect(seen.unseen).not.toContain('right');
    expect(seen.estimatedSides).toEqual(['right']);
    expect(skeletonResultValue(seen)).toEqual(seen);
    // Under 0.6, or a blurred still (sharpness under 100): still not shot.
    for (const manifest of [add(0.59), add(0.9, 60)]) {
      const result = skeletonResultOf(manifest, bytesOf(capture.files)).result;
      expect(result.unseen).toContain('right');
      expect(result.estimatedSides).toEqual([]);
    }
  });
});

describe('OC-12 S7 E4: failures', () => {
  const capture = syntheticCapture({ boxes: [CABINET], eyes: [FRONT, LEFT], target: TARGET, declared: DECLARED });

  it('no depth file at all: failed at measured', () => {
    const run = skeletonResultOf(capture.manifest, () => undefined);
    expect(run.result).toMatchObject({ stage: 'failed', failedAt: 'measured', failedReason: 'no_depth', fitted: null });
    expect(skeletonResultValue(run.result)).toEqual(run.result);
  });

  it('only close-up frames: failed at measured (a close-up does not make the cloud)', () => {
    const closeups = { ...capture.manifest, frames: capture.manifest.frames.map((f) => ({ ...f, role: 'closeup' as const, target: 'closeup_detail' as const })) };
    expect(skeletonResultOf(closeups, bytesOf(capture.files)).result).toMatchObject({ stage: 'failed', failedAt: 'measured', failedReason: 'no_depth' });
  });

  it('fewer than 200 product points: failed at measured', () => {
    // The camera looks away from the cabinet, at the empty floor.
    const empty = syntheticCapture({ boxes: [CABINET], eyes: [{ x: 0, y: 1.3, z: 2 }], target: { x: 0, y: 0, z: 4 }, declared: DECLARED });
    const run = skeletonResultOf(empty.manifest, bytesOf(empty.files));
    expect(run.result).toMatchObject({ stage: 'failed', failedAt: 'measured', failedReason: 'other' });
    expect(run.pointCount).toBeLessThan(200);
  });

  it('§23 P1.9: a v3 walk with fewer than SKELETON_MIN_ALIGNED_FRAMES view frames with depth: too_few_aligned', () => {
    const walk = { ...capture.manifest, captureMode: 'walk' as const };
    const run = skeletonResultOf(walk, bytesOf(capture.files));
    expect(capture.manifest.frames.length).toBeLessThan(SKELETON_MIN_ALIGNED_FRAMES);
    expect(run.result).toMatchObject({ stage: 'failed', failedAt: 'measured', failedReason: 'too_few_aligned', alignedFrames: 2, droppedFrames: 0 });
    expect(skeletonResultValue(run.result)).toEqual(run.result);
  });

  it('§23 P1.9: a done run never carries failedReason', () => {
    const full = syntheticCapture({ boxes: [CABINET], eyes: [FRONT, LEFT, BACK, ABOVE], target: TARGET, declared: DECLARED });
    const run = skeletonResultOf(full.manifest, bytesOf(full.files));
    expect(run.result.stage).toBe('done');
    expect(run.result).not.toHaveProperty('failedReason');
  });

  it('a depth file of the wrong length throws CaptureDepthError (the route answers 400, never 500)', () => {
    const files = new Map(capture.files);
    files.set('000.depth', new Uint8Array(10));
    expect(() => skeletonResultOf(capture.manifest, bytesOf(files))).toThrow(CaptureDepthError);
  });
});

describe('OC-12 S7 review fixes in the core', () => {
  it('finding 1: a depth map larger than 256 × 192 is refused before any pixel is read (DEPTH_TOO_LARGE)', () => {
    const capture = syntheticCapture({ boxes: [CABINET], eyes: [FRONT], target: TARGET, declared: DECLARED });
    const frame = capture.manifest.frames[0]!;
    const big = { ...capture.manifest, frames: [{ ...frame, depth: { ...frame.depth!, width: 512, height: 512 } }] };
    let read = false;
    const error = (() => { try { skeletonResultOf(big, () => { read = true; return new Uint8Array(512 * 512 * 4); }); return null; } catch (e) { return e; } })();
    expect(error).toBeInstanceOf(CaptureDepthError);
    expect((error as CaptureDepthError).code).toBe('DEPTH_TOO_LARGE');
    expect(read).toBe(false);
  });

  it('finding 1: at most 12 ARKit depth frames (0.59 M pixels) make the cloud; every pixel of those is kept', () => {
    expect(skeletonFramesWithin(Array(40).fill(256 * 192))).toBe(12);
    expect(skeletonFramesWithin(Array(5).fill(256 * 192))).toBe(5);
    expect(skeletonFramesWithin([10 ** 9])).toBe(1);
    // 60 synthetic frames of 128 × 96: 48 fit under the cap. The fit is still right with them.
    const eyes = Array.from({ length: 60 }, (_, i) => [FRONT, LEFT, RIGHT, BACK, ABOVE][i % 5]!);
    const capture = syntheticCapture({ boxes: [CABINET], eyes, target: TARGET, declared: DECLARED });
    const run = skeletonResultOf(capture.manifest, bytesOf(capture.files));
    expect(run.framesUsed).toBe(48);
    expect(run.result.stage).toBe('done');
    expect(Math.abs(run.result.fitted!.height - 0.9)).toBeLessThan(0.01);
  });

  it('review 4: the fit throws → failed at parts', () => {
    const capture = syntheticCapture({ boxes: [CABINET], eyes: [FRONT, LEFT], target: TARGET, declared: DECLARED });
    const run = skeletonResultOf(capture.manifest, bytesOf(capture.files), { fit: () => { throw new Error('boom'); } });
    expect(run.result).toMatchObject({ stage: 'failed', failedAt: 'parts', failedReason: 'template_mismatch', fitted: null });
    expect(skeletonResultValue(run.result)).toEqual(run.result);
    expect(run.pointCount).toBeGreaterThan(SKELETON_MIN_POINTS);
  });

  it('review 4: a product of some points but fewer than 200 → failed at measured (not 0 points)', () => {
    const pebble: SceneBox = { centre: { x: 0, y: 0.04, z: -2 }, size: { w: 0.08, h: 0.08, d: 0.08 }, yaw: 0 };
    const capture = syntheticCapture({ boxes: [pebble], eyes: [{ x: 0, y: 0.6, z: -1.2 }, { x: -0.8, y: 0.6, z: -2 }], target: pebble.centre, declared: null });
    const run = skeletonResultOf(capture.manifest, bytesOf(capture.files));
    console.info(`[skeleton] pebble: points=${run.pointCount}`);
    expect(run.pointCount).toBeGreaterThan(0);
    expect(run.pointCount).toBeLessThan(SKELETON_MIN_POINTS);
    expect(run.result).toMatchObject({ stage: 'failed', failedAt: 'measured', failedReason: 'other' });
  });

  it('review 5: the core output equals the committed fixture the phone parses (skeleton-result.synthetic.json)', () => {
    const capture = syntheticCapture({ boxes: [CABINET], eyes: [FRONT, LEFT, BACK, ABOVE], target: TARGET, declared: DECLARED });
    const result = skeletonResultOf(capture.manifest, bytesOf(capture.files)).result;
    const round = (value: unknown): unknown => JSON.parse(JSON.stringify(value, (_k, v: unknown) => (typeof v === 'number' ? Math.round(v * 1e6) / 1e6 : v)));
    expect(round(result)).toEqual(synthetic);
  });
});

describe('OC-12 §22.8 P2.4: every still read when it fits, else the most pose-diverse ones (never the first ones by order)', () => {
  const px = 256 * 192;
  const pose = (azimuthDeg: number, elevationDeg = 20, pixels = px) => ({ pixels, azimuth: (azimuthDeg * Math.PI) / 180, elevation: (elevationDeg * Math.PI) / 180 });

  it('all frames when their pixels fit under the cap, in order', () => {
    expect(skeletonFramesSelected([pose(0), pose(0), pose(90), pose(180)])).toEqual([0, 1, 2, 3]);
    expect(skeletonFramesSelected(Array.from({ length: 12 }, () => pose(0)))).toHaveLength(12);
    expect(skeletonFramesSelected([])).toEqual([]);
  });

  it('device test 5\'s shape: 21 stills, six near-identical views from behind: 12 spread over the sides, the first kept, at most two of the six', () => {
    // Still 0 front, 1–4 sides, 5–10 from above behind (near-identical), 11–20 a mix with the front at 15.
    const azimuths = [0, 98, -99, 177, 174, 180, 181, 179, 180, 182, 178, 84, 90, 64, -100, 2, 170, -60, 120, -65, 80];
    const elevations = azimuths.map((_, i) => (i >= 5 && i <= 10 ? 55 : 20));
    const poses = azimuths.map((a, i) => pose(a, elevations[i]));
    const chosen = skeletonFramesSelected(poses);
    expect(chosen).toHaveLength(12);
    expect(chosen[0]).toBe(0);
    expect(chosen).toEqual([...chosen].sort((a, b) => a - b));
    // Not the first 12; at most two of the six near-identical top-from-behind views.
    expect(chosen).not.toEqual(Array.from({ length: 12 }, (_, i) => i));
    expect(chosen.filter((i) => i >= 5 && i <= 10).length).toBeLessThanOrEqual(2);
    // The front is already the reference (still 0); the other views spread: right, left, back, and the in-between angles.
    for (const i of [1, 2, 17, 18]) expect(chosen).toContain(i);
  });

  it('a late front still is read when the first still is not a front view (with a front first, a later front is a near-duplicate and may be left out)', () => {
    const azimuths = [180, 98, -99, 177, 174, 180, 181, 179, 180, 182, 178, 84, 90, 64, -100, 2, 170, -60, 120, -65, 80];
    const chosen = skeletonFramesSelected(azimuths.map((a, i) => pose(a, i >= 5 && i <= 10 ? 55 : 20)));
    expect(chosen).toHaveLength(12);
    expect(chosen).toContain(15);
  });

  it('a capped run picks by pose: with still 0 a front, the next pick is the opposite view, not still 1', () => {
    const poses = [pose(0), pose(1), pose(2), pose(180), pose(90)];
    expect(skeletonFramesSelected(poses, 2 * px)).toEqual([0, 3]);
    expect(skeletonFramesSelected(poses, 3 * px)).toEqual([0, 3, 4]);
    // A frame too large for what is left is skipped, a smaller one still fits.
    expect(skeletonFramesSelected([pose(0), pose(180, 20, 2 * px), pose(90)], 2 * px)).toEqual([0, 2]);
  });

  it('the route reads the late views: 50 near-identical stills from behind first, the front and sides last', () => {
    const back = { x: 0, y: 1.3, z: -3.4 };
    const eyes = [...Array.from({ length: 50 }, (_, i) => ({ ...back, x: (i % 5) * 0.01 })), FRONT, LEFT, RIGHT, FRONT, LEFT, RIGHT, FRONT, LEFT, RIGHT, ABOVE];
    const capture = syntheticCapture({ boxes: [CABINET], eyes, target: TARGET, declared: DECLARED });
    const run = skeletonResultOf(capture.manifest, bytesOf(capture.files));
    // 48 of the 60 frames of 128 × 96 fit; before §22.8 they were frames 0–47, all from behind.
    expect(run.framesUsed).toBe(48);
    expect(run.framesRead).toHaveLength(48);
    for (const i of [50, 51, 52, 59]) expect(run.framesRead).toContain(i);
    expect(run.result.stage).toBe('done');
    expect(run.result.unseen).not.toContain('front');
  });
});
