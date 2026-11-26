import { describe, expect, it } from 'vitest';
import { captureDepthFrames, type CaptureFrame } from './capture';
import { applyPose, fuseFrames, type FloorPose } from './fusion';
import { skeletonResultOf, skeletonResultValue } from './skeleton';
import { syntheticCapture, turnBoxes, type FrameFields, type SceneBox } from './__fixtures__/synthetic-capture';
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

function turned(options: { product: SceneBox[]; size: typeof CABINET_SIZE; turns?: number[]; yawError?: number[]; fields?: boolean; productYaw?: boolean; extra?: SceneBox[]; boxShift?: number }) {
  const turns = options.turns ?? TURNS_DEG;
  return syntheticCapture({
    boxes: [], eyes: turns.map(() => FRONT), target: { x: 0, y: 0.45, z: -2 },
    scenes: turns.map((t) => [...turnBoxes(options.product, rad(t), PIVOT), ...(options.extra ?? [])]),
    fields: turns.map((t, i) => ({
      ...(options.fields === false ? {} : { face: faceOf(t), faceConfidence: 0.8 }),
      ...(options.productYaw === false ? {} : { productYaw: rad(t + (options.yawError?.[i] ?? 0)) }),
    })),
    box: { ...BOX, centre: [options.boxShift ?? 0, BOX.centre[1], BOX.centre[2] + (options.boxShift ?? 0)], size: options.size },
    templateId: options.product.length > 1 ? 'armchair' : 'box_cabinet',
    declared: options.size,
    depthScale: 2,
  });
}

/** A pose's error against the turn: the yaw (degrees) and the largest miss (m) over the product's footprint corners. */
function poseError(pose: FloorPose, turnDeg: number, half: { w: number; d: number }) {
  const yawError = Math.abs(wrapDeg(deg(pose.yaw) + turnDeg));
  let miss = 0;
  for (const [sx, sz] of [[0, 0], [1, 1], [1, -1], [-1, 1], [-1, -1]] as const) {
    const local = { x: sx * half.w, z: sz * half.d };
    // The corner where the turned product had it, and where the frame-0 product has it.
    const c = Math.cos(rad(turnDeg)), s = Math.sin(rad(turnDeg));
    const seen = { x: PIVOT.x + local.x * c + local.z * s, z: PIVOT.z - local.x * s + local.z * c };
    const back = applyPose(pose, seen.x, seen.z);
    miss = Math.max(miss, Math.hypot(back.x - (PIVOT.x + local.x), back.z - (PIVOT.z + local.z)));
  }
  return { yawError, miss };
}

function fusionOf(capture: ReturnType<typeof syntheticCapture>) {
  const entries = captureDepthFrames(capture.manifest, bytesOf(capture.files));
  const byIndex = new Map(capture.manifest.frames.map((f) => [f.index, f]));
  return fuseFrames(entries.map((e) => ({ frame: e.frame, productYaw: byIndex.get(e.index)!.productYaw })), { x: capture.manifest.box!.centre[0], z: capture.manifest.box!.centre[2] });
}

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
      console.info(`[fusion] ${_name} turn ${TURNS_DEG[f.position]}°: yaw error ${yawError.toFixed(2)}°, corner miss ${(miss * 1000).toFixed(1)} mm, rms ${f.alignment ? (f.alignment.rms * 1000).toFixed(1) : '-'} mm, inliers ${f.alignment ? (f.alignment.inlierShare * 100).toFixed(0) : '-'} %, ${f.alignment?.iterations ?? 0} iterations`);
      expect(yawError).toBeLessThan(3);
      // §21.8: started at the exact pose the ICP settles 9–13 mm off (the grazing far edge of the top); not 1 cm.
      expect(miss).toBeLessThan(0.015);
    }
  });

  it('the exact phone yaw is kept when the ICP only confirms it (within 1° and 1 cm)', () => {
    const fusion = fusionOf(turned({ product: [CABINET], size: CABINET_SIZE }));
    for (const f of fusion.aligned) expect(Math.abs(wrapDeg(deg(f.pose.yaw) + TURNS_DEG[f.position]!))).toBeLessThan(1e-9);
  });

  it('a frame without a productYaw starts from the previous aligned pose: 10° steps align within 3°; 70° steps do not', () => {
    const small = fusionOf(turned({ product: [CABINET], size: CABINET_SIZE, turns: [0, 10, 20, 30], productYaw: false }));
    expect(small.dropped.map((d) => d.position)).toEqual([]);
    for (const f of small.aligned) expect(poseError(f.pose, [0, 10, 20, 30][f.position]!, { w: 0.4, d: 0.2 }).yawError).toBeLessThan(3);
    const large = fusionOf(turned({ product: [CABINET], size: CABINET_SIZE, productYaw: false }));
    console.info(`[fusion] no productYaw, 70° steps: aligned [${large.aligned.map((f) => f.position).join(',')}], dropped [${large.dropped.map((d) => d.position).join(',')}]`);
    expect(large.aligned.length).toBeLessThan(3);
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
    console.info(`[fusion] another object: dropped ${JSON.stringify(run.fusion?.dropped.map((d) => ({ position: d.position, rms: d.alignment?.rms, inliers: d.alignment?.inlierShare })))}`);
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
    console.info(`[fusion] a bench in the product's place: dropped ${JSON.stringify(fusion.dropped.map((d) => ({ position: d.position, rms: d.alignment?.rms, inliers: d.alignment?.inlierShare })))}`);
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
    expect(run.result).toMatchObject({ stage: 'failed', failedAt: 'measured', fitted: null });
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
