import { describe, expect, it } from 'vitest';
import validJson from './__fixtures__/skeleton-result.json';
import invalidJson from './__fixtures__/skeleton-result.invalid.json';
import { captureManifestOf } from './capture';
import { syntheticCapture, type SceneBox } from './__fixtures__/synthetic-capture';
import { CaptureDepthError, SKELETON_TEMPLATE, skeletonResultOf, skeletonResultValue } from './skeleton';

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
    expect(SKELETON_TEMPLATE).toEqual({ cantilever_chair: 'cantilever_chair_v2', four_leg_chair: 'four_leg_chair', box_cabinet: 'box_cabinet' });
  });
});

describe('OC-12 S7 E4: failures', () => {
  const capture = syntheticCapture({ boxes: [CABINET], eyes: [FRONT, LEFT], target: TARGET, declared: DECLARED });

  it('no depth file at all: failed at measured', () => {
    const run = skeletonResultOf(capture.manifest, () => undefined);
    expect(run.result).toMatchObject({ stage: 'failed', failedAt: 'measured', fitted: null });
    expect(skeletonResultValue(run.result)).toEqual(run.result);
  });

  it('only close-up frames: failed at measured (a close-up does not make the cloud)', () => {
    const closeups = { ...capture.manifest, frames: capture.manifest.frames.map((f) => ({ ...f, role: 'closeup' as const, target: 'closeup_detail' as const })) };
    expect(skeletonResultOf(closeups, bytesOf(capture.files)).result).toMatchObject({ stage: 'failed', failedAt: 'measured' });
  });

  it('fewer than 200 product points: failed at measured', () => {
    // The camera looks away from the cabinet, at the empty floor.
    const empty = syntheticCapture({ boxes: [CABINET], eyes: [{ x: 0, y: 1.3, z: 2 }], target: { x: 0, y: 0, z: 4 }, declared: DECLARED });
    const run = skeletonResultOf(empty.manifest, bytesOf(empty.files));
    expect(run.result).toMatchObject({ stage: 'failed', failedAt: 'measured' });
    expect(run.pointCount).toBeLessThan(200);
  });

  it('a depth file of the wrong length throws CaptureDepthError (the route answers 400, never 500)', () => {
    const files = new Map(capture.files);
    files.set('000.depth', new Uint8Array(10));
    expect(() => skeletonResultOf(capture.manifest, bytesOf(files))).toThrow(CaptureDepthError);
  });
});
