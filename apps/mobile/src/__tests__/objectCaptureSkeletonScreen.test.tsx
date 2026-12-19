import type * as ReactNativeModule from 'react-native';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { requireOptionalNativeModule } from 'expo';
import { act, fireEvent, render, waitFor } from '@testing-library/react-native';
import { Platform } from 'react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import AsyncStorage from '@react-native-async-storage/async-storage';
import i18n from '../i18n';
import { parseProductCaptureDraft, parseProductCaptureManifest, productCaptureFileSource } from '../objectCapture/depthCapture';
import * as GuidedControllerModule from '../objectCapture/guidedController';
import { GuidedController, type GuidedControllerDeps, type GuidedStart } from '../objectCapture/guidedController';
import { appendFailureMessage, confirmedManifest, draftRunning, failedAppendRunning, GuidedCaptureScreen, inferBottomVisible } from '../objectCapture/GuidedCaptureScreen';
import { noteCaptureAiRoute } from '../objectCapture/recording';
import { requestSkeleton, requestSkeletonResult, skeletonFiles, SkeletonRequestError, submitCapture } from '../objectCapture/skeletonRequest';
import { fakeXhr, type FakeAnswer, type FakeXhr, type FakeXhrRegistry } from '../test-utils/fakeXhr';

jest.mock('expo', () => ({ requireOptionalNativeModule: jest.fn() }));
jest.mock('expo-router', () => ({ router: { push: jest.fn(), replace: jest.fn(), back: jest.fn() }, Redirect: jest.fn(() => null),
  useLocalSearchParams: () => ({}), useFocusEffect: jest.fn() }));
jest.mock('../api/client', () => ({ client: { GET: jest.fn(), POST: jest.fn(), PATCH: jest.fn() }, useMe: jest.fn() }));
jest.mock('../api/queryClient', () => ({ queryClient: { invalidateQueries: jest.fn(async () => undefined) } }));
jest.mock('expo-image', () => {
  const { View } = jest.requireActual<typeof ReactNativeModule>('react-native');
  return { Image: (props: Record<string, unknown>) => <View {...props} /> };
});
// OC-15 P2: the product step's list (no products here: the test build goes on without one).
jest.mock('../objectCapture/products.api', () => ({ useScanProducts: () => ({ data: { pages: [] }, isPending: false, isError: false, hasNextPage: false }) }));
jest.mock('../auth/session', () => ({ useSession: { getState: () => ({ getValidAccessToken: async () => 'test-token' }) } }));
// OC-15 P2: the vendor build's screen guard reads the vendor (unused in the test build).
jest.mock('../vendor/vendor.api', () => ({ useVendorMe: () => ({ data: { status: 'APPROVED' }, isLoading: false }) }));
jest.mock('../objectCapture/consent', () => ({
  useObjectCaptureConsent: () => ({ state: 'granted', userId: 'vendor-user-1', text: null, grant: 'unknown', request: null, give: jest.fn(), decline: jest.fn(), undecline: jest.fn() }),
}));

const FIXTURES = resolve(__dirname, '../../../../packages/photo-model/src/fit/__fixtures__');
const MANIFEST = readFileSync(resolve(FIXTURES, 'capture-manifest-v2.json'), 'utf8');
const RESULT = JSON.parse(readFileSync(resolve(FIXTURES, 'skeleton-result.json'), 'utf8')) as Record<string, unknown>;
const CAPTURE_ID = '0b5c7a2e-3f41-4d6b-9a8e-1c2d3e4f5a6b';
/** The fixture's frames: 0 view (depth + conf), 1 close-up (no depth), 2 view (depth). A mask and a stray file too. */
const FILES = [
  { name: '000.depth', uri: 'file:///c/000.depth' }, { name: '000.conf', uri: 'file:///c/000.conf' },
  { name: '002.depth', uri: 'file:///c/002.depth' }, { name: '000.mask', uri: 'file:///c/000.mask' },
  { name: '001.depth', uri: 'https://elsewhere/001.depth' },
];

/**
 * Follow-up (world.map stays on the phone): a capture folder's other files, as a wrong native list would return them with
 * `file://` URIs. Only the three view depth/confidence files may ever reach a request body.
 */
const PHONE_ONLY = [
  { name: 'world.map', uri: 'file:///c/world.map' }, { name: 'draft.json', uri: 'file:///c/draft.json' },
  { name: 'manifest.json', uri: 'file:///c/manifest.json' }, { name: '000.jpg', uri: 'file:///c/000.jpg' },
  { name: '002.jpg', uri: 'file:///c/002.jpg' },
];
const POISONED = [PHONE_ONLY[0]!, ...FILES.slice(0, 2), ...PHONE_ONLY.slice(1), FILES[2]!];
const SENT = FILES.slice(0, 3).map((f) => ({ uri: f.uri, name: f.name, type: 'application/octet-stream' }));
const PHONE_ONLY_TEXT = /world\.map|draft\.json|manifest\.json|\.jpg/;

const CABINET_GLB = readFileSync(resolve(__dirname, '__fixtures__/skeleton-cabinet.glb'));
const WITH_MODEL = { ...RESULT, model: { format: 'glb', base64: CABINET_GLB.toString('base64'), bytes: CABINET_GLB.length } };
const flag = process.env.EXPO_PUBLIC_PRODUCT_DEPTH_CAPTURE;
const nativeModule = (withFiles = true, withAppend = false) => ({
  ...(withAppend ? { prepareProductDepthAppend: jest.fn(async () => undefined) } : {}),
  isProductDepthCaptureSupported: jest.fn(() => true),
  listProductDepthCaptures: jest.fn(async () => []),
  readProductDepthCaptureManifest: jest.fn(async () => MANIFEST),
  readProductDepthCaptureDraft: jest.fn(async () => '{}'),
  deleteProductDepthCapture: jest.fn(async () => undefined),
  startProductDepthCapture: jest.fn(async () => ({ status: 'finished', captureId: CAPTURE_ID, frameCount: 3, endReason: 'done' })),
  setProductCaptureGuidance: jest.fn(async () => undefined),
  setProductCaptureNotShot: jest.fn(async () => undefined),
  captureProductStill: jest.fn(async () => ({})),
  addListener: jest.fn(() => ({ remove: jest.fn() })),
  ...(withFiles ? { listProductDepthCaptureFiles: jest.fn(async () => FILES) } : {}),
});
/** P2 review I3: the real class, kept before a test spies on the module's export. */
const RealController = GuidedController;
const answer = (status: number, body: unknown): FakeAnswer => ({ status, body });
let xhr: FakeXhrRegistry | null = null;
/** Device test 2: the screen's requests go through the global XMLHttpRequest; this fake answers them. */
const serve = (responder: ((request: FakeXhr) => FakeAnswer | undefined) | null) => { xhr = fakeXhr(responder, { global: true }); return xhr; };

beforeEach(async () => {
  jest.replaceProperty(Platform, 'OS', 'ios');
  jest.mocked(requireOptionalNativeModule).mockReset();
  process.env.EXPO_PUBLIC_PRODUCT_DEPTH_CAPTURE = '1';
  // OC-12 P2.5 review: the AI route known off for this owner (not recorded, and so no first-capture probe on the fake XHR).
  await AsyncStorage.clear();
  await noteCaptureAiRoute('vendor-user-1', 'off');
  await i18n.changeLanguage('tr');
});
afterEach(() => {
  xhr?.restore(); xhr = null;
  if (flag === undefined) delete process.env.EXPO_PUBLIC_PRODUCT_DEPTH_CAPTURE; else process.env.EXPO_PUBLIC_PRODUCT_DEPTH_CAPTURE = flag;
  jest.restoreAllMocks();
});

describe('OC-12 S7 E1/E5: the phone client of the skeleton route', () => {
  const manifest = parseProductCaptureManifest(MANIFEST)!;

  it('sends only the view frames\' depth and confidence files the source has, each once (frame 1 is a close-up without depth)', () => {
    expect(skeletonFiles(manifest, [...FILES, FILES[0]!]).map((f) => f.name)).toEqual(['000.depth', '000.conf', '002.depth']);
  });

  it('posts the manifest and the files as {uri,name,type} through XMLHttpRequest with the token and returns the parsed result', async () => {
    const registry = serve(() => answer(200, RESULT));
    const result = await requestSkeletonResult(manifest, FILES.slice(0, 3), { xhr: registry.create, token: async () => 'test-token' });
    expect(result).toEqual(RESULT);
    const request = registry.requests[0]!;
    expect(request.url).toMatch(/\/vendor\/product-captures\/skeleton$/);
    expect(request.method).toBe('POST');
    // The token only: no Content-Type by hand (React Native supplies the boundary).
    expect(request.headers).toEqual({ Authorization: 'Bearer test-token' });
    // Review nit 7: the manifest first, then exactly the three files the source has for view frames.
    expect(request.parts.map(([field]) => field)).toEqual(['manifest', 'files', 'files', 'files']);
    expect(JSON.parse(request.parts[0]![1] as string)).toEqual(manifest);
    expect(request.parts.slice(1).map(([, file]) => file)).toEqual(FILES.slice(0, 3).map((f) => ({ uri: f.uri, name: f.name, type: 'application/octet-stream' })));
  });

  it('device test 2: the default request is the global XMLHttpRequest, never fetch', async () => {
    const registry = serve(() => answer(200, RESULT));
    const fetchSpy = jest.spyOn(globalThis, 'fetch' as never);
    await requestSkeletonResult(manifest, [], { token: async () => 't' });
    expect(registry.requests).toHaveLength(1);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it.each([
    ['a server error code', answer(400, { code: 'DEPTH_INVALID' }), 'DEPTH_INVALID', 400, 'HTTP 400'],
    ['a 404 while the route is off', answer(404, { code: 'NOT_FOUND' }), 'NOT_FOUND', 404, 'HTTP 404'],
    ['a plain-text error', answer(502, 'Bad gateway'), 'HTTP_ERROR', 502, 'HTTP 502'],
    ['an answer outside the contract', answer(200, { ...RESULT, templateMatch: false }), 'INVALID_RESPONSE', 200, 'invalid answer'],
    ['no network', { error: 'The Internet connection appears to be offline.' }, 'NETWORK', 0, 'The Internet connection appears to be offline.'],
    ['the XHR timeout', 'timeout' as const, 'TIMEOUT', 0, 'deadline 60000 ms'],
  ])('throws SkeletonRequestError on %s, with its reason for the diagnostics', async (_name, reply, code, status, detail) => {
    const registry = serve(() => reply);
    const error = await requestSkeletonResult(manifest, [], { xhr: registry.create, token: async () => 't' }).catch((e: unknown) => e) as SkeletonRequestError;
    expect(error).toEqual(new SkeletonRequestError(code, status));
    expect(error.detail).toBe(detail);
  });

  it('not signed in: UNAUTHORIZED and no request', async () => {
    const registry = serve(() => answer(200, RESULT));
    await expect(requestSkeletonResult(manifest, [], { xhr: registry.create, token: async () => null })).rejects.toEqual(new SkeletonRequestError('UNAUTHORIZED', 401));
    expect(registry.requests).toHaveLength(0);
  });

  it('review nit 8: our deadline covers the whole request and aborts it; an abort from elsewhere is NETWORK', async () => {
    const registry = serve(null);
    await expect(requestSkeletonResult(manifest, [], { xhr: registry.create, token: async () => 't', timeoutMs: 5 }))
      .rejects.toEqual(new SkeletonRequestError('TIMEOUT', 0));
    expect(registry.requests[0]!.aborted).toBe(true);
    const pending = submitCapture(manifest, [], { xhr: registry.create, token: async () => 't' }).catch((e: unknown) => e);
    await new Promise((r) => setTimeout(r, 0));
    registry.requests[1]!.abort();
    expect(await pending).toEqual(new SkeletonRequestError('NETWORK', 0));
  });

  it('submit: the same body to the submit route; its id and expiry, or the server\'s code', async () => {
    const registry = serve((request) => (request.url.endsWith('/submit') ? answer(201, { id: 's1', expiresAt: '2026-12-26T10:00:00.000Z' }) : undefined));
    expect(await submitCapture(manifest, FILES.slice(0, 3), { xhr: registry.create, token: async () => 't' })).toEqual({ id: 's1', expiresAt: '2026-12-26T10:00:00.000Z' });
    expect(registry.requests[0]!.parts.map(([field]) => field)).toEqual(['manifest', 'files', 'files', 'files']);
    registry.responder = () => answer(403, { code: 'SUBMIT_NOT_OPEN' });
    await expect(submitCapture(manifest, [], { xhr: registry.create, token: async () => 't' })).rejects.toEqual(new SkeletonRequestError('SUBMIT_NOT_OPEN', 403));
    registry.responder = () => answer(201, { id: 's1' });
    await expect(submitCapture(manifest, [], { xhr: registry.create, token: async () => 't' })).rejects.toEqual(new SkeletonRequestError('INVALID_RESPONSE', 201));
  });

  it('the native file source is optional and keeps only depth/confidence rows with file URIs', async () => {
    jest.mocked(requireOptionalNativeModule).mockReturnValue(nativeModule(false));
    expect(productCaptureFileSource()).toBeNull();
    jest.mocked(requireOptionalNativeModule).mockReturnValue(nativeModule());
    expect((await productCaptureFileSource()!('vendor-user-1', CAPTURE_ID)).map((f) => f.name)).toEqual(['000.depth', '000.conf', '002.depth']);
  });
});

describe('follow-up: world.map, draft.json and the stills stay on the phone', () => {
  const manifest = parseProductCaptureManifest(MANIFEST)!;

  it('the native file source drops every row that is not NNN.depth or NNN.conf (world.map, draft.json, manifest.json, stills)', async () => {
    jest.mocked(requireOptionalNativeModule).mockReturnValue({ ...nativeModule(), listProductDepthCaptureFiles: jest.fn(async () => POISONED) });
    const listed = await productCaptureFileSource()!('vendor-user-1', CAPTURE_ID);
    expect(listed.map((f) => f.name)).toEqual(['000.depth', '000.conf', '002.depth']);
  });

  it.each([
    ['skeleton', (files: typeof POISONED, deps: Parameters<typeof requestSkeleton>[2]) => requestSkeleton(manifest, files, deps)],
    ['submit', (files: typeof POISONED, deps: Parameters<typeof submitCapture>[2]) => submitCapture(manifest, files, deps)],
  ] as const)('the %s request body is the manifest field and the manifest-named depth files only, even from a poisoned list', async (route, send) => {
    const registry = serve(() => (route === 'submit' ? answer(201, { id: 's1', expiresAt: '2026-12-26T10:00:00.000Z' }) : answer(200, RESULT)));
    await send(POISONED, { xhr: registry.create, token: async () => 't' });
    const parts = registry.requests[0]!.parts;
    expect(parts.map(([field]) => field)).toEqual(['manifest', 'files', 'files', 'files']);
    expect(parts.slice(1).map(([, file]) => file)).toEqual(SENT);
    expect(parts.slice(1).some(([, file]) => PHONE_ONLY_TEXT.test(JSON.stringify(file)))).toBe(false);
  });
});

describe('OC-12 preview and one request: the client', () => {
  const manifest = parseProductCaptureManifest(MANIFEST)!;
  it('requestSkeleton asks ?model=glb and returns the model bytes; a malformed model is dropped, not an error', async () => {
    const registry = serve(() => answer(200, WITH_MODEL));
    const { result, model } = await requestSkeleton(manifest, [], { xhr: registry.create, token: async () => 't' });
    expect(registry.requests[0]!.url).toMatch(/\/vendor\/product-captures\/skeleton\?model=glb$/);
    expect(result).toEqual(RESULT);
    expect(Buffer.from(model!).equals(CABINET_GLB)).toBe(true);
    registry.responder = () => answer(200, { ...RESULT, model: { format: 'glb', base64: '%%%' } });
    const bad = await requestSkeleton(manifest, [], { xhr: registry.create, token: async () => 't' });
    expect(bad.model).toBeNull();
  });

  it('W1.4 (§12.4): a template mismatch never carries a model, even if the answer had one', async () => {
    const registry = serve(() => answer(200, { ...WITH_MODEL, templateMatch: false, fitted: null }));
    const { result, model } = await requestSkeleton(manifest, [], { xhr: registry.create, token: async () => 't' });
    expect(result.templateMatch).toBe(false);
    expect(model).toBeNull();
  });
});

/**
 * OC-12 §12 P2.3: starts a capture and, when its first measure shows the confirm sheet, answers it as prefilled (an
 * unknown wall: no). A capture that is not measured shows no sheet.
 */
async function startConfirmed(screen: Awaited<ReturnType<typeof render>>, answer: (screen: Awaited<ReturnType<typeof render>>) => Promise<void> = async () => undefined) {
  await fireEvent.press(screen.getByTestId('guided-start'));
  await confirmSheet(screen, answer);
}

/** A start whose capture shows no sheet (not measured, already confirmed, or still in its label wait). */
const pressStart = (screen: Awaited<ReturnType<typeof render>>) => fireEvent.press(screen.getByTestId('guided-start'));

/**
 * OC-12 §12 P2.3: answers the confirm sheet (as prefilled; an unknown answer: no). P2 review minor: a sheet that never
 * shows fails the test (a capture that is not measured presses "guided-start" itself).
 */
async function confirmSheet(screen: Awaited<ReturnType<typeof render>>, answer: (screen: Awaited<ReturnType<typeof render>>) => Promise<void> = async () => undefined) {
  await waitFor(() => expect(screen.getByTestId('guided-confirm-sheet')).toBeTruthy(), { timeout: 400 });
  await answer(screen);
  if (screen.queryByTestId('guided-confirm-againstWall-no')) await fireEvent.press(screen.getByTestId('guided-confirm-againstWall-no'));
  if (screen.queryByTestId('guided-confirm-bottomVisible-no') && screen.getByTestId('guided-confirm-send').props.accessibilityState?.disabled)
    await fireEvent.press(screen.getByTestId('guided-confirm-bottomVisible-no'));
  await fireEvent.press(screen.getByTestId('guided-confirm-send'));
}

describe('OC-12 S7 E6: the card on the guided screen', () => {
  const wrap = () => render(<SafeAreaProvider initialMetrics={{ frame: { x: 0, y: 0, width: 390, height: 844 }, insets: { top: 0, bottom: 0, left: 0, right: 0 } }}>
    <GuidedCaptureScreen /></SafeAreaProvider>);

  it('after a finished capture: measured is current while the request runs, then the result card with one request', async () => {
    jest.mocked(requireOptionalNativeModule).mockReturnValue(nativeModule());
    const registry = serve(null);
    const screen = await wrap();
    await startConfirmed(screen);
    await waitFor(() => expect(screen.getByTestId('skeleton-step-measured').props.children).toBe('Ölçüldü (sürüyor)'));
    expect(screen.queryByTestId('skeleton-title')).toBeNull();
    await waitFor(() => expect(registry.requests).toHaveLength(1));
    registry.requests[0]!.respond(200, RESULT);
    await waitFor(() => expect(screen.getByTestId('skeleton-title')).toBeTruthy());
    expect(screen.getByTestId('skeleton-request').props.children).toBe('Sağ yandan bir fotoğraf daha çek');
    expect(screen.getByTestId('skeleton-step-check').props.children).toBe('→ Kontrol (tamam)');
    expect(screen.queryByTestId('skeleton-error')).toBeNull();
  });

  it('a failed request: the card failed at measured and the error line', async () => {
    jest.mocked(requireOptionalNativeModule).mockReturnValue(nativeModule());
    serve(() => answer(400, { code: 'DEPTH_INVALID' }));
    const screen = await wrap();
    await startConfirmed(screen);
    await waitFor(() => expect(screen.getByTestId('skeleton-error').props.children).toBe(i18n.t('objectCapture.skeleton.requestFailed')));
    expect(screen.getByTestId('skeleton-step-measured').props.children).toBe('Ölçüldü (olmadı)');
    // OC-12 §23 P1.6: the request's own failure has its line, not the failed run's sentence.
    expect(screen.queryByTestId('skeleton-failed-reason')).toBeNull();
  });

  it('OC-12 §23 P1.6: a failed run with too few aligned stills says why and its one action appends stills', async () => {
    const native = nativeModule(true, true);
    jest.mocked(requireOptionalNativeModule).mockReturnValue(native);
    const { estimatedSides: _e, droppedSides: _d, ...rest } = RESULT;
    serve(() => answer(200, { ...rest, stage: 'failed', failedAt: 'measured', failedReason: 'too_few_aligned', fitted: null, unseen: [] }));
    const screen = await wrap();
    await startConfirmed(screen);
    await waitFor(() => expect(screen.getByTestId('skeleton-failed-reason').props.children)
      .toBe('Kareler birleşmedi. Ürünü bırak, etrafında yürüyerek birkaç kare daha çek.'));
    expect(screen.queryByTestId('skeleton-error')).toBeNull();
    await fireEvent.press(screen.getByTestId('skeleton-failed-action'));
    await waitFor(() => expect(native.prepareProductDepthAppend).toHaveBeenCalledTimes(1));
  });

  it('device test 2: a failed request writes its code and reason to the diagnostics (no URL, no token, no body)', async () => {
    const native = { ...nativeModule(), appendProductCaptureDiagnostics: jest.fn(async () => true) };
    jest.mocked(requireOptionalNativeModule).mockReturnValue(native);
    serve(() => ({ error: 'Could not connect to the server. https://api.example/vendor/product-captures/skeleton?model=glb' }));
    const screen = await wrap();
    await startConfirmed(screen);
    await waitFor(() => expect(screen.getByTestId('skeleton-error')).toBeTruthy());
    expect(native.appendProductCaptureDiagnostics).toHaveBeenCalledWith({ event: 'request', kind: 'skeleton', ok: false, ms: expect.any(Number),
      code: 'NETWORK', detail: 'Could not connect to the server. <url>' });
    xhr!.restore();
    serve(() => answer(400, { code: 'DEPTH_INVALID', message: 'body text never logged' }));
    native.appendProductCaptureDiagnostics.mockClear();
    await pressStart(screen);
    await waitFor(() => expect(native.appendProductCaptureDiagnostics).toHaveBeenCalledWith({ event: 'request', kind: 'skeleton', ok: false,
      ms: expect.any(Number), code: 'DEPTH_INVALID', status: 400, detail: 'HTTP 400' }));
    expect(JSON.stringify(native.appendProductCaptureDiagnostics.mock.calls)).not.toMatch(/body text|test-token/);
  });

  it('without the native file source (no S7b yet): no request and no card', async () => {
    jest.mocked(requireOptionalNativeModule).mockReturnValue(nativeModule(false));
    const registry = serve(() => answer(200, RESULT));
    const screen = await wrap();
    await pressStart(screen);
    await waitFor(() => expect(screen.getByTestId('guided-result')).toBeTruthy());
    expect(registry.requests).toHaveLength(0);
    expect(screen.queryByTestId('skeleton-result')).toBeNull();
  });

  it('review finding 2: a reply that comes after a new capture started is dropped (never shown under the new one)', async () => {
    const native = nativeModule();
    jest.mocked(requireOptionalNativeModule).mockReturnValue(native);
    const registry = serve(null);
    const screen = await wrap();
    await startConfirmed(screen);
    await waitFor(() => expect(screen.getByTestId('skeleton-step-measured').props.children).toBe('Ölçüldü (sürüyor)'));
    // The first capture's measurement is still waiting; a second capture starts and is paused.
    native.startProductDepthCapture.mockResolvedValueOnce({ status: 'paused', captureId: CAPTURE_ID, frameCount: 2, endReason: 'paused' } as never);
    await pressStart(screen);
    await waitFor(() => expect(screen.getByTestId('guided-result').props.children).toBe('Ara verildi: 2 kare. Kaldığın yerden devam edebilirsin.'));
    expect(screen.queryByTestId('skeleton-result')).toBeNull();
    registry.requests[0]!.respond(200, RESULT);
    await new Promise((r) => setTimeout(r, 20));
    expect(screen.queryByTestId('skeleton-result')).toBeNull();
    expect(screen.queryByTestId('skeleton-title')).toBeNull();
  });

  it('preview: with a model the card offers "Modeli döndür" (W1.4), which opens the GLB view; close hides it', async () => {
    jest.mocked(requireOptionalNativeModule).mockReturnValue(nativeModule());
    serve(() => answer(200, WITH_MODEL));
    const screen = await wrap();
    await startConfirmed(screen);
    await waitFor(() => expect(screen.getByTestId('skeleton-preview')).toBeTruthy());
    expect(screen.getByRole('button', { name: 'Modeli döndür' })).toBe(screen.getByTestId('skeleton-preview'));
    expect(screen.queryByText('Gerçek ölçekte önizle')).toBeNull();
    expect(screen.queryByTestId('glb-preview')).toBeNull();
    await fireEvent.press(screen.getByTestId('skeleton-preview'));
    expect(screen.getByTestId('glb-preview-size').props.children).toMatch(/^Genişlik 80\.\d cm/);
    await fireEvent.press(screen.getByTestId('skeleton-preview-close'));
    expect(screen.queryByTestId('glb-preview')).toBeNull();
  });

  // OC-12 §21.5: the button is always shown after a done result; without a model it is disabled, with its reason.
  it('no model: the preview button is shown disabled with the reason, and a press opens nothing', async () => {
    jest.mocked(requireOptionalNativeModule).mockReturnValue(nativeModule());
    serve(() => answer(200, RESULT));
    const screen = await wrap();
    await startConfirmed(screen);
    await waitFor(() => expect(screen.getByTestId('skeleton-title')).toBeTruthy());
    expect(screen.getByTestId('skeleton-preview').props.accessibilityState.disabled).toBe(true);
    // Flow v3 review (finding 8): a matching fit without a model and without too few aligned stills reads neutrally.
    expect(screen.getByTestId('skeleton-preview-why').props.children).toBe('Önizleme şu an hazırlanamadı');
    await fireEvent.press(screen.getByTestId('skeleton-preview'));
    expect(screen.queryByTestId('glb-preview')).toBeNull();
    // The title says what was made, with the manifest's template and still count.
    expect(screen.getByTestId('skeleton-title').props.children).toBe('Ölçülerinden şablon modeli kuruldu');
    expect(screen.getByTestId('skeleton-subtitle').props.children).toMatch(/şablonu, \d+ kare$/);
  });

  it('one request: "Sağ yandan bir fotoğraf daha çek" appends to the measured capture and resumes it', async () => {
    const native = nativeModule(true, true);
    native.readProductDepthCaptureDraft.mockResolvedValue(JSON.stringify({ ...JSON.parse(MANIFEST), status: 'draft', segments: 1 }));
    jest.mocked(requireOptionalNativeModule).mockReturnValue(native);
    serve(() => answer(200, RESULT));
    const screen = await wrap();
    await startConfirmed(screen);
    await waitFor(() => expect(screen.getByTestId('skeleton-request-action')).toBeTruthy());
    native.startProductDepthCapture.mockResolvedValueOnce({ status: 'paused', captureId: CAPTURE_ID, frameCount: 4, endReason: 'paused' } as never);
    await fireEvent.press(screen.getByTestId('skeleton-request-action'));
    await waitFor(() => expect(native.startProductDepthCapture).toHaveBeenLastCalledWith('vendor-user-1', expect.any(Object), { resumeCaptureId: CAPTURE_ID, diagnostics: true }));
    expect(native.prepareProductDepthAppend).toHaveBeenCalledWith('vendor-user-1', CAPTURE_ID);
  });

  it('OC-14 §4: the one request\'s append starts with the card\'s side (appendSide)', async () => {
    const native = nativeModule(true, true);
    native.readProductDepthCaptureDraft.mockResolvedValue(JSON.stringify({ ...JSON.parse(MANIFEST), status: 'draft', segments: 1 }));
    jest.mocked(requireOptionalNativeModule).mockReturnValue(native);
    serve(() => answer(200, RESULT));
    const started: GuidedStart[] = [];
    const spy = jest.spyOn(GuidedControllerModule, 'GuidedController').mockImplementation(((start: GuidedStart, deps: GuidedControllerDeps) => {
      started.push(start);
      return new RealController(start, deps);
    }) as never);
    const screen = await wrap();
    await startConfirmed(screen);
    await waitFor(() => expect(screen.getByTestId('skeleton-request-action')).toBeTruthy());
    native.startProductDepthCapture.mockResolvedValueOnce({ status: 'paused', captureId: CAPTURE_ID, frameCount: 4, endReason: 'paused' } as never);
    await fireEvent.press(screen.getByTestId('skeleton-request-action'));
    await waitFor(() => expect(native.startProductDepthCapture).toHaveBeenLastCalledWith('vendor-user-1', expect.any(Object), { resumeCaptureId: CAPTURE_ID, diagnostics: true }));
    expect(started.at(-1)!.appendSide).toBe('right');
    expect(started.at(-1)!.appendStills).toBeUndefined();
    spy.mockRestore();
  });

  /** A finished, measured capture whose one photo request ran an append that ended with `end` (a result or a rejection). */
  const appendEnding = async (end: { resolve: unknown } | { reject: unknown }, listed: unknown[] = []) => {
    const native = nativeModule(true, true);
    native.readProductDepthCaptureDraft.mockResolvedValue(JSON.stringify({ ...JSON.parse(MANIFEST), status: 'draft', segments: 2, append: true }));
    native.listProductDepthCaptures.mockResolvedValue(listed as never);
    jest.mocked(requireOptionalNativeModule).mockReturnValue(native);
    const registry = serve(() => answer(200, RESULT));
    const screen = await wrap();
    await startConfirmed(screen);
    await waitFor(() => expect(screen.getByTestId('skeleton-request-action')).toBeTruthy());
    expect(registry.requests).toHaveLength(1);
    if ('resolve' in end) native.startProductDepthCapture.mockResolvedValueOnce(end.resolve as never);
    else native.startProductDepthCapture.mockRejectedValueOnce(end.reject);
    await fireEvent.press(screen.getByTestId('skeleton-request-action'));
    await waitFor(() => expect(native.startProductDepthCapture).toHaveBeenLastCalledWith('vendor-user-1', expect.any(Object), { resumeCaptureId: CAPTURE_ID, diagnostics: true }));
    return { native, registry, screen };
  };
  const APPEND_PAUSED = 'Ek kare ara verildi; isteğe yeniden dokununca yeni bir ek kare çekilir.';

  it.each([
    ['paused', { resolve: { status: 'paused', captureId: CAPTURE_ID, frameCount: 4, endReason: 'paused' } }, APPEND_PAUSED],
    ['paused on a storage failure', { resolve: { status: 'paused', captureId: CAPTURE_ID, frameCount: 4, endReason: 'storage' } }, APPEND_PAUSED],
    ['interrupted', { reject: Object.assign(new Error('INTERRUPTED'), { code: 'INTERRUPTED' }) }, APPEND_PAUSED],
    ['cancelled', { resolve: { status: 'cancelled' } }, 'Çekim iptal edildi.'],
  ])('wave 1 review: an append that ends %s restores the finished capture\'s card (measured again) and promises no resume', async (_name, end, line) => {
    const { registry, screen } = await appendEnding(end);
    await waitFor(() => expect(screen.getByTestId('guided-result').props.children).toBe(line));
    await waitFor(() => expect(registry.requests).toHaveLength(2));
    await waitFor(() => expect(screen.getByTestId('skeleton-request-action')).toBeTruthy());
    expect(screen.getByTestId('skeleton-title')).toBeTruthy();
    expect(screen.getByTestId('guided-result').props.children).not.toMatch(/Kaldığın yerden|Ara verilen çekimlerden/);
    // "Tekrar dene" would resume the append draft: the request takes a new still instead.
    expect(screen.queryByTestId('guided-retry')).toBeNull();
  });

  it('wave 1 review: a paused append\'s folder is never a draft row (its "Sil" would delete the finished capture)', async () => {
    const row = { captureId: CAPTURE_ID, createdAt: '2026-11-20T10:00:00.000Z', status: 'draft', templateId: 'armchair', frameCount: 3 };
    const other = { ...row, captureId: '1b5c7a2e-3f41-4d6b-9a8e-1c2d3e4f5a6b' };
    const { screen } = await appendEnding({ resolve: { status: 'paused', captureId: CAPTURE_ID, frameCount: 4, endReason: 'paused' } }, [row, other]);
    await waitFor(() => expect(screen.getByTestId('guided-result').props.children).toBe(APPEND_PAUSED));
    await waitFor(() => expect(screen.getByTestId(`guided-resume-${other.captureId}`)).toBeTruthy());
    expect(screen.queryByTestId(`guided-resume-${CAPTURE_ID}`)).toBeNull();
    expect(screen.queryByTestId(`guided-delete-${CAPTURE_ID}`)).toBeNull();
  });

  it('wave 1 review: a full capture (40 stills) says so and asks the phone for nothing', async () => {
    const parsed = JSON.parse(MANIFEST) as { frames: Record<string, unknown>[] };
    const frame = parsed.frames[0]!;
    const full = { ...parsed, frames: Array.from({ length: 40 }, (_, i) => JSON.parse(JSON.stringify(frame).replace(/"000\./g, `"${String(i).padStart(3, '0')}.`).replace('"index":0', `"index":${i}`))) };
    expect(parseProductCaptureManifest(JSON.stringify(full))?.frames).toHaveLength(40);
    const native = nativeModule(true, true);
    native.readProductDepthCaptureManifest.mockResolvedValue(JSON.stringify(full));
    jest.mocked(requireOptionalNativeModule).mockReturnValue(native);
    serve(() => answer(200, RESULT));
    const screen = await wrap();
    await startConfirmed(screen);
    await waitFor(() => expect(screen.getByTestId('skeleton-request-action')).toBeTruthy());
    await waitFor(() => expect(screen.getByTestId('skeleton-subtitle').props.children).toMatch(/40 kare$/));
    await fireEvent.press(screen.getByTestId('skeleton-request-action'));
    await waitFor(() => expect(screen.getByTestId('skeleton-error').props.children).toBe('Bu çekim dolu: daha fazla kare eklenemez.'));
    expect(native.prepareProductDepthAppend).not.toHaveBeenCalled();
    expect(i18n.t('objectCapture.skeleton.appendFailed.full', { lng: 'en' })).toBe('This capture is full: no more stills can be added.');
    expect(i18n.t('objectCapture.skeleton.appendPaused', { lng: 'en' })).toBe('The extra still was paused; tap the request again to take a new one.');
  });

  it('one request: without the native append there is no action button', async () => {
    jest.mocked(requireOptionalNativeModule).mockReturnValue(nativeModule());
    serve(() => answer(200, RESULT));
    const screen = await wrap();
    await startConfirmed(screen);
    await waitFor(() => expect(screen.getByTestId('skeleton-title')).toBeTruthy());
    expect(screen.queryByTestId('skeleton-request-action')).toBeNull();
  });

  // OC-12 §22.3 W1.2: the append's native code is kept and read as its own line.
  it.each([
    ['NOT_FOUND', { code: 'NOT_FOUND' }, 'Bu çekime ek kare eklenemiyor: çekim ya da AR haritası bulunamadı. Eksik yanı da çekerek yeni bir çekim başlat.'],
    ['BUSY', { code: 'BUSY' }, 'Çekim şu an kaydediliyor; birkaç saniye sonra yeniden dene.'],
    ['another code', { code: 'INVALID_ARGUMENT' }, 'Ek kare eklenemedi (INVALID_ARGUMENT).'],
    ['no code', new Error('boom'), 'Ek kare eklenemedi (UNKNOWN).'],
  ])('W1.2 one request: a failed append (%s) shows its own line and starts nothing', async (_name, failure, line) => {
    const native = nativeModule(true, true);
    native.prepareProductDepthAppend!.mockRejectedValueOnce(failure);
    jest.mocked(requireOptionalNativeModule).mockReturnValue(native);
    serve(() => answer(200, RESULT));
    const screen = await wrap();
    await startConfirmed(screen);
    await waitFor(() => expect(screen.getByTestId('skeleton-request-action')).toBeTruthy());
    const starts = native.startProductDepthCapture.mock.calls.length;
    await fireEvent.press(screen.getByTestId('skeleton-request-action'));
    await waitFor(() => expect(screen.getByTestId('skeleton-error').props.children).toBe(line));
    expect(native.startProductDepthCapture.mock.calls.length).toBe(starts);
  });

  it('W1.2 one request: a prepared append whose draft does not read back is its own code, not a missing AR map', async () => {
    const native = nativeModule(true, true);
    native.readProductDepthCaptureDraft.mockResolvedValue(null as never);
    jest.mocked(requireOptionalNativeModule).mockReturnValue(native);
    serve(() => answer(200, RESULT));
    const screen = await wrap();
    await startConfirmed(screen);
    await waitFor(() => expect(screen.getByTestId('skeleton-request-action')).toBeTruthy());
    await fireEvent.press(screen.getByTestId('skeleton-request-action'));
    await waitFor(() => expect(screen.getByTestId('skeleton-error').props.children).toBe('Ek kare eklenemedi (DRAFT_UNREADABLE).'));
  });

  it('W1.2 the append lines in English', () => {
    expect(appendFailureMessage({ code: 'NOT_FOUND' })).toBe(i18n.t('objectCapture.skeleton.appendFailed.NOT_FOUND'));
    expect(i18n.t('objectCapture.skeleton.appendFailed.NOT_FOUND', { lng: 'en' }))
      .toBe('No more stills can be added to this capture: the capture or its AR map was not found. Start a new capture and shoot the missing side too.');
    expect(i18n.t('objectCapture.skeleton.appendFailed.BUSY', { lng: 'en' })).toBe('The capture is being saved right now; try again in a few seconds.');
    expect(i18n.t('objectCapture.skeleton.appendFailed.other', { lng: 'en', code: 'STORAGE_FAILED' })).toBe('The extra still could not be added (STORAGE_FAILED).');
  });

  it('W1.3 the capture form insets its scroll view above the keyboard (the material-hint field stays visible)', async () => {
    jest.mocked(requireOptionalNativeModule).mockReturnValue(nativeModule());
    const screen = await wrap();
    expect(screen.getByTestId('guided-hint')).toBeTruthy();
    const scrolls: Record<string, unknown>[] = [];
    const walk = (node: { type: string; props: Record<string, unknown>; children: unknown[] } | string) => {
      if (typeof node === 'string') return;
      if (node.type === 'RCTScrollView') scrolls.push(node.props);
      node.children.forEach((child) => walk(child as never));
    };
    walk(screen.root as never);
    expect(scrolls.map((props) => props.automaticallyAdjustKeyboardInsets)).toEqual([true]);
  });

  it('"Onaya gönder" (test stack): posts to the submit route and shows the expiry; off the test list it says so', async () => {
    jest.mocked(requireOptionalNativeModule).mockReturnValue(nativeModule());
    const registry = serve((request) => (request.url.includes('/submit')
      ? answer(201, { id: 's1', expiresAt: '2026-12-26T10:00:00.000Z', result: RESULT }) : answer(200, RESULT)));
    const screen = await wrap();
    // P2 review I1: the sheet answered "against a wall: yes, bottom: no"; the submit carries them as the skeleton request does.
    await fireEvent.press(screen.getByTestId('guided-start'));
    await waitFor(() => expect(screen.getByTestId('guided-confirm-sheet')).toBeTruthy());
    await fireEvent.press(screen.getByTestId('guided-confirm-againstWall-yes'));
    await fireEvent.press(screen.getByTestId('guided-confirm-bottomVisible-no'));
    await fireEvent.press(screen.getByTestId('guided-confirm-send'));
    await waitFor(() => expect(screen.getByTestId('skeleton-submit')).toBeTruthy());
    await fireEvent.press(screen.getByTestId('skeleton-submit'));
    await waitFor(() => expect(screen.getByTestId('skeleton-submit-line').props.children).toBe('Onaya gönderildi. Test kaydı en geç 2026-12-26 tarihinde silinir.'));
    const submits = registry.requests.filter((r) => r.url.endsWith('/vendor/product-captures/submit'));
    expect(submits).toHaveLength(1);
    const body = JSON.parse(submits[0]!.parts[0]![1] as string) as Record<string, unknown>;
    expect(body).toMatchObject({ againstWall: true, bottomVisible: false });
    expect(body.declaredUnseen).toContain('back');
    const measuredBody = JSON.parse(registry.requests.find((r) => !r.url.includes('/submit'))!.parts[0]![1] as string) as Record<string, unknown>;
    expect(measuredBody).toMatchObject({ againstWall: true, bottomVisible: false });
    registry.responder = (request) => (request.url.includes('/submit') ? answer(403, { code: 'SUBMIT_NOT_OPEN' }) : answer(200, RESULT));
    await fireEvent.press(screen.getByTestId('skeleton-submit'));
    await waitFor(() => expect(screen.getByTestId('skeleton-submit-line').props.children).toBe('Onaya gönderme şimdilik yalnız test hesaplarına açık.'));
  });

  it('follow-up: the screen\'s skeleton and "Onaya gönder" bodies take their files from the native list only, filtered', async () => {
    const native = { ...nativeModule(), listProductDepthCaptureFiles: jest.fn(async () => POISONED) };
    jest.mocked(requireOptionalNativeModule).mockReturnValue(native);
    const registry = serve((request) => (request.url.includes('/submit')
      ? answer(201, { id: 's1', expiresAt: '2026-12-26T10:00:00.000Z', result: RESULT }) : answer(200, RESULT)));
    const screen = await wrap();
    await startConfirmed(screen);
    await waitFor(() => expect(screen.getByTestId('skeleton-submit')).toBeTruthy());
    await fireEvent.press(screen.getByTestId('skeleton-submit'));
    await waitFor(() => expect(registry.requests.some((r) => r.url.endsWith('/submit'))).toBe(true));
    // Both requests ask the native list for this owner's capture, once each; nothing else names a file.
    expect(native.listProductDepthCaptureFiles.mock.calls).toEqual([['vendor-user-1', CAPTURE_ID], ['vendor-user-1', CAPTURE_ID]]);
    expect(registry.requests.map((r) => r.url.replace(/^.*\/vendor\/product-captures\//, ''))).toEqual(['skeleton?model=glb', 'submit']);
    for (const request of registry.requests) {
      expect(request.parts.map(([field]) => field)).toEqual(['manifest', 'files', 'files', 'files']);
      expect(request.parts.slice(1).map(([, file]) => file)).toEqual(SENT);
      expect(request.parts.slice(1).some(([, file]) => PHONE_ONLY_TEXT.test(JSON.stringify(file)))).toBe(false);
    }
  });

  it('flow v3 review 9: the skeleton and submit requests carry the labels the capture decided (one the host could no longer take)', async () => {
    jest.mocked(requireOptionalNativeModule).mockReturnValue(nativeModule());
    // The run decided frame 0 is the right side (an AI answer after the host ended); the stored manifest still says front.
    jest.spyOn(GuidedController.prototype, 'frameLabels', 'get').mockReturnValue([{ index: 0, face: 'right', faceConfidence: 0.9 }]);
    const registry = serve((request) => (request.url.includes('/submit')
      ? answer(201, { id: 's1', expiresAt: '2026-12-26T10:00:00.000Z', result: RESULT }) : answer(200, RESULT)));
    const screen = await wrap();
    await startConfirmed(screen);
    await waitFor(() => expect(screen.getByTestId('skeleton-submit')).toBeTruthy());
    await fireEvent.press(screen.getByTestId('skeleton-submit'));
    await waitFor(() => expect(registry.requests.some((r) => r.url.endsWith('/submit'))).toBe(true));
    const posted = registry.requests.map((r) => JSON.parse(r.parts[0]![1] as string) as { captureMode?: string; frames: Record<string, unknown>[] });
    expect(posted).toHaveLength(2);
    for (const manifest of posted) {
      expect(manifest.frames[0]).toMatchObject({ face: 'right', faceConfidence: 0.9, turnPivot: [0.12, -1.85], turnUnresolved: true });
      // The shared contract's keys go with it (the fixture's "both" and frame 2's epoch and shift).
      expect(manifest.captureMode).toBe(JSON.parse(MANIFEST).captureMode);
      expect(manifest.frames[2]).toMatchObject({ turnEpoch: JSON.parse(MANIFEST).frames[2].turnEpoch, productShift: JSON.parse(MANIFEST).frames[2].productShift });
    }
  });

  it('flow v3 review round 2 M2: while an AI call is out after the end the card shows measuring, nothing new can start, then the request goes', async () => {
    const native = nativeModule();
    jest.mocked(requireOptionalNativeModule).mockReturnValue(native);
    let release: () => void = () => undefined;
    const settled = jest.spyOn(GuidedController.prototype, 'settled').mockImplementation(() => new Promise<void>((resolve) => { release = resolve; }));
    const registry = serve(null);
    const screen = await wrap();
    await pressStart(screen);
    await waitFor(() => expect(settled).toHaveBeenCalledTimes(1));
    // The wait: the card says measuring, the start is busy (a press starts nothing) and no request is out yet.
    await waitFor(() => expect(screen.getByTestId('skeleton-step-measured').props.children).toBe('Ölçüldü (sürüyor)'));
    expect(screen.getByTestId('guided-start').props.accessibilityState).toMatchObject({ disabled: true });
    await pressStart(screen);
    expect(native.startProductDepthCapture).toHaveBeenCalledTimes(1);
    expect(registry.requests).toHaveLength(0);
    // The AI call settles: the finished capture's request goes, and the start is free again.
    release();
    await confirmSheet(screen);
    await waitFor(() => expect(registry.requests).toHaveLength(1));
    registry.requests[0]!.respond(200, RESULT);
    await waitFor(() => expect(screen.getByTestId('skeleton-title')).toBeTruthy());
    expect(screen.getByTestId('guided-start').props.accessibilityState).toMatchObject({ disabled: false });
  });

  it('flow v3 review round 2 M2: a pending draft read cannot resume during another capture’s label wait', async () => {
    let resolveDraft!: (draft: string) => void;
    let releaseLabels!: () => void;
    const entry = { captureId: CAPTURE_ID, createdAt: '2026-11-27T10:00:00Z', frameCount: 3, status: 'draft', templateId: 'box_cabinet' };
    const native = {
      ...nativeModule(),
      listProductDepthCaptures: jest.fn(async () => [entry]),
      readProductDepthCaptureDraft: jest.fn(() => new Promise<string>((resolve) => { resolveDraft = resolve; })),
    };
    jest.mocked(requireOptionalNativeModule).mockReturnValue(native);
    const settled = jest.spyOn(GuidedController.prototype, 'settled').mockImplementation(() => new Promise<void>((resolve) => { releaseLabels = resolve; }));
    const registry = serve(() => answer(200, RESULT));
    const screen = await wrap();
    await fireEvent.press(await screen.findByTestId(`guided-resume-${CAPTURE_ID}`));
    await waitFor(() => expect(native.readProductDepthCaptureDraft).toHaveBeenCalledTimes(1));
    await pressStart(screen);
    await waitFor(() => expect(settled).toHaveBeenCalledTimes(1));
    await act(async () => { resolveDraft(JSON.stringify({ ...JSON.parse(MANIFEST), segments: 2, status: 'draft' })); });
    expect(native.startProductDepthCapture).toHaveBeenCalledTimes(1);
    await act(async () => { releaseLabels(); });
    await confirmSheet(screen);
    await waitFor(() => expect(registry.requests).toHaveLength(1));
  });

  it('flow v3 review 3/7: a resumed draft starts with its start choice and its stills\' turn epochs', () => {
    const draft = parseProductCaptureDraft(JSON.stringify({ ...JSON.parse(MANIFEST), captureMode: 'turn', status: 'draft', segments: 1 }))!;
    const running = draftRunning(draft);
    expect(running.start.captureMode).toBe('turn');
    expect(running.start.stills?.map((s) => s.turnEpoch)).toEqual(draft.frames.map((f) => f.turnEpoch ?? null));
    expect(running.start.stills?.[2]?.turnEpoch).toBe(JSON.parse(MANIFEST).frames[2].turnEpoch);
    const { captureMode: _m, ...older } = JSON.parse(MANIFEST) as Record<string, unknown>;
    expect(draftRunning(parseProductCaptureDraft(JSON.stringify({ ...older, status: 'draft', segments: 1 }))!).start.captureMode).toBeUndefined();
  });

  it('"Onaya gönder" is not offered when the template does not match (§12.4)', async () => {
    jest.mocked(requireOptionalNativeModule).mockReturnValue(nativeModule());
    serve(() => answer(200, { ...RESULT, templateMatch: false, fitted: null }));
    const screen = await wrap();
    await startConfirmed(screen);
    await waitFor(() => expect(screen.getByTestId('skeleton-title')).toBeTruthy());
    expect(screen.queryByTestId('skeleton-submit')).toBeNull();
  });

  it('W1.4 a mismatch shows no model on the screen: the preview stays disabled with the mismatch reason', async () => {
    jest.mocked(requireOptionalNativeModule).mockReturnValue(nativeModule());
    serve(() => answer(200, { ...WITH_MODEL, templateMatch: false, fitted: null }));
    const screen = await wrap();
    await startConfirmed(screen);
    await waitFor(() => expect(screen.getByTestId('skeleton-title')).toBeTruthy());
    expect(screen.getByTestId('skeleton-preview').props.accessibilityState.disabled).toBe(true);
    expect(screen.getByTestId('skeleton-preview-why').props.children).toBe('Şablon bu ölçülere uymadı: ekibimiz bakacak');
    await fireEvent.press(screen.getByTestId('skeleton-preview'));
    expect(screen.queryByTestId('glb-preview')).toBeNull();
  });

  it('a paused capture is not measured', async () => {
    const native = nativeModule();
    native.startProductDepthCapture.mockResolvedValueOnce({ status: 'paused', captureId: CAPTURE_ID, frameCount: 2, endReason: 'paused' } as never);
    jest.mocked(requireOptionalNativeModule).mockReturnValue(native);
    const registry = serve(() => answer(200, RESULT));
    const screen = await wrap();
    await pressStart(screen);
    await waitFor(() => expect(screen.getByTestId('guided-result')).toBeTruthy());
    expect(registry.requests).toHaveLength(0);
    expect(screen.queryByTestId('skeleton-result')).toBeNull();
  });
});

describe('OC-12 §12 P2.3 the confirm sheet, I4 the failed card\'s action', () => {
  const wrap = () => render(<SafeAreaProvider initialMetrics={{ frame: { x: 0, y: 0, width: 390, height: 844 }, insets: { top: 0, bottom: 0, left: 0, right: 0 } }}>
    <GuidedCaptureScreen /></SafeAreaProvider>);

  it('P2.3 the bottom is inferred from a legged template unless the AI said otherwise', () => {
    expect(inferBottomVisible('four_leg_chair', null)).toBe(true);
    // P2 review minor: an armchair is legged only with leg evidence; no parts named: unknown (the sheet asks).
    expect(inferBottomVisible('armchair', null)).toBeNull();
    expect(inferBottomVisible('cantilever_chair', ['runner', 'bend', 'seat'])).toBe(true);
    expect(inferBottomVisible('cantilever_chair_v2', null)).toBe(true);
    expect(inferBottomVisible('armchair', ['seat', 'back', 'arm', 'leg'])).toBe(true);
    expect(inferBottomVisible('armchair', ['seat', 'back', 'arm', 'plinth'])).toBe(false);
    expect(inferBottomVisible('armchair', ['seat', 'back', 'arm'])).toBe(false);
    expect(inferBottomVisible('box_cabinet', null)).toBe(false);
  });

  it('P2.3 the confirmed answers go to the manifest as the form\'s did (againstWall, bottomVisible, the back in declaredUnseen)', () => {
    const manifest = { ...parseProductCaptureManifest(MANIFEST)!, declaredUnseen: [] };
    expect(confirmedManifest(manifest, { againstWall: true, bottomVisible: false })).toMatchObject({ againstWall: true, bottomVisible: false, declaredUnseen: ['back'] });
    expect(confirmedManifest(manifest, { againstWall: false, bottomVisible: true })).toMatchObject({ againstWall: false, bottomVisible: true, declaredUnseen: [] });
  });

  it('P2.3 one sheet before the request: the size in cm, the wall unknown (yes/no), the bottom prefilled; "Düzelt" reaches the manifest call', async () => {
    jest.mocked(requireOptionalNativeModule).mockReturnValue(nativeModule());
    const registry = serve(() => answer(200, RESULT));
    const screen = await wrap();
    await fireEvent.press(screen.getByTestId('guided-start'));
    await waitFor(() => expect(screen.getByTestId('guided-confirm-sheet')).toBeTruthy());
    // No request before the sheet is answered.
    expect(registry.requests).toHaveLength(0);
    expect(screen.getByTestId('guided-confirm-size').props.children).toBe('Ölçülen: 53 × 57 × 81 cm');
    // No wallBehind from this host: asked as a plain yes/no, and "Onayla ve ölç" waits for it.
    expect(screen.getByTestId('guided-confirm-againstWall-yes')).toBeTruthy();
    expect(screen.queryByTestId('guided-confirm-againstWall-fix')).toBeNull();
    expect(screen.getByTestId('guided-confirm-send').props.accessibilityState).toMatchObject({ disabled: true });
    // The bottom: the run's template is an armchair with no parts named (no leg evidence): asked as a plain yes/no too.
    expect(screen.getByTestId('guided-confirm-bottomVisible-yes')).toBeTruthy();
    expect(screen.queryByTestId('guided-confirm-bottomVisible-fix')).toBeNull();
    await fireEvent.press(screen.getByTestId('guided-confirm-bottomVisible-no'));
    expect(screen.getByText('Altı görünüyor mu? Hayır')).toBeTruthy();
    await fireEvent.press(screen.getByTestId('guided-confirm-againstWall-yes'));
    await fireEvent.press(screen.getByTestId('guided-confirm-send'));
    await waitFor(() => expect(registry.requests).toHaveLength(1));
    const sent = JSON.parse(registry.requests[0]!.parts[0]![1] as string) as Record<string, unknown>;
    expect(sent).toMatchObject({ againstWall: true, bottomVisible: false, declaredUnseen: ['back'] });
    await waitFor(() => expect(screen.getByTestId('skeleton-title')).toBeTruthy());
    expect(screen.queryByTestId('guided-confirm-sheet')).toBeNull();
  });

  it('P2.3 the sheet shows no number but the size, in English too', async () => {
    await i18n.changeLanguage('en');
    jest.mocked(requireOptionalNativeModule).mockReturnValue(nativeModule());
    serve(() => answer(200, RESULT));
    const screen = await wrap();
    await fireEvent.press(screen.getByTestId('guided-start'));
    await waitFor(() => expect(screen.getByTestId('guided-confirm-sheet')).toBeTruthy());
    expect(screen.getByTestId('guided-confirm-size').props.children).toBe('Measured: 53 × 57 × 81 cm');
    for (const key of ['title', 'wall', 'bottom', 'yes', 'no', 'fix', 'confirm']) expect(i18n.t(`objectCapture.guided.confirm.${key}`)).not.toMatch(/\d/);
    await i18n.changeLanguage('tr');
    for (const key of ['title', 'wall', 'bottom', 'yes', 'no', 'fix', 'confirm']) expect(i18n.t(`objectCapture.guided.confirm.${key}`)).not.toMatch(/\d/);
  });

  it('I4 the failed card\'s append runs for N = min(4, frames left) stills with the draft\'s dropped list; B2: in "both" for a turned capture, "walk" only for a walked one', () => {
    const draftOf = (captureMode?: string) => parseProductCaptureDraft(JSON.stringify({ ...JSON.parse(MANIFEST), status: 'draft', segments: 1,
      ...(captureMode ? { captureMode } : {}) }))!;
    const draft = draftOf('turn');
    const running = failedAppendRunning(draft, 4);
    expect(running.start).toMatchObject({ captureMode: 'both', appendStills: 4, dropped: ['bottom', 'left'] });
    expect(failedAppendRunning(draftOf('both'), 4).start.captureMode).toBe('both');
    expect(failedAppendRunning(draftOf('walk'), 4).start.captureMode).toBe('walk');
    const { captureMode: _m, ...older } = JSON.parse(MANIFEST) as Record<string, unknown>;
    expect(failedAppendRunning(parseProductCaptureDraft(JSON.stringify({ ...older, status: 'draft', segments: 1 }))!, 4).start.captureMode).toBe('both');
    expect(draftRunning(draft).start.captureMode).toBe('turn');
    expect(draftRunning(draft).start).not.toHaveProperty('appendStills');
  });

  it('P2 review I3: a resume, a one-still append and a retry start with the draft\'s dropped sides (setDropped replaces the list)', () => {
    const draft = parseProductCaptureDraft(JSON.stringify({ ...JSON.parse(MANIFEST), status: 'draft', segments: 1 }))!;
    expect(draft.droppedRequests).toEqual(['bottom', 'left']);
    const running = draftRunning(draft);
    expect(running.start.dropped).toEqual(['bottom', 'left']);
    // The resumed controller holds them (its next setDropped sends them, never a list without them).
    const controller = new GuidedController(running.start, { t: (key) => key, hints: {}, now: () => 0, setLine: jest.fn(), setNotShot: async () => undefined,
      capture: async () => null });
    expect(controller.coverage.requiredSides).not.toContain('left');
    // Without them the left would be asked again.
    const { dropped: _x, ...bare } = running.start;
    expect(new GuidedController(bare, { t: (key) => key, hints: {}, now: () => 0, setLine: jest.fn(), setNotShot: async () => undefined,
      capture: async () => null }).coverage.requiredSides).toContain('left');
    const { droppedRequests: _d, ...without } = JSON.parse(MANIFEST) as Record<string, unknown>;
    expect(draftRunning(parseProductCaptureDraft(JSON.stringify({ ...without, status: 'draft', segments: 1 }))!).start.dropped).toEqual([]);
  });

  it('P2 review I3: "Devam et" on a draft row resumes with its dropped sides', async () => {
    const native = nativeModule();
    const draftJson = JSON.stringify({ ...JSON.parse(MANIFEST), status: 'draft', segments: 1 });
    native.listProductDepthCaptures.mockResolvedValue([{ captureId: CAPTURE_ID, createdAt: '2026-11-20T10:00:00.000Z', status: 'draft', templateId: 'armchair', frameCount: 3 }] as never);
    native.readProductDepthCaptureDraft.mockResolvedValue(draftJson);
    native.startProductDepthCapture.mockResolvedValue({ status: 'paused', captureId: CAPTURE_ID, frameCount: 3, endReason: 'paused' } as never);
    jest.mocked(requireOptionalNativeModule).mockReturnValue(native);
    const started: GuidedStart[] = [];
    const spy = jest.spyOn(GuidedControllerModule, 'GuidedController').mockImplementation(((start: GuidedStart, deps: GuidedControllerDeps) => {
      started.push(start);
      return new RealController(start, deps);
    }) as never);
    const screen = await wrap();
    await waitFor(() => expect(screen.getByTestId(`guided-resume-${CAPTURE_ID}`)).toBeTruthy());
    await fireEvent.press(screen.getByTestId(`guided-resume-${CAPTURE_ID}`));
    await waitFor(() => expect(native.startProductDepthCapture).toHaveBeenCalledWith('vendor-user-1', expect.any(Object), { resumeCaptureId: CAPTURE_ID, diagnostics: true }));
    expect(started).toHaveLength(1);
    expect(started[0]!.dropped).toEqual(['bottom', 'left']);
    spy.mockRestore();
  });

  it('I4 too few aligned: the action appends to the measured capture (a resume of its append draft)', async () => {
    const native = nativeModule(true, true);
    native.readProductDepthCaptureDraft.mockResolvedValue(JSON.stringify({ ...JSON.parse(MANIFEST), status: 'draft', segments: 1 }));
    jest.mocked(requireOptionalNativeModule).mockReturnValue(native);
    const { estimatedSides: _e, droppedSides: _d, ...rest } = RESULT;
    serve(() => answer(200, { ...rest, stage: 'failed', failedAt: 'measured', failedReason: 'no_depth', fitted: null, unseen: [] }));
    const screen = await wrap();
    await startConfirmed(screen);
    await waitFor(() => expect(screen.getByTestId('skeleton-failed-action').props.children).toBeTruthy());
    native.startProductDepthCapture.mockResolvedValueOnce({ status: 'paused', captureId: CAPTURE_ID, frameCount: 4, endReason: 'paused' } as never);
    await fireEvent.press(screen.getByTestId('skeleton-failed-action'));
    await waitFor(() => expect(native.startProductDepthCapture).toHaveBeenLastCalledWith('vendor-user-1', expect.any(Object), { resumeCaptureId: CAPTURE_ID, diagnostics: true }));
    expect(native.prepareProductDepthAppend).toHaveBeenCalledWith('vendor-user-1', CAPTURE_ID);
  });

  it('P2 review I2: a template mismatch offers no "Ekibe gönder" (the submit route refuses it) and says so in one sentence', async () => {
    jest.mocked(requireOptionalNativeModule).mockReturnValue(nativeModule());
    const { estimatedSides: _e, droppedSides: _d, ...rest } = RESULT;
    const registry = serve((request) => (request.url.includes('/submit') ? answer(409, { code: 'SUBMIT_NOT_READY' })
      : answer(200, { ...rest, stage: 'failed', failedAt: 'check', failedReason: 'template_mismatch', fitted: null, unseen: [], templateMatch: false })));
    const screen = await wrap();
    await startConfirmed(screen);
    await waitFor(() => expect(screen.getByTestId('skeleton-failed-no-action').props.children).toBe(i18n.t('objectCapture.skeleton.failed.teamSendClosed')));
    expect(screen.queryByTestId('skeleton-failed-action')).toBeNull();
    expect(screen.queryByText('Ekibe gönder')).toBeNull();
    expect(registry.requests.some((r) => r.url.includes('/submit'))).toBe(false);
  });
});

