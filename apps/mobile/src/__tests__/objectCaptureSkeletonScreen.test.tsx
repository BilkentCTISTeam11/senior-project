import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { requireOptionalNativeModule } from 'expo';
import { fireEvent, render, waitFor } from '@testing-library/react-native';
import { Platform } from 'react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import i18n from '../i18n';
import { parseProductCaptureManifest, productCaptureFileSource } from '../objectCapture/depthCapture';
import { GuidedCaptureScreen } from '../objectCapture/GuidedCaptureScreen';
import { requestSkeleton, requestSkeletonResult, skeletonFiles, SkeletonRequestError } from '../objectCapture/skeletonRequest';

jest.mock('expo', () => ({ requireOptionalNativeModule: jest.fn() }));
jest.mock('expo-router', () => ({ router: { push: jest.fn(), replace: jest.fn(), back: jest.fn() }, Redirect: jest.fn(() => null) }));
jest.mock('../auth/session', () => ({ useSession: { getState: () => ({ getValidAccessToken: async () => 'test-token' }) } }));
jest.mock('../objectCapture/consent', () => ({
  useObjectCaptureConsent: () => ({ state: 'granted', userId: 'vendor-user-1', text: null, grant: 'unknown', request: null, give: jest.fn(), decline: jest.fn() }),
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
const answer = (status: number, body: unknown) => ({ ok: status >= 200 && status < 300, status, json: async () => body }) as unknown as Response;

beforeEach(async () => {
  jest.replaceProperty(Platform, 'OS', 'ios');
  jest.mocked(requireOptionalNativeModule).mockReset();
  process.env.EXPO_PUBLIC_PRODUCT_DEPTH_CAPTURE = '1';
  await i18n.changeLanguage('tr');
});
afterEach(() => {
  if (flag === undefined) delete process.env.EXPO_PUBLIC_PRODUCT_DEPTH_CAPTURE; else process.env.EXPO_PUBLIC_PRODUCT_DEPTH_CAPTURE = flag;
  jest.restoreAllMocks();
});

describe('OC-12 S7 E1/E5: the phone client of the skeleton route', () => {
  const manifest = parseProductCaptureManifest(MANIFEST)!;

  it('sends only the view frames\' depth and confidence files the source has, each once (frame 1 is a close-up without depth)', () => {
    expect(skeletonFiles(manifest, [...FILES, FILES[0]!]).map((f) => f.name)).toEqual(['000.depth', '000.conf', '002.depth']);
  });

  it('posts the manifest and the files with the token and returns the parsed result', async () => {
    const fetch = jest.fn(async () => answer(200, RESULT));
    const append = jest.spyOn(FormData.prototype, 'append');
    const result = await requestSkeletonResult(manifest, FILES.slice(0, 3), { fetch, token: async () => 'test-token' });
    expect(result).toEqual(RESULT);
    const [url, init] = fetch.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toMatch(/\/vendor\/product-captures\/skeleton$/);
    expect(init.method).toBe('POST');
    expect(init.headers).toEqual({ Authorization: 'Bearer test-token' });
    expect(init.body).toBeInstanceOf(FormData);
    // Review nit 7: the manifest first, then exactly the three files the source has for view frames.
    // (React Native's FormData takes `{ uri, name, type }`; the test environment's does not, so the calls are read.)
    const calls = append.mock.calls as unknown as [string, unknown][];
    expect(calls.map(([field]) => field)).toEqual(['manifest', 'files', 'files', 'files']);
    expect(JSON.parse(calls[0]![1] as string)).toEqual(manifest);
    expect(calls.slice(1).map(([, file]) => file)).toEqual(FILES.slice(0, 3).map((f) => ({ uri: f.uri, name: f.name, type: 'application/octet-stream' })));
  });

  it('review nit 8: the deadline covers reading the body too', async () => {
    const fetch = jest.fn(async (_url: string, init: RequestInit) => ({
      ok: true, status: 200,
      json: () => new Promise((_resolve, reject) => { init.signal!.addEventListener('abort', () => reject(new Error('aborted'))); }),
    }) as unknown as Response);
    await expect(requestSkeletonResult(manifest, [], { fetch: fetch as never, token: async () => 't', timeoutMs: 5 }))
      .rejects.toEqual(new SkeletonRequestError('TIMEOUT', 0));
  });

  it.each([
    ['a server error code', async () => answer(400, { code: 'DEPTH_INVALID' }), 'DEPTH_INVALID'],
    ['a 404 while the route is off', async () => answer(404, { code: 'NOT_FOUND' }), 'NOT_FOUND'],
    ['an answer outside the contract', async () => answer(200, { ...RESULT, templateMatch: false }), 'INVALID_RESPONSE'],
    ['no network', async () => { throw new TypeError('Network request failed'); }, 'NETWORK'],
  ])('throws SkeletonRequestError on %s', async (_name, impl, code) => {
    await expect(requestSkeletonResult(manifest, [], { fetch: jest.fn(impl) as never, token: async () => 't' }))
      .rejects.toEqual(expect.objectContaining({ code }));
  });

  it('not signed in: UNAUTHORIZED and no request', async () => {
    const fetch = jest.fn();
    await expect(requestSkeletonResult(manifest, [], { fetch: fetch as never, token: async () => null })).rejects.toEqual(new SkeletonRequestError('UNAUTHORIZED', 401));
    expect(fetch).not.toHaveBeenCalled();
  });

  it('a timeout aborts the request', async () => {
    const fetch = jest.fn((_url: string, init: RequestInit) => new Promise<Response>((_resolve, reject) => {
      init.signal!.addEventListener('abort', () => reject(new Error('aborted')));
    }));
    await expect(requestSkeletonResult(manifest, [], { fetch: fetch as never, token: async () => 't', timeoutMs: 5 }))
      .rejects.toEqual(new SkeletonRequestError('TIMEOUT', 0));
  });

  it('the native file source is optional and keeps only depth/confidence rows with file URIs', async () => {
    jest.mocked(requireOptionalNativeModule).mockReturnValue(nativeModule(false));
    expect(productCaptureFileSource()).toBeNull();
    jest.mocked(requireOptionalNativeModule).mockReturnValue(nativeModule());
    expect((await productCaptureFileSource()!('vendor-user-1', CAPTURE_ID)).map((f) => f.name)).toEqual(['000.depth', '000.conf', '002.depth']);
  });
});

describe('OC-12 preview and one request: the client', () => {
  const manifest = parseProductCaptureManifest(MANIFEST)!;
  it('requestSkeleton asks ?model=glb and returns the model bytes; a malformed model is dropped, not an error', async () => {
    const fetch = jest.fn(async () => answer(200, WITH_MODEL));
    const { result, model } = await requestSkeleton(manifest, [], { fetch, token: async () => 't' });
    expect((fetch.mock.calls[0] as unknown as [string])[0]).toMatch(/\/vendor\/product-captures\/skeleton\?model=glb$/);
    expect(result).toEqual(RESULT);
    expect(Buffer.from(model!).equals(CABINET_GLB)).toBe(true);
    const bad = await requestSkeleton(manifest, [], { fetch: jest.fn(async () => answer(200, { ...RESULT, model: { format: 'glb', base64: '%%%' } })), token: async () => 't' });
    expect(bad.model).toBeNull();
  });
});

describe('OC-12 S7 E6: the card on the guided screen', () => {
  const wrap = () => render(<SafeAreaProvider initialMetrics={{ frame: { x: 0, y: 0, width: 390, height: 844 }, insets: { top: 0, bottom: 0, left: 0, right: 0 } }}>
    <GuidedCaptureScreen /></SafeAreaProvider>);

  it('after a finished capture: measured is current while the request runs, then the result card with one request', async () => {
    jest.mocked(requireOptionalNativeModule).mockReturnValue(nativeModule());
    let reply!: (value: Response) => void;
    const fetch = jest.spyOn(globalThis, 'fetch').mockImplementation(() => new Promise<Response>((done) => { reply = done; }));
    const screen = await wrap();
    await fireEvent.press(screen.getByTestId('guided-start'));
    await waitFor(() => expect(screen.getByTestId('skeleton-step-measured').props.children).toBe('Ölçüldü (sürüyor)'));
    expect(screen.queryByTestId('skeleton-title')).toBeNull();
    expect(fetch).toHaveBeenCalledTimes(1);
    reply(answer(200, RESULT));
    await waitFor(() => expect(screen.getByTestId('skeleton-title')).toBeTruthy());
    expect(screen.getByTestId('skeleton-request').props.children).toBe('Sağ yandan bir fotoğraf daha çek');
    expect(screen.getByTestId('skeleton-step-check').props.children).toBe('→ Kontrol (tamam)');
    expect(screen.queryByTestId('skeleton-error')).toBeNull();
  });

  it('a failed request: the card failed at measured and the error line', async () => {
    jest.mocked(requireOptionalNativeModule).mockReturnValue(nativeModule());
    jest.spyOn(globalThis, 'fetch').mockResolvedValue(answer(400, { code: 'DEPTH_INVALID' }));
    const screen = await wrap();
    await fireEvent.press(screen.getByTestId('guided-start'));
    await waitFor(() => expect(screen.getByTestId('skeleton-error').props.children).toBe(i18n.t('objectCapture.skeleton.requestFailed')));
    expect(screen.getByTestId('skeleton-step-measured').props.children).toBe('Ölçüldü (olmadı)');
  });

  it('without the native file source (no S7b yet): no request and no card', async () => {
    jest.mocked(requireOptionalNativeModule).mockReturnValue(nativeModule(false));
    const fetch = jest.spyOn(globalThis, 'fetch');
    const screen = await wrap();
    await fireEvent.press(screen.getByTestId('guided-start'));
    await waitFor(() => expect(screen.getByTestId('guided-result')).toBeTruthy());
    expect(fetch).not.toHaveBeenCalled();
    expect(screen.queryByTestId('skeleton-result')).toBeNull();
  });

  it('review finding 2: a reply that comes after a new capture started is dropped (never shown under the new one)', async () => {
    const native = nativeModule();
    jest.mocked(requireOptionalNativeModule).mockReturnValue(native);
    let reply!: (value: Response) => void;
    jest.spyOn(globalThis, 'fetch').mockImplementation(() => new Promise<Response>((done) => { reply = done; }));
    const screen = await wrap();
    await fireEvent.press(screen.getByTestId('guided-start'));
    await waitFor(() => expect(screen.getByTestId('skeleton-step-measured').props.children).toBe('Ölçüldü (sürüyor)'));
    // The first capture's measurement is still waiting; a second capture starts and is paused.
    native.startProductDepthCapture.mockResolvedValueOnce({ status: 'paused', captureId: CAPTURE_ID, frameCount: 2, endReason: 'paused' } as never);
    await fireEvent.press(screen.getByTestId('guided-start'));
    await waitFor(() => expect(screen.getByTestId('guided-result').props.children).toBe('Ara verildi: 2 kare. Kaldığın yerden devam edebilirsin.'));
    expect(screen.queryByTestId('skeleton-result')).toBeNull();
    reply(answer(200, RESULT));
    await new Promise((r) => setTimeout(r, 20));
    expect(screen.queryByTestId('skeleton-result')).toBeNull();
    expect(screen.queryByTestId('skeleton-title')).toBeNull();
  });

  it('preview: with a model the card offers "Gerçek ölçekte önizle", which opens the GLB view; close hides it', async () => {
    jest.mocked(requireOptionalNativeModule).mockReturnValue(nativeModule());
    jest.spyOn(globalThis, 'fetch').mockResolvedValue(answer(200, WITH_MODEL));
    const screen = await wrap();
    await fireEvent.press(screen.getByTestId('guided-start'));
    await waitFor(() => expect(screen.getByTestId('skeleton-preview')).toBeTruthy());
    expect(screen.queryByTestId('glb-preview')).toBeNull();
    await fireEvent.press(screen.getByTestId('skeleton-preview'));
    expect(screen.getByTestId('glb-preview-size').props.children).toMatch(/^Genişlik 80\.\d cm/);
    await fireEvent.press(screen.getByTestId('skeleton-preview-close'));
    expect(screen.queryByTestId('glb-preview')).toBeNull();
  });

  it('no model (a non-matching or failed fit): no preview button', async () => {
    jest.mocked(requireOptionalNativeModule).mockReturnValue(nativeModule());
    jest.spyOn(globalThis, 'fetch').mockResolvedValue(answer(200, RESULT));
    const screen = await wrap();
    await fireEvent.press(screen.getByTestId('guided-start'));
    await waitFor(() => expect(screen.getByTestId('skeleton-title')).toBeTruthy());
    expect(screen.queryByTestId('skeleton-preview')).toBeNull();
  });

  it('one request: "Sağ yandan bir fotoğraf daha çek" appends to the measured capture and resumes it', async () => {
    const native = nativeModule(true, true);
    native.readProductDepthCaptureDraft.mockResolvedValue(JSON.stringify({ ...JSON.parse(MANIFEST), status: 'draft', segments: 1 }));
    jest.mocked(requireOptionalNativeModule).mockReturnValue(native);
    jest.spyOn(globalThis, 'fetch').mockResolvedValue(answer(200, RESULT));
    const screen = await wrap();
    await fireEvent.press(screen.getByTestId('guided-start'));
    await waitFor(() => expect(screen.getByTestId('skeleton-request-action')).toBeTruthy());
    native.startProductDepthCapture.mockResolvedValueOnce({ status: 'paused', captureId: CAPTURE_ID, frameCount: 4, endReason: 'paused' } as never);
    await fireEvent.press(screen.getByTestId('skeleton-request-action'));
    await waitFor(() => expect(native.startProductDepthCapture).toHaveBeenLastCalledWith('vendor-user-1', expect.any(Object), { resumeCaptureId: CAPTURE_ID, diagnostics: true }));
    expect(native.prepareProductDepthAppend).toHaveBeenCalledWith('vendor-user-1', CAPTURE_ID);
  });

  it('one request: without the native append there is no action button', async () => {
    jest.mocked(requireOptionalNativeModule).mockReturnValue(nativeModule());
    jest.spyOn(globalThis, 'fetch').mockResolvedValue(answer(200, RESULT));
    const screen = await wrap();
    await fireEvent.press(screen.getByTestId('guided-start'));
    await waitFor(() => expect(screen.getByTestId('skeleton-title')).toBeTruthy());
    expect(screen.queryByTestId('skeleton-request-action')).toBeNull();
  });

  it('one request: a failed append shows its line and starts nothing', async () => {
    const native = nativeModule(true, true);
    native.prepareProductDepthAppend!.mockRejectedValueOnce({ code: 'NOT_FOUND' });
    jest.mocked(requireOptionalNativeModule).mockReturnValue(native);
    jest.spyOn(globalThis, 'fetch').mockResolvedValue(answer(200, RESULT));
    const screen = await wrap();
    await fireEvent.press(screen.getByTestId('guided-start'));
    await waitFor(() => expect(screen.getByTestId('skeleton-request-action')).toBeTruthy());
    const starts = native.startProductDepthCapture.mock.calls.length;
    await fireEvent.press(screen.getByTestId('skeleton-request-action'));
    await waitFor(() => expect(screen.getByTestId('skeleton-error').props.children).toBe(i18n.t('objectCapture.skeleton.appendFailed')));
    expect(native.startProductDepthCapture.mock.calls.length).toBe(starts);
  });

  it('"Onaya gönder" (test stack): posts to the submit route and shows the expiry; off the test list it says so', async () => {
    jest.mocked(requireOptionalNativeModule).mockReturnValue(nativeModule());
    const fetch = jest.spyOn(globalThis, 'fetch').mockImplementation(async (url) => (String(url).includes('/submit')
      ? answer(201, { id: 's1', expiresAt: '2026-12-26T10:00:00.000Z', result: RESULT }) : answer(200, RESULT)));
    const screen = await wrap();
    await fireEvent.press(screen.getByTestId('guided-start'));
    await waitFor(() => expect(screen.getByTestId('skeleton-submit')).toBeTruthy());
    await fireEvent.press(screen.getByTestId('skeleton-submit'));
    await waitFor(() => expect(screen.getByTestId('skeleton-submit-line').props.children).toBe('Onaya gönderildi. Test kaydı en geç 2026-12-26 tarihinde silinir.'));
    expect(fetch.mock.calls.map((c) => String(c[0])).filter((u) => u.endsWith('/vendor/product-captures/submit'))).toHaveLength(1);
    fetch.mockImplementation(async (url) => (String(url).includes('/submit') ? answer(403, { code: 'SUBMIT_NOT_OPEN' }) : answer(200, RESULT)));
    await fireEvent.press(screen.getByTestId('skeleton-submit'));
    await waitFor(() => expect(screen.getByTestId('skeleton-submit-line').props.children).toBe('Onaya gönderme şimdilik yalnız test hesaplarına açık.'));
  });

  it('"Onaya gönder" is not offered when the template does not match (§12.4)', async () => {
    jest.mocked(requireOptionalNativeModule).mockReturnValue(nativeModule());
    jest.spyOn(globalThis, 'fetch').mockResolvedValue(answer(200, { ...RESULT, templateMatch: false, fitted: null }));
    const screen = await wrap();
    await fireEvent.press(screen.getByTestId('guided-start'));
    await waitFor(() => expect(screen.getByTestId('skeleton-title')).toBeTruthy());
    expect(screen.queryByTestId('skeleton-submit')).toBeNull();
  });

  it('a paused capture is not measured', async () => {
    const native = nativeModule();
    native.startProductDepthCapture.mockResolvedValueOnce({ status: 'paused', captureId: CAPTURE_ID, frameCount: 2, endReason: 'paused' } as never);
    jest.mocked(requireOptionalNativeModule).mockReturnValue(native);
    const fetch = jest.spyOn(globalThis, 'fetch');
    const screen = await wrap();
    await fireEvent.press(screen.getByTestId('guided-start'));
    await waitFor(() => expect(screen.getByTestId('guided-result')).toBeTruthy());
    expect(fetch).not.toHaveBeenCalled();
    expect(screen.queryByTestId('skeleton-result')).toBeNull();
  });
});
