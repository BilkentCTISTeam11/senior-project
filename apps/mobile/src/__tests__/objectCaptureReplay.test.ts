/**
 * OC-12 §23 replay gate harness (apps/mobile/scripts/replay-capture.ts) on small synthetic captures only: poses are made
 * from azimuth / elevation / distance about a synthetic box; no device data, no image, no network.
 */
import {
  nextFromReason, p1bTapModel, parseCapture, replay, T5_TRUTH_TURN_DEG, type ReplayAi, type ReplayCapture, type ReplayStill,
} from '../../scripts/replay-capture';
import { GuidedController } from '../objectCapture/guidedController';

const original = GuidedController.prototype.onAction;

jest.mock('expo', () => ({ requireOptionalNativeModule: jest.fn(() => null) }));
jest.mock('../auth/session', () => ({ useSession: { getState: () => ({ getValidAccessToken: async () => null }) } }));

const CENTRE: [number, number, number] = [0, 0.5, 0];
const BOX = { centre: CENTRE, size: { width: 0.5, depth: 0.5, height: 1 }, yaw: 0, floorY: 0, source: 'confirmed' as const };

/** A camera-to-world transform (column-major) at a pose about the box, looking at its centre. */
function transformAt(azimuth: number, elevation: number, distance: number): number[] {
  const r = Math.PI / 180;
  const p = [Math.sin(azimuth * r) * Math.cos(elevation * r), Math.sin(elevation * r), Math.cos(azimuth * r) * Math.cos(elevation * r)];
  const cam = CENTRE.map((c, i) => c + distance * p[i]!);
  const back = p; // the camera's +z points away from the centre (it looks along -z)
  const up = [0, 1, 0];
  const cross = (a: number[], b: number[]) => [a[1]! * b[2]! - a[2]! * b[1]!, a[2]! * b[0]! - a[0]! * b[2]!, a[0]! * b[1]! - a[1]! * b[0]!];
  const norm = (v: number[]) => { const n = Math.hypot(...v); return v.map((x) => x / n); };
  const right = norm(cross(up, back));
  const camUp = cross(back, right);
  return [...right, 0, ...camUp, 0, ...back, 0, ...cam, 1];
}

const answer = (face: Exclude<ReplayAi & { kind: 'answer' }, never>['face'], confidence = 0.9): ReplayAi =>
  ({ kind: 'answer', face, faceYawDeg: 0, faceConfidence: confidence, partsSeen: ['back', 'seat', 'leg'], reason: null });

function still(index: number, azimuth: number, elevation: number, distance: number, ai: ReplayAi | null): ReplayStill {
  return { index, timeMs: 10_000 + index * 5_000, recordedAuto: true, recordedTarget: 'side', recordedStep: null, transform: transformAt(azimuth, elevation, distance),
    mask: true, maskMargin: 0.1, sharpness: 500, ambientIntensity: null, exposureDurationS: null, turn: null, liveTurn: null, ai };
}

function captureOf(stills: ReplayStill[]): ReplayCapture {
  return { captureId: 'synthetic', box: BOX, againstWall: false, bottomVisible: true, templateId: 'four_leg_chair', turnMode: 'walk', modeChoiceAfter: 0,
    recognise: { template: 'four_leg_chair', parts: ['back', 'seat', 'leg'], confidence: 0.9,
      faces: [{ face: 'front', faceYawDeg: 0, faceConfidence: 0.9 }, { face: 'front', faceYawDeg: -45, faceConfidence: 0.7 }] },
    stills };
}

const status = (report: Awaited<ReturnType<typeof replay>>) => Object.fromEntries(report.criteria.map((c) => [c.id, c.pass]));

describe('OC-14 template optional: a no-template capture replays on the generic loop', () => {
  const around = () => [still(0, 0, 15, 1.4, null), still(1, -45, 20, 1.4, null), still(2, 90, 10, 1.4, answer('right')),
    still(3, 180, 15, 1.4, answer('back')), still(4, 0, 55, 1.2, answer('top')), still(5, 0, -20, 1.0, answer('front', 0.5))];
  it.each([
    ['the AI\'s "none"', { recognise: { template: 'none' as const, parts: [], confidence: 0.9, faces: [{ face: 'front' as const, faceYawDeg: 0, faceConfidence: 0.9 },
      { face: 'front' as const, faceYawDeg: -45, faceConfidence: 0.7 }] } }],
    ['a templateNone manifest with no name answer (the chips)', { recognise: null, templateNone: true }],
  ])('%s: never the placeholder\'s template, and the coverage is done', async (_name, patch) => {
    const choices: string[] = [];
    const spy = jest.spyOn(GuidedController.prototype, 'onAction').mockImplementation(function (this: GuidedController, ...args) {
      const [action, detail] = args;
      if (action === 'choice' && detail?.id) choices.push(detail.id);
      return original.apply(this, args);
    });
    const report = await replay({ ...captureOf(around()), ...patch });
    spy.mockRestore();
    expect(choices.filter((id) => id.startsWith('template:') && id !== 'template:none')).toEqual([]);
    expect(report.doneAt).not.toBeNull();
  });
});

describe('OC-12 replay gate harness (synthetic)', () => {
  it('passes a clean walk-round capture: every side once, top and bottom credited, done at the bottom still', async () => {
    // The three-quarter opening (-45°, 20°) also shows the front and the left (the 50° cone), so the left is never asked.
    const report = await replay(captureOf([
      still(0, 0, 15, 1.4, null), still(1, -45, 20, 1.4, null), still(2, 90, 10, 1.4, answer('right')), still(3, 180, 15, 1.4, answer('back')),
      still(4, 0, 55, 1.2, answer('top')), still(5, 0, -20, 1.0, answer('front', 0.5)),
    ]));
    expect(status(report)).toEqual({ top: true, bottom: true, asks: true, done: true, fairAsks: true, fairDone: true, self: true, p1b: null });
    expect(report.rows.map((r) => [r.shotFor, r.fired, r.requestAfter])).toEqual([
      ['front', 'auto', 'three_quarter'], ['three_quarter', 'auto', 'right'], ['right', 'auto', 'back'], ['back', 'auto', 'top'], ['top', 'auto', 'bottom'],
      ['bottom', 'auto', null],
    ]);
    expect(report.rows.find((r) => r.topCredited)?.index).toBe(4);
    expect(report.rows.find((r) => r.bottomCredited)?.index).toBe(5);
    expect(report.doneAt).toBe(5);
    expect(report.endReason).toBe('done');
    expect(report.selfRequests).toEqual([]);
    expect(Math.max(...Object.values(report.shotsPerRequest))).toBe(1);
    // Every still stood where its request wanted it: the auto-shutter took them all.
    expect(report.pressed).toEqual([]);
  });

  it('fails a capture that repeats the top from just under the top threshold (device test 5 pattern)', async () => {
    const report = await replay(captureOf([
      still(0, 0, 15, 1.4, null), still(1, -45, 20, 1.4, null), still(2, 90, 10, 1.4, answer('right')), still(3, 180, 15, 1.4, answer('back')),
      still(4, -90, 10, 1.4, answer('left')), still(5, 0, 48, 1.2, answer('back')), still(6, 3, 48, 1.2, answer('back')), still(7, -3, 49, 1.2, answer('back')),
      still(8, 0, 49, 1.2, answer('back')),
    ]));
    const c = status(report);
    expect(c.top).toBe(false);
    expect(c.bottom).toBe(false);
    expect(c.done).toBe(false);
    expect(report.criteria.find((x) => x.id === 'top')!.value).toMatch(/^never credited by the controller/);
    // The asks criterion follows the shots per request, whatever the controller's drop policy (it changes in P1 follow-ups).
    const max = Math.max(...Object.values(report.shotsPerRequest));
    expect(c.asks).toBe(max <= 2);
    expect(report.shotsPerRequest.top).toBeGreaterThanOrEqual(1);
    // None of the 48–49° stills stands on the top's target (the one predicate wants 50° and up).
    expect(report.onTargetPerRequest.top ?? 0).toBe(0);
  });

  it('review I7: an earlier still that credited nothing never holds the auto-shutter at its pose', async () => {
    // Still 2 is shot for the left with its mask out of the frame (a miss, no side credited); the left is asked once more at
    // the end (still 7) and the vendor stands exactly where still 2 was: still 2 showed nothing, so the pose is new and fires.
    const unmasked = { ...still(2, -90, 10, 1.4, null), mask: false };
    const report = await replay(captureOf([
      still(0, 0, 15, 1.4, null), still(1, -45, 30, 1.4, null), unmasked, still(3, 180, 15, 1.4, answer('back')), still(4, 90, 10, 1.4, answer('right')),
      still(5, 0, 55, 1.2, answer('top')), still(6, 0, -20, 1.0, answer('front', 0.5)), still(7, -90, 10, 1.4, answer('left')),
    ]));
    expect(report.rows.map((r) => r.shotFor)).toEqual(['front', 'three_quarter', 'left', 'back', 'right', 'top', 'bottom', 'left']);
    expect(report.noveltyBlocked).toEqual([]);
    expect(report.rows[7]!.fired).toBe('auto');
    expect(report.shotsPerRequest.left).toBe(2);
    expect(report.doneAt).toBe(7);
    expect(status(report)).toMatchObject({ asks: true, done: true, self: true });
  });

  it('parses a session: still lines to frames, the turn in degrees to radians, the AI answer and NO_MASK', () => {
    const frame = (index: number) => ({ index, transform: transformAt(0, 15, 1.4), productShift: [0.01, 0.02], sharpness: 500, target: 'front' });
    const manifest = JSON.stringify({ captureId: 'c1', createdAt: '2026-01-01T10:00:00.000Z', againstWall: false, bottomVisible: true, templateId: 'four_leg_chair',
      captureMode: 'turn', box: { ...BOX, centre: [...CENTRE] }, frames: [frame(0), frame(1)] });
    const lines = [
      { event: 'start', t: '2026-01-01T09:00:00.000Z' },
      { event: 'still', outcome: 'stored', frameCount: 9, t: '2026-01-01T09:00:01.000Z' },
      { event: 'start', t: '2026-01-01T10:00:00.500Z' },
      { event: 'prompt', step: 'front', t: '2026-01-01T10:00:01.000Z' },
      { event: 'vision', maskMargin: 0.2, t: '2026-01-01T10:00:01.100Z' },
      { event: 'turnLive', accepted: true, ambiguous: false, yaw: 90, shift: '0.1,0.2', t: '2026-01-01T10:00:01.200Z' },
      { event: 'still', outcome: 'stored', frameCount: 1, auto: true, mask: true, sharpness: 400, turnAccepted: true, turnAmbiguous: false, turnYaw: 90, turnInliers: 0.9,
        turnIterations: 3, turnOutline: 0.8, turnRms: 0.01, target: 'front', t: '2026-01-01T10:00:02.000Z' },
      { event: 'turnMode', turnMode: 'turn', frameCount: 1, t: '2026-01-01T10:00:02.500Z' },
      { event: 'ai', kind: 'guide', ok: true, face: 'left', faceConfidence: 0.8, faceYaw: -90, parts: 'seat,leg', aiReason: 'The underside is missing.', t: '2026-01-01T10:00:03.000Z' },
      { event: 'still', outcome: 'stored', frameCount: 2, auto: false, mask: false, sharpness: 300, target: 'side', t: '2026-01-01T10:00:04.000Z' },
      { event: 'ai', kind: 'guide', ok: false, code: 'NO_MASK', t: '2026-01-01T10:00:04.100Z' },
    ].map((l) => JSON.stringify(l)).join('\n');
    const capture = parseCapture(manifest, lines);
    expect(capture.stills).toHaveLength(2);
    expect(capture.turnMode).toBe('turn');
    expect(capture.modeChoiceAfter).toBe(0);
    const [a, b] = capture.stills;
    expect(a!.recordedStep).toBe('front');
    expect(a!.maskMargin).toBe(0.2);
    expect(a!.turn!.yaw).toBeCloseTo(Math.PI / 2, 6);
    expect(a!.turn!.shiftX).toBe(0.01);
    expect(a!.liveTurn).toEqual({ yaw: Math.PI / 2, shiftX: 0.1, shiftZ: 0.2, accepted: true, ambiguous: false });
    expect(a!.ai).toEqual({ kind: 'answer', face: 'left', faceYawDeg: -90, faceConfidence: 0.8, partsSeen: ['seat', 'leg'], reason: 'The underside is missing.' });
    expect(b!.mask).toBe(false);
    expect(b!.turn).toBeNull();
    expect(b!.ai).toEqual({ kind: 'none', code: 'NO_MASK' });
    expect(() => parseCapture(manifest.replace('"frames":[', '"frames":[{"index":0},'), lines)).toThrow(/stored stills/);
  });

  it('infers next from a reason only for the sensitivity run, and models the P1b taps from the depth truth', () => {
    expect(nextFromReason('The underside of the seat frame is still unphotographed.')).toEqual({ side: 'bottom' });
    expect(nextFromReason('Top view is still missing.')).toEqual({ side: 'top' });
    expect(nextFromReason(null)).toBeNull();
    const model = p1bTapModel({ 0: 0, 1: 92, 2: 178, 3: 100 });
    expect(model.map((m) => m.tap)).toEqual([0, 90, 90, -90]);
    expect(model.map((m) => m.residual)).toEqual([0, 2, -2, 10]);
    // §1: 16 truth stills; 12, 14, 16, 17 and 18 have none.
    expect(Object.keys(T5_TRUTH_TURN_DEG)).toHaveLength(16);
    for (const i of [12, 14, 16, 17, 18]) expect(T5_TRUTH_TURN_DEG[i]).toBeUndefined();
  });
});
