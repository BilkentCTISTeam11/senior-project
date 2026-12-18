import {
  AIM_TOLERANCE_DEG, guide, HOLD_MS, MAX_ANGULAR_RATE_DEG_S, MAX_EXPOSURE_DURATION_S, MAX_MASK_AGE_S, MIN_AMBIENT_INTENSITY,
  MIN_MASK_MARGIN, MIN_SHARPNESS, parseSignals, promptFor, PROMPT_KEYS, shutter, SHUTTER_START, STORED_PAUSE_MS,
  type CaptureSignals, type ShutterState,
} from '../objectCapture/guidance';
import { shotPlan, VIEW_ANGLE_TOLERANCE_DEG, VIEW_DISTANCE_TOLERANCE_M } from '../objectCapture/shotPlan';

const SIZE = { width: 0.5, depth: 0.6, height: 0.8 };
const plan = shotPlan('cantilever_chair');
const front = plan.find((s) => s.id === 'front')!;
const side = plan.find((s) => s.id === 'side')!;
const joint = plan.find((s) => s.id === 'closeup_joint')!;
/** Front view target: distance 1.4 × 0.8 = 1.12 m, azimuth 0, elevation 15. */
const good = (patch: Partial<CaptureSignals> = {}): CaptureSignals => ({
  tracking: 'normal', trackingReason: null, angularRate: 5, ambientIntensity: 900, colorTemperature: 5000,
  exposureDurationS: 0.01, exposureOffsetEV: 0, floorFound: true, productPicked: true, capturing: false, frameCount: 0,
  box: { centre: [0, 0.4, -1], size: SIZE, yaw: 0, floorY: 0, source: 'depth' },
  pose: { azimuth: 0, elevation: 15, distance: 1.12 }, aim: { pitch: 0, yaw: 0 },
  maskCoverage: 0.3, maskMargin: 0.1, maskAgeS: 0.2, sharpness: 400, declaredDifference: null, timestamp: 100, ...patch,
});
const pose = (azimuth: number, elevation: number, distance: number) => ({ pose: { azimuth, elevation, distance } });

describe('guide: the prompt (§12.1.5)', () => {
  it('holds when every gate passes', () => {
    const g = guide(front, good());
    expect(g).toMatchObject({ prompt: 'hold', ready: true });
    expect(Object.values(g.gates).every(Boolean)).toBe(true);
  });

  it.each<[string, Partial<CaptureSignals>, string]>([
    ['tracking is limited', { tracking: 'limited', trackingReason: 'initializing' }, 'tracking'],
    ['tracking is not available', { tracking: 'not_available' }, 'tracking'],
    ['the phone moves too fast for tracking', { tracking: 'limited', trackingReason: 'excessive_motion' }, 'slow_down'],
    ['the room is dark', { ambientIntensity: MIN_AMBIENT_INTENSITY - 1 }, 'more_light'],
    ['the exposure is long', { exposureDurationS: MAX_EXPOSURE_DURATION_S * 2 }, 'more_light'],
    ['no floor yet', { floorFound: false }, 'find_floor'],
    ['no product picked', { productPicked: false }, 'pick_product'],
    ['no box yet', { box: null, pose: null }, 'find_product'],
    ['too near', pose(0, 15, 1.12 - VIEW_DISTANCE_TOLERANCE_M - 0.01), 'back'],
    ['too far', pose(0, 15, 1.12 + VIEW_DISTANCE_TOLERANCE_M + 0.01), 'closer'],
    ['left of the target (walk right)', pose(-VIEW_ANGLE_TOLERANCE_DEG - 1, 15, 1.12), 'right'],
    ['right of the target (walk left)', pose(VIEW_ANGLE_TOLERANCE_DEG + 1, 15, 1.12), 'left'],
    ['too low', pose(0, 15 - VIEW_ANGLE_TOLERANCE_DEG - 1, 1.12), 'higher'],
    ['too high', pose(0, 15 + VIEW_ANGLE_TOLERANCE_DEG + 1, 1.12), 'lower'],
    ['the product above the view', { aim: { pitch: AIM_TOLERANCE_DEG + 1, yaw: 0 } }, 'tilt_up'],
    ['the product below the view', { aim: { pitch: -AIM_TOLERANCE_DEG - 1, yaw: 0 } }, 'tilt_down'],
    ['the product right of the view', { aim: { pitch: 0, yaw: AIM_TOLERANCE_DEG + 1 } }, 'pan_right'],
    ['the product left of the view', { aim: { pitch: 0, yaw: -AIM_TOLERANCE_DEG - 1 } }, 'pan_left'],
    ['no aim', { aim: null }, 'find_product'],
    ['the mask touches an edge', { maskMargin: MIN_MASK_MARGIN / 2 }, 'back'],
    ['a stale mask', { maskAgeS: MAX_MASK_AGE_S + 0.1 }, 'reframe'],
    ['no mask', { maskMargin: null, maskAgeS: null }, 'reframe'],
    ['turning too fast', { angularRate: MAX_ANGULAR_RATE_DEG_S + 1 }, 'steady'],
    ['no angular rate yet', { angularRate: null }, 'steady'],
    ['a blurred frame', { sharpness: MIN_SHARPNESS - 1 }, 'steady'],
    ['no sharpness yet', { sharpness: null }, 'steady'],
    ['a still in flight', { capturing: true }, 'capturing'],
    ['a size 4 % off the typed size', { declaredDifference: { width: 0.04, depth: 0, height: 0, disagrees: true } }, 'size_check'],
  ])('when %s: %s', (_name, patch, prompt) => {
    const g = guide(front, good(patch));
    expect(g.prompt).toBe(prompt);
    expect(g.ready).toBe(false);
  });

  it('checks in priority order: tracking before light before distance before angle before aim before framing', () => {
    const all = good({ tracking: 'limited', ambientIntensity: 10, ...pose(40, 50, 3), aim: { pitch: 30, yaw: 0 }, maskMargin: 0 });
    expect(guide(front, all).prompt).toBe('tracking');
    expect(guide(front, { ...all, tracking: 'normal' }).prompt).toBe('more_light');
    expect(guide(front, { ...all, tracking: 'normal', ambientIntensity: 900 }).prompt).toBe('closer');
    expect(guide(front, { ...all, tracking: 'normal', ambientIntensity: 900, ...pose(40, 50, 1.12) }).prompt).toBe('left');
    expect(guide(front, { ...all, tracking: 'normal', ambientIntensity: 900, ...pose(0, 50, 1.12) }).prompt).toBe('lower');
    expect(guide(front, { ...all, tracking: 'normal', ambientIntensity: 900, ...pose(0, 15, 1.12) }).prompt).toBe('tilt_up');
    expect(guide(front, { ...all, tracking: 'normal', ambientIntensity: 900, ...pose(0, 15, 1.12), aim: { pitch: 0, yaw: 0 } }).prompt).toBe('back');
  });

  it('accepts the size once the vendor answered the question', () => {
    const s = good({ declaredDifference: { width: 0.04, depth: 0, height: 0, disagrees: true } });
    expect(guide(front, s, true)).toMatchObject({ prompt: 'hold', ready: true });
  });

  it('wraps the azimuth: the side view at +90 from -175 is a walk left the short way', () => {
    expect(guide(side, good(pose(-175, 10, 1.12))).prompt).toBe('left');
    expect(guide(side, good(pose(85, 10, 1.12))).prompt).toBe('hold');
  });

  it('accepts the edges of each tolerance', () => {
    expect(guide(front, good(pose(VIEW_ANGLE_TOLERANCE_DEG, 15 + VIEW_ANGLE_TOLERANCE_DEG, 1.12 + VIEW_DISTANCE_TOLERANCE_M - 1e-9))).ready).toBe(true);
    expect(guide(front, good({ angularRate: MAX_ANGULAR_RATE_DEG_S, sharpness: MIN_SHARPNESS, maskMargin: MIN_MASK_MARGIN, maskAgeS: MAX_MASK_AGE_S })).ready).toBe(true);
    expect(guide(front, good({ ambientIntensity: null, exposureDurationS: null })).ready).toBe(true);
  });

  it('a close-up gates on the surface distance only, not the angle, aim or framing', () => {
    // Surface distance = centre distance - min(width, depth) / 2 = d - 0.25.
    const near = good({ ...pose(170, -40, 0.55), aim: { pitch: 50, yaw: 50 }, maskMargin: 0 });
    expect(guide(joint, near)).toMatchObject({ prompt: 'hold', ready: true });
    expect(guide(joint, good({ ...near, ...pose(0, 0, 1.0) })).prompt).toBe('closer');
    expect(guide(joint, good({ ...near, ...pose(0, 0, 0.3) })).prompt).toBe('back');
    expect(guide(joint, good({ ...near, sharpness: 10 })).prompt).toBe('steady');
  });

  it('only ever returns a known key', () => {
    for (const patch of [{}, { tracking: 'limited' as const }, { box: null }, { capturing: true }]) {
      expect(PROMPT_KEYS).toContain(guide(front, good(patch)).prompt);
    }
  });
});

describe('shutter: the auto-shutter state machine (§12.1.6)', () => {
  const signals = (state: ShutterState, ready: boolean, now: number) => shutter(state, { type: 'signals', ready, now });

  it('ready → held for HOLD_MS → capturing (fires once, auto) → stored → after the pause, advance', () => {
    let step = signals(SHUTTER_START, true, 1000);
    expect(step).toMatchObject({ state: { phase: 'holding', since: 1000 }, fire: null, advance: false });
    step = signals(step.state, true, 1000 + HOLD_MS - 1);
    expect(step.fire).toBeNull();
    step = signals(step.state, true, 1000 + HOLD_MS);
    expect(step).toMatchObject({ state: { phase: 'capturing', auto: true }, fire: { auto: true } });
    // In flight: more ready signals never fire again.
    const inFlight = signals(step.state, true, 5000);
    expect(inFlight).toMatchObject({ state: step.state, fire: null });
    step = shutter(step.state, { type: 'stored', now: 5000 });
    expect(step).toMatchObject({ state: { phase: 'stored', since: 5000, auto: true }, fire: null, advance: false });
    expect(signals(step.state, true, 5000 + STORED_PAUSE_MS - 1)).toMatchObject({ advance: false, state: { phase: 'stored' } });
    expect(signals(step.state, true, 5000 + STORED_PAUSE_MS)).toMatchObject({ advance: true, state: { phase: 'ready' }, fire: null });
  });

  it('a gate lost while holding starts the hold again', () => {
    let step = signals(SHUTTER_START, true, 0);
    step = signals(step.state, false, 300);
    expect(step.state.phase).toBe('ready');
    step = signals(step.state, true, 400);
    step = signals(step.state, true, 400 + HOLD_MS - 1);
    expect(step.fire).toBeNull();
    expect(signals(step.state, true, 400 + HOLD_MS).fire).toEqual({ auto: true });
  });

  it('never fires while not ready', () => {
    let state = SHUTTER_START;
    for (let t = 0; t < 10_000; t += 200) {
      const step = signals(state, false, t);
      expect(step.fire).toBeNull();
      state = step.state;
    }
    expect(state.phase).toBe('ready');
  });

  it('the manual shutter skips the hold but never starts a second still', () => {
    const manual = shutter(SHUTTER_START, { type: 'manual', now: 10 });
    expect(manual).toMatchObject({ state: { phase: 'capturing', auto: false }, fire: { auto: false } });
    expect(shutter(manual.state, { type: 'manual', now: 20 })).toMatchObject({ state: manual.state, fire: null });
    const holding = signals(SHUTTER_START, true, 0).state;
    expect(shutter(holding, { type: 'manual', now: 5 }).fire).toEqual({ auto: false });
  });

  it('a failed still goes back to ready without advancing; stray stored/failed events change nothing', () => {
    const capturing = shutter(SHUTTER_START, { type: 'manual', now: 0 }).state;
    expect(shutter(capturing, { type: 'failed', now: 50 })).toMatchObject({ state: { phase: 'ready' }, advance: false, fire: null });
    expect(shutter(SHUTTER_START, { type: 'stored', now: 1 }).state).toBe(SHUTTER_START);
    expect(shutter(SHUTTER_START, { type: 'failed', now: 1 }).state).toBe(SHUTTER_START);
  });

  it('the line says capturing and stored while the shutter is busy', () => {
    const g = guide(front, good());
    expect(promptFor(g, SHUTTER_START)).toBe('hold');
    expect(promptFor(g, { phase: 'capturing', since: 0, auto: true })).toBe('capturing');
    expect(promptFor(g, { phase: 'stored', since: 0, auto: true })).toBe('stored');
  });
});

describe('parseSignals', () => {
  const native = { ...good(), trackingReason: null, box: { ...good().box!, source: 'depth' }, extra: 1 };
  it('keeps a well-formed signal and drops unknown keys', () => {
    const parsed = parseSignals(native);
    // OC-12 §20: a host without the measure lines sends neither their state nor the raw depth size (both null).
    // Device test 2: a host without the lock sends neither the live box nor the camera (both null).
    // OC-12 §21.3: nor the turn mode and the tracked turn.
    expect(parsed).toEqual({ ...good(), measure: null, measuredSize: null, segment: null, liveBox: null, camera: null, turnMode: null, turn: null });
    expect(parsed).not.toHaveProperty('extra');
  });
  it.each<[string, Record<string, unknown>]>([
    ['an unknown tracking state', { tracking: 'great' }],
    ['no timestamp', { timestamp: undefined }],
    ['floorFound as string', { floorFound: 'yes' }],
    ['no capturing flag', { capturing: undefined }],
  ])('refuses %s', (_name, patch) => {
    expect(parseSignals({ ...native, ...patch })).toBeNull();
  });
  it('turns malformed parts into null and a pose without a box into none', () => {
    const parsed = parseSignals({ ...native, angularRate: 'fast', box: { centre: [0, 0], size: SIZE, yaw: 0, floorY: 0 }, aim: { pitch: 'x' }, sharpness: Infinity })!;
    expect(parsed).toMatchObject({ angularRate: null, box: null, pose: null, aim: null, sharpness: null });
    expect(parseSignals(null)).toBeNull();
    expect(parseSignals([])).toBeNull();
  });
  it('§20 review: reads the ARKit session number (a retry starts the next), null when absent or not a whole number', () => {
    expect(parseSignals({ ...native, segment: 2 })!.segment).toBe(2);
    for (const segment of [-1, 1.5, '2', undefined]) expect(parseSignals({ ...native, segment })!.segment).toBeNull();
  });
  it('reads a declared box', () => {
    expect(parseSignals({ ...native, box: { ...native.box, source: 'declared' } })!.box!.source).toBe('declared');
  });
  it('§20: reads a confirmed box, the measure lines\' state and the raw depth size; anything else is null', () => {
    const parsed = parseSignals({ ...native, box: { ...native.box, source: 'confirmed' }, measure: 'measuring', measuredSize: { width: 0.9, depth: 0.8, height: 1 } })!;
    expect(parsed).toMatchObject({ box: { source: 'confirmed' }, measure: 'measuring', measuredSize: { width: 0.9, depth: 0.8, height: 1 } });
    expect(parseSignals({ ...native, box: { ...native.box, source: 'guess' }, measure: 'maybe', measuredSize: { width: -1, depth: 1, height: 1 } }))
      .toMatchObject({ box: { source: 'depth' }, measure: null, measuredSize: null });
  });
  it('§20: while the measure lines are up the engine asks for "Doğru" and is never ready', () => {
    const step = shotPlan('armchair')[0]!;
    const guidance = guide(step, { ...good(), measure: 'measuring' });
    expect(guidance).toMatchObject({ prompt: 'measure', ready: false });
    expect(guide(step, { ...good(), measure: 'confirmed' }).prompt).not.toBe('measure');
  });
});
