import { describe, expect, it } from 'vitest';
import { captureDepthFrames, type CaptureFrame } from './capture';
import { applyPose, fuseFrames, type FloorPose } from './fusion';
import { depthFront, fusionInputOf, skeletonResultOf, skeletonResultValue } from './skeleton';
import { syntheticCapture, turnBoxes, type DepthNoise, type FrameFields, type SceneBox } from './__fixtures__/synthetic-capture';
import turnedFixture from './__fixtures__/skeleton-result.synthetic-turned.json';

/**
 * OC-12 §21.4: synthetic turned-product captures. The phone stays at FRONT; the product is turned in place about its
 * centre between the stills (§21.3 "Ürünü çevireceğim"), as the owner did in device test 3.
 */
const PIVOT = { x: 0, z: -2 };
const CABINET: SceneBox = { centre: { x: 0, y: 0.45, z: -2 }, size: { w: 0.8, h: 0.9, d: 0.4 }, yaw: 0 };
const CABINET_SIZE = { width: 0.8, depth: 0.4, height: 0.9 };
/** The phone, held at 1.5 m about 1.1 m in front of the product, looking at its centre. */
const FRONT = { x: 0, y: 1.5, z: -0.9 };
const TURNS_DEG = [0, 70, 150, 230];
const rad = (deg: number) => (deg * Math.PI) / 180;
const deg = (r: number) => (r * 180) / Math.PI;
const wrapDeg = (d: number) => ((((d + 180) % 360) + 360) % 360) - 180;
const bytesOf = (files: Map<string, Uint8Array>) => (file: string) => files.get(file);
const BOX = { centre: [0, 0.45, -2] as [number, number, number], size: CABINET_SIZE, yaw: 0, floorY: 0 };

/** A bergère of boxes, its front towards +z: legs 14 cm, base to 30 cm, cushion to 44 cm, arms to 64 cm, back to 95 cm. */
const W = 0.76, D = 0.78;
const BERGERE: SceneBox[] = [
  ...[-1, 1].flatMap((sx) => [-1, 1].map((sz): SceneBox => ({ centre: { x: sx * (W / 2 - 0.05), y: 0.07, z: -2 + sz * (D / 2 - 0.05) }, size: { w: 0.04, h: 0.14, d: 0.04 }, yaw: 0 }))),
  { centre: { x: 0, y: 0.22, z: -2 }, size: { w: W, h: 0.16, d: D }, yaw: 0 },
  { centre: { x: 0, y: 0.37, z: -2 + 0.08 - 0.01 }, size: { w: W - 0.28, h: 0.14, d: D - 0.16 - 0.02 }, yaw: 0 },
  ...[-1, 1].map((sx): SceneBox => ({ centre: { x: sx * (W / 2 - 0.07), y: 0.47, z: -2 }, size: { w: 0.14, h: 0.34, d: D }, yaw: 0 })),
  { centre: { x: 0, y: 0.625, z: -2 - D / 2 + 0.08 }, size: { w: W, h: 0.65, d: 0.16 }, yaw: 0 },
];
const BERGERE_SIZE = { width: W, depth: D, height: 0.95 };

/** The camera's angle around the product turned by `turn` (the phone stays at +z): the face the AI would name. */
function faceOf(turnDeg: number): FrameFields['face'] {
  const azimuth = wrapDeg(-turnDeg);
  if (Math.abs(azimuth) <= 45) return 'front';
  if (Math.abs(azimuth) >= 135) return 'back';
  return azimuth > 0 ? 'right' : 'left';
}

function turned(options: { product: SceneBox[]; size: typeof CABINET_SIZE; turns?: number[]; yawError?: number[]; fields?: boolean; productYaw?: boolean; extra?: SceneBox[]; boxShift?: number; eye?: SceneBox['centre']; target?: SceneBox['centre']; noise?: DepthNoise }) {
  const turns = options.turns ?? TURNS_DEG;
  return syntheticCapture({
    boxes: [], eyes: turns.map(() => options.eye ?? FRONT), target: options.target ?? { x: 0, y: 0.45, z: -2 },
    scenes: turns.map((t) => [...turnBoxes(options.product, rad(t), PIVOT), ...(options.extra ?? [])]),
    fields: turns.map((t, i) => ({
      ...(options.fields === false ? {} : { face: faceOf(t), faceConfidence: 0.8 }),
      ...(options.productYaw === false ? {} : { productYaw: rad(t + (options.yawError?.[i] ?? 0)) }),
    })),
    box: { ...BOX, centre: [options.boxShift ?? 0, BOX.centre[1], BOX.centre[2] + (options.boxShift ?? 0)], size: options.size },
    templateId: options.product.length > 1 ? 'armchair' : 'box_cabinet',
    declared: options.size,
    depthScale: 2,
    noise: options.noise,
  });
}

/**
 * A pose's error against the turn (and the slide `shift`, x/z metres, after the turn): the yaw (degrees) and the largest
 * miss (m) over the product's footprint corners and centre.
 */
function poseError(pose: FloorPose, turnDeg: number, half: { w: number; d: number }, shift = { x: 0, z: 0 }) {
  const yawError = Math.abs(wrapDeg(deg(pose.yaw) + turnDeg));
  let miss = 0;
  for (const [sx, sz] of [[0, 0], [1, 1], [1, -1], [-1, 1], [-1, -1]] as const) {
    const local = { x: sx * half.w, z: sz * half.d };
    // The corner where the turned product had it, and where the frame-0 product has it.
    const c = Math.cos(rad(turnDeg)), s = Math.sin(rad(turnDeg));
    const seen = { x: PIVOT.x + local.x * c + local.z * s + shift.x, z: PIVOT.z - local.x * s + local.z * c + shift.z };
    const back = applyPose(pose, seen.x, seen.z);
    miss = Math.max(miss, Math.hypot(back.x - (PIVOT.x + local.x), back.z - (PIVOT.z + local.z)));
  }
  return { yawError, miss };
}

function fusionOf(capture: ReturnType<typeof syntheticCapture>) {
  const entries = captureDepthFrames(capture.manifest, bytesOf(capture.files));
  const input = fusionInputOf(capture.manifest, entries);
  return fuseFrames(input.frames, input.pivot, input.options);
}

describe('OC-12 §21.10: round 2 fusion regressions', () => {
  const lowEye = { x: 0, y: 0.9, z: -0.8 };
  const wallAt = (frontZ: number): SceneBox => ({
    centre: { x: 0, y: 1.25, z: frontZ - 0.05 }, size: { w: 5, h: 2.5, d: 0.1 }, yaw: 0,
  });

  it.each([
    { x: 0, y: 1.05, z: -2 },
    { x: 0.55, y: 0.45, z: -2 },
  ])('uses the locked cabinet when the phone aims at $x, $y and a wall fills the image centre', (target) => {
    const capture = turned({ product: [CABINET], size: CABINET_SIZE, target, extra: [wallAt(-3.2)] });
    const run = skeletonResultOf(capture.manifest, bytesOf(capture.files));
    expect(run.result).toMatchObject({ stage: 'done', templateMatch: true, alignedFrames: 4, droppedFrames: 0 });
    expect(run.result.fitted!.height).toBeCloseTo(CABINET_SIZE.height, 2);
    for (const frame of run.fusion!.aligned) expect(poseError(frame.pose, TURNS_DEG[frame.position]!, { w: 0.4, d: 0.2 }).yawError).toBeLessThan(3);
  });

  it('keeps a cabinet 2.5 cm from a wall and reports points for a frame with no product in the volume', () => {
    const turns = [0, 90, 180, 270, 0];
    const capture = syntheticCapture({
      boxes: [], eyes: turns.map(() => FRONT), target: { x: 0, y: 0.45, z: -2 },
      scenes: turns.map((t, i) => i === 4
        ? [wallAt(-3.2)]
        : [...turnBoxes([CABINET], rad(t), PIVOT), wallAt(PIVOT.z - (i % 2 === 0 ? 0.2 : 0.4) - 0.025)]),
      fields: turns.map((t) => ({ face: faceOf(t), faceConfidence: 0.8, productYaw: rad(t) })),
      box: BOX, declared: CABINET_SIZE, captureMode: 'turn', depthScale: 2,
    });
    const run = skeletonResultOf(capture.manifest, bytesOf(capture.files));
    expect(run.result, JSON.stringify(run.fusion?.frames)).toMatchObject({ stage: 'done', templateMatch: true, alignedFrames: 4, droppedFrames: 1 });
    expect(run.result.fitted!.width).toBeCloseTo(CABINET_SIZE.width, 2);
    expect(run.result.fitted!.depth).toBeCloseTo(CABINET_SIZE.depth, 2);
    expect(run.fusion!.aligned[0]!.points.every((p) => p.z >= -2.21)).toBe(true);
    expect(run.fusion!.frames[4]).toMatchObject({ status: 'dropped', reason: 'points', points: 0 });
  });

  it('prefers the verified face to a low, quarter-turn-wrong phone prior', () => {
    const turns = [0, 90, 180, 270];
    const cap = turned({ product: [CABINET], size: CABINET_SIZE, turns, yawError: [0, 90, 90, 90], eye: { x: 0, y: 0.9, z: -1.1 } });
    cap.manifest.frames[1]!.productShift = [0.03, 0.03];
    const run = skeletonResultOf(cap.manifest, bytesOf(cap.files));
    expect(run.result).toMatchObject({ stage: 'done', templateMatch: true, alignedFrames: 4 });
    expect(run.result.fitted!.depth).toBeCloseTo(0.4, 2);
    expect(run.fusion!.frames[1]).toMatchObject({ candidate: 'face', status: 'aligned', verified: true });
    expect(run.fusion!.frames[1]!.consistent).toBeGreaterThan(39);
    expect(run.fusion!.frames[1]!.tested).toBeGreaterThan(0);
  });

  it('drops an unchecked prior with weak agreement when a quarter turn verifies', () => {
    const capture = turned({
      product: [CABINET], size: CABINET_SIZE, turns: [0, 90], yawError: [0, 90], fields: false, eye: { x: 0, y: 0.9, z: -1.1 },
    });
    capture.manifest.frames[1]!.productShift = [0.03, 0.03];
    const fusion = fusionOf(capture);
    expect(fusion.frames[1]).toMatchObject({ status: 'dropped', reason: 'ambiguous', candidate: 'phone', violations: 0, verified: false });
    expect(fusion.frames[1]!.consistent).toBeGreaterThan(0);
  });

  it('drops a prior when neither still sees or contradicts any sample of the other still', () => {
    const panels: SceneBox[] = [-0.37, 0.16].map((x) => ({
      centre: { x, y: 0.12, z: -2 }, size: { w: 0.1, h: 0.24, d: 0.04 }, yaw: 0,
    }));
    const capture = syntheticCapture({
      boxes: panels, eyes: panels.map((panel) => ({ x: panel.centre.x, y: 0.35, z: -1.72 })), targets: panels.map((panel) => panel.centre),
      target: CABINET.centre, box: BOX, declared: CABINET_SIZE, depthScale: 2, fields: [{ productYaw: 0 }, { productYaw: 0 }],
    });
    const fusion = fusionOf(capture);
    expect(fusion.frames[1], JSON.stringify(fusion.frames)).toMatchObject({ status: 'dropped', reason: 'gate', consistent: 0, violations: 0, verified: false });
    expect(fusion.frames[1]!.tested).toBeGreaterThan(0);
  });

  it.each([1, 2, 3, 4, 5, 6])('aligns every true low-phone cabinet pose with 1 cm of depth noise, seed %i', (seed) => {
    const fusion = fusionOf(turned({ product: [CABINET], size: CABINET_SIZE, eye: lowEye, noise: { sigma: 0.01, seed } }));
    expect(fusion.dropped).toEqual([]);
    for (const frame of fusion.aligned) expect(poseError(frame.pose, TURNS_DEG[frame.position]!, { w: 0.4, d: 0.2 }).yawError).toBeLessThan(2);
    if (seed === 1) {
      const { consistent, violations } = fusion.aligned[1]!.alignment!;
      expect(violations / (consistent + violations)).toBeLessThan(0.06);
    }
  });

  it.each([1, 2, 3, 4, 5])('fits the bergère with 1 cm of depth noise, seed %i', (seed) => {
    const capture = turned({ product: BERGERE, size: BERGERE_SIZE, noise: { sigma: 0.01, seed } });
    const run = skeletonResultOf(capture.manifest, bytesOf(capture.files));
    expect(run.result).toMatchObject({ stage: 'done', templateMatch: true, alignedFrames: 4, droppedFrames: 0 });
    expect(run.report!.residualRms).toBeLessThan(0.025);
  });

  it('uses the first usable tracked still as reference even when a still in the epoch comes before it', () => {
    const turns = [-70, 0, 70, 150];
    const capture = turned({ product: BERGERE, size: BERGERE_SIZE, turns });
    capture.manifest.frames.forEach((frame) => { frame.turnEpoch = 2; });
    const early = capture.manifest.frames[0]!;
    delete early.productYaw;
    early.turnUnresolved = true;
    const fusion = fusionOf(capture);
    expect(fusion.reference).toBe(1);
    expect(fusion.frames[1]).toMatchObject({ status: 'reference', epoch: 2 });
    expect(fusion.dropped).toEqual([]);
    for (const frame of fusion.aligned) expect(poseError(frame.pose, turns[frame.position]!, { w: W / 2, d: D / 2 }).yawError).toBeLessThan(2);
  });

  it('groups equal epoch numbers by segment and isolates unstamped stills when the manifest uses epochs', () => {
    const capture = turned({ product: BERGERE, size: BERGERE_SIZE, turns: [0, 0, 0, 0] });
    const [first, nextSegment, unstamped, last] = capture.manifest.frames as [CaptureFrame, CaptureFrame, CaptureFrame, CaptureFrame];
    first.turnEpoch = 0;
    Object.assign(nextSegment, { segment: 1, turnEpoch: 0, productYaw: rad(90) });
    Object.assign(unstamped, { segment: 1, productYaw: rad(90) });
    Object.assign(last, { segment: 1, turnEpoch: 0, productYaw: rad(90) });
    const fusion = fusionOf(capture);
    expect(fusion.dropped).toEqual([]);
    expect(fusion.frames.map((frame) => frame.candidate)).toEqual([undefined, 'identity', 'identity', 'phone']);
    for (const frame of fusion.aligned) expect(frame.pose.yaw).toBeCloseTo(0, 2);
  });

  it('uses the old lock centre for an epoch captured before re-locking', () => {
    const capture = turned({ product: BERGERE, size: BERGERE_SIZE, boxShift: 0.2 });
    capture.manifest.frames.forEach((frame) => Object.assign(frame, { turnEpoch: 0, turnPivot: [PIVOT.x, PIVOT.z] }));
    const fusion = fusionOf(capture);
    expect(fusion.dropped).toEqual([]);
    for (const frame of fusion.aligned) expect(poseError(frame.pose, TURNS_DEG[frame.position]!, { w: W / 2, d: D / 2 }).miss).toBeLessThan(0.0001);
  });

  it('fuses a symmetric walk in both mode when alignment was unresolved after the reference', () => {
    const capture = syntheticCapture({
      boxes: [CABINET], target: CABINET.centre, eyes: [FRONT, { x: 1.2, y: 1.3, z: -2 }, { x: 0, y: 1.3, z: -3.2 }, { x: -1.2, y: 1.3, z: -2 }],
      fields: [{ turnEpoch: 0, productYaw: 0 }, ...Array.from({ length: 3 }, () => ({ turnEpoch: 0, turnUnresolved: true as const }))],
      box: BOX, declared: CABINET_SIZE, captureMode: 'both', depthScale: 2,
    });
    const run = skeletonResultOf(capture.manifest, bytesOf(capture.files));
    expect(run.result).toMatchObject({ stage: 'done', templateMatch: true, alignedFrames: 4, droppedFrames: 0 });
    expect(run.fusion).toBeDefined();
    expect(run.fusion!.frames.some((frame) => frame.frontUnknown)).toBe(true);
    for (const frame of run.fusion!.aligned) expect(frame.pose).toEqual({ yaw: 0, tx: 0, tz: 0 });

    delete capture.manifest.frames[0]!.productYaw;
    Object.assign(capture.manifest.frames[1]!, { productYaw: 0 });
    delete capture.manifest.frames[1]!.turnUnresolved;
    delete capture.manifest.frames[2]!.turnUnresolved;
    delete capture.manifest.frames[3]!.turnUnresolved;
    capture.manifest.frames[0]!.turnUnresolved = true;
    expect(skeletonResultOf(capture.manifest, bytesOf(capture.files)).fusion).toBeUndefined();
  });

  it('ignores an unusable tracked still when locating the reference for the unresolved trigger', () => {
    const capture = turned({ product: [CABINET], size: CABINET_SIZE, turns: [0, 0, 0, 0] });
    capture.manifest.captureMode = 'both';
    capture.manifest.frames.forEach((frame) => { frame.turnEpoch = 0; });
    const early = capture.manifest.frames[1]!;
    delete early.productYaw;
    early.turnUnresolved = true;
    capture.files.set('000.depth', new Uint8Array(capture.files.get('000.depth')!.length));
    const run = skeletonResultOf(capture.manifest, bytesOf(capture.files));
    expect(run.fusion).toBeUndefined();
    expect(run.result.stage).toBe('done');
  });

  it('keeps a resumed symmetric walk on verified identity poses across epochs', () => {
    const capture = syntheticCapture({
      boxes: [CABINET], target: CABINET.centre,
      eyes: [FRONT, { x: 1.2, y: 1.3, z: -2 }, { x: 0, y: 1.3, z: -3.2 }, { x: -1.2, y: 1.3, z: -2 }],
      fields: [{ turnEpoch: 0, productYaw: 0 }, { turnEpoch: 0, turnUnresolved: true }, { turnEpoch: 1, productYaw: 0 }, { turnEpoch: 1, turnUnresolved: true }],
      box: BOX, declared: CABINET_SIZE, captureMode: 'both', depthScale: 2,
    });
    capture.manifest.frames.slice(2).forEach((frame) => { frame.segment = 1; });
    const run = skeletonResultOf(capture.manifest, bytesOf(capture.files));
    expect(run.result).toMatchObject({ stage: 'done', templateMatch: true, alignedFrames: 4, droppedFrames: 0 });
    expect(run.fusion?.aligned.map((frame) => frame.pose)).toEqual(Array.from({ length: 4 }, () => ({ yaw: 0, tx: 0, tz: 0 })));
  });
});

describe('OC-12 §21.4: the floor-plane ICP on a product turned in front of a fixed phone', () => {
  it.each([
    ['the cabinet', [CABINET], CABINET_SIZE, { w: 0.4, d: 0.2 }],
    ['the bergère', BERGERE, BERGERE_SIZE, { w: W / 2, d: D / 2 }],
  ] as const)('%s turned 0°, 70°, 150°, 230° with the yaw off by ±8° and the box centre 3 cm off: every frame aligned within 3° and 15 mm (the measured bound; §21.8)', (_name, product, size, half) => {
    const capture = turned({ product: [...product], size, yawError: [0, 8, -8, 8], boxShift: 0.03 });
    const fusion = fusionOf(capture);
    expect(fusion.dropped).toEqual([]);
    expect(fusion.aligned.map((f) => f.position)).toEqual([0, 1, 2, 3]);
    for (const f of fusion.aligned) {
      const { yawError, miss } = poseError(f.pose, TURNS_DEG[f.position]!, half);
      console.info(`[fusion] ${_name} turn ${TURNS_DEG[f.position]}°: yaw error ${yawError.toFixed(2)}°, corner miss ${(miss * 1000).toFixed(1)} mm, consistent ${f.alignment?.consistent ?? '-'}, violations ${f.alignment?.violations ?? '-'}, ${f.alignment?.iterations ?? 0} iterations`);
      expect(yawError).toBeLessThan(3);
      // §21.8: started at the exact pose the ICP settles 9–13 mm off (the grazing far edge of the top); not 1 cm.
      expect(miss).toBeLessThan(0.015);
    }
  });

  it('the exact phone yaw is kept when the ICP only confirms it (within 1° and 1 cm)', () => {
    const fusion = fusionOf(turned({ product: [CABINET], size: CABINET_SIZE }));
    for (const f of fusion.aligned) expect(Math.abs(wrapDeg(deg(f.pose.yaw) + TURNS_DEG[f.position]!))).toBeLessThan(1e-9);
  });

  it('a frame without a productYaw: 10° steps align (identity or previous pose); 70° steps align only with face labels', () => {
    const small = fusionOf(turned({ product: [CABINET], size: CABINET_SIZE, turns: [0, 10, 20, 30], productYaw: false }));
    expect(small.dropped.map((d) => d.position)).toEqual([]);
    for (const f of small.aligned) expect(poseError(f.pose, [0, 10, 20, 30][f.position]!, { w: 0.4, d: 0.2 }).yawError).toBeLessThan(2);
    const labelled = fusionOf(turned({ product: [CABINET], size: CABINET_SIZE, productYaw: false }));
    expect(labelled.dropped).toEqual([]);
    for (const f of labelled.aligned) expect(poseError(f.pose, TURNS_DEG[f.position]!, { w: 0.4, d: 0.2 }).yawError).toBeLessThan(2);
    const bare = fusionOf(turned({ product: [CABINET], size: CABINET_SIZE, productYaw: false, fields: false }));
    console.info(`[fusion] no productYaw and no labels, 70° steps: aligned [${bare.aligned.map((f) => f.position).join(',')}], dropped ${JSON.stringify(bare.dropped.map((d) => [d.position, d.reason]))}`);
    expect(bare.aligned.length).toBeLessThan(3);
  });
});

/** §21.9 finding 1: the phone at heights × distances in front of the cabinet, with the labels a v3 phone writes. */
const HEIGHTS = [0.9, 1.1, 1.3, 1.6];
const DISTANCES = [0.9, 1.2, 1.4, 1.8];
const TURN_SETS: Record<string, number[]> = {
  '0/70/150/230': [0, 70, 150, 230],
  '0/90/180/270': [0, 90, 180, 270],
  '30° steps': Array.from({ length: 12 }, (_, i) => i * 30),
};
const CELLS = HEIGHTS.flatMap((h) => DISTANCES.flatMap((d) => Object.keys(TURN_SETS).map((name) => [h, d, name] as const)));

describe('OC-12 §21.9 finding 1: every ordinary phone position aligns (exact productYaw and ±8° noise)', () => {
  it.each(CELLS)('phone %s m high, %s m away, turns %s: all frames aligned, yaw < 2°, corner < 2 cm', (h, d, name) => {
    const turns = TURN_SETS[name]!;
    const eye = { x: 0, y: h, z: PIVOT.z + d };
    const capture = syntheticCapture({
      boxes: [], eyes: turns.map(() => eye), target: { x: 0, y: 0.45, z: -2 },
      scenes: turns.map((t) => turnBoxes([CABINET], rad(t), PIVOT)),
      fields: turns.map((t) => ({ face: faceOf(t), faceConfidence: 0.8, productYaw: rad(t) })),
      box: BOX, declared: CABINET_SIZE, depthScale: 2,
    });
    const worst: string[] = [];
    for (const noise of [0, 8]) {
      const frames = capture.manifest.frames.map((f, i) => ({ ...f, productYaw: rad(turns[i]! + (i === 0 ? 0 : i % 2 ? noise : -noise)) }));
      const fusion = fusionOf({ ...capture, manifest: { ...capture.manifest, frames } });
      expect(fusion.dropped).toEqual([]);
      let yaw = 0, miss = 0;
      for (const f of fusion.aligned) {
        const e = poseError(f.pose, turns[f.position]!, { w: 0.4, d: 0.2 });
        yaw = Math.max(yaw, e.yawError); miss = Math.max(miss, e.miss);
      }
      worst.push(`±${noise}°: ${yaw.toFixed(2)}° ${(miss * 1000).toFixed(1)} mm`);
      expect(yaw).toBeLessThan(2);
      expect(miss).toBeLessThan(0.02);
    }
    console.info(`[fusion grid] h ${h} d ${d} ${name}: ${worst.join(', ')}`);
  });
});

describe('OC-12 §21.9 findings 3 and 4: epochs, the phone\'s shift and the 180° flip', () => {
  it.each([
    ['the cabinet', [CABINET], CABINET_SIZE, { w: 0.4, d: 0.2 }],
    ['the bergère', BERGERE, BERGERE_SIZE, { w: W / 2, d: D / 2 }],
  ] as const)('%s resumed mid-turn: epoch 1 starts after a 150° turn (its productYaw from its own first still) and joins epoch 0', (_name, product, size, half) => {
    const capture = turned({ product: [...product], size });
    const epochs = [0, 0, 1, 1], relative = [0, 70, 0, 80];
    capture.manifest.frames.forEach((f, i) => Object.assign(f, { turnEpoch: epochs[i], productYaw: rad(relative[i]!) }));
    const fusion = fusionOf(capture);
    console.info(`[fusion] ${_name} resumed: ${JSON.stringify(fusion.aligned.map((f) => [f.position, f.epoch, poseError(f.pose, TURNS_DEG[f.position]!, half)]))} dropped ${JSON.stringify(fusion.dropped)}`);
    expect(fusion.dropped).toEqual([]);
    for (const f of fusion.aligned) {
      const e = poseError(f.pose, TURNS_DEG[f.position]!, half);
      expect(e.yawError).toBeLessThan(2);
      expect(e.miss).toBeLessThan(0.02);
    }
    expect(fusion.aligned.map((f) => f.epoch)).toEqual(epochs);
    const run = skeletonResultOf(capture.manifest, bytesOf(capture.files));
    expect(run.result).toMatchObject({ stage: 'done', alignedFrames: 4, droppedFrames: 0 });
    expect(Math.abs(run.result.fitted!.width - size.width)).toBeLessThan(0.01);
  });

  it('an epoch that cannot be joined (no face labels, the identity 230° off) is left out, and only that epoch', () => {
    const turns = [0, 70, 150, 230, 300];
    const capture = turned({ product: BERGERE, size: BERGERE_SIZE, turns });
    const epochs = [0, 0, 0, 1, 1], relative = [0, 70, 150, 0, 70];
    capture.manifest.frames.forEach((f, i) => {
      Object.assign(f, { turnEpoch: epochs[i], productYaw: rad(relative[i]!) });
      if (epochs[i] === 1) { delete f.face; delete f.faceConfidence; }
    });
    const fusion = fusionOf(capture);
    expect(fusion.aligned.map((f) => f.position)).toEqual([0, 1, 2]);
    expect(fusion.dropped.map((d) => [d.position, d.reason])).toEqual([[3, 'epoch'], [4, 'epoch']]);
    const run = skeletonResultOf(capture.manifest, bytesOf(capture.files));
    expect(run.result).toMatchObject({ stage: 'done', alignedFrames: 3, droppedFrames: 2 });
  });

  it('productShift is the translation guess: the bergère turned and slid 25 cm between stills aligns', () => {
    const turns = [0, 70, 150, 230], shifts = [[0, 0], [0.2, -0.15], [-0.1, 0.2], [0.15, 0.1]] as const;
    const capture = syntheticCapture({
      boxes: [], eyes: turns.map(() => FRONT), target: { x: 0, y: 0.45, z: -2 },
      scenes: turns.map((t, i) => turnBoxes(BERGERE, rad(t), PIVOT).map((b) => ({ ...b, centre: { ...b.centre, x: b.centre.x + shifts[i]![0], z: b.centre.z + shifts[i]![1] } }))),
      fields: turns.map((t, i) => ({ face: faceOf(t), faceConfidence: 0.8, productYaw: rad(t), productShift: [shifts[i]![0], shifts[i]![1]] as [number, number] })),
      box: { ...BOX, size: BERGERE_SIZE }, templateId: 'armchair', declared: BERGERE_SIZE, depthScale: 2,
    });
    const fusion = fusionOf(capture);
    expect(fusion.dropped).toEqual([]);
    for (const f of fusion.aligned) {
      const e = poseError(f.pose, turns[f.position]!, { w: W / 2, d: D / 2 }, { x: shifts[f.position]![0], z: shifts[f.position]![1] });
      expect(e.yawError).toBeLessThan(2);
      expect(e.miss).toBeLessThan(0.02);
    }
  });

  it('a 180°-symmetric box turned 0/90/180/270: labels choose its front; without labels verified priors preserve its size', () => {
    const turns = [0, 90, 180, 270];
    const labelled = fusionOf(turned({ product: [CABINET], size: CABINET_SIZE, turns }));
    expect(labelled.dropped).toEqual([]);
    expect(labelled.aligned.filter((f) => f.alignment?.ambiguous).length).toBeGreaterThan(0);
    for (const f of labelled.aligned) expect(poseError(f.pose, turns[f.position]!, { w: 0.4, d: 0.2 }).yawError).toBeLessThan(2);
    const bare = fusionOf(turned({ product: [CABINET], size: CABINET_SIZE, turns, fields: false }));
    expect(bare.dropped).toEqual([]);
    expect(bare.aligned.slice(1).every((f) => f.alignment?.frontUnknown)).toBe(true);
    for (const f of bare.aligned) expect(poseError(f.pose, turns[f.position]!, { w: 0.4, d: 0.2 }).miss).toBeLessThan(0.02);
  });
});

describe('OC-12 §21.4: the skeleton of a turned capture', () => {
  it.each([
    ['the cabinet', [CABINET], CABINET_SIZE],
    ['the bergère (armchair template)', BERGERE, BERGERE_SIZE],
  ] as const)('%s turned 0°, 70°, 150°, 230°: done, fitted within 1 cm, 4 frames aligned, none dropped', (_name, product, size) => {
    const capture = turned({ product: [...product], size, yawError: [0, 8, -8, 8], boxShift: 0.03 });
    const run = skeletonResultOf(capture.manifest, bytesOf(capture.files));
    console.info(`[fusion] ${_name}: stage=${run.result.stage} fitted=${JSON.stringify(run.result.fitted)} unseen=[${run.result.unseen.join(',')}] estimated=[${run.result.estimatedSides?.join(',')}] saturated=[${run.report?.boundSaturated.join(',')}] rms=${run.report?.residualRms}`);
    expect(run.result).toMatchObject({ stage: 'done', templateMatch: true, alignedFrames: 4, droppedFrames: 0 });
    expect(Math.abs(run.result.fitted!.width - size.width)).toBeLessThan(0.01);
    expect(Math.abs(run.result.fitted!.depth - size.depth)).toBeLessThan(0.01);
    expect(Math.abs(run.result.fitted!.height - size.height)).toBeLessThan(0.01);
    // Every horizontal side was in front of the phone once: none is unseen or only estimated.
    for (const side of ['front', 'back', 'left', 'right', 'top'] as const) expect([...run.result.unseen, ...(run.result.estimatedSides ?? [])]).not.toContain(side);
    expect(skeletonResultValue(JSON.parse(JSON.stringify(run.result)))).toEqual(run.result);
  });

  it('without face labels the front is the first still\'s, not the cameras\' sum: the bergère fits with its back at the back', () => {
    const capture = turned({ product: BERGERE, size: BERGERE_SIZE, fields: false });
    const run = skeletonResultOf(capture.manifest, bytesOf(capture.files));
    console.info(`[fusion] bergère without labels: stage=${run.result.stage} rms=${run.report?.residualRms} params=${JSON.stringify(run.report?.params)}`);
    expect(run.result).toMatchObject({ stage: 'done', templateMatch: true, estimatedSides: [] });
    // A front taken for the back would put the 16 cm back slab where the cushion is: a large residual and a wrong back.
    expect(run.report!.residualRms!).toBeLessThan(0.006);
    expect(Math.abs(run.report!.params.backThickness! - 0.16)).toBeLessThan(0.02);
    expect(Math.abs(run.report!.params.armHeight! - 0.64)).toBeLessThan(0.01);
  });

  it('a still of another object is left out: 4 aligned, 1 dropped, done; its (wrong) label does not count', () => {
    const bed: SceneBox = { centre: { x: 3, y: 0.25, z: -2.5 }, size: { w: 1.8, h: 0.5, d: 0.9 }, yaw: 0.3 };
    const base = turned({ product: [CABINET], size: CABINET_SIZE, extra: [bed] });
    const other = syntheticCapture({
      boxes: [CABINET, bed], eyes: [{ x: 2.4, y: 1.5, z: -0.8 }], target: bed.centre, declared: CABINET_SIZE, depthScale: 2,
      fields: [{ face: 'left', faceConfidence: 0.95 }],
    });
    const frames: CaptureFrame[] = [...base.manifest.frames.slice(0, 2), { ...other.manifest.frames[0]!, index: 2, image: { ...other.manifest.frames[0]!.image, file: '002.jpg' }, depth: { ...other.manifest.frames[0]!.depth!, file: '002.depth' } },
      ...base.manifest.frames.slice(2).map((f, i) => ({ ...f, index: 3 + i, image: { ...f.image, file: `00${3 + i}.jpg` }, depth: { ...f.depth!, file: `00${3 + i}.depth` } }))];
    const files = new Map([['000.depth', base.files.get('000.depth')!], ['001.depth', base.files.get('001.depth')!], ['002.depth', other.files.get('000.depth')!], ['003.depth', base.files.get('002.depth')!], ['004.depth', base.files.get('003.depth')!]]);
    const run = skeletonResultOf({ ...base.manifest, frames }, bytesOf(files));
    console.info(`[fusion] another object: dropped ${JSON.stringify(run.fusion?.dropped.map((d) => ({ position: d.position, consistent: d.alignment?.consistent, violations: d.alignment?.violations })))}`);
    expect(run.result).toMatchObject({ stage: 'done', alignedFrames: 4, droppedFrames: 1 });
    expect(run.fusion!.dropped.map((d) => d.position)).toEqual([2]);
    expect(Math.abs(run.result.fitted!.width - 0.8)).toBeLessThan(0.01);
  });

  it('a still of a different object standing where the product stood (a bench 1.4 × 0.6 m, with a productYaw) is left out', () => {
    const bench: SceneBox = { centre: { x: 0, y: 0.25, z: -2 }, size: { w: 1.4, h: 0.5, d: 0.6 }, yaw: 0 };
    const capture = turned({ product: [CABINET], size: CABINET_SIZE, turns: [0, 70, 150, 230, 300] });
    const swapped = syntheticCapture({ boxes: [], eyes: [FRONT], target: { x: 0, y: 0.45, z: -2 }, scenes: [turnBoxes([bench], rad(300), PIVOT)], declared: null, depthScale: 2 });
    capture.files.set('004.depth', swapped.files.get('000.depth')!);
    const fusion = fusionOf(capture);
    const dropped = fusion.dropped.find((d) => d.position === 4);
    console.info(`[fusion] a bench in the product's place: dropped ${JSON.stringify(fusion.dropped.map((d) => ({ position: d.position, consistent: d.alignment?.consistent, violations: d.alignment?.violations })))}`);
    expect(dropped).toBeDefined();
    expect(fusion.aligned.map((f) => f.position)).toEqual([0, 1, 2, 3]);
  });

  it('fewer than 3 aligned view frames: failed at measured, with the counts and a reason', () => {
    // Two stills of the cabinet, then two of a bench put where it stood (the yaw tracked): only 2 align.
    const bench: SceneBox = { centre: { x: 0, y: 0.25, z: -2 }, size: { w: 1.4, h: 0.5, d: 0.6 }, yaw: 0 };
    const capture = turned({ product: [CABINET], size: CABINET_SIZE });
    for (const [i, t] of [[2, 150], [3, 230]] as const) {
      capture.files.set(`00${i}.depth`, syntheticCapture({ boxes: [], eyes: [FRONT], target: { x: 0, y: 0.45, z: -2 }, scenes: [turnBoxes([bench], rad(t), PIVOT)], declared: null, depthScale: 2 }).files.get('000.depth')!);
    }
    const run = skeletonResultOf(capture.manifest, bytesOf(capture.files));
    expect(run.result).toMatchObject({ stage: 'failed', failedAt: 'measured', failedReason: 'too_few_aligned', fitted: null });
    expect(run.result).toMatchObject({ alignedFrames: 2, droppedFrames: 2 });
    expect(run.reason).toMatch(/view frames aligned, 3 needed/);
    expect(skeletonResultValue(run.result)).toEqual(run.result);
  });

  it('the core output of the turned cabinet equals the committed fixture the phone parses (skeleton-result.synthetic-turned.json)', () => {
    const capture = turned({ product: [CABINET], size: CABINET_SIZE });
    const result = skeletonResultOf(capture.manifest, bytesOf(capture.files)).result;
    const round = (value: unknown): unknown => JSON.parse(JSON.stringify(value, (_k, v: unknown) => (typeof v === 'number' ? Math.round(v * 1e6) / 1e6 : v)));
    expect(round(result)).toEqual(turnedFixture);
  });
});

describe('OC-12 §22.3 W1.5: droppedSides, the sides a left-out still shows (shot, not measured)', () => {
  /**
   * The cabinet turned in front of the phone; the still at `drop` is left out at the gate. As in device test 4 the AI
   * names that still's face (here at `confidence`), but its depth does not agree with the aligned stills: a bench stands
   * where the cabinet stood (the synthetic stand-in for a back view that shares too little with the first still).
   */
  function droppedAt(turns: number[], drop: number, label: { face?: FrameFields['face']; confidence: number; sharpness?: number }) {
    const capture = syntheticCapture({
      boxes: [], eyes: turns.map(() => FRONT), target: { x: 0, y: 0.45, z: -2 },
      scenes: turns.map((t) => turnBoxes([CABINET], rad(t), PIVOT)),
      fields: turns.map((t, i) => ({ face: i === drop ? label.face ?? faceOf(t) : faceOf(t), faceConfidence: i === drop ? label.confidence : 0.8, productYaw: rad(t) })),
      box: BOX, declared: CABINET_SIZE, captureMode: 'turn', depthScale: 2,
    });
    const bench: SceneBox = { centre: { x: 0, y: 0.25, z: -2 }, size: { w: 1.4, h: 0.5, d: 0.6 }, yaw: 0 };
    capture.files.set(`00${drop}.depth`, syntheticCapture({ boxes: [], eyes: [FRONT], target: { x: 0, y: 0.45, z: -2 }, scenes: [turnBoxes([bench], rad(turns[drop]!), PIVOT)], declared: null, depthScale: 2 }).files.get('000.depth')!);
    if (label.sharpness !== undefined) capture.manifest.frames[drop]!.sharpness = label.sharpness;
    const run = skeletonResultOf(capture.manifest, bytesOf(capture.files));
    console.info(`[fusion] droppedSides ${JSON.stringify(turns)} drop ${drop} ${JSON.stringify(label)}: unseen=[${run.result.unseen.join(',')}] dropped=${JSON.stringify(run.fusion?.dropped.map((d) => [d.position, d.reason]))} droppedSides=${JSON.stringify(run.result.droppedSides)}`);
    // Not vacuous: the run is done, the still was left out at the gate and only it, and the result passes the reader.
    expect(run.result).toMatchObject({ stage: 'done', templateMatch: true, alignedFrames: turns.length - 1, droppedFrames: 1 });
    expect(run.fusion!.dropped.map((d) => [d.position, d.reason])).toEqual([[drop, 'gate']]);
    expect(skeletonResultValue(JSON.parse(JSON.stringify(run.result)))).toEqual(run.result);
    return run.result;
  }

  it('the back still (AI back at 0.95) left out at the gate: back is unseen and in droppedSides', () => {
    const result = droppedAt([0, 50, 180, 310], 2, { confidence: 0.95 });
    expect(result.unseen).toContain('back');
    expect(result.droppedSides).toEqual(['back']);
    expect(result.estimatedSides).toEqual([]);
  });

  it('a label at exactly 0.9 counts', () => {
    expect(droppedAt([0, 50, 180, 310], 2, { confidence: 0.9 }).droppedSides).toEqual(['back']);
  });

  it.each([0.89, 0.6])('a label under 0.9 (%s) does not count: back stays unseen, the key is absent', (confidence) => {
    const result = droppedAt([0, 50, 180, 310], 2, { confidence });
    expect(result.unseen).toContain('back');
    expect(result).not.toHaveProperty('droppedSides');
  });

  it('a still that was not sharp does not count', () => {
    const result = droppedAt([0, 50, 180, 310], 2, { confidence: 0.95, sharpness: 99 });
    expect(result.unseen).toContain('back');
    expect(result).not.toHaveProperty('droppedSides');
  });

  it.each([
    ['right', [0, 60, 180, 270]],
    ['left', [0, 300, 180, 90]],
  ] as const)('a left-out still labelled %s (0.95) does not count in wave 1: the side stays unseen, the key is absent', (face, turns) => {
    const result = droppedAt([...turns], 3, { face, confidence: 0.95 });
    expect(result.unseen).toContain(face);
    expect(result).not.toHaveProperty('droppedSides');
  });

  it('a left-out still whose label names a side that is not unseen does not count', () => {
    // The back still is left out but labelled front: the front is measured, so nothing is listed.
    const result = droppedAt([0, 50, 180, 310], 2, { face: 'front', confidence: 0.95 });
    expect(result.unseen).not.toContain('front');
    expect(result).not.toHaveProperty('droppedSides');
  });
});

describe('OC-12 §22.8 P2.2: the front from depth (the backrest normal signed towards the seat)', () => {
  /** A four-leg chair of boxes, its front towards +z: legs to 44 cm, seat 44–48 cm, a 3 cm backrest at the back to 98 cm. */
  const CW = 0.46, CD = 0.46;
  const CHAIR: SceneBox[] = [
    ...[-1, 1].flatMap((sx) => [-1, 1].map((sz): SceneBox => ({ centre: { x: sx * (CW / 2 - 0.03), y: 0.22, z: -2 + sz * (CD / 2 - 0.03) }, size: { w: 0.04, h: 0.44, d: 0.04 }, yaw: 0 }))),
    { centre: { x: 0, y: 0.46, z: -2 }, size: { w: CW, h: 0.04, d: CD }, yaw: 0 },
    { centre: { x: 0, y: 0.73, z: -2 - CD / 2 + 0.015 }, size: { w: CW, h: 0.5, d: 0.03 }, yaw: 0 },
  ];
  const CHAIR_SIZE = { width: CW, depth: CD, height: 0.98 };
  /** The reference still shows the product already turned by `start`° (its back half to the phone); then 70° steps. */
  const capture = (product: SceneBox[], size: typeof CABINET_SIZE, templateId: 'armchair' | 'four_leg_chair' | 'box_cabinet', start: number, label: (turnDeg: number) => FrameFields['face']) => {
    const turns = [0, 70, 140, 210].map((t) => start + t);
    return syntheticCapture({
      boxes: [], eyes: turns.map(() => FRONT), target: { x: 0, y: 0.45, z: -2 },
      scenes: turns.map((t) => turnBoxes(product, rad(t), PIVOT)),
      fields: turns.map((t) => ({ face: label(t), faceConfidence: 0.9, productYaw: rad(t - start) })),
      box: { ...BOX, size }, templateId, declared: size, depthScale: 2,
    });
  };
  // The AI wrong on every still: it calls each view as if the product had not been turned before the first still.
  const wrong = (t: number) => faceOf(t - 135);

  it.each([
    ['the bergère (armchair)', BERGERE, BERGERE_SIZE, 'armchair'],
    ['a four-leg chair', CHAIR, CHAIR_SIZE, 'four_leg_chair'],
  ] as const)('%s turned 135° with wrong labels: depth gives the right front and is used', (_name, product, size, templateId) => {
    const run = skeletonResultOf(capture([...product], size, templateId, 135, wrong).manifest, bytesOf(capture([...product], size, templateId, 135, wrong).files));
    console.info(`[front] ${_name} at 135°, wrong labels: ${JSON.stringify(run.front)} stage=${run.result.stage} rms=${run.report?.residualRms}`);
    expect(run.result.stage).toBe('done');
    expect(run.front).toMatchObject({ source: 'depth' });
    // The product's front in the reference placement is R_y(135°)·(+z): an R_y angle of 135°.
    expect(Math.abs(wrapDeg(run.front!.depthDeg! - 135))).toBeLessThan(10);
    expect(run.front!.disagreeDeg!).toBeGreaterThan(45);
    expect(run.fusion!.front).toMatchObject({ source: 'depth' });
  });

  it('the same chair with right labels: they agree with depth, the labels are kept (source ai)', () => {
    const c = capture(CHAIR, CHAIR_SIZE, 'four_leg_chair', 135, faceOf);
    const run = skeletonResultOf(c.manifest, bytesOf(c.files));
    expect(run.front).toMatchObject({ source: 'ai' });
    expect(run.front!.disagreeDeg!).toBeLessThan(45);
    expect(Math.abs(wrapDeg(run.front!.depthDeg! - 135))).toBeLessThan(10);
  });

  it('the bergère with wrong labels fits as with right ones: its back slab at the back', () => {
    const c = capture(BERGERE, BERGERE_SIZE, 'armchair', 135, wrong);
    const run = skeletonResultOf(c.manifest, bytesOf(c.files));
    expect(run.result).toMatchObject({ stage: 'done', templateMatch: true });
    expect(run.report!.residualRms!).toBeLessThan(0.006);
    expect(Math.abs(run.report!.params.backThickness! - 0.16)).toBeLessThan(0.02);
  });

  it('a box cabinet is left alone: no depth front, the labels\' front is used', () => {
    const c = capture([CABINET], CABINET_SIZE, 'box_cabinet', 135, wrong);
    const run = skeletonResultOf(c.manifest, bytesOf(c.files));
    expect(run.front).toMatchObject({ source: 'ai', depth: null, depthDeg: null, disagreeDeg: null });
  });

  it('depthFront: a turned chair\'s own cloud gives its front; a seat hidden (backrest points only) gives none', () => {
    const c = capture(CHAIR, CHAIR_SIZE, 'four_leg_chair', 135, faceOf);
    const fusion = fusionOf(c);
    const points = fusion.aligned.flatMap((f) => f.points);
    const front = depthFront(points, fusion.floor)!;
    expect(front.method).toBe('pca');
    expect(Math.abs(wrapDeg(deg(Math.atan2(front.x, front.z)) - 135))).toBeLessThan(10);
    const tall = points.filter((p) => p.y - fusion.floor > 0.62 * 0.98 || p.y - fusion.floor < 0.25);
    expect(depthFront(tall, fusion.floor)).toBeNull();
    expect(depthFront([], 0)).toBeNull();
  });
});

describe('OC-12 §22.10 fixes 1 and 2: turn-mode seeds from the faces and the depth front; the fused floor against box.floorY', () => {
  /** A four-leg chair of boxes (not t4/t5), its front towards +z: legs to 44 cm, seat 44–48 cm, a 3 cm backrest to 98 cm. */
  const CW = 0.46, CD = 0.48;
  const CHAIR: SceneBox[] = [
    ...[-1, 1].flatMap((sx) => [-1, 1].map((sz): SceneBox => ({ centre: { x: sx * (CW / 2 - 0.03), y: 0.22, z: -2 + sz * (CD / 2 - 0.03) }, size: { w: 0.04, h: 0.44, d: 0.04 }, yaw: 0 }))),
    { centre: { x: 0, y: 0.46, z: -2 }, size: { w: CW, h: 0.04, d: CD }, yaw: 0 },
    { centre: { x: 0, y: 0.73, z: -2 - CD / 2 + 0.015 }, size: { w: CW, h: 0.5, d: 0.03 }, yaw: 0 },
  ];
  const CHAIR_SIZE = { width: CW, depth: CD, height: 0.98 };
  // Turned 0, 70, 140, 210 and 290°: every label is one of four sides, so the true turn is up to 40° from it.
  const TURNS = [0, 70, 140, 210, 290];
  const chairCapture = (yawError: number[], templateId: 'four_leg_chair' | 'box_cabinet' = 'four_leg_chair', labels: boolean | ((turnDeg: number) => FrameFields['face']) = true) => syntheticCapture({
    boxes: [], eyes: TURNS.map(() => FRONT), target: { x: 0, y: 0.45, z: -2 },
    scenes: TURNS.map((t) => turnBoxes(CHAIR, rad(t), PIVOT)),
    fields: TURNS.map((t, i) => ({ ...(labels ? { face: (labels === true ? faceOf : labels)(t), faceConfidence: 0.9 } : {}), productYaw: rad(t + yawError[i]!) })),
    box: { ...BOX, size: CHAIR_SIZE }, templateId, declared: CHAIR_SIZE, depthScale: 2,
  });
  // The phone's yaw off by 60–100° (a lost tracker) on every turned still.
  const WRONG = [0, 80, -90, 100, -60];

  it('a turned chair whose phone poses are wrong but whose faces are right aligns all frames within 3°', () => {
    const fusion = fusionOf(chairCapture(WRONG));
    console.info(`[seed] wrong phone, right faces: ${JSON.stringify(fusion.frames.map((f) => [f.position, f.status, f.candidate ?? '-', f.consistent ?? '-', f.violations ?? '-']))}`);
    expect(fusion.dropped).toEqual([]);
    for (const f of fusion.aligned) expect(poseError(f.pose, TURNS[f.position]!, { w: CW / 2, d: CD / 2 }).yawError).toBeLessThan(3);
  });

  it('without labels the chair\'s depth front seeds the turn: the frames whose own view shows backrest and seat align', () => {
    const fusion = fusionOf(chairCapture(WRONG, 'four_leg_chair', false));
    console.info(`[seed] wrong phone, no labels: ${JSON.stringify(fusion.frames.map((f) => [f.position, f.status, f.candidate ?? '-', f.consistent ?? '-', f.violations ?? '-']))}`);
    expect(fusion.aligned.map((f) => f.position)).toEqual([0, 1, 2, 3, 4]);
    expect(fusion.aligned.some((f) => f.alignment?.candidate === 'depth')).toBe(true);
    for (const f of fusion.aligned) expect(poseError(f.pose, TURNS[f.position]!, { w: CW / 2, d: CD / 2 }).yawError).toBeLessThan(3);
  });

  it.each([
    // The AI wrong on every still, as if the chair had been turned 135° less (§22.8).
    ['shifted 135°', (t: number) => faceOf(t - 135)],
    // The same side named on every still but the first (as on device test 3, §22.1: `left` on all side views).
    ['one side for all', (t: number): FrameFields['face'] => (t === 0 ? 'front' : 'left')],
  ] as const)('wrong labels (%s) and wrong phone poses: the seeds accept no false pose (an aligned frame is within 3° of its turn)', (_name, label) => {
    // The phone's yaw 60–100° off on every turned still.
    const fusion = fusionOf(chairCapture(WRONG, 'four_leg_chair', label));
    console.info(`[seed] wrong phone, wrong faces (${_name}): ${JSON.stringify(fusion.frames.map((f) => [f.position, f.status, f.candidate ?? '-', f.consistent ?? '-', f.violations ?? '-']))}`);
    expect(fusion.aligned.length).toBeGreaterThan(1);
    for (const f of fusion.aligned) expect(poseError(f.pose, TURNS[f.position]!, { w: CW / 2, d: CD / 2 }).yawError).toBeLessThan(3);
  });

  it('the gate is unchanged: a seed only adds a start, so a box cabinet (no depth front) gets no depth candidate', () => {
    // A real cabinet whose phone poses are wrong: the label seeds align every frame, none from depth.
    const fusion = fusionOf(turned({ product: [CABINET], size: CABINET_SIZE, yawError: [0, 80, -90, 60] }));
    expect(fusion.aligned.map((f) => f.position)).toEqual([0, 1, 2, 3]);
    expect(fusion.aligned.every((f) => f.alignment?.candidate !== 'depth')).toBe(true);
    for (const f of fusion.aligned) expect(poseError(f.pose, TURNS_DEG[f.position]!, { w: 0.4, d: 0.2 }).yawError).toBeLessThan(3);
  });

  it('B1: a box floor 1.6 cm below the fused floor leaves the clip\'s seed where it was: the same parts, points and poses', () => {
    // A chair-like product of two parts apart in depth: a seat block whose rear top edge is 8 mm below the box's mid
    // height, and a detached backrest 16 cm behind it. The seed (the box centre at mid height) sees the backrest over the
    // seat's edge; 1.6 cm lower it would see the seat, another component.
    const h = 0.9;
    const product: SceneBox[] = [
      { centre: { x: 0, y: (h / 2 - 0.008) / 2, z: -1.9 }, size: { w: 0.44, h: h / 2 - 0.008, d: 0.2 }, yaw: 0 },
      { centre: { x: 0, y: h / 2, z: -2.18 }, size: { w: 0.5, h, d: 0.04 }, yaw: 0 },
    ];
    const capture = turned({ product, size: { width: 0.5, depth: 0.5, height: h }, turns: [0, 10, 20] });
    const entries = captureDepthFrames(capture.manifest, bytesOf(capture.files));
    const input = fusionInputOf(capture.manifest, entries);
    const fused = fuseFrames(input.frames, input.pivot, input.options);
    const low = fuseFrames(input.frames, input.pivot, { ...input.options, floorY: fused.floorFused - 0.016 });
    console.info(`[b1] fused ${JSON.stringify(fused.frames.map((f) => [f.position, f.status, f.points]))} low ${JSON.stringify(low.frames.map((f) => [f.position, f.status, f.points]))}`);
    expect(low.floorSource).toBe('box');
    // The seed's component is the backrest (every reference point behind the seat); the old clip, 1.6 cm lower, took the
    // seat (3134 points against 4592 in the reference still).
    const ref = fused.aligned[0]!.points;
    expect(ref.length).toBeGreaterThan(1000);
    expect(ref.every((p) => p.z < -2.1)).toBe(true);
    expect(low.frames.map((f) => [f.position, f.status, f.points])).toEqual(fused.frames.map((f) => [f.position, f.status, f.points]));
    expect(low.aligned.map((f) => f.pose)).toEqual(fused.aligned.map((f) => f.pose));
  });

  it('fix 2: a box floor 2 cm below the fused floor is used for heights; the clip stays above the higher floor', () => {
    const capture = turned({ product: [CABINET], size: CABINET_SIZE });
    const entries = captureDepthFrames(capture.manifest, bytesOf(capture.files));
    const input = fusionInputOf(capture.manifest, entries);
    expect(input.options.floorY).toBe(0);
    const agree = fuseFrames(input.frames, input.pivot, input.options);
    expect(agree.floorSource).toBe('fused');
    expect(agree.floor).toBe(agree.floorFused);
    const low = fuseFrames(input.frames, input.pivot, { ...input.options, floorY: agree.floorFused - 0.02 });
    expect(low).toMatchObject({ floorSource: 'box', floor: agree.floorFused - 0.02 });
    expect(low.floorFused).toBe(agree.floorFused);
    // No floor point enters: every product point is above the higher floor plus the clearance, as with the fused floor.
    const lowest = Math.min(...low.aligned.flatMap((f) => f.points.map((p) => p.y)));
    expect(lowest).toBeGreaterThan(agree.floorFused + 0.01);
    expect(low.aligned.flatMap((f) => f.points).length).toBe(agree.aligned.flatMap((f) => f.points).length);
    // Within the tolerance the fused floor stays.
    expect(fuseFrames(input.frames, input.pivot, { ...input.options, floorY: agree.floorFused + 0.008 }).floorSource).toBe('fused');
    // A box floor 2 cm above: the heights from it, the clip above it.
    const high = fuseFrames(input.frames, input.pivot, { ...input.options, floorY: agree.floorFused + 0.02 });
    expect(high.floorSource).toBe('box');
    expect(Math.min(...high.aligned.flatMap((f) => f.points.map((p) => p.y)))).toBeGreaterThan(agree.floorFused + 0.03);
  });
});
