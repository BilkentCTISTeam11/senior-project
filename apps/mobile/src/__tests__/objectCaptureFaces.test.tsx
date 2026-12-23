import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { requireOptionalNativeModule } from 'expo';
import { render } from '@testing-library/react-native';
import { Platform } from 'react-native';
import i18n from '../i18n';
import type { AiFace } from '../objectCapture/captureAi';
import { AI_FACE_MIN_CONFIDENCE, phoneFace, stillLabel, type CoverageStill } from '../objectCapture/coverage';
import { manifestWithLabels, parseProductCaptureDraft, productCaptureManifestOf } from '../objectCapture/depthCapture';
import { captureGuidedStill, setGuidedFrameLabel, setGuidedLine, setGuidedTurnMode, type DialState } from '../objectCapture/guidedCapture';
import { parseSkeletonResult, previewState, sideLabels, singleRequest, type SkeletonResult } from '../objectCapture/skeletonResult';
import { diagnosticsDetail } from '../objectCapture/xhrPost';
import { SkeletonResultCard } from '../objectCapture/SkeletonResultCard';

/**
 * OC-12 §21 (capture flow v3, docs/tasks/capture/OC-12-measured-skeleton.md §21.2, 21.3, 21.5; the phone's part in
 * docs/tasks/capture/OC-12-flow-v2-phone.md "Flow v3"): the faces in the manifest, the bridge and
 * the card that says what was made. The capture itself: objectCaptureFreeCapture.test.ts (OC-40).
 */
const CONFIRMED = { width: 0.74, depth: 0.78, height: 0.96 };
jest.mock('expo', () => ({ requireOptionalNativeModule: jest.fn() }));
jest.mock('expo-router', () => ({ router: { push: jest.fn(), replace: jest.fn(), back: jest.fn() }, Redirect: jest.fn(() => null) }));

beforeEach(async () => { await i18n.changeLanguage('tr'); });

describe('§21.2 labels: the AI\'s face, else the phone\'s estimate, else unknown; the geometry as a second signal', () => {
  const still = (azimuth: number, ai: { face: AiFace; confidence: number } | null, patch: Partial<CoverageStill> = {}): CoverageStill => ({
    index: 0, role: 'view', sharpness: 300, pose: { azimuth, elevation: 15, distance: 1.3 }, aiFace: ai, ...patch,
  });

  it('chooses the label', () => {
    expect(stillLabel(still(0, { face: 'right', confidence: AI_FACE_MIN_CONFIDENCE }))).toEqual({ face: 'right', confidence: 0.6, source: 'ai' });
    expect(stillLabel(still(0, { face: 'right', confidence: 0.59 }))).toEqual({ face: 'front', confidence: null, source: 'phone' });
    expect(stillLabel(still(100, { face: 'unknown', confidence: 0.95 }))).toEqual({ face: 'right', confidence: null, source: 'phone' });
    expect(stillLabel(still(0, null, { azimuthKnown: false }))).toEqual({ face: 'unknown', confidence: null, source: 'unknown' });
    expect(stillLabel(still(0, null, { pose: null }))).toEqual({ face: 'unknown', confidence: null, source: 'unknown' });
    expect([0, 44, 46, 134, 136, -100, -180].map((a) => phoneFace(still(a, null)))).toEqual(['front', 'front', 'right', 'right', 'back', 'left', 'back']);
    expect(phoneFace(still(0, null, { pose: { azimuth: 0, elevation: 60, distance: 1.2 } }))).toBe('top');
    // It may be the top or the front: neither is named.
    expect(phoneFace(still(0, null, { pose: { azimuth: 0, elevation: 55, distance: 1.2 } }))).toBeNull();
    expect(phoneFace(still(0, null, { framed: false }))).toBeNull();
  });

});

describe('§21.5 the card says what was made', () => {
  const flag = process.env.EXPO_PUBLIC_PRODUCT_DEPTH_CAPTURE;
  afterEach(() => { process.env.EXPO_PUBLIC_PRODUCT_DEPTH_CAPTURE = flag; });
  const done: SkeletonResult = { stage: 'done', fitted: null, declared: CONFIRMED, unseen: ['right'], declaredUnseen: [], bottomVisible: false,
    declaredDisagrees: false, templateMatch: false, alignedFrames: 8, droppedFrames: 1, estimatedSides: ['front'] };

  it('the title, the template and still count, the line on what was made, "tahmini" sides and the disabled preview with its reason', async () => {
    process.env.EXPO_PUBLIC_PRODUCT_DEPTH_CAPTURE = '1';
    const onPreview = jest.fn();
    const screen = await render(<SkeletonResultCard result={done} templateId="armchair" frameCount={9} hasModel={false} onPreview={onPreview} />);
    expect(screen.getByTestId('skeleton-title').props.children).toBe('Ölçülerinden şablon modeli kuruldu');
    expect(screen.getByTestId('skeleton-subtitle').props.children).toBe('Koltuk / berjer şablonu, 9 kare');
    expect(screen.getByTestId('skeleton-what').props.children).toBe(
      'Ürünü yapay zekâ adlandırdı ve çekimi yönlendirdi. Şekil, ölçülen boyuta uydurulan şablondur; üretilmiş bir 3D model değildir.');
    expect(screen.getByTestId('skeleton-label-front').props.children).toBe('Önü görüldü, geometrisi tahmini');
    expect(screen.getByTestId('skeleton-label-right').props.children).toBe('Sağ yanı çekilmedi');
    const button = screen.getByTestId('skeleton-preview');
    expect(button.props.accessibilityState.disabled).toBe(true);
    expect(screen.getByTestId('skeleton-preview-why').props.children).toBe('Şablon bu ölçülere uymadı: ekibimiz bakacak');
    expect(JSON.stringify(screen.toJSON())).not.toMatch(/Modelin hazır/);
  });

  it('the preview state: enabled with a model; else the mismatch, too few aligned stills, or a neutral reason; none before done', () => {
    expect(previewState({ stage: 'done', templateMatch: true }, true)).toEqual({ enabled: true });
    expect(previewState({ stage: 'done', templateMatch: false }, false)).toEqual({ enabled: false, reasonKey: 'objectCapture.skeleton.previewWhy.mismatch' });
    // Flow v3 review (finding 8): "yeterli kare hizalanamadı" only with fewer than 3 aligned stills; else a neutral reason.
    expect(previewState({ stage: 'done', templateMatch: true, alignedFrames: 2 }, false)).toEqual({ enabled: false, reasonKey: 'objectCapture.skeleton.previewWhy.notAligned' });
    expect(previewState({ stage: 'done', templateMatch: true, alignedFrames: 3 }, false)).toEqual({ enabled: false, reasonKey: 'objectCapture.skeleton.previewWhy.notReady' });
    expect(previewState({ stage: 'done', templateMatch: true }, false)).toEqual({ enabled: false, reasonKey: 'objectCapture.skeleton.previewWhy.notReady' });
    expect(previewState({ stage: 'failed', templateMatch: true }, false)).toBeNull();
    // OC-12 §22.3 W1.4: too few aligned stills is the cause, said before the mismatch; a mismatch never opens a model.
    expect(previewState({ stage: 'done', templateMatch: false, alignedFrames: 2 }, false)).toEqual({ enabled: false, reasonKey: 'objectCapture.skeleton.previewWhy.notAligned' });
    expect(previewState({ stage: 'done', templateMatch: false, alignedFrames: 3 }, false)).toEqual({ enabled: false, reasonKey: 'objectCapture.skeleton.previewWhy.mismatch' });
    expect(previewState({ stage: 'done', templateMatch: false, alignedFrames: 6 }, true)).toEqual({ enabled: false, reasonKey: 'objectCapture.skeleton.previewWhy.mismatch' });
    expect(i18n.t('objectCapture.skeleton.previewWhy.notAligned')).toBe('Önizleme için yeterli kare hizalanamadı');
    expect(i18n.t('objectCapture.skeleton.previewWhy.notReady')).toBe('Önizleme şu an hazırlanamadı');
    expect(i18n.t('objectCapture.skeleton.previewWhy.notReady', { lng: 'en' })).toBe('The preview could not be prepared right now');
    // An estimated side is no photo request.
    expect(sideLabels(done).map((l) => [l.side, l.kind])).toEqual([['front', 'estimated'], ['right', 'notShot']]);
    expect(singleRequest({ ...done, unseen: [] })).toEqual({ kind: 'teamReview' });
  });
});

describe('§21.2-21.4 parser parity with the shared fixtures (packages/photo-model/src/fit/__fixtures__)', () => {
  const FIXTURES = resolve(__dirname, '../../../../packages/photo-model/src/fit/__fixtures__');
  const read = (name: string) => JSON.parse(readFileSync(resolve(FIXTURES, name), 'utf8')) as Record<string, unknown>;

  it('a manifest frame keeps its face, its confidence and its turn-mode yaw', () => {
    const manifest = productCaptureManifestOf(read('capture-manifest-v2.json'))!;
    const labelled = manifest.frames.filter((f) => f.face !== undefined);
    expect(labelled.length).toBeGreaterThan(0);
    for (const frame of labelled) {
      expect(['front', 'back', 'left', 'right', 'top', 'unknown']).toContain(frame.face);
      if (frame.faceConfidence !== undefined) expect(frame.faceConfidence).toBeGreaterThanOrEqual(0);
    }
    expect(manifest.frames.some((f) => typeof f.productYaw === 'number')).toBe(true);
  });

  it('the result\'s alignedFrames, droppedFrames and estimatedSides', () => {
    // The shared fixture carries them (the reader's invalid list is objectCaptureSkeletonResult.test.tsx's); without them it
    // is an older server's answer.
    const fixture = read('skeleton-result.json');
    expect(parseSkeletonResult(fixture)).toMatchObject({ alignedFrames: 6, droppedFrames: 1, estimatedSides: ['top'] });
    const { alignedFrames: _a, droppedFrames: _d, estimatedSides: _e, ...base } = fixture;
    const v3 = { ...base, alignedFrames: 7, droppedFrames: 2, estimatedSides: ['top'] };
    expect(parseSkeletonResult(v3)).toMatchObject({ alignedFrames: 7, droppedFrames: 2, estimatedSides: ['top'] });
    expect(parseSkeletonResult(base)).not.toHaveProperty('estimatedSides');
    for (const bad of [{ alignedFrames: -1 }, { droppedFrames: 1.5 }, { alignedFrames: null }, { estimatedSides: ['bottom'] },
      { estimatedSides: [...(base.unseen as string[]).slice(0, 1)] }, { estimatedSides: ['top', 'top'] }, { estimatedSides: 'top' }]) {
      if ('estimatedSides' in bad && Array.isArray(bad.estimatedSides) && bad.estimatedSides.length === 0) continue;
      expect(parseSkeletonResult({ ...base, ...bad })).toBeNull();
    }
    // The server's own output for its synthetic turned capture, once it is pinned (an empty placeholder is skipped).
    const turned = read('skeleton-result.synthetic-turned.json');
    if ('stage' in turned) expect(parseSkeletonResult(turned)).toEqual(turned);
  });
});

describe('§21 the bridge: the dial, the label, the mode and a still\'s turn reach the host', () => {
  const host = () => ({
    isProductDepthCaptureSupported: jest.fn(() => true), startProductDepthCapture: jest.fn(), setProductCaptureGuidance: jest.fn(async () => undefined),
    setProductCaptureNotShot: jest.fn(async () => undefined), addListener: jest.fn(),
    captureProductStill: jest.fn(async () => ({ index: 2, target: 'side', role: 'view', highResolution: true, depth: true, mask: true, sharpness: 300, frameCount: 3,
      turn: { yaw: -1.5708, shiftX: 0.01, shiftZ: 0, rms: 0.008, inliers: 0.93, iterations: 14, accepted: true } })),
    setProductCaptureFrameLabel: jest.fn(async () => true), setProductCaptureTurnMode: jest.fn(async () => true),
  });
  beforeEach(() => { jest.replaceProperty(Platform, 'OS', 'ios'); });

  it('passes them through, and degrades without the functions', async () => {
    const native = host();
    jest.mocked(requireOptionalNativeModule).mockReturnValue(native);
    const dial: DialState = { front: 'seen', right: 'missing', back: 'off', left: 'missing', top: 'missing', label: 'Görülen yanlar: ön.' };
    await setGuidedLine('x', 'y', true, [], dial);
    expect(native.setProductCaptureGuidance).toHaveBeenLastCalledWith({ line: 'x', progress: 'y', notShotEnabled: true, choices: [], dial });
    await setGuidedLine('x', 'y', true);
    expect(native.setProductCaptureGuidance).toHaveBeenLastCalledWith({ line: 'x', progress: 'y', notShotEnabled: true, choices: [] });
    await expect(setGuidedFrameLabel(0, 'front', null)).resolves.toBe(true);
    expect(native.setProductCaptureFrameLabel).toHaveBeenLastCalledWith(0, 'front', null);
    await setGuidedFrameLabel(1, 'left', 0.7);
    expect(native.setProductCaptureFrameLabel).toHaveBeenLastCalledWith(1, 'left', 0.7);
    await expect(setGuidedTurnMode('turn')).resolves.toBe(true);
    expect(native.setProductCaptureTurnMode).toHaveBeenCalledWith('turn');
    const still = await captureGuidedStill({ target: 'side', role: 'view', part: null, auto: true });
    expect(still.turn).toEqual({ yaw: -1.5708, shiftX: 0.01, shiftZ: 0, rms: 0.008, inliers: 0.93, iterations: 14, accepted: true });
    // An older client: no label, no mode, a still without a turn.
    const { setProductCaptureFrameLabel: _l, setProductCaptureTurnMode: _m, ...rest } = native;
    const older = { ...rest, captureProductStill: jest.fn(async () => ({ index: 0, target: 'front', role: 'view', highResolution: true, depth: true, mask: true,
      sharpness: 300, frameCount: 1 })) };
    jest.mocked(requireOptionalNativeModule).mockReturnValue(older);
    await expect(setGuidedFrameLabel(0, 'front', null)).resolves.toBe(false);
    await expect(setGuidedTurnMode('walk')).resolves.toBe(false);
    expect((await captureGuidedStill({ target: 'front', role: 'view', part: null, auto: true })).turn).toBeNull();
  });
});

describe('flow v3 review fixes (docs/tasks/capture/OC-12-flow-v2-phone.md "Flow v3 review fixes")', () => {
  const FIXTURES = resolve(__dirname, '../../../../packages/photo-model/src/fit/__fixtures__');
  const MANIFEST = JSON.parse(readFileSync(resolve(FIXTURES, 'capture-manifest-v2.json'), 'utf8')) as Record<string, unknown> & { frames: Record<string, unknown>[] };

  it('2: the parser keeps captureMode, turnEpoch and productShift (they go with the request) and refuses them malformed', () => {
    const frames = MANIFEST.frames.map((f, i) => (i === 2 ? { ...f, turnEpoch: 1, productShift: [0.012, -0.004] } : f));
    const parsed = productCaptureManifestOf({ ...MANIFEST, captureMode: 'turn', frames });
    expect(parsed?.captureMode).toBe('turn');
    expect(parsed?.frames[2]).toMatchObject({ productYaw: 0.42, turnEpoch: 1, productShift: [0.012, -0.004] });
    // What the skeleton request posts is JSON.stringify of the parsed manifest: the fields survive it.
    expect(JSON.parse(JSON.stringify(parsed))).toMatchObject({ captureMode: 'turn', frames: [{}, {}, { turnEpoch: 1, productShift: [0.012, -0.004] }] });
    // Absent stays absent (an older manifest).
    const { captureMode: _mode, ...older } = MANIFEST;
    const plain = productCaptureManifestOf({ ...older, frames: MANIFEST.frames.map(({ turnEpoch: _e, productShift: _s, ...f }) => f) })!;
    expect('captureMode' in plain || 'turnEpoch' in plain.frames[2]! || 'productShift' in plain.frames[2]!).toBe(false);
    for (const mode of ['spin', null, 1, '']) expect(productCaptureManifestOf({ ...MANIFEST, captureMode: mode })).toBeNull();
    for (const bad of [{ turnEpoch: -1 }, { turnEpoch: 1.5 }, { turnEpoch: '1' }, { turnEpoch: null }, { productShift: [0.1] }, { productShift: [0.1, null] },
      { productShift: [0.1, 0.2, 0.3] }, { productShift: '0.1,0.2' }, { productShift: null }]) {
      expect(productCaptureManifestOf({ ...MANIFEST, frames: MANIFEST.frames.map((f, i) => (i === 2 ? { ...f, ...bad } : f)) })).toBeNull();
    }
    // The draft keeps them too (a resume reads the epoch and the choice).
    const draft = parseProductCaptureDraft(JSON.stringify({ ...MANIFEST, captureMode: 'walk', frames, status: 'draft', segments: 1 }));
    expect(draft?.captureMode).toBe('walk');
    expect(draft?.frames[2]?.turnEpoch).toBe(1);
  });

  it('round 2, 5/7: the parser keeps turnPivot and turnUnresolved (they go with the request and the labels) and refuses them malformed', () => {
    const frames = MANIFEST.frames.map((f, i) => {
      if (i === 0) { const { productYaw: _y, ...rest } = f as typeof f & { productYaw?: number }; return { ...rest, turnEpoch: 1, turnPivot: [0.42, -1.3], turnUnresolved: true }; }
      return i === 2 ? { ...f, turnEpoch: 1, productShift: [0.012, -0.004], turnPivot: [0.42, -1.3] } : f;
    });
    const parsed = productCaptureManifestOf({ ...MANIFEST, captureMode: 'both', frames });
    expect(parsed?.frames[0]).toMatchObject({ turnEpoch: 1, turnPivot: [0.42, -1.3], turnUnresolved: true });
    expect(parsed?.frames[2]).toMatchObject({ turnEpoch: 1, turnPivot: [0.42, -1.3] });
    expect('turnUnresolved' in parsed!.frames[2]!).toBe(false);
    // The request posts JSON.stringify of the parsed manifest, with the labels merged in: both keys survive.
    const labelled = manifestWithLabels(parsed!, [{ index: 0, face: 'right', faceConfidence: 0.9 }, { index: 2, face: 'front', faceConfidence: null }]);
    expect(JSON.parse(JSON.stringify(labelled))).toMatchObject({ frames: [{ face: 'right', turnPivot: [0.42, -1.3], turnUnresolved: true }, {},
      { face: 'front', turnPivot: [0.42, -1.3], productShift: [0.012, -0.004] }] });
    // The shared fixture (the server agent's): frame 0 unresolved, frame 2 with its pivot.
    const shared = productCaptureManifestOf(MANIFEST)!;
    expect(shared.frames[0]).toMatchObject({ turnUnresolved: true });
    expect(shared.frames[2]).toMatchObject({ turnPivot: (MANIFEST.frames[2] as { turnPivot: unknown }).turnPivot });
    // Absent stays absent.
    const plain = productCaptureManifestOf({ ...MANIFEST, frames: MANIFEST.frames.map(({ turnPivot: _p, turnUnresolved: _u, ...f }) => f) })!;
    expect(plain.frames.some((f) => 'turnPivot' in f || 'turnUnresolved' in f)).toBe(false);
    const missingCoordinate = Array<number>(2);
    missingCoordinate[0] = 0.2;
    for (const bad of [{ turnUnresolved: false }, { turnUnresolved: null }, { turnUnresolved: 1 }, { turnUnresolved: 'true' }, { turnUnresolved: true }, { turnPivot: [0.1] },
      { turnPivot: missingCoordinate },
      { turnPivot: [0.1, null] }, { turnPivot: [0.1, Number.NaN] }, { turnPivot: [0.1, 0.2, 0.3] }, { turnPivot: '0.1,0.2' }, { turnPivot: null }]) {
      expect(productCaptureManifestOf({ ...MANIFEST, frames: MANIFEST.frames.map((f, i) => (i === 2 ? { ...f, ...bad } : f)) })).toBeNull();
    }
    // The draft keeps them too.
    const draft = parseProductCaptureDraft(JSON.stringify({ ...MANIFEST, frames, status: 'draft', segments: 1 }));
    expect(draft?.frames[0]).toMatchObject({ turnUnresolved: true, turnPivot: [0.42, -1.3] });
  });

  it('round 2 M1: the diagnostics detail keeps file names, dotted code names and versions, and still scrubs hosts', () => {
    for (const kept of ['manifest.json invalid', 'e.response.status is 0', 'version 1.2.3.4', 'v1.2.3.4', 'at xhrPost.ts:34', 'frame 0003.jpg missing',
      'read 002.depth failed', 'Cannot read property e.response.data', 'build 1.2.3', '1.2.3.4.5', 'e.g. a timeout', 'objectCapture.test.tsx']) {
      expect(diagnosticsDetail(kept)).toBe(kept);
    }
    for (const [text, scrubbed] of [
      ['Could not connect to api.renoda.app', 'Could not connect to <host>'],
      ['connect to API.Renoda.App:443/vendor/product-captures failed', 'connect to <host> failed'],
      ['10.0.0.12:3100 refused', '<host> refused'], ['host 192.168.1.20 unreachable', 'host <host> unreachable'],
      ['connect localhost:3100', 'connect <host>'], ['localhost refused', '<host> refused'],
      ['resolve api.internal.corp:8080 failed', 'resolve <host> failed'], ['GET cdn.example.net/x/y.glb', 'GET <host>'],
      ['connect private-host:8080 failed', 'connect <host> failed'], ['GET api.internal.corp/v1/path', 'GET <host>'], ['connect api.zone1:8443', 'connect <host>'],
      ['ai.renoda.com.tr down.', '<host> down.'], ['https://api.renoda.app/x?y=1 down', '<url> down'],
    ] as const) {
      expect(diagnosticsDetail(text)).toBe(scrubbed);
    }
  });

  it('10: the diagnostics detail scrubs bare host names, addresses and localhost, and keeps the plain reasons', () => {
    expect(diagnosticsDetail('Could not connect to api.renoda.app')).toBe('Could not connect to <host>');
    expect(diagnosticsDetail('connect to API.Renoda.App:443/vendor/product-captures failed')).toBe('connect to <host> failed');
    expect(diagnosticsDetail('10.0.0.12:3100 refused')).toBe('<host> refused');
    expect(diagnosticsDetail('connect localhost:3100')).toBe('connect <host>');
    expect(diagnosticsDetail('https://api.renoda.app/x?y=1 down')).toBe('<url> down');
    for (const kept of ['status 0', 'deadline 60000 ms', 'xhr error', 'HTTP 502', 'The network connection was lost.', 'NSURLErrorDomain -1004']) {
      expect(diagnosticsDetail(kept)).toBe(kept);
    }
  });
});
