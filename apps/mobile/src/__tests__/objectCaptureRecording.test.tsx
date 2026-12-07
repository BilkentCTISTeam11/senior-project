import type * as NodeFs from 'node:fs';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { requireOptionalNativeModule } from 'expo';
import { Platform } from 'react-native';
import i18n from '../i18n';
import { CaptureAiError, probeCaptureAi } from '../objectCapture/captureAi';
import { deleteProductDepthRecordings, isRecordingUri, parseProductCaptureManifest, productCaptureFileSource, recordProductDepthEvent } from '../objectCapture/depthCapture';
import { HOLD_MS, STORED_PAUSE_MS, type CaptureSignals, type SignalBox } from '../objectCapture/guidance';
import { resumeGuidedCapture, startGuidedCapture } from '../objectCapture/guidedCapture';
import { GuidedController, type GuidedControllerDeps } from '../objectCapture/guidedController';
import { poseFromPosition } from '../objectCapture/coverage';
import { captureAiRouteOutcome, CaptureRecorder, MAX_BUFFERED_EVENTS, noteCaptureAiRoute, recordedAnswer, recordingStartOption, resetCaptureAiProbes, ROUTE_ANSWER_CODES } from '../objectCapture/recording';
import { requestSkeleton, submitCapture } from '../objectCapture/skeletonRequest';
import { fakeXhr, type FakeXhrRegistry } from '../test-utils/fakeXhr';
import { readRecording, replayRecording, STILLS_BOUND, timeline, type Recording } from '../../scripts/replay-recording';

/**
 * OC-12 P2.5 (docs/tasks/capture/OC-12-device-test-5-design.md §13; docs/tasks/capture/OC-12-flow-v2-phone.md "P2.5 (JS)"):
 * the recorder's enable path, the JS events, the recording replay and "never uploaded".
 */
jest.mock('expo', () => ({ requireOptionalNativeModule: jest.fn() }));
jest.mock('../auth/session', () => ({ useSession: { getState: () => ({ getValidAccessToken: async () => 'test-token' }) } }));

const flag = process.env.EXPO_PUBLIC_PRODUCT_DEPTH_CAPTURE;
const OWNER = 'vendor-user-1';
const CAPTURE_ID = '0b5c7a2e-3f41-4d6b-9a8e-1c2d3e4f5a6b';
const flush = async () => { for (let i = 0; i < 6; i += 1) await new Promise((r) => setImmediate(r)); };

const nativeModule = (extra: Record<string, unknown> = {}) => ({
  isProductDepthCaptureSupported: jest.fn(() => true), listProductDepthCaptures: jest.fn(async () => []),
  readProductDepthCaptureManifest: jest.fn(), readProductDepthCaptureDraft: jest.fn(), deleteProductDepthCapture: jest.fn(),
  startProductDepthCapture: jest.fn(async (..._args: unknown[]) => ({ status: 'finished', captureId: CAPTURE_ID, frameCount: 3, endReason: 'done' })),
  setProductCaptureGuidance: jest.fn(async () => undefined), setProductCaptureNotShot: jest.fn(async () => undefined),
  captureProductStill: jest.fn(), addListener: jest.fn(() => ({ remove: jest.fn() })), ...extra,
});

beforeEach(async () => {
  jest.replaceProperty(Platform, 'OS', 'ios');
  jest.mocked(requireOptionalNativeModule).mockReset();
  await AsyncStorage.clear();
  resetCaptureAiProbes();
  process.env.EXPO_PUBLIC_PRODUCT_DEPTH_CAPTURE = '1';
  await i18n.changeLanguage('tr');
});
afterEach(() => {
  if (flag === undefined) delete process.env.EXPO_PUBLIC_PRODUCT_DEPTH_CAPTURE; else process.env.EXPO_PUBLIC_PRODUCT_DEPTH_CAPTURE = flag;
  jest.restoreAllMocks();
});

describe('P2.5 item 1: the enable path (test-stack flag AND the capture AI test route known on)', () => {
  it('the AI route outcome: a parsed answer and a non-off server answer turn it on, 401/403/404 and the off codes off, a network failure leaves it', () => {
    expect(captureAiRouteOutcome(null)).toBe('on');
    expect(captureAiRouteOutcome(new CaptureAiError('AI_INVALID_ANSWER', 502))).toBe('on');
    expect(captureAiRouteOutcome(new CaptureAiError('NOT_FOUND', 404))).toBe('off');
    expect(captureAiRouteOutcome(new CaptureAiError('AI_NOT_OPEN', 403))).toBe('off');
    // OC-14 Finding D: AI_BUDGET comes after the allow-list gate: the route answered, the recorder stays on.
    expect(captureAiRouteOutcome(new CaptureAiError('AI_BUDGET', 503))).toBe('on');
    expect(captureAiRouteOutcome(new CaptureAiError('AI_BUDGET', 403))).toBe('off');
    expect(captureAiRouteOutcome(new CaptureAiError('UNAUTHORIZED', 401))).toBe('off');
    expect(captureAiRouteOutcome(new CaptureAiError('FORBIDDEN', 403))).toBe('off');
    expect(captureAiRouteOutcome(new CaptureAiError('NETWORK', 0))).toBeNull();
    expect(captureAiRouteOutcome(new Error('x'))).toBeNull();
  });

  it('review I1: on only for a 200 or a code the route gives after its allow-list check; a bare 429, 5xx, 413 or HTTP_ERROR says nothing', () => {
    for (const code of ROUTE_ANSWER_CODES) expect(captureAiRouteOutcome(new CaptureAiError(code, code.startsWith('AI_') && code !== 'AI_REQUEST_INVALID' && !code.startsWith('AI_IMAGE') ? 503 : 400))).toBe('on');
    expect(captureAiRouteOutcome(new CaptureAiError('INVALID_RESPONSE', 200))).toBe('on');
    expect(captureAiRouteOutcome(new CaptureAiError('HTTP_ERROR', 502))).toBeNull();
    expect(captureAiRouteOutcome(new CaptureAiError('THROTTLED', 429))).toBeNull();
    expect(captureAiRouteOutcome(new CaptureAiError('PAYLOAD_TOO_LARGE', 413))).toBeNull();
    expect(captureAiRouteOutcome(new CaptureAiError('HTTP_ERROR', 503))).toBeNull();
    expect(captureAiRouteOutcome(new CaptureAiError('HTTP_ERROR', 400))).toBeNull();
    expect(captureAiRouteOutcome(new CaptureAiError('TIMEOUT', 0))).toBeNull();
  });

  it('the first capture after install: one free probe (empty multipart, no images) through the XHR helper, its 400 turns it on', async () => {
    const registry = fakeXhr(() => ({ status: 400, body: { code: 'AI_REQUEST_INVALID', message: 'x' } }));
    const probe = () => probeCaptureAi({ xhr: registry.create, token: async () => 'test-token' });
    expect(await recordingStartOption(OWNER, probe)).toEqual({ record: true });
    expect(registry.requests).toHaveLength(1);
    const request = registry.requests[0]!;
    expect(request.url).toMatch(/\/vendor\/product-captures\/ai$/);
    expect(request.method).toBe('POST');
    expect(request.parts).toEqual([['request', '{}']]);
    // Stored: no second probe, now or after a restart of the process.
    expect(await recordingStartOption(OWNER, probe)).toEqual({ record: true });
    resetCaptureAiProbes();
    expect(await recordingStartOption(OWNER, probe)).toEqual({ record: true });
    expect(registry.requests).toHaveLength(1);
  });

  it('the probe: a 404 or 403 stores off; never more than once per install per owner (also when it gave no answer); concurrent starts share it', async () => {
    const off = jest.fn(async () => { throw new CaptureAiError('AI_NOT_OPEN', 403); });
    expect(await recordingStartOption(OWNER, off)).toEqual({});
    expect(await recordingStartOption(OWNER, off)).toEqual({});
    expect(off).toHaveBeenCalledTimes(1);
    const offline = jest.fn(async () => { throw new CaptureAiError('NETWORK', 0); });
    const throttled = jest.fn(async () => { throw new CaptureAiError('THROTTLED', 429); });
    expect(await Promise.all([recordingStartOption('owner-2', offline), recordingStartOption('owner-2', offline)])).toEqual([{}, {}]);
    resetCaptureAiProbes();
    expect(await recordingStartOption('owner-2', offline)).toEqual({});
    expect(offline).toHaveBeenCalledTimes(1);
    expect(await recordingStartOption('owner-3', throttled)).toEqual({});
    resetCaptureAiProbes();
    expect(await recordingStartOption('owner-3', throttled)).toEqual({});
    expect(throttled).toHaveBeenCalledTimes(1);
  });

  it('the probe: never with the flag off, never with an outcome already stored', async () => {
    const probe = jest.fn(async () => null);
    delete process.env.EXPO_PUBLIC_PRODUCT_DEPTH_CAPTURE;
    expect(await recordingStartOption(OWNER, probe)).toEqual({});
    process.env.EXPO_PUBLIC_PRODUCT_DEPTH_CAPTURE = '1';
    await noteCaptureAiRoute(OWNER, 'off');
    expect(await recordingStartOption(OWNER, probe)).toEqual({});
    expect(probe).not.toHaveBeenCalled();
  });

  it('review I3: the recordings purge wrapper (false without the method) and both consent-withdrawal purges call it with the owner', async () => {
    jest.mocked(requireOptionalNativeModule).mockReturnValue(nativeModule() as never);
    expect(await deleteProductDepthRecordings(OWNER)).toBe(false);
    const remove = jest.fn(async () => true);
    jest.mocked(requireOptionalNativeModule).mockReturnValue(nativeModule({ deleteProductDepthRecordings: remove }) as never);
    expect(await deleteProductDepthRecordings(OWNER)).toBe(true);
    expect(remove).toHaveBeenCalledWith(OWNER);
    jest.mocked(requireOptionalNativeModule).mockReturnValue(nativeModule({ deleteProductDepthRecordings: jest.fn(async () => { throw new Error('boom'); }) }) as never);
    expect(await deleteProductDepthRecordings(OWNER)).toBe(false);
    jest.replaceProperty(Platform, 'OS', 'android');
    expect(await deleteProductDepthRecordings(OWNER)).toBe(false);
    const settings = readFileSync(resolve(__dirname, '../app/settings/index.tsx'), 'utf8');
    const rawScans = readFileSync(resolve(__dirname, '../capture/rawScans.ts'), 'utf8');
    expect(settings).toMatch(/Promise\.allSettled\(\[deleteRoomScans\(ownerKey, before\), purgeHomeCaptures\(ownerKey, before\),[^\]]*deleteProductDepthRecordings\(ownerKey\)\]\)/);
    expect(rawScans).toMatch(/Promise\.allSettled\(\[deleteRoomScans\(ownerKey, cutoff\), purgeHomeCaptures\(ownerKey, cutoff\), deleteProductDepthRecordings\(ownerKey\)\]\)/);
  });

  it('records only with the flag on and the route known on; a 404 later turns it off again', async () => {
    expect(await recordingStartOption(OWNER)).toEqual({});
    await noteCaptureAiRoute(OWNER, 'on');
    expect(await recordingStartOption(OWNER)).toEqual({ record: true });
    // Another account on the same API is not.
    expect(await recordingStartOption('someone-else')).toEqual({});
    await noteCaptureAiRoute(OWNER, captureAiRouteOutcome(new CaptureAiError('NOT_FOUND', 404)));
    expect(await recordingStartOption(OWNER)).toEqual({});
  });

  it('never records without the test-stack flag (a production build), even with the route stored on', async () => {
    await noteCaptureAiRoute(OWNER, 'on');
    delete process.env.EXPO_PUBLIC_PRODUCT_DEPTH_CAPTURE;
    expect(await recordingStartOption(OWNER)).toEqual({});
    // Nor is the route ever written without the flag.
    await AsyncStorage.clear();
    await noteCaptureAiRoute(OWNER, 'on');
    process.env.EXPO_PUBLIC_PRODUCT_DEPTH_CAPTURE = '1';
    expect(await recordingStartOption(OWNER)).toEqual({});
  });

  it('start and resume send `record: true` only when asked with the flag on; otherwise the key is absent (not false)', async () => {
    const mod = nativeModule();
    jest.mocked(requireOptionalNativeModule).mockReturnValue(mod as never);
    const form = { templateId: 'armchair' as const, declared: null, againstWall: false, bottomVisible: false, materialHints: {}, declaredUnseen: [] };
    await startGuidedCapture(OWNER, form, { record: true });
    expect(mod.startProductDepthCapture.mock.calls[0]![2]).toEqual({ ...form, diagnostics: true, record: true });
    await resumeGuidedCapture(OWNER, CAPTURE_ID, { record: true });
    expect(mod.startProductDepthCapture.mock.calls[1]![2]).toEqual({ resumeCaptureId: CAPTURE_ID, diagnostics: true, record: true });
    await startGuidedCapture(OWNER, form);
    await resumeGuidedCapture(OWNER, CAPTURE_ID, {});
    for (const call of mod.startProductDepthCapture.mock.calls.slice(2)) expect(call[2]).not.toHaveProperty('record');
    delete process.env.EXPO_PUBLIC_PRODUCT_DEPTH_CAPTURE;
    await startGuidedCapture(OWNER, form, { record: true });
    await resumeGuidedCapture(OWNER, CAPTURE_ID, { record: true });
    for (const call of mod.startProductDepthCapture.mock.calls.slice(4)) { expect(call[2]).not.toHaveProperty('record'); expect(call[2]).not.toHaveProperty('diagnostics'); }
  });

  it('the bridge wrapper: false without the method (an older native build), the native answer with it, false when it throws', async () => {
    jest.mocked(requireOptionalNativeModule).mockReturnValue(nativeModule() as never);
    expect(await recordProductDepthEvent(OWNER, CAPTURE_ID, { event: 'x' })).toBe(false);
    const productDepthRecordEvent = jest.fn(async () => true);
    jest.mocked(requireOptionalNativeModule).mockReturnValue(nativeModule({ productDepthRecordEvent }) as never);
    expect(await recordProductDepthEvent(OWNER, CAPTURE_ID, { event: 'x' })).toBe(true);
    expect(productDepthRecordEvent).toHaveBeenCalledWith(OWNER, CAPTURE_ID, { event: 'x' });
    jest.mocked(requireOptionalNativeModule).mockReturnValue(nativeModule({ productDepthRecordEvent: jest.fn(async () => { throw new Error('boom'); }) }) as never);
    expect(await recordProductDepthEvent(OWNER, CAPTURE_ID, { event: 'x' })).toBe(false);
    jest.replaceProperty(Platform, 'OS', 'android');
    expect(await recordProductDepthEvent(OWNER, CAPTURE_ID, { event: 'x' })).toBe(false);
  });
});

describe('P2.5 item 2: the JS events (fire and forget)', () => {
  it('the recorder: off sends nothing; on buffers until the capture id, then flushes in order with t, source and the signal time', () => {
    const off = jest.fn(async () => true);
    new CaptureRecorder(OWNER, CAPTURE_ID, false, () => 1, off).event('prompt', { line: 'x' });
    expect(off).not.toHaveBeenCalled();
    const send = jest.fn(async () => true);
    let now = 10;
    const recorder = new CaptureRecorder(OWNER, null, true, () => now, send);
    recorder.signal(123.5);
    recorder.event('prompt', { key: 'hold', line: 'Sabit tut', t: 'spoofed', event: 'spoofed' });
    now = 20;
    recorder.event('shutter', { decision: 'auto' });
    expect(send).not.toHaveBeenCalled();
    recorder.setCaptureId(CAPTURE_ID);
    expect(send.mock.calls).toEqual([
      [OWNER, CAPTURE_ID, { key: 'hold', line: 'Sabit tut', t: 10, jsT: 10, source: 'js', event: 'prompt', signalT: 123.5 }],
      [OWNER, CAPTURE_ID, { decision: 'auto', t: 20, jsT: 20, source: 'js', event: 'shutter', signalT: 123.5 }],
    ]);
    recorder.eventFor('another-capture', 'confirm', {});
    recorder.eventFor(CAPTURE_ID, 'confirm', { againstWall: true });
    expect(send).toHaveBeenCalledTimes(3);
  });

  it('the buffer is bounded and a throwing or never-resolving bridge never reaches the caller', () => {
    const recorder = new CaptureRecorder(OWNER, null, true, () => 0, jest.fn(async () => true));
    for (let i = 0; i < MAX_BUFFERED_EVENTS + 5; i += 1) recorder.event('e', { i });
    expect(recorder.dropped).toBe(5);
    const throwing = new CaptureRecorder(OWNER, CAPTURE_ID, true, () => 0, () => { throw new Error('sync'); });
    expect(() => throwing.event('e')).not.toThrow();
    const rejecting = new CaptureRecorder(OWNER, CAPTURE_ID, true, () => 0, async () => { throw new Error('async'); });
    expect(() => rejecting.event('e')).not.toThrow();
    const never = new CaptureRecorder(OWNER, CAPTURE_ID, true, () => 0, () => new Promise<boolean>(() => undefined));
    expect(() => never.event('e')).not.toThrow();
  });

  const CHAIR = { width: 0.5, depth: 0.6, height: 1.01 };
  const LOCK: SignalBox = { centre: [0, CHAIR.height / 2, -1.5], size: CHAIR, yaw: 0, floorY: 0, source: 'confirmed' };
  const front: [number, number, number] = [0, 0.5 + 1.4 * Math.sin(Math.PI / 12), -1.5 + 1.4 * Math.cos(Math.PI / 12)];
  const signals = (camera: [number, number, number] = front, patch: Partial<CaptureSignals> = {}): CaptureSignals => ({
    tracking: 'normal', trackingReason: null, angularRate: 5, ambientIntensity: 900, colorTemperature: 5000, exposureDurationS: 0.01, exposureOffsetEV: 0,
    floorFound: true, productPicked: true, capturing: false, frameCount: 0, box: LOCK, camera, pose: poseFromPosition(camera, LOCK), aim: { pitch: 0, yaw: 0 },
    maskCoverage: 0.3, maskMargin: 0.1, maskAgeS: 0.2, sharpness: 400, declaredDifference: null, measure: 'confirmed', measuredSize: null, timestamp: 1,
    segment: 0, ...patch,
  });
  const setup = (record: GuidedControllerDeps['record']) => {
    let now = 0, index = 0;
    const deps = {
      t: (key: string, options?: Record<string, unknown>) => i18n.t(key, options), setLine: jest.fn(), setNotShot: jest.fn(async () => undefined),
      capture: jest.fn(async () => ({ index: index++, sharpness: 300, mask: true, maskMargin: 0.1, transform: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, ...front, 1], measuredSize: null, turn: null })),
      now: () => now, hints: {}, record,
    };
    const controller = new GuidedController({ templateId: 'armchair', templateConfirmed: true, againstWall: false, bottomVisible: false, sizeConfirmed: true }, deps as GuidedControllerDeps);
    return { controller, deps, tick: (ms: number) => { now += ms; } };
  };

  it('a spy sees the prompt keys (never the line), the shutter decisions, the stored still, the actions and the choices', async () => {
    const record = jest.fn();
    const { controller, tick } = setup(record);
    const s = signals();
    controller.onSignals(s); tick(HOLD_MS); controller.onSignals(s);
    await flush();
    tick(STORED_PAUSE_MS); controller.onSignals(s);
    controller.onSignals(s); controller.onAction('shutter');
    await flush();
    controller.onAction('choice', { id: 'mode:turn' });
    const events = record.mock.calls.map(([event, fields]) => ({ event, ...fields }));
    const prompts = events.filter((e) => e.event === 'prompt');
    expect(prompts.length).toBeGreaterThan(0);
    // Review M2: the key, never the shown line.
    for (const p of prompts) { expect(typeof p.key).toBe('string'); expect(p).not.toHaveProperty('line'); }
    const decisions = events.filter((e) => e.event === 'shutter').map((e) => e.decision);
    expect(decisions).toEqual(expect.arrayContaining(['auto']));
    expect(events.filter((e) => e.event === 'still')[0]).toMatchObject({ index: 0, role: 'view', transform: expect.any(Array) });
    expect(events.filter((e) => e.event === 'action').map((e) => [e.action, e.id])).toEqual([['shutter', undefined], ['choice', 'mode:turn']]);
  });

  it('review M2: no recorded event contains the AI product label or free text', () => {
    const PRODUCT = 'Kadife Berjer Zümrüt';
    const send = jest.fn(async (_owner: string, _id: string, _event: Record<string, unknown>) => true);
    const recorder = new CaptureRecorder(OWNER, CAPTURE_ID, true, () => 1, send);
    const recognise = { product: PRODUCT, parts: ['arm', 'seat'], template: 'armchair', confidence: 0.9, reason: `${PRODUCT} görünüyor`,
      faces: [{ face: 'front', faceYawDeg: 0, faceConfidence: 0.8 }] };
    const guide = { blurred: false, partsSeen: ['arm'], next: { side: 'left' }, reason: `${PRODUCT} sol yanı`, face: 'front', faceYawDeg: 0, faceConfidence: 0.7 };
    recorder.event('ai_answer', { kind: 'recognise', stills: [0, 1], ok: true, answer: recordedAnswer(recognise), usd: 0.01, ms: 900 });
    recorder.event('ai_answer', { kind: 'guide', stills: [2], ok: true, answer: recordedAnswer(guide), usd: 0.01, ms: 700 });
    const lines = send.mock.calls.map((call) => JSON.stringify(call[2]));
    expect(lines).toHaveLength(2);
    for (const line of lines) { expect(line).not.toContain(PRODUCT); expect(line).not.toContain('"reason"'); expect(line).not.toContain('"product"'); }
    expect(JSON.parse(lines[0]!).answer).toEqual({ parts: ['arm', 'seat'], template: 'armchair', confidence: 0.9, faces: recognise.faces });
    // The screen's request events: the guide request's product only as a yes/no, the prompt event without its line.
    const screen = readFileSync(resolve(__dirname, '../objectCapture/GuidedCaptureScreen.tsx'), 'utf8');
    for (const call of screen.match(/recorder\.event\('ai_(request|answer)'[^;]*;/g) ?? []) {
      expect(call).not.toMatch(/\bproduct\b(?! !==)|\breason\b|reply\.answer[^)]/);
    }
    expect(screen.match(/recorder\.event\('ai_(request|answer)'/g)).toHaveLength(4);
    expect(screen).toContain('answer: recordedAnswer(reply.answer)');
    const controller = readFileSync(resolve(__dirname, '../objectCapture/guidedController.ts'), 'utf8');
    expect(controller).not.toMatch(/this\.rec\('prompt', \{[^}]*\bline\b/);
  });

  it('a throwing record spy never changes what the controller does', async () => {
    const run = async (record: GuidedControllerDeps['record']) => {
      const { controller, deps, tick } = setup(record);
      const s = signals();
      controller.onSignals(s); tick(HOLD_MS); controller.onSignals(s);
      await flush();
      tick(STORED_PAUSE_MS); controller.onSignals(s);
      return { lines: deps.setLine.mock.calls.map((c) => c[0]), captures: deps.capture.mock.calls.length };
    };
    const quiet = await run(undefined);
    const throwing = await run(() => { throw new Error('recorder down'); });
    expect(throwing).toEqual(quiet);
    expect(quiet.captures).toBe(1);
  });
});

describe('P2.5 item 3: the recording replay (a synthetic recording, no owner data)', () => {
  const box = { centre: [0, 0.5, -1.5], size: { width: 0.5, depth: 0.6, height: 1.01 }, yaw: 0, floorY: 0, source: 'confirmed' };
  const cam = (az: number, el = 15, d = 1.4): [number, number, number] => {
    const a = (az * Math.PI) / 180, e = (el * Math.PI) / 180;
    return [d * Math.cos(e) * Math.sin(a), 0.5 + d * Math.sin(e), -1.5 + d * Math.cos(e) * Math.cos(a)];
  };
  const body = (t: number, camera: [number, number, number]) => ({
    tracking: 'normal', angularRate: 5, ambientIntensity: 900, floorFound: true, productPicked: true, capturing: false, frameCount: 0,
    box, camera, pose: null, aim: { pitch: 0, yaw: 0 }, maskCoverage: 0.3, maskMargin: 0.1, maskAgeS: 0.2, sharpness: 400,
    measure: 'confirmed', timestamp: t, segment: 0,
  });
  /** 2 Hz frames at the front for 3 s (seconds on the native clock), a press at 1.2 s; the JS still and AI answer. */
  const synthetic = (): Recording => {
    const frames: Record<string, unknown>[] = Array.from({ length: 6 }, (_, i) => ({ t: 100 + i * 0.5, transform: [], intrinsics: [], depthSize: [256, 192], signals: body(100 + i * 0.5, cam(0)) }));
    const events = [
      { t: 101.2, source: 'js', event: 'action', action: 'shutter' },
      { t: 101.3, source: 'js', event: 'still', index: 0, transform: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, ...cam(0), 1], sharpness: 300, mask: true, maskMargin: 0.1,
        turn: { yaw: 0.02, shiftX: 0, shiftZ: 0, rms: 0.01, inliers: 0.9, iterations: 8, accepted: true } },
      { t: 101.0, source: 'native', event: 'gate', gate: 'tracking' },
    ];
    return { frames, events };
  };

  it('the timeline is the recorded signals and the recorded actions in time order (seconds read as ms)', () => {
    const inputs = timeline(synthetic());
    expect(inputs.map((i) => i.kind)).toEqual(['signals', 'signals', 'signals', 'action', 'signals', 'signals', 'signals']);
    expect(inputs[3]).toMatchObject({ t: 101200, action: 'shutter' });
  });

  it('drives the controller at the recorded times and reports stills, fires, the bound and the taps', async () => {
    const report = await replayRecording(synthetic(), { templateConfirmed: true, sizeConfirmed: true });
    expect(report.stills).toBeGreaterThanOrEqual(1);
    expect(report.fires.auto + report.fires.press + report.fires.fallback).toBe(report.stills);
    expect(report.fallbackShare).toBeGreaterThanOrEqual(0);
    expect(Object.values(report.shotsPerRequest).reduce((a, b) => a + b, 0)).toBe(report.stills);
    expect(report.taps).toEqual([]);
    expect(STILLS_BOUND).toBe(12);
  });

  it('P1b: a recorded "Çevirdim" tap is reported against the next accepted native turn', async () => {
    const rec = synthetic();
    // Turn mode, then the tap; the still after it carries the native accepted yaw (80° for an asked 90°).
    rec.frames = rec.frames.map((f) => ({ ...f, signals: { ...(f.signals as Record<string, unknown>), turnMode: 'turn', turn: { yaw: 0, shiftX: 0, shiftZ: 0, lost: false } } }));
    rec.events = [
      { t: 100.1, source: 'js', event: 'action', action: 'choice', id: 'mode:turn' },
      { t: 100.2, source: 'js', event: 'action', action: 'shutter' },
      { t: 100.3, source: 'js', event: 'still', index: 0, transform: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, ...cam(0), 1], sharpness: 300, mask: true, maskMargin: 0.1, turn: null },
      { t: 101.6, source: 'js', event: 'action', action: 'choice', id: 'turned' },
      { t: 102.1, source: 'js', event: 'action', action: 'shutter' },
      { t: 102.2, source: 'js', event: 'still', index: 1, transform: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, ...cam(0), 1], sharpness: 300, mask: true, maskMargin: 0.1,
        turn: { yaw: (80 * Math.PI) / 180, shiftX: 0, shiftZ: 0, rms: 0.01, inliers: 0.9, iterations: 8, accepted: true } },
    ];
    const report = await replayRecording(rec, { templateConfirmed: true, sizeConfirmed: true });
    // The controller asked a quarter turn (its own sign); the native accepted 80°: the error is the wrapped difference.
    expect(report.taps).toHaveLength(1);
    const tap = report.taps[0]!;
    expect(Math.abs(tap.expectedDeg)).toBeCloseTo(90, 6);
    expect(tap.acceptedDeg).toBeCloseTo(80, 6);
    const wrapped = Math.abs(((80 - tap.expectedDeg + 540) % 360) - 180);
    expect(tap.errorDeg).toBeCloseTo(wrapped, 6);
  });

  it('reads a recorder folder (frames/NNNNN.json and events.jsonl), skipping malformed lines', () => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const fs = require('node:fs') as typeof NodeFs;
    const dir = resolve(__dirname, '../../ios/build-oc12/host-tmp/oc12-recording-fixture');
    fs.rmSync(dir, { recursive: true, force: true });
    fs.mkdirSync(resolve(dir, 'frames'), { recursive: true });
    const rec = synthetic();
    rec.frames.forEach((f, i) => fs.writeFileSync(resolve(dir, 'frames', `${String(i).padStart(5, '0')}.json`), JSON.stringify(f)));
    fs.writeFileSync(resolve(dir, 'frames', '00000.depth'), 'binary');
    fs.writeFileSync(resolve(dir, 'events.jsonl'), `${rec.events.map((e) => JSON.stringify(e)).join('\n')}\nnot json\n`);
    const read = readRecording(dir);
    expect(read.frames).toHaveLength(6);
    expect(read.events).toHaveLength(3);
    fs.rmSync(dir, { recursive: true, force: true });
  });
});

describe('P2.5 item 4: a recording is never uploaded', () => {
  const FIXTURES = resolve(__dirname, '../../../../packages/photo-model/src/fit/__fixtures__');
  const manifest = parseProductCaptureManifest(readFileSync(resolve(FIXTURES, 'capture-manifest-v2.json'), 'utf8'))!;
  const RESULT = JSON.parse(readFileSync(resolve(FIXTURES, 'skeleton-result.json'), 'utf8')) as Record<string, unknown>;
  const REC = `file:///var/mobile/Documents/ProductDepthRecordings/${OWNER}/${CAPTURE_ID}`;
  /** Valid names (they pass the name rule) under the recordings folder, before the real files, plus an encoded one. */
  const POISONED = [
    { name: '000.depth', uri: `${REC}/frames/00000.depth` }, { name: '000.conf', uri: `${REC}/frames/00000.conf` },
    { name: '002.depth', uri: `file:///var/mobile/Documents/Product%44epthRecordings/x/frames/00002.depth` },
    { name: '000.depth', uri: 'file:///c/000.depth' }, { name: '000.conf', uri: 'file:///c/000.conf' }, { name: '002.depth', uri: 'file:///c/002.depth' },
    { name: '001.depth', uri: `${REC}/events.jsonl` },
  ];
  let xhr: FakeXhrRegistry | null = null;
  afterEach(() => { xhr?.restore(); xhr = null; });

  it('the URI rule: the folder in any case and percent-encoded', () => {
    expect(isRecordingUri(`${REC}/frames/00000.jpg`)).toBe(true);
    expect(isRecordingUri('file:///x/productdepthrecordings/a')).toBe(true);
    expect(isRecordingUri('file:///x/Product%44epthRecordings/a')).toBe(true);
    expect(isRecordingUri('file:///c/000.depth')).toBe(false);
  });

  it('the native file source drops a poisoned row with a valid name', async () => {
    jest.mocked(requireOptionalNativeModule).mockReturnValue(nativeModule({ listProductDepthCaptureFiles: jest.fn(async () => POISONED) }) as never);
    const files = await productCaptureFileSource()!(OWNER, CAPTURE_ID);
    expect(files.map((f) => f.uri)).toEqual(['file:///c/000.depth', 'file:///c/000.conf', 'file:///c/002.depth']);
  });

  it.each(['skeleton', 'submit'] as const)('the %s request body never carries anything from ProductDepthRecordings', async (kind) => {
    xhr = fakeXhr(() => ({ status: 200, body: kind === 'skeleton' ? RESULT : { id: 's1', expiresAt: '2026-12-06T00:00:00.000Z' } }));
    const deps = { xhr: xhr.create, token: async () => 'test-token' };
    if (kind === 'skeleton') await requestSkeleton(manifest, POISONED, deps, false);
    else await submitCapture(manifest, POISONED, deps);
    const parts = xhr.requests[0]!.parts;
    expect(JSON.stringify(parts)).not.toMatch(/ProductDepthRecordings|Product%44epthRecordings|events\.jsonl/i);
    expect(parts.slice(1).map(([, file]) => (file as { uri: string }).uri)).toEqual(['file:///c/000.depth', 'file:///c/000.conf', 'file:///c/002.depth']);
  });
});
