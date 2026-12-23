import type * as ReactNativeModule from 'react-native';
import type * as ReactModule from 'react';
import type * as UnreadSentences from '../objectCapture/unreadSentences';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { requireOptionalNativeModule } from 'expo';
import { act, cleanup, fireEvent, render, waitFor, within } from '@testing-library/react-native';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { Redirect, router } from 'expo-router';
import { AppState, Platform } from 'react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import i18n from '../i18n';
import { client } from '../api/client';
import { queryClient } from '../api/queryClient';
import { captureProductKey, getCaptureProduct, listCaptureProducts, markCaptureSetUploaded, setCaptureProduct } from '../objectCapture/captureProduct';
import { parseProductCaptureManifest, resetPreparedUploads, type ProductCaptureStill } from '../objectCapture/depthCapture';
import { GuidedCaptureScreen, materialHintOf, mergedChoices, reviewStills, sizeChanged } from '../objectCapture/GuidedCaptureScreen';
import {
  appendPhotoSet, getPhotoModelRun, getPhotoSet, pollPhotoModel, startPhotoModel, uploadPhotoSet, type PhotoModelEngine, type PhotoModelRun, type PhotoModelState, type StartResult, type UploadResult,
} from '../objectCapture/photoModel.api';
import { PhotoModelResult, photoModelReasonLine, photoModelRunLines } from '../objectCapture/PhotoModelResult';
import { thumbRotation } from '../objectCapture/PhotoReviewSection';
import { pickLibraryPhotos, takeCameraPhoto, type LibraryPhoto } from '../objectCapture/libraryPhotos';
import { saveCaptureViews } from '../objectCapture/captureViews';
import { GuidedController } from '../objectCapture/guidedController';
import { fakeXhr } from '../test-utils/fakeXhr';

/**
 * OC-15 P2 C4, C5, C7 (docs/tasks/capture/OC-15-p2-capture-to-model-spec.md §2, §5, §6, §7, §14): the guided screen's
 * product step, size PATCH, preflight, review grid, upload → start → poll → render and hand-off, every refusal's line,
 * the pending row and the poll's focus. The vendor build unless a test says otherwise.
 */
jest.mock('expo', () => ({ requireOptionalNativeModule: jest.fn() }));
// The focus effect runs as an effect; `mockBlur` runs the cleanups a blur would (the screen stays mounted).
const mockFocusCleanups = new Set<() => void>();
const mockBlur = () => { for (const cleanup of [...mockFocusCleanups]) { mockFocusCleanups.delete(cleanup); cleanup(); } };
jest.mock('expo-router', () => {
  const { useEffect } = jest.requireActual<typeof ReactModule>('react');
  return {
    router: { push: jest.fn(), replace: jest.fn(), back: jest.fn() }, Redirect: jest.fn(() => null),
    useLocalSearchParams: () => mockParams,
    useFocusEffect: (callback: () => (() => void) | undefined) => useEffect(() => {
      const cleanup = callback();
      if (!cleanup) return undefined;
      mockFocusCleanups.add(cleanup);
      return () => { if (mockFocusCleanups.delete(cleanup)) cleanup(); };
    }, [callback]),
  };
});
let mockParams: Record<string, string> = {};
let mockLaterReleased = true;
jest.mock('expo-image', () => {
  const { View } = jest.requireActual<typeof ReactNativeModule>('react-native');
  return { Image: (props: Record<string, unknown>) => <View {...props} /> };
});
jest.mock('../auth/session', () => ({ useSession: { getState: () => ({ getValidAccessToken: async () => 'test-token' }) } }));
jest.mock('../api/client', () => ({ client: { GET: jest.fn(), POST: jest.fn(), PATCH: jest.fn() }, useMe: jest.fn() }));
jest.mock('../api/queryClient', () => ({ queryClient: { invalidateQueries: jest.fn(async () => undefined) } }));
let mockConsent: { state: string; userId: string; text: unknown; grantable?: boolean } = { state: 'granted', userId: 'vendor-user-1', text: null };
const mockGive = jest.fn(async () => undefined);
const mockUndecline = jest.fn(async () => undefined);
const mockPurposes: unknown[] = [];
jest.mock('../objectCapture/consent', () => ({
  useObjectCaptureConsent: (options: { purpose?: string } = {}) => (mockPurposes.push(options.purpose), { ...mockConsent, grant: 'unknown', request: null, give: mockGive, decline: jest.fn(), undecline: mockUndecline, blocked: false }),
}));
jest.mock('../vendor/vendor.api', () => ({ useVendorMe: () => ({ data: { id: 'vendor-1', status: 'APPROVED' }, isLoading: false }) }));
jest.mock('../objectCapture/unreadSentences', () => ({
  CAPTURE_HOLD_SENTENCES_RELEASED: true, CAPTURE_REFINE_SENTENCES_RELEASED: true,
  PRODUCT_DEPTH_CAPTURE_SENTENCES_RELEASED: false, SKELETON_RESULT_SENTENCES_RELEASED: false, PRODUCT_PHOTO_CAPTURE_SENTENCES_RELEASED: true,
  get DETAILED_ENGINE_SENTENCES_RELEASED() { return mockDetailedReleased; },
  get PRODUCT_PHOTO_LIBRARY_SENTENCES_RELEASED() { return mockLibraryReleased; },
  get PRODUCT_PHOTO_LIBRARY_ONLY_SENTENCES_RELEASED() { return mockLibraryOnlyReleased; },
  get PRODUCT_PHOTO_REPLACE_ASK_SENTENCES_RELEASED() { return mockReplaceAskReleased; },
  VENDOR_CREDIT_SENTENCES_RELEASED: true, get PHOTO_MODEL_LATER_SENTENCES_RELEASED() { return mockLaterReleased; },
  BUILD_FAILURE_SENTENCE_RELEASED: false, CONFIGURATION_REASON_SENTENCE_RELEASED: false,
  get PRODUCT_PHOTO_CAMERA_SENTENCES_RELEASED() { return mockCameraReleased; },
  get PRODUCT_PHOTO_LIBRARY_ENTRY_SENTENCES_RELEASED() { return mockLibraryEntryReleased; },
}));
let mockCameraReleased = false;
let mockLibraryEntryReleased = false;
let mockReplaceAskReleased = false;
let mockDetailedReleased = true;
let mockLibraryReleased = false;
let mockLibraryOnlyReleased = false;
jest.mock('../objectCapture/libraryPhotos', () => ({
  ...jest.requireActual<object>('../objectCapture/libraryPhotos'),
  pickLibraryPhotos: jest.fn(), takeCameraPhoto: jest.fn(),
}));
const PRODUCT = { id: '7d1c9a52-1111-4a2b-8c3d-0e1f2a3b4c5d', name: 'Koltuk', kind: 'OBJECT', thumbnailUrl: null, asset: null, width: 0.8, depth: 0.7, height: 0.9 };
const LOADED = { data: { pages: [{ items: [PRODUCT], page: 1, pageSize: 30, total: 1 }] }, isPending: false, isError: false, hasNextPage: false };
let mockProducts: unknown = LOADED;
jest.mock('../objectCapture/products.api', () => ({ useScanProducts: () => mockProducts }));
jest.mock('../objectCapture/photoModel.api', () => ({
  ...jest.requireActual<object>('../objectCapture/photoModel.api'),
  getPhotoModelRun: jest.fn(), getPhotoSet: jest.fn(), uploadPhotoSet: jest.fn(), appendPhotoSet: jest.fn(), startPhotoModel: jest.fn(), pollPhotoModel: jest.fn(),
}));

const OWNER = 'vendor-user-1';
const CAPTURE_ID = '0b5c7a2e-3f41-4d6b-9a8e-1c2d3e4f5a6b';
const RUN_ID = '1a2b3c4d-0000-4000-8000-000000000001';
const VERSION_ID = '1a2b3c4d-0000-4000-8000-000000000002';
const FIXTURE = readFileSync(resolve(__dirname, '../../../../packages/photo-model/src/fit/__fixtures__/capture-manifest-v2.json'), 'utf8');
const flags = { depth: process.env.EXPO_PUBLIC_PRODUCT_DEPTH_CAPTURE, photo: process.env.EXPO_PUBLIC_PRODUCT_PHOTO_CAPTURE };
const setFlags = (depth: boolean, photo: boolean) => {
  if (depth) process.env.EXPO_PUBLIC_PRODUCT_DEPTH_CAPTURE = '1'; else delete process.env.EXPO_PUBLIC_PRODUCT_DEPTH_CAPTURE;
  if (photo) process.env.EXPO_PUBLIC_PRODUCT_PHOTO_CAPTURE = '1'; else delete process.env.EXPO_PUBLIC_PRODUCT_PHOTO_CAPTURE;
};
const stem = (index: number) => String(index).padStart(3, '0');
/** Four stills: the front, a three-quarter, the left and the back (each preselected with its hint). */
const STILLS = [
  { index: 0, target: 'front', face: 'front', turns: 1 }, { index: 1, target: 'three_quarter', turns: 1 },
  { index: 2, target: 'side', face: 'left', turns: 0 }, { index: 3, target: 'side', face: 'back', turns: 0 },
].map((still) => ({ ...still, name: `${stem(still.index)}.jpg`, uri: `file:///docs/ProductDepthCaptures/o/${CAPTURE_ID}/${stem(still.index)}.jpg`,
  role: 'view', sharpness: 300, auto: false, width: 4032, height: 3024 }));
const uploadUri = (index: number) => `file:///docs/ProductDepthCaptures/o/${CAPTURE_ID}/upload/${stem(index)}.jpg`;

const nativeModule = (extra: Record<string, unknown> = {}) => ({
  isProductDepthCaptureSupported: jest.fn(() => true), listProductDepthCaptures: jest.fn(async () => [] as unknown[]),
  // Review M4: a real iPhone (false on the Simulator), the camera button's device check.
  isARSupported: jest.fn(() => true),
  readProductDepthCaptureManifest: jest.fn(async () => { throw Object.assign(new Error('NOT_FOUND'), { code: 'NOT_FOUND' }); }),
  readProductDepthCaptureDraft: jest.fn(), deleteProductDepthCapture: jest.fn(async () => undefined),
  startProductDepthCapture: jest.fn(async (..._args: unknown[]) => ({ status: 'finished', captureId: CAPTURE_ID, frameCount: 4, endReason: 'done' })),
  setProductCaptureGuidance: jest.fn(async () => undefined), setProductCaptureNotShot: jest.fn(async () => undefined),
  captureProductStill: jest.fn(), addListener: jest.fn(() => ({ remove: jest.fn() })),
  listProductDepthCaptureStills: jest.fn(async () => STILLS),
  prepareProductDepthUploadStills: jest.fn(async (_o: string, _c: string, indices: number[]) =>
    indices.map((index) => ({ index, uri: uploadUri(index), bytes: 1_100_000, width: 2048, height: 1536 }))),
  clearProductDepthUploadStills: jest.fn(async () => undefined),
  ...extra,
});

const run = (patch: Partial<PhotoModelRun> = {}): PhotoModelRun => ({ id: RUN_ID, status: 'WORKING', step: 'DRAFTING', reason: null, resumeAt: null,
  createdAt: '2026-12-13T12:00:00.000Z', canCancel: true, inReview: false, versions: [], engine: 'FAST', ...patch });
const state = (value: PhotoModelRun | null, engines: PhotoModelEngine[] = ['FAST']): PhotoModelState => ({ run: value, canStart: value === null, engines });
const READY = run({ status: 'READY', step: null, canCancel: false, versions: [{ id: VERSION_ID, n: 1, createdAt: null, accepted: false,
  renders: [{ view: 'front', path: `/api/v1/vendor/products/${PRODUCT.id}/photo-model/versions/${VERSION_ID}/renders/front` }] }] });
/** The poll answers `states` one by one to the screen, then ends (stopped); `hold` keeps it open until cancelled. */
const pollWith = (states: PhotoModelState[], hold = false) => {
  const cancel = jest.fn();
  jest.mocked(pollPhotoModel).mockImplementation((_id, onState) => {
    for (const value of states) onState(value);
    return { cancel, done: hold ? new Promise(() => undefined) : Promise.resolve({ kind: 'stopped', state: states.at(-1) ?? state(null) }) };
  });
  return cancel;
};

beforeEach(async () => {
  jest.replaceProperty(Platform, 'OS', 'ios');
  // OC-40: what the (mocked) capture decided for STILLS' photos.
  jest.spyOn(GuidedController.prototype, 'views', 'get').mockReturnValue(new Map([[0, 'FRONT'], [1, 'DIAGONAL_LEFT'], [2, 'SIDE_LEFT'], [3, 'BACK']]));
  jest.mocked(requireOptionalNativeModule).mockReset();
  jest.mocked(router.push).mockClear();
  setFlags(false, true);
  mockParams = {};
  mockProducts = LOADED;
  mockDetailedReleased = true;
  mockLaterReleased = true;
  mockLibraryReleased = false;
  mockLibraryOnlyReleased = false;
  mockReplaceAskReleased = false;
  mockCameraReleased = false;
  mockLibraryEntryReleased = false;
  jest.mocked(takeCameraPhoto).mockReset().mockResolvedValue({ kind: 'cancelled' });
  jest.mocked(appendPhotoSet).mockReset().mockResolvedValue({ kind: 'uploaded', set: { id: 'set-1', createdAt: null, photoCount: 5, missing: [] } });
  jest.mocked(pickLibraryPhotos).mockReset().mockResolvedValue({ kind: 'cancelled' });
  mockConsent = { state: 'granted', userId: OWNER, text: null };
  mockUndecline.mockClear();
  mockGive.mockReset().mockResolvedValue(undefined);
  mockPurposes.length = 0;
  mockFocusCleanups.clear();
  resetPreparedUploads();
  await AsyncStorage.clear();
  jest.mocked(getPhotoModelRun).mockReset().mockResolvedValue({ kind: 'ok', value: state(null) });
  jest.mocked(getPhotoSet).mockReset().mockResolvedValue({ kind: 'ok', value: null });
  jest.mocked(uploadPhotoSet).mockReset().mockResolvedValue({ kind: 'uploaded', set: { id: 'set-1', createdAt: null, photoCount: 4, missing: [] } });
  jest.mocked(startPhotoModel).mockReset().mockResolvedValue({ kind: 'started', state: state(run()) });
  jest.mocked(pollPhotoModel).mockReset();
  pollWith([state(run())]);
  jest.mocked(client.PATCH).mockReset().mockResolvedValue({ data: undefined, response: { ok: true, status: 200 } } as never);
  await i18n.changeLanguage('tr');
});
afterEach(() => {
  if (flags.depth === undefined) delete process.env.EXPO_PUBLIC_PRODUCT_DEPTH_CAPTURE; else process.env.EXPO_PUBLIC_PRODUCT_DEPTH_CAPTURE = flags.depth;
  if (flags.photo === undefined) delete process.env.EXPO_PUBLIC_PRODUCT_PHOTO_CAPTURE; else process.env.EXPO_PUBLIC_PRODUCT_PHOTO_CAPTURE = flags.photo;
  jest.restoreAllMocks();
});

const wrap = () => render(<SafeAreaProvider initialMetrics={{ frame: { x: 0, y: 0, width: 390, height: 844 }, insets: { top: 0, bottom: 0, left: 0, right: 0 } }}>
  <GuidedCaptureScreen /></SafeAreaProvider>);
type Screen = Awaited<ReturnType<typeof wrap>>;
const tr = (key: string, options?: Record<string, unknown>) => i18n.t(key, options);
const lineOf = (screen: Screen) => screen.queryByTestId('photo-line')?.props.children ?? null;
/** Picks the product, starts and waits for the grid (the capture finishes at once). */
const toGrid = async (mod = nativeModule()) => {
  jest.mocked(requireOptionalNativeModule).mockReturnValue(mod as never);
  const screen = await wrap();
  await fireEvent.press(screen.getByTestId(`guided-product-${PRODUCT.id}`));
  await fireEvent.press(screen.getByTestId('guided-start'));
  await waitFor(() => expect(screen.getByTestId('photo-review')).toBeTruthy());
  return { screen, mod };
};

describe('C4 §2 the product step, the size and the preflight', () => {
  it('the product first (R3); its listed size fills the form (R4); "Yeni ürün" opens the panel page; R1, R2, R5', async () => {
    jest.mocked(requireOptionalNativeModule).mockReturnValue(nativeModule() as never);
    const screen = await wrap();
    expect(screen.getByText('Hangi ürünü çekiyorsun?')).toBeTruthy();
    expect(screen.getByText('Ürününü telefonla çek; fotoğraflardan 3B modelini hazırlayalım.')).toBeTruthy();
    expect(screen.queryByTestId('guided-start')).toBeNull();
    await fireEvent.press(screen.getByTestId('guided-new-product'));
    expect(router.push).toHaveBeenCalledWith({ pathname: '/vendor-panel', params: { path: '/vendor/products/new' } });
    await fireEvent.press(screen.getByTestId(`guided-product-${PRODUCT.id}`));
    expect(screen.getByDisplayValue('80')).toBeTruthy();
    expect(screen.getByDisplayValue('70')).toBeTruthy();
    expect(screen.getByDisplayValue('90')).toBeTruthy();
    expect(screen.getByText('Ölçüler üründen geldi. Yanlışsa düzelt; ürünün ölçüleri de güncellenir.')).toBeTruthy();
    expect(screen.getByTestId('guided-form-note').props.children).toBe(tr('objectCapture.guided.vendorFormNote'));
  });

  it('the route\'s productId picks the product at once', async () => {
    mockParams = { productId: PRODUCT.id.toUpperCase() };
    jest.mocked(requireOptionalNativeModule).mockReturnValue(nativeModule() as never);
    const screen = await wrap();
    await waitFor(() => expect(screen.getByTestId('guided-product')).toBeTruthy());
    expect(screen.getByTestId('guided-start')).toBeTruthy();
    // "Başka ürün": the picker stays (the route's product is not picked again).
    await fireEvent.press(screen.getByTestId('guided-product-change'));
    expect(screen.getByTestId('guided-product-step')).toBeTruthy();
    expect(screen.queryByTestId('guided-product')).toBeNull();
  });

  it('the size is required in the vendor build', async () => {
    jest.mocked(requireOptionalNativeModule).mockReturnValue(nativeModule() as never);
    const screen = await wrap();
    await fireEvent.press(screen.getByTestId(`guided-product-${PRODUCT.id}`));
    for (const key of ['width', 'depth', 'height']) await fireEvent.changeText(screen.getByTestId(`guided-size-${key}`), '');
    expect(screen.getByTestId('guided-start').props.accessibilityState).toMatchObject({ disabled: true });
  });

  it('an unchanged size is not sent; a changed one is PATCHed in metres before the native start', async () => {
    const mod = nativeModule();
    jest.mocked(requireOptionalNativeModule).mockReturnValue(mod as never);
    const screen = await wrap();
    await fireEvent.press(screen.getByTestId(`guided-product-${PRODUCT.id}`));
    await fireEvent.changeText(screen.getByTestId('guided-size-width'), '85,5');
    await fireEvent.press(screen.getByTestId('guided-start'));
    await waitFor(() => expect(mod.startProductDepthCapture).toHaveBeenCalled());
    expect(client.PATCH).toHaveBeenCalledWith('/api/v1/vendor/products/{id}', { params: { path: { id: PRODUCT.id } }, body: { width: 0.855, depth: 0.7, height: 0.9 } });
    expect(jest.mocked(client.PATCH).mock.invocationCallOrder[0]).toBeLessThan(mod.startProductDepthCapture.mock.invocationCallOrder[0]!);
    expect(mod.startProductDepthCapture.mock.calls[0]![2]).toMatchObject({ productId: PRODUCT.id, declared: { width: 0.855, depth: 0.7, height: 0.9 } });
    // The binding is written when the start resolves.
    await waitFor(async () => expect(await getCaptureProduct(OWNER, CAPTURE_ID)).toMatchObject({ productId: PRODUCT.id, productName: 'Koltuk', startedAt: null }));
    expect(sizeChanged({ width: 80, depth: 70, height: 90 }, { width: 0.8, depth: 0.7, height: 0.9 })).toBe(false);
    expect(sizeChanged(null, { width: 0.8, depth: 0.7, height: 0.9 })).toBe(true);
  });

  it('a failed PATCH: R20 and nothing starts', async () => {
    jest.mocked(client.PATCH).mockResolvedValue({ error: { code: 'X' }, response: { ok: false, status: 409 } } as never);
    const mod = nativeModule();
    jest.mocked(requireOptionalNativeModule).mockReturnValue(mod as never);
    const screen = await wrap();
    await fireEvent.press(screen.getByTestId(`guided-product-${PRODUCT.id}`));
    await fireEvent.changeText(screen.getByTestId('guided-size-height'), '95');
    await fireEvent.press(screen.getByTestId('guided-start'));
    await waitFor(() => expect(lineOf(screen)).toBe('Ölçüler üründe kaydedilemedi. Tekrar dene.'));
    expect(mod.startProductDepthCapture).not.toHaveBeenCalled();
  });

  it.each<[string, () => void, string]>([
    ['the gate closed (403/503)', () => jest.mocked(getPhotoModelRun).mockResolvedValue({ kind: 'closed', code: 'PHOTO_MODEL_NOT_OPEN' }), 'Bu özellik mağazan için henüz açık değil.'],
    ['the text not released (grantable false)', () => { mockConsent = { ...mockConsent, grantable: false }; }, 'Bu özellik mağazan için henüz açık değil.'],
    ['a model in review', () => jest.mocked(getPhotoModelRun).mockResolvedValue({ kind: 'ok', value: state(run({ status: 'ACCEPTED', inReview: true, canCancel: false })) }),
      'Kabul ettiğin model işleniyor ya da ekibimizin incelemesinde. Bu sürede düzeltme, cevap ve fotoğraf değişikliği gönderilemez. Model onaylanırsa fotoğrafların silinir.'],
    ['a failed read', () => jest.mocked(getPhotoModelRun).mockResolvedValue({ kind: 'failed', status: 0, code: 'NETWORK_ERROR' }),
      'Model hazırlama hizmetine şu anda ulaşılamıyor. Daha sonra yeniden dene.'],
  ])('preflight, %s: one line, no start', async (_name, arrange, text) => {
    arrange();
    const mod = nativeModule();
    jest.mocked(requireOptionalNativeModule).mockReturnValue(mod as never);
    const screen = await wrap();
    await fireEvent.press(screen.getByTestId(`guided-product-${PRODUCT.id}`));
    await fireEvent.press(screen.getByTestId('guided-start'));
    await waitFor(() => expect(lineOf(screen)).toBe(text));
    expect(mod.startProductDepthCapture).not.toHaveBeenCalled();
  });

  it('preflight, a live run: the replace warning; "Vazgeç" starts nothing, "Devam et" goes on', async () => {
    jest.mocked(getPhotoModelRun).mockResolvedValue({ kind: 'ok', value: state(run()) });
    const mod = nativeModule();
    jest.mocked(requireOptionalNativeModule).mockReturnValue(mod as never);
    const screen = await wrap();
    await fireEvent.press(screen.getByTestId(`guided-product-${PRODUCT.id}`));
    await fireEvent.press(screen.getByTestId('guided-start'));
    await waitFor(() => expect(screen.getByText(tr('objectCapture.photoModel.slots.replaceWarnRun'))).toBeTruthy());
    expect(tr('objectCapture.photoModel.slots.replaceWarnRun')).toMatch(/değiştirirsen .* istiyor musun\?$/);
    await fireEvent.press(screen.getByTestId('guided-replace-keep'));
    expect(screen.queryByTestId('guided-replace-warn')).toBeNull();
    expect(mod.startProductDepthCapture).not.toHaveBeenCalled();
    await fireEvent.press(screen.getByTestId('guided-start'));
    await waitFor(() => expect(screen.getByTestId('guided-replace-go')).toBeTruthy());
    await fireEvent.press(screen.getByTestId('guided-replace-go'));
    await waitFor(() => expect(mod.startProductDepthCapture).toHaveBeenCalledTimes(1));
    // The product's own read (OC-36), then one preflight a tap; "Devam et" asks nothing again.
    expect(getPhotoModelRun).toHaveBeenCalledTimes(3);
  });
});

describe('OC-36 the credits before a start', () => {
  const START = { FAST: 10, DETAILED: 20 };
  const withCredits = (balance: number, engines: PhotoModelEngine[] = ['DETAILED', 'FAST'], value: PhotoModelRun | null = null) =>
    ({ kind: 'ok' as const, value: { ...state(value, engines), credits: { balance, start: START } } });
  const upload = (screen: Screen) => screen.getByTestId('photo-review-upload').props.accessibilityState;

  it('no credits: the shoot and the upload go on, only the start waits; with credits the row starts the kept photos', async () => {
    jest.mocked(getPhotoModelRun).mockResolvedValue(withCredits(0));
    const { screen } = await toGrid(nativeModule({ listProductDepthCaptures: jest.fn(async () => [
      { captureId: CAPTURE_ID, createdAt: '2026-12-13T10:00:00.000Z', frameCount: 4, status: 'finished', templateId: 'armchair', productId: PRODUCT.id }]) }));
    expect(screen.getByTestId('photo-credits-low')).toBeTruthy();
    expect(upload(screen)).toMatchObject({ disabled: false });
    await fireEvent.press(screen.getByTestId('photo-review-upload'));
    await waitFor(() => expect(lineOf(screen)).toBe('Fotoğraflar yüklendi. Kredin yetmiyor. Yeni kredi için bizimle iletişime geç.'));
    await waitFor(() => expect(screen.getByText('Koltuk: fotoğraflar yüklendi, model başlatılmadı')).toBeTruthy());
    expect(screen.getByTestId(`guided-pending-credits-${CAPTURE_ID}-line`).props.children).toBe('Bu model 20 kredi. Bakiyen: 0 kredi.');
    expect(uploadPhotoSet).toHaveBeenCalledTimes(1);
    expect(startPhotoModel).not.toHaveBeenCalled();
    expect(screen.queryByTestId('photo-review')).toBeNull();
    expect(await getCaptureProduct(OWNER, CAPTURE_ID)).toMatchObject({ setId: 'set-1', startedAt: null });
    jest.mocked(getPhotoModelRun).mockResolvedValue(withCredits(20));
    jest.mocked(getPhotoSet).mockResolvedValue({ kind: 'ok', value: { id: 'set-1', createdAt: null, photoCount: 4, missing: [] } });
    await waitFor(() => expect(screen.getByTestId(`guided-pending-${CAPTURE_ID}`).props.accessibilityState).toMatchObject({ disabled: false }));
    await fireEvent.press(screen.getByTestId(`guided-pending-${CAPTURE_ID}`));
    await waitFor(() => expect(startPhotoModel).toHaveBeenCalledWith(PRODUCT.id, 'DETAILED'));
    expect(uploadPhotoSet).toHaveBeenCalledTimes(1);
  });

  it('exact credits: the price and the balance above "Yükle", which starts', async () => {
    jest.mocked(getPhotoModelRun).mockResolvedValue(withCredits(20));
    const { screen } = await toGrid();
    expect(screen.getByTestId('photo-credits-line').props.children).toBe('Bu model 20 kredi. Bakiyen: 20 kredi.');
    expect(screen.queryByTestId('photo-credits-low')).toBeNull();
    expect(upload(screen)).toMatchObject({ disabled: false });
    await fireEvent.press(screen.getByTestId('photo-review-upload'));
    await waitFor(() => expect(startPhotoModel).toHaveBeenCalledWith(PRODUCT.id, 'DETAILED'));
  });

  it('no credits and a live run: the shoot stops, because its photos would end a run that no new one could replace', async () => {
    jest.mocked(getPhotoModelRun).mockResolvedValue(withCredits(0, ['DETAILED', 'FAST'], run()));
    const mod = nativeModule();
    jest.mocked(requireOptionalNativeModule).mockReturnValue(mod as never);
    const screen = await wrap();
    await fireEvent.press(screen.getByTestId(`guided-product-${PRODUCT.id}`));
    await fireEvent.press(screen.getByTestId('guided-start'));
    await waitFor(() => expect(lineOf(screen)).toBe('Kredin yetmiyor. Yeni kredi için bizimle iletişime geç.'));
    expect(mod.startProductDepthCapture).not.toHaveBeenCalled();
  });

  it('no credits and a run started elsewhere since the shoot: the upload sends nothing', async () => {
    jest.mocked(getPhotoModelRun).mockResolvedValue(withCredits(0));
    const { screen } = await toGrid();
    jest.mocked(getPhotoModelRun).mockResolvedValue(withCredits(0, ['DETAILED', 'FAST'], run()));
    await fireEvent.press(screen.getByTestId('photo-review-upload'));
    await waitFor(() => expect(lineOf(screen)).toBe('Kredin yetmiyor. Yeni kredi için bizimle iletişime geç.'));
    expect(uploadPhotoSet).not.toHaveBeenCalled();
  });

  it('enough for the fast model only: the detailed one reads too few, the fast one does not; "Yükle" is on for both', async () => {
    jest.mocked(getPhotoModelRun).mockResolvedValue(withCredits(15));
    const { screen } = await toGrid();
    expect(screen.getByTestId('photo-credits-low')).toBeTruthy();
    expect(upload(screen)).toMatchObject({ disabled: false });
    await fireEvent.press(screen.getByTestId('photo-engine-FAST'));
    expect(screen.getByTestId('photo-credits-line').props.children).toBe('Bu model 10 kredi. Bakiyen: 15 kredi.');
    expect(screen.queryByTestId('photo-credits-low')).toBeNull();
    expect(upload(screen)).toMatchObject({ disabled: false });
  });

  it('"Yenile" reads the balance again after our team gave credits', async () => {
    jest.mocked(getPhotoModelRun).mockResolvedValue(withCredits(15));
    const { screen } = await toGrid();
    jest.mocked(getPhotoModelRun).mockResolvedValue(withCredits(100));
    await fireEvent.press(screen.getByTestId('photo-credits-refresh'));
    await waitFor(() => expect(upload(screen)).toMatchObject({ disabled: false }));
    expect(screen.getByTestId('photo-credits-line').props.children).toBe('Bu model 20 kredi. Bakiyen: 100 kredi.');
  });

  it('a start refused for credits (spent elsewhere meanwhile): the sentence, and the balance is read again', async () => {
    jest.mocked(getPhotoModelRun).mockResolvedValue(withCredits(20));
    jest.mocked(startPhotoModel).mockResolvedValue({ kind: 'credits' });
    const { screen } = await toGrid();
    jest.mocked(getPhotoModelRun).mockResolvedValue(withCredits(0));
    await fireEvent.press(screen.getByTestId('photo-review-upload'));
    await waitFor(() => expect(lineOf(screen)).toBe('Kredin yetmiyor. Yeni kredi için bizimle iletişime geç.'));
    await waitFor(() => expect(screen.getByTestId('photo-credits-line').props.children).toBe('Bu model 20 kredi. Bakiyen: 0 kredi.'));
    expect(upload(screen)).toMatchObject({ disabled: false });
  });

  it('a failed run\'s row shows the price; "Tekrar dene" without the credits starts nothing', async () => {
    await AsyncStorage.setItem(captureProductKey(OWNER), JSON.stringify({ [CAPTURE_ID]: {
      productId: PRODUCT.id, productName: 'Koltuk', boundAt: '2026-12-13T10:00:00.000Z', setUploadedAt: '2026-12-13T10:05:00.000Z', setId: 'set-1',
      startedAt: '2026-12-13T10:06:00.000Z', runId: RUN_ID } }));
    jest.mocked(getPhotoModelRun).mockResolvedValue(withCredits(5, ['DETAILED', 'FAST'], run({ status: 'FAILED', step: null, reason: 'SERVICE_UNAVAILABLE', canCancel: false, engine: 'DETAILED' })));
    jest.mocked(getPhotoSet).mockResolvedValue({ kind: 'ok', value: { id: 'set-1', createdAt: null, photoCount: 4, missing: [] } });
    jest.mocked(requireOptionalNativeModule).mockReturnValue(nativeModule({ listProductDepthCaptures: jest.fn(async () => [
      { captureId: CAPTURE_ID, createdAt: '2026-12-13T10:00:00.000Z', frameCount: 4, status: 'finished', templateId: 'armchair', productId: PRODUCT.id }]) }) as never);
    const screen = await wrap();
    await waitFor(() => expect(screen.getByTestId(`guided-failed-credits-${CAPTURE_ID}-line`).props.children).toBe('Bu model 20 kredi. Bakiyen: 5 kredi.'));
    await fireEvent.press(screen.getByTestId(`guided-failed-retry-${CAPTURE_ID}`));
    await waitFor(() => expect(lineOf(screen)).toBe('Kredin yetmiyor. Yeni kredi için bizimle iletişime geç.'));
    expect(startPhotoModel).not.toHaveBeenCalled();
  });

  it('an older API without `credits`: no line, nothing stopped', async () => {
    const { screen } = await toGrid();
    expect(screen.queryByTestId('photo-credits')).toBeNull();
    expect(upload(screen)).toMatchObject({ disabled: false });
    await fireEvent.press(screen.getByTestId('photo-review-upload'));
    await waitFor(() => expect(startPhotoModel).toHaveBeenCalled());
  });
});

it('OC-36: sentences the owner has not read stay out: a paused start reads the released line with its code', async () => {
  mockLaterReleased = false;
  jest.mocked(startPhotoModel).mockResolvedValue({ kind: 'generic', code: 'PHOTO_MODEL_PAUSED' });
  const { screen } = await toGrid();
  await fireEvent.press(screen.getByTestId('photo-review-upload'));
  await waitFor(() => expect(lineOf(screen)).toBe(tr('objectCapture.photoModel.startFailed', { code: 'PHOTO_MODEL_PAUSED' })));
});

describe('OC-36 a run goes on without the screen or the app', () => {
  const started = { productId: PRODUCT.id, productName: 'Koltuk', boundAt: '2026-12-13T10:00:00.000Z', setUploadedAt: '2026-12-13T10:05:00.000Z', setId: 'set-1',
    startedAt: '2026-12-13T10:06:00.000Z', runId: RUN_ID };
  const reopened = async () => {
    await AsyncStorage.setItem(captureProductKey(OWNER), JSON.stringify({ [CAPTURE_ID]: started }));
    jest.mocked(requireOptionalNativeModule).mockReturnValue(nativeModule({ listProductDepthCaptures: jest.fn(async () => [
      { captureId: CAPTURE_ID, createdAt: '2026-12-13T10:00:00.000Z', frameCount: 4, status: 'finished', templateId: 'armchair', productId: PRODUCT.id }]) }) as never);
    return wrap();
  };
  const row = `guided-open-run-${PRODUCT.id}`;

  it('the app was closed: the run\'s row says what it does and how long; "Aç" follows it to the model', async () => {
    jest.mocked(getPhotoModelRun).mockResolvedValue({ kind: 'ok', value: state(run({ engine: 'DETAILED' })) });
    const screen = await reopened();
    await waitFor(() => expect(screen.getByTestId(row)).toBeTruthy());
    expect(within(screen.getByTestId(row)).getByText('Koltuk')).toBeTruthy();
    expect(screen.getByText('Detaylı model hazırlanıyor. Bitince burada görünecek.')).toBeTruthy();
    expect(screen.getByText('Hazırlık genellikle 10–30 dakika sürer. Bu sırada ekrandan çıkabilirsin.')).toBeTruthy();
    pollWith([state(READY)]);
    await fireEvent.press(screen.getByTestId(`guided-open-run-show-${PRODUCT.id}`));
    await waitFor(() => expect(screen.getByTestId('photo-model-open')).toBeTruthy());
    expect(screen.queryByTestId(row)).toBeNull();
  });

  it('a model that became ready meanwhile has its row; an accepted one after its review has none', async () => {
    jest.mocked(getPhotoModelRun).mockResolvedValue({ kind: 'ok', value: state(READY) });
    const screen = await reopened();
    await waitFor(() => expect(screen.getByText(tr('objectCapture.photoModel.run.READY'))).toBeTruthy());
    await cleanup();
    jest.mocked(getPhotoModelRun).mockClear().mockResolvedValue({ kind: 'ok', value: state(run({ status: 'ACCEPTED', step: null, canCancel: false })) });
    const later = await reopened();
    await waitFor(() => expect(getPhotoModelRun).toHaveBeenCalled());
    expect(later.queryByTestId(row)).toBeNull();
  });

  it('a read that will not pass by itself (the product is gone, the gate closed) ends the row', async () => {
    const listeners: ((next: string) => void)[] = [];
    jest.spyOn(AppState, 'addEventListener').mockImplementation(((_type: string, listener: (next: string) => void) => { listeners.push(listener); return { remove: jest.fn() }; }) as never);
    jest.mocked(getPhotoModelRun).mockResolvedValue({ kind: 'ok', value: state(run()) });
    const screen = await reopened();
    await waitFor(() => expect(screen.getByTestId(row)).toBeTruthy());
    jest.mocked(getPhotoModelRun).mockResolvedValue({ kind: 'failed', status: 404, code: 'NOT_FOUND' });
    await act(async () => { for (const listener of listeners) listener('active'); });
    await waitFor(() => expect(screen.queryByTestId(row)).toBeNull());
  });

  it('a run started on the web (nothing kept on this phone): its row when the product is picked', async () => {
    jest.mocked(requireOptionalNativeModule).mockReturnValue(nativeModule() as never);
    jest.mocked(getPhotoModelRun).mockResolvedValue({ kind: 'ok', value: state(run()) });
    const screen = await wrap();
    await fireEvent.press(screen.getByTestId(`guided-product-${PRODUCT.id}`));
    await waitFor(() => expect(screen.getByTestId(row)).toBeTruthy());
    // The fast engine has no measured time: the released line alone.
    expect(screen.getByText('Uygulamayı kapatabilirsin; hazırlık devam eder.')).toBeTruthy();
  });

  it('back from the background: the row is read again, a failed read keeps it, and the shown run is polled again', async () => {
    const listeners: ((next: string) => void)[] = [];
    jest.spyOn(AppState, 'addEventListener').mockImplementation(((_type: string, listener: (next: string) => void) => { listeners.push(listener); return { remove: jest.fn() }; }) as never);
    const wake = () => act(async () => { for (const listener of listeners) listener('active'); });
    jest.mocked(getPhotoModelRun).mockResolvedValue({ kind: 'ok', value: state(run()) });
    const screen = await reopened();
    await waitFor(() => expect(screen.getByTestId(row)).toBeTruthy());
    jest.mocked(getPhotoModelRun).mockResolvedValue({ kind: 'failed', status: 0, code: 'NETWORK_ERROR' });
    await wake();
    expect(screen.getByTestId(row)).toBeTruthy();
    jest.mocked(getPhotoModelRun).mockResolvedValue({ kind: 'ok', value: state(READY) });
    await wake();
    await waitFor(() => expect(screen.getByText(tr('objectCapture.photoModel.run.READY'))).toBeTruthy());
    pollWith([state(READY)]);
    await fireEvent.press(screen.getByTestId(`guided-open-run-show-${PRODUCT.id}`));
    await waitFor(() => expect(pollPhotoModel).toHaveBeenCalledTimes(1));
    await wake();
    await waitFor(() => expect(pollPhotoModel).toHaveBeenCalledTimes(2));
  });

  it('a listed run is read again while it is being made, and only on the focused screen', async () => {
    jest.useFakeTimers();
    try {
      jest.mocked(getPhotoModelRun).mockResolvedValue({ kind: 'ok', value: state(run()) });
      const screen = await reopened();
      await waitFor(() => expect(screen.getByTestId(row)).toBeTruthy());
      const before = jest.mocked(getPhotoModelRun).mock.calls.length;
      await act(async () => { await jest.advanceTimersByTimeAsync(15_000); });
      expect(jest.mocked(getPhotoModelRun).mock.calls.length).toBe(before + 1);
      await act(async () => { mockBlur(); await jest.advanceTimersByTimeAsync(60_000); });
      expect(jest.mocked(getPhotoModelRun).mock.calls.length).toBe(before + 1);
    } finally { jest.useRealTimers(); }
  });
});

describe('C5 §5 the review grid', () => {
  it('opens after Bitir with every still preselected by its hint; thumbnails turned upright; B1: "Yükle" only with every group', async () => {
    const { screen } = await toGrid();
    expect(screen.getByText('Yüklenecek fotoğrafları seç')).toBeTruthy();
    expect(screen.getByText('“Yükle”ye dokunduğunda seçtiğin fotoğraflar 3B model için gönderilir.')).toBeTruthy();
    for (const [index, slot] of [[0, 'FRONT'], [1, 'DIAGONAL_LEFT'], [2, 'SIDE_LEFT'], [3, 'BACK']] as const) {
      expect(screen.getByTestId(`photo-slot-${index}-${slot}`).props.accessibilityState).toMatchObject({ selected: true });
    }
    const thumb = screen.getByTestId('photo-thumb-0', { includeHiddenElements: true });
    expect(thumb.props.style).toMatchObject({ width: 96, height: 96, transform: [{ rotate: '-90deg' }] });
    expect(thumb.props.cachePolicy).toBe('memory');
    expect(thumbRotation(3)).toBe('-270deg');
    const upload = () => screen.getByTestId('photo-review-upload').props.accessibilityState;
    expect(upload()).toMatchObject({ disabled: false });
    await fireEvent.press(screen.getByTestId('photo-slot-0-none'));
    expect(screen.getByTestId('photo-review-reason').props.children).toBe('Eksik görünüm: Ön.');
    expect(screen.getByTestId('photo-review-count').props.children).toBe('3 / 12 fotoğraf seçildi');
    expect(upload()).toMatchObject({ disabled: true });
    await fireEvent.press(screen.getByTestId('photo-slot-3-FRONT'));
    expect(screen.queryByTestId('photo-review-reason')).toBeNull();
    // Three selected (FRONT, a diagonal, SIDE) is the minimum.
    expect(upload()).toMatchObject({ disabled: false });
    await fireEvent.press(screen.getByTestId('photo-slot-2-none'));
    expect(upload()).toMatchObject({ disabled: true });
    expect(screen.getByTestId('photo-review-reason').props.children).toBe('En az 3 fotoğraf seç.');
  });

  it('reviewStills: the view kept from the capture, else only what the labelled manifest says for certain; choices kept across an append', () => {
    const manifest = parseProductCaptureManifest(FIXTURE)!;
    const rows = [0, 2].map((index) => ({ ...STILLS[index]!, face: undefined }) as unknown as ProductCaptureStill);
    const plain = { ...manifest, frames: manifest.frames.map((frame) => ({ ...frame, face: undefined, faceConfidence: undefined })) } as typeof manifest;
    expect(reviewStills(rows, plain).map((still) => still.view)).toEqual([null, null]);
    expect(reviewStills(STILLS as unknown as ProductCaptureStill[], null).map((still) => still.view)).toEqual(['FRONT', null, null, null]);
    const kept = new Map([[0, 'BACK_DIAGONAL_RIGHT' as const], [2, null]]);
    expect(reviewStills(STILLS as unknown as ProductCaptureStill[], null, kept).map((still) => still.view)).toEqual(['BACK_DIAGONAL_RIGHT', null, null, null]);
    expect(mergedChoices([{ index: 0, slot: 'BACK' }], [{ index: 0, slot: 'FRONT' }, { index: 5, slot: null }])).toEqual([{ index: 0, slot: 'BACK' }, { index: 5, slot: null }]);
  });

  it('"Bir fotoğraf daha çek" appends one still and comes back to the grid with the choices kept', async () => {
    const draft = JSON.stringify({ ...JSON.parse(FIXTURE), status: 'draft', segments: 2, templateNone: true, templateConfirmed: false });
    const { face: _face, ...back } = STILLS[3]!;
    const fifth = { ...back, index: 4, name: '004.jpg', uri: STILLS[3]!.uri.replace('003.jpg', '004.jpg'), target: 'manual' };
    const mod = nativeModule({ prepareProductDepthAppend: jest.fn(async () => undefined), readProductDepthCaptureDraft: jest.fn(async () => draft) }) as ReturnType<typeof nativeModule> & { prepareProductDepthAppend: jest.Mock };
    const { screen } = await toGrid(mod);
    await fireEvent.press(screen.getByTestId('photo-slot-3-CLOSEUP'));
    mod.listProductDepthCaptureStills.mockResolvedValue([...STILLS, fifth]);
    await fireEvent.press(screen.getByTestId('photo-review-more'));
    await waitFor(() => expect(mod.startProductDepthCapture).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.getByTestId('photo-tile-4')).toBeTruthy());
    expect(mod.prepareProductDepthAppend).toHaveBeenCalledWith(OWNER, CAPTURE_ID);
    expect(mod.startProductDepthCapture.mock.calls[1]![2]).toEqual({ resumeCaptureId: CAPTURE_ID });
    expect(screen.getByTestId('photo-slot-3-CLOSEUP').props.accessibilityState).toMatchObject({ selected: true });
  });
});

describe('C7 §6 upload, start, poll, result', () => {
  it('OC-24: the capture manifest\'s material hint goes to the start as hint (general first, then parts)', async () => {
    pollWith([state(READY)]);
    const manifest = JSON.stringify({ ...JSON.parse(FIXTURE), materialHints: { product: 'kahve kumaş', seat: 'black leather', runner_left: 'chrome tube' } });
    const { screen } = await toGrid(nativeModule({ readProductDepthCaptureManifest: jest.fn(async () => manifest) }));
    await fireEvent.press(screen.getByTestId('photo-review-upload'));
    await waitFor(() => expect(startPhotoModel).toHaveBeenCalled());
    expect(startPhotoModel).toHaveBeenCalledWith(PRODUCT.id, undefined, 'kahve kumaş; seat: black leather; runner left: chrome tube');
  });

  it('OC-24: materialHintOf', () => {
    expect(materialHintOf(null)).toBeNull();
    expect(materialHintOf({})).toBeNull();
    expect(materialHintOf({ product: '  brown fabric ' })).toBe('brown fabric');
    expect(materialHintOf({ legs: 'krom' })).toBe('legs: krom');
    expect([...materialHintOf({ product: 'x'.repeat(150), top: 'y'.repeat(150) })!].length).toBe(200);
  });

  it('upload → clear → set mark → start → started mark → poll → READY: the render with the token and the hand-off', async () => {
    pollWith([state(run({ step: 'BUILDING' })), state(READY)]);
    const { screen, mod } = await toGrid();
    await fireEvent.press(screen.getByTestId('photo-review-upload'));
    await waitFor(() => expect(screen.getByTestId('photo-model-open')).toBeTruthy());
    expect(mod.prepareProductDepthUploadStills).toHaveBeenCalledWith(OWNER, CAPTURE_ID, [0, 1, 2, 3]);
    expect(uploadPhotoSet).toHaveBeenCalledWith({ productId: PRODUCT.id, captureId: CAPTURE_ID, userId: OWNER, photos: [
      { uri: uploadUri(0), slot: 'FRONT' }, { uri: uploadUri(1), slot: 'DIAGONAL_LEFT' }, { uri: uploadUri(2), slot: 'SIDE_LEFT' }, { uri: uploadUri(3), slot: 'BACK' }] });
    expect(mod.clearProductDepthUploadStills).toHaveBeenCalledWith(OWNER, CAPTURE_ID);
    expect(startPhotoModel).toHaveBeenCalledWith(PRODUCT.id);
    expect(pollPhotoModel).toHaveBeenCalledWith(PRODUCT.id, expect.any(Function));
    const binding = await getCaptureProduct(OWNER, CAPTURE_ID);
    expect(binding).toMatchObject({ setId: 'set-1' });
    expect(binding?.setUploadedAt).not.toBeNull();
    expect(binding?.startedAt).not.toBeNull();
    expect(screen.queryByTestId('photo-review')).toBeNull();
    expect(screen.getByTestId('photo-model-line').props.children).toBe('Modelin hazır.');
    await waitFor(() => expect(screen.getByTestId('photo-model-render')).toBeTruthy());
    const source = screen.getByTestId('photo-model-render').props.source as { uri: string; headers: Record<string, string> };
    expect(source.uri.endsWith(READY.versions[0]!.renders[0]!.path)).toBe(true);
    expect(source.uri).not.toContain('/api/v1/api/v1');
    expect(source.headers).toEqual({ Authorization: 'Bearer test-token' });
    expect(screen.getByTestId('photo-model-render').props.cachePolicy).toBe('memory');
    await fireEvent.press(screen.getByTestId('photo-model-open'));
    expect(router.push).toHaveBeenCalledWith({ pathname: '/vendor-panel', params: { path: `/vendor/products/${PRODUCT.id}/photo-model` } });
  });

  it('the upload copies are cleared even when the upload throws; a second tap while uploading does nothing', async () => {
    let finish!: (value: UploadResult) => void;
    jest.mocked(uploadPhotoSet).mockImplementation(() => new Promise((r) => { finish = r; }));
    const { screen, mod } = await toGrid();
    await fireEvent.press(screen.getByTestId('photo-review-upload'));
    await waitFor(() => expect(uploadPhotoSet).toHaveBeenCalledTimes(1));
    await fireEvent.press(screen.getByTestId('photo-review-upload'));
    expect(mod.prepareProductDepthUploadStills).toHaveBeenCalledTimes(1);
    await act(async () => { finish({ kind: 'failed', status: 0, code: 'TIMEOUT' }); });
    await waitFor(() => expect(lineOf(screen)).toBe('Fotoğraflar yüklenemedi (TIMEOUT). Tekrar dene.'));
    expect(mod.clearProductDepthUploadStills).toHaveBeenCalledTimes(1);
    expect(startPhotoModel).not.toHaveBeenCalled();
    expect(screen.getByTestId('photo-review')).toBeTruthy();
  });

  it.each<[string, UploadResult, string | null]>([
    ['closed', { kind: 'closed', code: 'PHOTO_MODEL_NOT_OPEN' }, 'Bu özellik mağazan için henüz açık değil.'],
    ['in review', { kind: 'inReview' }, 'Kabul ettiğin model işleniyor ya da ekibimizin incelemesinde. Bu sürede düzeltme, cevap ve fotoğraf değişikliği gönderilemez. Model onaylanırsa fotoğrafların silinir.'],
    ['failed', { kind: 'failed', status: 413, code: 'PAYLOAD_TOO_LARGE' }, 'Fotoğraflar yüklenemedi (PAYLOAD_TOO_LARGE). Tekrar dene.'],
    ['consent', { kind: 'consent', code: 'OBJECT_CAPTURE_CONSENT_OUTDATED' }, null],
  ])('an upload answered %s: its line, no start', async (name, answer, text) => {
    jest.mocked(uploadPhotoSet).mockResolvedValue(answer);
    const { screen } = await toGrid();
    await fireEvent.press(screen.getByTestId('photo-review-upload'));
    if (text) await waitFor(() => expect(lineOf(screen)).toBe(text));
    else {
      await waitFor(() => expect(screen.getByTestId('guided-consent-needed')).toBeTruthy());
      expect(screen.getByText('Fotoğraflar için izin vermeden 3B model hazırlanamaz.')).toBeTruthy();
      await fireEvent.press(screen.getByTestId('guided-consent-give'));
      expect(mockUndecline).toHaveBeenCalled();
    }
    expect(startPhotoModel).not.toHaveBeenCalled();
    expect(name).toBeTruthy();
  });

  it.each<[string, Exclude<StartResult, { kind: 'started' }>, string]>([
    ['dayLimit (R18)', { kind: 'dayLimit' }, 'Bugünlük model hakkı doldu; yarın yeniden dene.'],
    ['productLimit', { kind: 'productLimit' }, 'Bu ürün için model hazırlama sınırına ulaşıldı. Devam etmek için ekibimize başvur.'],
    ['inReview', { kind: 'inReview' }, 'Kabul ettiğin model işleniyor ya da ekibimizin incelemesinde. Bu sürede düzeltme, cevap ve fotoğraf değişikliği gönderilemez. Model onaylanırsa fotoğrafların silinir.'],
    ['slotsMissing', { kind: 'slotsMissing', missing: [['DIAGONAL_LEFT', 'DIAGONAL_RIGHT']] }, 'Eksik görünüm: Sol ön çapraz / Sağ ön çapraz.'],
    ['closed', { kind: 'closed', code: 'PHOTO_MODEL_UNAVAILABLE' }, 'Bu özellik mağazan için henüz açık değil.'],
    ['paused', { kind: 'generic', code: 'PHOTO_MODEL_PAUSED' }, 'Model hazırlama şu anda duraklatıldı. Daha sonra yeniden dene.'],
    ['photos being uploaded', { kind: 'generic', code: 'PHOTO_SET_BUSY' }, 'Fotoğraflar şu anda yükleniyor. Yükleme bitince yeniden dene.'],
    ['credits (OC-36)', { kind: 'credits' }, 'Kredin yetmiyor. Yeni kredi için bizimle iletişime geç.'],
    ['generic', { kind: 'generic', code: 'PHOTO_SET_CONSENT_OUTDATED' }, 'Model başlatılamadı (PHOTO_SET_CONSENT_OUTDATED). Tekrar dene.'],
    ['failed', { kind: 'failed', status: 500, code: 'INTERNAL' }, 'Model başlatılamadı (INTERNAL). Tekrar dene.'],
    ['retryAt without a date', { kind: 'retryAt', retryAt: null }, 'Model başlatılamadı (PHOTO_MODEL_PREVIOUS_RUN_ENDING). Tekrar dene.'],
  ])('a start answered %s: one line', async (_name, answer, text) => {
    jest.mocked(startPhotoModel).mockResolvedValue(answer);
    const { screen } = await toGrid();
    await fireEvent.press(screen.getByTestId('photo-review-upload'));
    await waitFor(() => expect(lineOf(screen)).toBe(text));
    expect(pollPhotoModel).not.toHaveBeenCalled();
    expect((await getCaptureProduct(OWNER, CAPTURE_ID))?.startedAt).toBeNull();
  });

  it('retryAt (R17): the time and "Tekrar dene", which starts again', async () => {
    jest.mocked(startPhotoModel).mockResolvedValueOnce({ kind: 'retryAt', retryAt: '2026-12-13T15:42:00.000Z' });
    const { screen } = await toGrid();
    await fireEvent.press(screen.getByTestId('photo-review-upload'));
    const time = new Date('2026-12-13T15:42:00.000Z').toLocaleTimeString('tr', { hour: '2-digit', minute: '2-digit' });
    await waitFor(() => expect(lineOf(screen)).toBe(`Önceki çalışma bitiyor; saat ${time} sonrasında yeniden dene.`));
    await fireEvent.press(screen.getByTestId('photo-start-retry'));
    await waitFor(() => expect(pollPhotoModel).toHaveBeenCalled());
    expect(startPhotoModel).toHaveBeenCalledTimes(2);
    expect(uploadPhotoSet).toHaveBeenCalledTimes(1);
  });

  it('size: back to the size fields; the corrected size is PATCHed and the same photos start again', async () => {
    jest.mocked(startPhotoModel).mockResolvedValueOnce({ kind: 'size' });
    const { screen } = await toGrid();
    await fireEvent.press(screen.getByTestId('photo-review-upload'));
    await waitFor(() => expect(lineOf(screen)).toBe(tr('objectCapture.photoModel.run.reason.NOT_READY')));
    await fireEvent.changeText(screen.getByTestId('guided-size-depth'), '72');
    await fireEvent.press(screen.getByTestId('photo-size-retry'));
    await waitFor(() => expect(pollPhotoModel).toHaveBeenCalled());
    expect(client.PATCH).toHaveBeenLastCalledWith('/api/v1/vendor/products/{id}', { params: { path: { id: PRODUCT.id } }, body: { width: 0.8, depth: 0.72, height: 0.9 } });
    expect(uploadPhotoSet).toHaveBeenCalledTimes(1);
  });

  it('reupload: the grid stays for a new upload, with the photos-gone line', async () => {
    jest.mocked(startPhotoModel).mockResolvedValueOnce({ kind: 'reupload' });
    const { screen } = await toGrid();
    await fireEvent.press(screen.getByTestId('photo-review-upload'));
    await waitFor(() => expect(lineOf(screen)).toBe('Fotoğraflar artık sunucuda yok; yeniden yükle.'));
    expect(screen.getByTestId('photo-review')).toBeTruthy();
    await fireEvent.press(screen.getByTestId('photo-review-upload'));
    await waitFor(() => expect(uploadPhotoSet).toHaveBeenCalledTimes(2));
  });

  it('a start answered consent: the consent card (the account is read again)', async () => {
    jest.mocked(startPhotoModel).mockResolvedValueOnce({ kind: 'consent', code: 'OBJECT_CAPTURE_CONSENT_REQUIRED' });
    const { screen } = await toGrid();
    await fireEvent.press(screen.getByTestId('photo-review-upload'));
    await waitFor(() => expect(screen.getByTestId('guided-consent-needed')).toBeTruthy());
  });

  it('15 minutes of work: the keep-going line (R13) and "Yenile" (R14), which reads again', async () => {
    jest.mocked(pollPhotoModel).mockImplementation((_id, onState) => {
      onState(state(run()));
      return { cancel: jest.fn(), done: Promise.resolve({ kind: 'timeout', state: state(run()) }) };
    });
    const { screen } = await toGrid();
    await fireEvent.press(screen.getByTestId('photo-review-upload'));
    await waitFor(() => expect(screen.getByText('Uygulamayı kapatabilirsin; hazırlık devam eder.')).toBeTruthy());
    expect(screen.getByTestId('photo-model-line').props.children).toBe('Ürünün parçaları ve ölçüleri çıkarılıyor.');
    await fireEvent.press(screen.getByTestId('photo-model-refresh'));
    await waitFor(() => expect(pollPhotoModel).toHaveBeenCalledTimes(2));
  });

  it('a blur cancels the poll (the result stays)', async () => {
    const cancel = pollWith([state(run())], true);
    const { screen } = await toGrid();
    await fireEvent.press(screen.getByTestId('photo-review-upload'));
    await waitFor(() => expect(pollPhotoModel).toHaveBeenCalledTimes(1));
    await act(async () => { mockBlur(); });
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('photo-model-result')).toBeTruthy();
  });

  it('the run\'s lines: steps, end states with their reason, in review', () => {
    const t = i18n.t.bind(i18n) as never;
    expect(photoModelRunLines(run({ step: null }), t)).toEqual(['Fotoğrafların hazırlanıyor.']);
    expect(photoModelRunLines(run({ status: 'FAILED', reason: 'COULD_NOT_BUILD' }), t)).toEqual(['Model hazırlanamadı.', 'Bu fotoğraflardan model kurulamadı. Daha net fotoğraflarla yeniden dene.']);
    expect(photoModelRunLines(run({ status: 'EXPIRED', reason: 'SOMETHING_NEW' }), t)).toEqual(['Model çalışmasının süresi doldu.', 'Çalışma tamamlanamadı. Yeniden dene; sorun sürerse ekibimize başvur.']);
    expect(photoModelRunLines(run({ status: 'READY', inReview: true }), t)).toEqual([tr('objectCapture.photoModel.run.inReview')]);
    expect(photoModelRunLines(null, t)).toEqual([]);
  });

  it('OC-27: the sentences are released (owner, 2026-12-20); COULD_NOT_BUILD no longer names the photos and CONFIGURATION shows only when the API marks it', () => {
    const t = i18n.t.bind(i18n) as never;
    // The real flags (this file mocks the module): both released by the owner on 2026-12-20.
    const actual = jest.requireActual<typeof UnreadSentences>('../objectCapture/unreadSentences');
    expect(actual.BUILD_FAILURE_SENTENCE_RELEASED).toBe(true);
    expect(actual.CONFIGURATION_REASON_SENTENCE_RELEASED).toBe(true);
    const failed = run({ status: 'FAILED', reason: 'COULD_NOT_BUILD' });
    const config = run({ status: 'FAILED', reason: 'SERVICE_UNAVAILABLE', failureClass: 'CONFIGURATION' });
    // Held (this file's mocked flags are false): exactly the old lines.
    expect(photoModelReasonLine(failed, t)).toBe('Bu fotoğraflardan model kurulamadı. Daha net fotoğraflarla yeniden dene.');
    expect(photoModelReasonLine(config, t)).toBe('Model hazırlama hizmetine şu anda ulaşılamıyor. Daha sonra yeniden dene.');
    // Released (the real flags' values).
    const both = { buildFailure: actual.BUILD_FAILURE_SENTENCE_RELEASED, configuration: actual.CONFIGURATION_REASON_SENTENCE_RELEASED };
    expect(photoModelReasonLine(failed, t, both)).toBe('Model bu sefer kurulamadı. Yeniden dene; sorun sürerse ekibimize başvur.');
    expect(photoModelReasonLine(config, t, both)).toBe('Model, bizim taraftaki bir yapılandırma sorunu nedeniyle kurulamadı (test sistemi). Sorun fotoğraflarında değil. Ekibimize bildir.');
    // Never inferred from the reason alone.
    expect(photoModelReasonLine(run({ status: 'FAILED', reason: 'SERVICE_UNAVAILABLE' }), t, both)).toBe('Model hazırlama hizmetine şu anda ulaşılamıyor. Daha sonra yeniden dene.');
  });
});

describe('code review fixes', () => {
  const finishedRow = { captureId: CAPTURE_ID, createdAt: '2026-12-13T10:00:00.000Z', frameCount: 4, status: 'finished', templateId: 'armchair', productId: PRODUCT.id };
  const OTHER = { ...PRODUCT, id: '9e8d7c6b-2222-4a2b-8c3d-0e1f2a3b4c5d', name: 'Masa', width: 1.2, depth: 0.8, height: 0.75 };
  const bindRow = async (patch: Record<string, unknown> = {}) => AsyncStorage.setItem(captureProductKey(OWNER), JSON.stringify({ [CAPTURE_ID]: {
    productId: PRODUCT.id, productName: 'Koltuk', boundAt: '2026-12-13T10:00:00.000Z', setUploadedAt: '2026-12-13T10:05:00.000Z', setId: 'set-1', startedAt: null, ...patch } }));

  it('B1: a size refusal from a pending row switches the form to that product; another product\'s size is never PATCHed onto it', async () => {
    mockProducts = { ...LOADED, data: { pages: [{ items: [PRODUCT, OTHER], page: 1, pageSize: 30, total: 2 }] } };
    await bindRow();
    jest.mocked(getPhotoSet).mockResolvedValue({ kind: 'ok', value: { id: 'set-1', createdAt: null, photoCount: 4, missing: [] } });
    jest.mocked(startPhotoModel).mockResolvedValueOnce({ kind: 'size' });
    jest.mocked(requireOptionalNativeModule).mockReturnValue(nativeModule({ listProductDepthCaptures: jest.fn(async () => [finishedRow]) }) as never);
    const screen = await wrap();
    // Another product is picked first: its size is in the form.
    await fireEvent.press(screen.getByTestId(`guided-product-${OTHER.id}`));
    await waitFor(() => expect(screen.getByTestId(`guided-pending-${CAPTURE_ID}`)).toBeTruthy());
    await fireEvent.press(screen.getByTestId(`guided-pending-${CAPTURE_ID}`));
    await waitFor(() => expect(lineOf(screen)).toBe(tr('objectCapture.photoModel.run.reason.NOT_READY')));
    // The form now shows the refused product and its own listed size (the vendor build shows the fields).
    expect(screen.getByTestId('guided-product').props.children[0].props.children).toBe('Koltuk');
    expect(screen.getByDisplayValue('80')).toBeTruthy();
    await fireEvent.changeText(screen.getByTestId('guided-size-height'), '92');
    await fireEvent.press(screen.getByTestId('photo-size-retry'));
    await waitFor(() => expect(startPhotoModel).toHaveBeenCalledTimes(2));
    expect(client.PATCH).toHaveBeenCalledTimes(1);
    expect(client.PATCH).toHaveBeenCalledWith('/api/v1/vendor/products/{id}', { params: { path: { id: PRODUCT.id } }, body: { width: 0.8, depth: 0.7, height: 0.92 } });
  });

  it('B1: after "Ürünü değiştir" the size retry is disabled and PATCHes nothing', async () => {
    jest.mocked(startPhotoModel).mockResolvedValueOnce({ kind: 'size' });
    const { screen } = await toGrid();
    await fireEvent.press(screen.getByTestId('photo-review-upload'));
    await waitFor(() => expect(screen.getByTestId('photo-size-retry')).toBeTruthy());
    await fireEvent.press(screen.getByTestId('guided-product-change'));
    expect(screen.getByTestId('photo-size-retry').props.accessibilityState).toMatchObject({ disabled: true });
    await fireEvent.press(screen.getByTestId('photo-size-retry'));
    expect(client.PATCH).not.toHaveBeenCalled();
  });

  it('S2: "Tekrar dene" twice quickly starts once; RUN_EXISTS for our own run reads the run', async () => {
    let answer!: (value: StartResult) => void;
    jest.mocked(startPhotoModel).mockResolvedValueOnce({ kind: 'retryAt', retryAt: '2026-12-13T15:42:00.000Z' })
      .mockImplementationOnce(() => new Promise((r) => { answer = r; }));
    const { screen } = await toGrid();
    await fireEvent.press(screen.getByTestId('photo-review-upload'));
    await waitFor(() => expect(screen.getByTestId('photo-start-retry')).toBeTruthy());
    // Two taps on the same button before the screen redraws.
    const retry = screen.getByTestId('photo-start-retry');
    await act(async () => { fireEvent.press(retry); fireEvent.press(retry); });
    expect(startPhotoModel).toHaveBeenCalledTimes(2);
    // The first start went through on the server but its answer was lost: the retry is told RUN_EXISTS.
    jest.mocked(getPhotoModelRun).mockResolvedValue({ kind: 'ok', value: state(run({ createdAt: new Date(Date.now() + 60_000).toISOString() })) });
    await act(async () => { answer({ kind: 'generic', code: 'PHOTO_MODEL_RUN_EXISTS' }); });
    await waitFor(() => expect(pollPhotoModel).toHaveBeenCalled());
    expect((await getCaptureProduct(OWNER, CAPTURE_ID))?.startedAt).not.toBeNull();
    expect(screen.queryByTestId('photo-line')).toBeNull();
  });

  it('S2: RUN_EXISTS for a run older than our upload: a run is under way', async () => {
    jest.mocked(startPhotoModel).mockResolvedValue({ kind: 'generic', code: 'PHOTO_MODEL_RUN_EXISTS' });
    jest.mocked(getPhotoModelRun).mockResolvedValue({ kind: 'ok', value: state(null) });
    const { screen } = await toGrid();
    jest.mocked(getPhotoModelRun).mockResolvedValue({ kind: 'ok', value: state(run({ createdAt: '2020-01-01T00:00:00.000Z' })) });
    await fireEvent.press(screen.getByTestId('photo-review-upload'));
    await waitFor(() => expect(lineOf(screen)).toBe('Bu ürün için süren bir model çalışması var.'));
    expect(pollPhotoModel).not.toHaveBeenCalled();
  });

  it('S3: the marks are written when the screen goes between the steps', async () => {
    let uploaded!: (value: UploadResult) => void;
    jest.mocked(uploadPhotoSet).mockImplementationOnce(() => new Promise((r) => { uploaded = r; }));
    const { screen } = await toGrid();
    await fireEvent.press(screen.getByTestId('photo-review-upload'));
    await waitFor(() => expect(uploadPhotoSet).toHaveBeenCalled());
    // The screen goes (the root stays mounted).
    await screen.rerender(<SafeAreaProvider initialMetrics={{ frame: { x: 0, y: 0, width: 390, height: 844 }, insets: { top: 0, bottom: 0, left: 0, right: 0 } }} />);
    await act(async () => { uploaded({ kind: 'uploaded', set: { id: 'set-9', createdAt: null, photoCount: 4, missing: [] } }); });
    await waitFor(async () => expect((await getCaptureProduct(OWNER, CAPTURE_ID))?.setId).toBe('set-9'));
    expect(startPhotoModel).not.toHaveBeenCalled();
  });

  it('S3: a start answered after the screen went still marks the binding started', async () => {
    let started!: (value: StartResult) => void;
    jest.mocked(startPhotoModel).mockImplementationOnce(() => new Promise((r) => { started = r; }));
    const { screen } = await toGrid();
    await fireEvent.press(screen.getByTestId('photo-review-upload'));
    await waitFor(() => expect(startPhotoModel).toHaveBeenCalled());
    // The screen goes (the root stays mounted).
    await screen.rerender(<SafeAreaProvider initialMetrics={{ frame: { x: 0, y: 0, width: 390, height: 844 }, insets: { top: 0, bottom: 0, left: 0, right: 0 } }} />);
    await act(async () => { started({ kind: 'started', state: state(run()) }); });
    await waitFor(async () => expect((await getCaptureProduct(OWNER, CAPTURE_ID))?.startedAt).not.toBeNull());
  });

  it('S4: an appended still past 12 selected starts unselected; the count and the too-many reason', async () => {
    const many = Array.from({ length: 12 }, (_, index) => ({ ...STILLS[0]!, index, name: `${stem(index)}.jpg`, uri: STILLS[0]!.uri.replace('000.jpg', `${stem(index)}.jpg`) }));
    const draft = JSON.stringify({ ...JSON.parse(FIXTURE), status: 'draft', segments: 2, templateNone: true, templateConfirmed: false });
    const mod = nativeModule({ listProductDepthCaptureStills: jest.fn(async () => many), prepareProductDepthAppend: jest.fn(async () => undefined),
      readProductDepthCaptureDraft: jest.fn(async () => draft) });
    const { screen } = await toGrid(mod);
    // Only one front is preselected (the sharpest per face); select them all.
    for (let index = 1; index < 12; index += 1) await fireEvent.press(screen.getByTestId(`photo-slot-${index}-CLOSEUP`));
    for (let index = 1; index < 3; index += 1) await fireEvent.press(screen.getByTestId(`photo-slot-${index}-${index === 1 ? 'DIAGONAL_LEFT' : 'SIDE_LEFT'}`));
    expect(screen.getByTestId('photo-review-count').props.children).toBe('12 / 12 fotoğraf seçildi');
    const thirteenth = { ...STILLS[1]!, index: 12, name: '012.jpg', uri: STILLS[1]!.uri.replace('001.jpg', '012.jpg') };
    mod.listProductDepthCaptureStills.mockResolvedValue([...many, thirteenth]);
    await fireEvent.press(screen.getByTestId('photo-review-more'));
    await waitFor(() => expect(screen.getByTestId('photo-tile-12')).toBeTruthy());
    expect(screen.getByTestId('photo-slot-12-none').props.accessibilityState).toMatchObject({ selected: true });
    expect(screen.getByTestId('photo-review-count').props.children).toBe('12 / 12 fotoğraf seçildi');
    await fireEvent.press(screen.getByTestId('photo-slot-12-FRONT'));
    expect(screen.getByTestId('photo-review-reason').props.children).toBe('En çok 12 fotoğraf seçebilirsin.');
    expect(screen.getByTestId('photo-review-upload').props.accessibilityState).toMatchObject({ disabled: true });
  });

  it('S5: the test build asks the photos\' consent once a product is chosen', async () => {
    setFlags(true, false);
    jest.mocked(requireOptionalNativeModule).mockReturnValue(nativeModule() as never);
    const screen = await wrap();
    expect(mockPurposes.at(-1)).toBe('scanFrames');
    await fireEvent.press(screen.getByTestId(`guided-product-${PRODUCT.id}`));
    expect(mockPurposes.at(-1)).toBe('productPhotos');
  });

  it('S6: a failing storage write is tried once, never in a loop', async () => {
    mockProducts = { data: undefined, isPending: true, isError: false, hasNextPage: false };
    const list = jest.fn(async () => [finishedRow]);
    const write = jest.spyOn(AsyncStorage, 'setItem').mockRejectedValue(new Error('disk full'));
    jest.mocked(requireOptionalNativeModule).mockReturnValue(nativeModule({ listProductDepthCaptures: list }) as never);
    const screen = await wrap();
    await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
    mockProducts = LOADED;
    await screen.rerender(<SafeAreaProvider initialMetrics={{ frame: { x: 0, y: 0, width: 390, height: 844 }, insets: { top: 0, bottom: 0, left: 0, right: 0 } }}>
      <GuidedCaptureScreen /></SafeAreaProvider>);
    await act(async () => { await new Promise((r) => setTimeout(r, 50)); });
    expect(write.mock.calls.length).toBeLessThanOrEqual(1);
    expect(list.mock.calls.length).toBeLessThanOrEqual(2);
  });

  it('S7: a pending row and "Çekime başla" never run together (both ways)', async () => {
    await bindRow();
    let read!: (value: never) => void;
    const mod = nativeModule({ listProductDepthCaptures: jest.fn(async () => [finishedRow]) });
    jest.mocked(requireOptionalNativeModule).mockReturnValue(mod as never);
    const screen = await wrap();
    await fireEvent.press(screen.getByTestId(`guided-product-${PRODUCT.id}`));
    await waitFor(() => expect(screen.getByTestId(`guided-pending-${CAPTURE_ID}`)).toBeTruthy());
    // The product's own read (OC-36) is done; the row's read stays out.
    await waitFor(() => expect(getPhotoModelRun).toHaveBeenCalled());
    jest.mocked(getPhotoModelRun).mockReset().mockResolvedValue({ kind: 'ok', value: state(null) }).mockImplementationOnce(() => new Promise((r) => { read = r as never; }));
    await fireEvent.press(screen.getByTestId(`guided-pending-${CAPTURE_ID}`));
    await fireEvent.press(screen.getByTestId('guided-start'));
    expect(getPhotoModelRun).toHaveBeenCalledTimes(1);
    expect(mod.startProductDepthCapture).not.toHaveBeenCalled();
    await act(async () => { read({ kind: 'ok', value: state(null) } as never); });
    // The other way: the start's preflight is out, the row does nothing.
    jest.mocked(getPhotoModelRun).mockReset().mockImplementation(() => new Promise(() => undefined));
    jest.mocked(getPhotoSet).mockClear();
    await waitFor(() => expect(screen.getByTestId('guided-start').props.accessibilityState).toMatchObject({ disabled: false }));
    await fireEvent.press(screen.getByTestId('guided-start'));
    await waitFor(() => expect(getPhotoModelRun).toHaveBeenCalledTimes(1));
    await fireEvent.press(screen.getByTestId(`guided-pending-${CAPTURE_ID}`));
    expect(getPhotoModelRun).toHaveBeenCalledTimes(1);
    expect(getPhotoSet).not.toHaveBeenCalled();
  });

  it('S8: a binding without a name reads the generic row sentence; the row\'s button is "Aç"', async () => {
    mockProducts = { data: undefined, isPending: true, isError: false, hasNextPage: false };
    await bindRow({ productName: '' });
    jest.mocked(requireOptionalNativeModule).mockReturnValue(nativeModule({ listProductDepthCaptures: jest.fn(async () => [finishedRow]) }) as never);
    const screen = await wrap();
    await waitFor(() => expect(screen.getByText('Çekim bitti, fotoğraflar yüklenmedi')).toBeTruthy());
    expect(screen.getByText('Aç')).toBeTruthy();
  });

  it('a failed prepare: its line (nothing sent) and "Tekrar dene" uploads again', async () => {
    const mod = nativeModule();
    mod.prepareProductDepthUploadStills.mockRejectedValueOnce(Object.assign(new Error('BUSY'), { code: 'BUSY' }));
    const { screen } = await toGrid(mod);
    await fireEvent.press(screen.getByTestId('photo-review-upload'));
    await waitFor(() => expect(lineOf(screen)).toBe('Fotoğraflar hazırlanamadı (BUSY); hiçbir şey gönderilmedi.'));
    expect(uploadPhotoSet).not.toHaveBeenCalled();
    await fireEvent.press(screen.getByTestId('photo-prepare-retry'));
    await waitFor(() => expect(uploadPhotoSet).toHaveBeenCalledTimes(1));
  });
});

describe('C4 §2.4 with §14 B2 the pending row', () => {
  const finishedRow = { captureId: CAPTURE_ID, createdAt: '2026-12-13T10:00:00.000Z', frameCount: 4, status: 'finished', templateId: 'armchair', productId: PRODUCT.id };
  const bind = async (patch: Record<string, unknown> = {}) => AsyncStorage.setItem(captureProductKey(OWNER), JSON.stringify({ [CAPTURE_ID]: {
    productId: PRODUCT.id, productName: 'Koltuk', boundAt: '2026-12-13T10:00:00.000Z', setUploadedAt: '2026-12-13T10:05:00.000Z', setId: 'set-1', startedAt: null, ...patch } }));
  const showRow = async (mod = nativeModule({ listProductDepthCaptures: jest.fn(async () => [finishedRow]) })) => {
    jest.mocked(requireOptionalNativeModule).mockReturnValue(mod as never);
    const screen = await wrap();
    await waitFor(() => expect(screen.getByTestId(`guided-pending-${CAPTURE_ID}`)).toBeTruthy());
    return { screen, mod };
  };

  it('app killed before the binding: the row comes from the native header\'s product and is bound now (R15)', async () => {
    const { screen } = await showRow();
    expect(screen.getByText('Koltuk: çekim bitti, fotoğraflar yüklenmedi')).toBeTruthy();
    expect(await getCaptureProduct(OWNER, CAPTURE_ID)).toMatchObject({ productId: PRODUCT.id, productName: 'Koltuk', boundAt: '2026-12-13T10:00:00.000Z', startedAt: null });
  });

  it('app killed, the product list read after the row: the binding gets the product\'s name then', async () => {
    mockProducts = { data: undefined, isPending: true, isError: false, hasNextPage: false };
    jest.mocked(requireOptionalNativeModule).mockReturnValue(nativeModule({ listProductDepthCaptures: jest.fn(async () => [finishedRow]) }) as never);
    const screen = await wrap();
    await waitFor(() => expect(screen.getByTestId(`guided-pending-${CAPTURE_ID}`)).toBeTruthy());
    expect((await getCaptureProduct(OWNER, CAPTURE_ID))?.productName).toBe('');
    mockProducts = LOADED;
    await screen.rerender(<SafeAreaProvider initialMetrics={{ frame: { x: 0, y: 0, width: 390, height: 844 }, insets: { top: 0, bottom: 0, left: 0, right: 0 } }}>
      <GuidedCaptureScreen /></SafeAreaProvider>);
    await waitFor(() => expect(screen.getByText('Koltuk: çekim bitti, fotoğraflar yüklenmedi')).toBeTruthy());
    expect((await getCaptureProduct(OWNER, CAPTURE_ID))?.productName).toBe('Koltuk');
  });

  it('a started capture has no row; an unbound pre-P2 capture only "Sil" (vendor build)', async () => {
    await bind({ startedAt: '2026-12-13T10:06:00.000Z' });
    // OC-16b: the started capture's run is read; a live run gives no row.
    jest.mocked(getPhotoModelRun).mockResolvedValue({ kind: 'ok', value: state(run({ createdAt: '2026-12-13T10:06:00.000Z' })) });
    const pre = { ...finishedRow, captureId: '2b5c7a2e-3f41-4d6b-9a8e-1c2d3e4f5a6b', productId: undefined };
    jest.mocked(requireOptionalNativeModule).mockReturnValue(nativeModule({ listProductDepthCaptures: jest.fn(async () => [finishedRow, pre]) }) as never);
    const screen = await wrap();
    await waitFor(() => expect(screen.getByTestId(`guided-finished-delete-${pre.captureId}`)).toBeTruthy());
    expect(screen.queryByTestId(`guided-pending-${CAPTURE_ID}`)).toBeNull();
    expect(screen.queryByTestId(`guided-pending-${pre.captureId}`)).toBeNull();
  });

  it.each<[string, PhotoModelState, unknown, 'poll' | 'start' | 'upload']>([
    ['a live run that is not ours → poll', state(run({ createdAt: '2026-12-13T09:00:00.000Z' })), { id: 'set-1', createdAt: null, photoCount: 4, missing: [] }, 'poll'],
    ['no run, our set → start', state(null), { id: 'set-1', createdAt: null, photoCount: 4, missing: [] }, 'start'],
    ['our ended run, our set → start again', state(run({ status: 'FAILED', createdAt: '2026-12-13T10:06:00.000Z', canCancel: false })),
      { id: 'set-1', createdAt: null, photoCount: 4, missing: [] }, 'start'],
    ['no run, no set → the grid', state(null), null, 'upload'],
  ])('asks the server first: %s', async (_name, runState, set, expected) => {
    await bind();
    jest.mocked(getPhotoModelRun).mockResolvedValue({ kind: 'ok', value: runState });
    jest.mocked(getPhotoSet).mockResolvedValue({ kind: 'ok', value: set as never });
    const { screen, mod } = await showRow();
    await fireEvent.press(screen.getByTestId(`guided-pending-${CAPTURE_ID}`));
    if (expected === 'poll') await waitFor(() => expect(pollPhotoModel).toHaveBeenCalledWith(PRODUCT.id, expect.any(Function)));
    if (expected === 'start') await waitFor(() => expect(startPhotoModel).toHaveBeenCalledWith(PRODUCT.id));
    if (expected === 'upload') await waitFor(() => expect(screen.getByTestId('photo-review')).toBeTruthy());
    expect(mod.listProductDepthCaptureStills).toHaveBeenCalledTimes(expected === 'upload' ? 1 : 0);
    if (expected !== 'start') expect(startPhotoModel).not.toHaveBeenCalled();
    expect(uploadPhotoSet).not.toHaveBeenCalled();
  });

  it('OC-36: our start went through but its mark was lost (the app closed): the capture is started, its run has the row', async () => {
    await bind();
    jest.mocked(getPhotoModelRun).mockResolvedValue({ kind: 'ok', value: state(run()) });
    jest.mocked(requireOptionalNativeModule).mockReturnValue(nativeModule({ listProductDepthCaptures: jest.fn(async () => [finishedRow]) }) as never);
    const screen = await wrap();
    await waitFor(() => expect(screen.getByTestId(`guided-open-run-${PRODUCT.id}`)).toBeTruthy());
    await waitFor(() => expect(screen.queryByTestId(`guided-pending-${CAPTURE_ID}`)).toBeNull());
    expect(await getCaptureProduct(OWNER, CAPTURE_ID)).toMatchObject({ runId: RUN_ID });
    expect(startPhotoModel).not.toHaveBeenCalled();
  });

  it('a failed read: a line, nothing decided', async () => {
    await bind();
    jest.mocked(getPhotoSet).mockResolvedValue({ kind: 'failed', status: 0, code: 'NETWORK_ERROR' });
    const { screen } = await showRow();
    await fireEvent.press(screen.getByTestId(`guided-pending-${CAPTURE_ID}`));
    await waitFor(() => expect(lineOf(screen)).toBe(tr('objectCapture.photoModel.run.reason.SERVICE_UNAVAILABLE')));
    expect(startPhotoModel).not.toHaveBeenCalled();
    expect(pollPhotoModel).not.toHaveBeenCalled();
    expect(screen.queryByTestId('photo-review')).toBeNull();
  });

  it('"Sil" deletes the capture and its binding', async () => {
    await bind();
    let rows: unknown[] = [finishedRow];
    const { screen, mod } = await showRow(nativeModule({ listProductDepthCaptures: jest.fn(async () => rows),
      deleteProductDepthCapture: jest.fn(async () => { rows = []; }) }));
    await fireEvent.press(screen.getByTestId(`guided-finished-delete-${CAPTURE_ID}`));
    await waitFor(() => expect(mod.deleteProductDepthCapture).toHaveBeenCalledWith(OWNER, CAPTURE_ID));
    await waitFor(async () => expect(await getCaptureProduct(OWNER, CAPTURE_ID)).toBeNull());
  });
});

describe('OC-16b §4 a failed run gets a row and "Tekrar dene"', () => {
  const finishedRow = { captureId: CAPTURE_ID, createdAt: '2026-12-13T10:00:00.000Z', frameCount: 4, status: 'finished', templateId: 'armchair', productId: PRODUCT.id };
  const OTHER_ID = '2b5c7a2e-3f41-4d6b-9a8e-1c2d3e4f5a6b';
  const NEW_RUN = '1a2b3c4d-0000-4000-8000-000000000003';
  const NAME = 'Mavi koltuk';
  const STARTED = { productId: PRODUCT.id, productName: NAME, boundAt: '2026-12-13T10:00:00.000Z', setUploadedAt: '2026-12-13T10:05:00.000Z',
    setId: 'set-1', startedAt: '2026-12-13T10:06:00.000Z', runId: RUN_ID };
  const OUR_SET = { id: 'set-1', createdAt: null, photoCount: 4, missing: [] };
  const bind = async (entries: Record<string, Record<string, unknown>> = { [CAPTURE_ID]: {} }) => AsyncStorage.setItem(captureProductKey(OWNER),
    JSON.stringify(Object.fromEntries(Object.entries(entries).map(([id, patch]) => [id, { ...STARTED, ...patch }]))));
  const failedState = (patch: Partial<PhotoModelRun> = {}) => state(run({ status: 'FAILED', step: null, canCancel: false, reason: 'SERVICE_UNAVAILABLE',
    createdAt: '2026-12-13T10:06:00.000Z', ...patch }));
  const ok = <T,>(value: T) => ({ kind: 'ok' as const, value });
  const show = async (rows: unknown[] = [finishedRow]) => {
    const mod = nativeModule({ listProductDepthCaptures: jest.fn(async () => rows) });
    jest.mocked(requireOptionalNativeModule).mockReturnValue(mod as never);
    const screen = await wrap();
    return { screen, mod };
  };
  const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 30)); });
  const retryId = `guided-failed-retry-${CAPTURE_ID}`;

  it('9: the row (product, status, reason, "Tekrar dene"); the retry starts on our set, the row goes, the new run id is kept', async () => {
    await bind();
    jest.mocked(getPhotoModelRun).mockResolvedValue(ok(failedState()));
    jest.mocked(getPhotoSet).mockResolvedValue(ok(OUR_SET));
    jest.mocked(startPhotoModel).mockResolvedValue({ kind: 'started', state: state(run({ id: NEW_RUN })) });
    const { screen } = await show();
    await waitFor(() => expect(screen.getByTestId(retryId)).toBeTruthy());
    expect(screen.getByText(NAME)).toBeTruthy();
    expect(screen.getByTestId(`guided-failed-${CAPTURE_ID}`).props.children).toBe(tr('objectCapture.photoModel.run.FAILED'));
    expect(screen.getByText(tr('objectCapture.photoModel.run.reason.SERVICE_UNAVAILABLE'))).toBeTruthy();
    expect(screen.getByTestId(`guided-finished-delete-${CAPTURE_ID}`)).toBeTruthy();
    expect(screen.queryByTestId(`guided-pending-${CAPTURE_ID}`)).toBeNull();
    // The retry's own read sees the FAILED run; every later read the new, live run.
    jest.mocked(getPhotoModelRun).mockReset().mockResolvedValueOnce(ok(failedState())).mockResolvedValue(ok(state(run({ id: NEW_RUN }))));
    await fireEvent.press(screen.getByTestId(retryId));
    await waitFor(() => expect(startPhotoModel).toHaveBeenCalledWith(PRODUCT.id));
    await waitFor(async () => expect((await getCaptureProduct(OWNER, CAPTURE_ID))?.runId).toBe(NEW_RUN));
    await settle();
    expect(screen.queryByTestId(retryId)).toBeNull();
    expect(uploadPhotoSet).not.toHaveBeenCalled();
  });

  it('10: PHOTOS_UNREADABLE opens the grid (no start); PRODUCT_LIMIT has no retry button', async () => {
    await bind();
    jest.mocked(getPhotoModelRun).mockResolvedValue(ok(failedState({ reason: 'PHOTOS_UNREADABLE' })));
    const { screen } = await show();
    await waitFor(() => expect(screen.getByTestId(retryId)).toBeTruthy());
    await fireEvent.press(screen.getByTestId(retryId));
    await waitFor(() => expect(screen.getByTestId('photo-review')).toBeTruthy());
    expect(startPhotoModel).not.toHaveBeenCalled();
    expect(getPhotoSet).not.toHaveBeenCalled();
    await cleanup();
    jest.mocked(getPhotoModelRun).mockResolvedValue(ok(failedState({ reason: 'PRODUCT_LIMIT' })));
    const again = (await show()).screen;
    await waitFor(() => expect(again.getByTestId(`guided-failed-${CAPTURE_ID}`)).toBeTruthy());
    expect(again.getByText(tr('objectCapture.photoModel.run.reason.PRODUCT_LIMIT'))).toBeTruthy();
    expect(again.queryByTestId(retryId)).toBeNull();
    expect(again.getByTestId(`guided-finished-delete-${CAPTURE_ID}`)).toBeTruthy();
  });

  it('10b (OC-27, owner 2026-12-20): COULD_NOT_BUILD\'s "Tekrar dene" starts again on the same photos: no grid, no upload', async () => {
    await bind();
    jest.mocked(getPhotoModelRun).mockResolvedValue(ok(failedState({ reason: 'COULD_NOT_BUILD' })));
    jest.mocked(getPhotoSet).mockResolvedValue(ok(OUR_SET));
    jest.mocked(startPhotoModel).mockResolvedValue({ kind: 'started', state: state(run({ id: NEW_RUN })) });
    const { screen } = await show();
    await waitFor(() => expect(screen.getByTestId(retryId)).toBeTruthy());
    jest.mocked(getPhotoModelRun).mockReset().mockResolvedValueOnce(ok(failedState({ reason: 'COULD_NOT_BUILD' }))).mockResolvedValue(ok(state(run({ id: NEW_RUN }))));
    await fireEvent.press(screen.getByTestId(retryId));
    await waitFor(() => expect(startPhotoModel).toHaveBeenCalledWith(PRODUCT.id));
    await waitFor(async () => expect((await getCaptureProduct(OWNER, CAPTURE_ID))?.runId).toBe(NEW_RUN));
    expect(screen.queryByTestId('photo-review')).toBeNull();
    expect(uploadPhotoSet).not.toHaveBeenCalled();
  });

  it('10c (OC-27): COULD_NOT_BUILD with our set gone (replaced elsewhere): the retry opens the grid, as any "again" does', async () => {
    await bind();
    jest.mocked(getPhotoModelRun).mockResolvedValue(ok(failedState({ reason: 'COULD_NOT_BUILD' })));
    jest.mocked(getPhotoSet).mockResolvedValue(ok({ ...OUR_SET, id: 'set-other' }));
    const { screen } = await show();
    await waitFor(() => expect(screen.getByTestId(retryId)).toBeTruthy());
    await fireEvent.press(screen.getByTestId(retryId));
    await waitFor(() => expect(screen.getByTestId('photo-review')).toBeTruthy());
    expect(startPhotoModel).not.toHaveBeenCalled();
    expect(uploadPhotoSet).not.toHaveBeenCalled();
  });

  it.each<[string, Record<string, unknown>, unknown]>([
    ['a FAILED run older than our upload (no run id)', { runId: null }, ok(failedState({ createdAt: '2026-12-13T09:00:00.000Z' }))],
    ['a newer FAILED run with another id (made on the web)', {}, ok(failedState({ id: NEW_RUN, createdAt: '2026-12-13T11:00:00.000Z' }))],
    ['a live run', {}, ok(state(run()))],
    ['a failed read', {}, { kind: 'failed', status: 0, code: 'NETWORK_ERROR' }],
    ['a CANCELLED run', {}, ok(failedState({ status: 'CANCELLED', reason: 'CANCELLED_BY_VENDOR' }))],
  ])('11: no row for %s', async (_name, patch, read) => {
    await bind({ [CAPTURE_ID]: patch });
    jest.mocked(getPhotoModelRun).mockResolvedValue(read as never);
    const { screen } = await show();
    await waitFor(() => expect(getPhotoModelRun).toHaveBeenCalledWith(PRODUCT.id));
    await settle();
    expect(screen.queryByTestId(`guided-failed-${CAPTURE_ID}`)).toBeNull();
    expect(screen.queryByTestId(`guided-pending-${CAPTURE_ID}`)).toBeNull();
  });

  it('11: two captures of one product: one read, only the newest upload is looked at', async () => {
    await bind({ [CAPTURE_ID]: {}, [OTHER_ID]: { setUploadedAt: '2026-12-13T09:00:00.000Z', startedAt: '2026-12-13T09:01:00.000Z', runId: 'old-run' } });
    jest.mocked(getPhotoModelRun).mockResolvedValue(ok(failedState()));
    const { screen } = await show([finishedRow, { ...finishedRow, captureId: OTHER_ID }]);
    await waitFor(() => expect(screen.getByTestId(retryId)).toBeTruthy());
    await settle();
    expect(getPhotoModelRun).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId(`guided-failed-${OTHER_ID}`)).toBeNull();
  });

  it('12: same session: the poll ends FAILED, the result offers "Tekrar dene", which starts again; PRODUCT_LIMIT has none', async () => {
    pollWith([state(run()), failedState({ createdAt: '2026-12-13T12:00:00.000Z' })]);
    const { screen } = await toGrid();
    await fireEvent.press(screen.getByTestId('photo-review-upload'));
    await waitFor(() => expect(screen.getByTestId('photo-model-retry')).toBeTruthy());
    expect(screen.getAllByTestId('photo-model-line').map((node) => node.props.children))
      .toEqual([tr('objectCapture.photoModel.run.FAILED'), tr('objectCapture.photoModel.run.reason.SERVICE_UNAVAILABLE')]);
    jest.mocked(getPhotoModelRun).mockResolvedValue(ok(failedState({ createdAt: '2026-12-13T12:00:00.000Z' })));
    jest.mocked(getPhotoSet).mockResolvedValue(ok(OUR_SET));
    await fireEvent.press(screen.getByTestId('photo-model-retry'));
    await waitFor(() => expect(startPhotoModel).toHaveBeenCalledTimes(2));
    expect(uploadPhotoSet).toHaveBeenCalledTimes(1);
    await cleanup();
    pollWith([failedState({ reason: 'PRODUCT_LIMIT' })]);
    const again = (await toGrid()).screen;
    await fireEvent.press(again.getByTestId('photo-review-upload'));
    await waitFor(() => expect(again.getByText(tr('objectCapture.photoModel.run.reason.PRODUCT_LIMIT'))).toBeTruthy());
    expect(again.queryByTestId('photo-model-retry')).toBeNull();
  });

  it('12b (OC-27): same session, the poll ends FAILED with COULD_NOT_BUILD: the result\'s "Tekrar dene" starts again on the same set', async () => {
    pollWith([state(run()), failedState({ reason: 'COULD_NOT_BUILD', createdAt: '2026-12-13T12:00:00.000Z' })]);
    const { screen } = await toGrid();
    await fireEvent.press(screen.getByTestId('photo-review-upload'));
    await waitFor(() => expect(screen.getByTestId('photo-model-retry')).toBeTruthy());
    jest.mocked(getPhotoModelRun).mockResolvedValue(ok(failedState({ reason: 'COULD_NOT_BUILD', createdAt: '2026-12-13T12:00:00.000Z' })));
    jest.mocked(getPhotoSet).mockResolvedValue(ok(OUR_SET));
    await fireEvent.press(screen.getByTestId('photo-model-retry'));
    await waitFor(() => expect(startPhotoModel).toHaveBeenCalledTimes(2));
    expect(uploadPhotoSet).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId('photo-review')).toBeNull();
  });

  it('13: a read begun before the retry and answered after it is dropped', async () => {
    await bind();
    jest.mocked(getPhotoModelRun).mockResolvedValue(ok(failedState()));
    jest.mocked(getPhotoSet).mockResolvedValue(ok(OUR_SET));
    jest.mocked(startPhotoModel).mockResolvedValue({ kind: 'started', state: state(run({ id: NEW_RUN })) });
    const { screen } = await show();
    await waitFor(() => expect(screen.getByTestId(retryId)).toBeTruthy());
    // Another read starts (the consent read again) and is slow.
    let late!: (value: unknown) => void;
    jest.mocked(getPhotoModelRun).mockImplementationOnce(() => new Promise((r) => { late = r; }) as never);
    const tree = () => <SafeAreaProvider initialMetrics={{ frame: { x: 0, y: 0, width: 390, height: 844 }, insets: { top: 0, bottom: 0, left: 0, right: 0 } }}><GuidedCaptureScreen /></SafeAreaProvider>;
    mockConsent = { state: 'loading', userId: OWNER, text: null };
    await screen.rerender(tree());
    mockConsent = { state: 'granted', userId: OWNER, text: null };
    await screen.rerender(tree());
    await waitFor(() => expect(late).toBeDefined());
    jest.mocked(getPhotoModelRun).mockResolvedValueOnce(ok(failedState())).mockResolvedValue(ok(state(run({ id: NEW_RUN }))));
    await fireEvent.press(screen.getByTestId(retryId));
    await waitFor(async () => expect((await getCaptureProduct(OWNER, CAPTURE_ID))?.runId).toBe(NEW_RUN));
    await settle();
    await act(async () => { late(ok(failedState())); });
    // The result section goes ("Çekime başla" closes it): the stale FAILED answer gave the capture no row.
    await fireEvent.press(screen.getByTestId(`guided-product-${PRODUCT.id}`));
    await fireEvent.press(screen.getByTestId('guided-start'));
    await settle();
    expect(screen.queryByTestId('photo-model-result')).toBeNull();
    expect(screen.queryByTestId(retryId)).toBeNull();
  });

  it('14: a start refused while the service is paused: its line, and the row comes back', async () => {
    await bind();
    jest.mocked(getPhotoModelRun).mockResolvedValue(ok(failedState()));
    jest.mocked(getPhotoSet).mockResolvedValue(ok(OUR_SET));
    jest.mocked(startPhotoModel).mockResolvedValue({ kind: 'generic', code: 'PHOTO_MODEL_PAUSED' });
    const { screen } = await show();
    await waitFor(() => expect(screen.getByTestId(retryId)).toBeTruthy());
    await fireEvent.press(screen.getByTestId(retryId));
    await waitFor(() => expect(lineOf(screen)).toBe(tr('objectCapture.photoModel.startError.PHOTO_MODEL_PAUSED')));
    await waitFor(() => expect(screen.getByTestId(retryId)).toBeTruthy());
    expect((await getCaptureProduct(OWNER, CAPTURE_ID))?.runId).toBe(RUN_ID);
  });

  it('15 (§4.6): a "photos" retry uploads, the start is refused: a pending row, whose "Aç" starts on the new set', async () => {
    await bind();
    // The views the capture kept (OC-40).
    await saveCaptureViews(OWNER, CAPTURE_ID, new Map([[1, 'DIAGONAL_LEFT'], [2, 'SIDE_LEFT']]));
    jest.mocked(getPhotoModelRun).mockResolvedValue(ok(failedState({ reason: 'PHOTOS_UNREADABLE', createdAt: '2020-01-01T00:00:00.000Z' })));
    jest.mocked(uploadPhotoSet).mockResolvedValue({ kind: 'uploaded', set: { id: 'set-2', createdAt: null, photoCount: 4, missing: [] } });
    jest.mocked(startPhotoModel).mockResolvedValue({ kind: 'dayLimit' } as StartResult);
    const { screen } = await show();
    await waitFor(() => expect(screen.getByTestId(retryId)).toBeTruthy());
    await fireEvent.press(screen.getByTestId(retryId));
    await waitFor(() => expect(screen.getByTestId('photo-review')).toBeTruthy());
    await fireEvent.press(screen.getByTestId('photo-review-upload'));
    await waitFor(() => expect(lineOf(screen)).toBe(tr('objectCapture.errors.dayLimit')));
    expect(await getCaptureProduct(OWNER, CAPTURE_ID)).toMatchObject({ setId: 'set-2', startedAt: null, runId: null });
    await cleanup();
    jest.mocked(getPhotoSet).mockResolvedValue(ok({ ...OUR_SET, id: 'set-2' }));
    jest.mocked(startPhotoModel).mockClear().mockResolvedValue({ kind: 'started', state: state(run({ id: NEW_RUN })) });
    const again = (await show()).screen;
    await waitFor(() => expect(again.getByTestId(`guided-pending-${CAPTURE_ID}`)).toBeTruthy());
    expect(again.queryByTestId(retryId)).toBeNull();
    await fireEvent.press(again.getByTestId(`guided-pending-${CAPTURE_ID}`));
    await waitFor(() => expect(startPhotoModel).toHaveBeenCalledWith(PRODUCT.id));
    expect(uploadPhotoSet).toHaveBeenCalledTimes(1);
  });

  it('17: the test build shows the failed row too (it lists bound captures)', async () => {
    setFlags(true, false);
    await bind();
    jest.mocked(getPhotoModelRun).mockResolvedValue(ok(failedState()));
    const { screen } = await show();
    await waitFor(() => expect(screen.getByTestId(retryId)).toBeTruthy());
    expect(screen.getByTestId(`guided-failed-${CAPTURE_ID}`).props.children).toBe(tr('objectCapture.photoModel.run.FAILED'));
  });

  it('18: RUN_EXISTS for our live run marks the binding started with that run\'s id', async () => {
    jest.mocked(startPhotoModel).mockResolvedValue({ kind: 'generic', code: 'PHOTO_MODEL_RUN_EXISTS' });
    const { screen } = await toGrid();
    jest.mocked(getPhotoModelRun).mockResolvedValue(ok(state(run({ id: NEW_RUN, createdAt: new Date(Date.now() + 60_000).toISOString() }))));
    await fireEvent.press(screen.getByTestId('photo-review-upload'));
    await waitFor(() => expect(pollPhotoModel).toHaveBeenCalled());
    await waitFor(async () => expect(await getCaptureProduct(OWNER, CAPTURE_ID)).toMatchObject({ runId: NEW_RUN }));
    expect((await getCaptureProduct(OWNER, CAPTURE_ID))?.startedAt).not.toBeNull();
  });

  it('19: a pending binding and a stale failed entry: only the pending row', async () => {
    // A third capture, started for another product, keeps a read open later (so the failed entries stay as they were).
    const THIRD = '3c5c7a2e-3f41-4d6b-9a8e-1c2d3e4f5a6b';
    const third = { productId: '9e1c9a52-2222-4a2b-8c3d-0e1f2a3b4c5d', productName: 'Masa' };
    await bind({ [CAPTURE_ID]: {}, [THIRD]: third });
    jest.mocked(getPhotoModelRun).mockResolvedValue(ok(failedState()));
    let rows: unknown[] = [finishedRow, { ...finishedRow, captureId: THIRD, productId: third.productId }, { ...finishedRow, captureId: OTHER_ID, productId: undefined }];
    const mod = nativeModule({ listProductDepthCaptures: jest.fn(async () => rows), deleteProductDepthCapture: jest.fn(async () => { rows = rows.slice(0, 2); }) });
    jest.mocked(requireOptionalNativeModule).mockReturnValue(mod as never);
    const screen = await wrap();
    await waitFor(() => expect(screen.getByTestId(retryId)).toBeTruthy());
    expect(screen.getByTestId(`guided-failed-retry-${THIRD}`)).toBeTruthy();
    // The capture's photos were uploaded again (pending); the next read never answers, so its failed entry is stale.
    await bind({ [CAPTURE_ID]: { setId: 'set-2', setUploadedAt: '2026-12-13T11:00:00.000Z', startedAt: null, runId: null }, [THIRD]: third });
    jest.mocked(getPhotoModelRun).mockImplementation(() => new Promise(() => undefined));
    await fireEvent.press(screen.getByTestId(`guided-finished-delete-${OTHER_ID}`));
    await waitFor(() => expect(screen.getByTestId(`guided-pending-${CAPTURE_ID}`)).toBeTruthy());
    expect(getPhotoModelRun).toHaveBeenCalledWith(third.productId);
    expect(screen.queryByTestId(retryId)).toBeNull();
    expect(screen.queryByTestId(`guided-failed-${CAPTURE_ID}`)).toBeNull();
    expect(screen.getByTestId(`guided-failed-retry-${THIRD}`)).toBeTruthy();
  });

  it('20: RUN_EXISTS for a live run with another id than our run id (started on the web): a run is under way, not ours', async () => {
    await bind();
    jest.mocked(getPhotoModelRun).mockResolvedValue(ok(failedState()));
    jest.mocked(getPhotoSet).mockResolvedValue(ok(OUR_SET));
    jest.mocked(startPhotoModel).mockResolvedValue({ kind: 'generic', code: 'PHOTO_MODEL_RUN_EXISTS' });
    const { screen } = await show();
    await waitFor(() => expect(screen.getByTestId(retryId)).toBeTruthy());
    // The retry's own read sees our FAILED run; the RUN_EXISTS read a newer live run made elsewhere.
    jest.mocked(getPhotoModelRun).mockReset().mockResolvedValueOnce(ok(failedState()))
      .mockResolvedValue(ok(state(run({ id: NEW_RUN, createdAt: new Date(Date.now() + 60_000).toISOString() }))));
    await fireEvent.press(screen.getByTestId(retryId));
    await waitFor(() => expect(lineOf(screen)).toBe(tr('objectCapture.photoModel.startError.PHOTO_MODEL_RUN_EXISTS')));
    expect(pollPhotoModel).not.toHaveBeenCalled();
    expect((await getCaptureProduct(OWNER, CAPTURE_ID))?.runId).toBe(RUN_ID);
  });

  it('21: two reads of one generation answering out of order: the older (WORKING) one is ignored', async () => {
    await bind();
    let first!: (value: unknown) => void;
    jest.mocked(getPhotoModelRun).mockImplementationOnce(() => new Promise((r) => { first = r; }) as never).mockResolvedValue(ok(failedState()));
    const { screen } = await show();
    await waitFor(() => expect(first).toBeDefined());
    const tree = () => <SafeAreaProvider initialMetrics={{ frame: { x: 0, y: 0, width: 390, height: 844 }, insets: { top: 0, bottom: 0, left: 0, right: 0 } }}><GuidedCaptureScreen /></SafeAreaProvider>;
    mockConsent = { state: 'loading', userId: OWNER, text: null };
    await screen.rerender(tree());
    mockConsent = { state: 'granted', userId: OWNER, text: null };
    await screen.rerender(tree());
    await waitFor(() => expect(screen.getByTestId(retryId)).toBeTruthy());
    await act(async () => { first(ok(state(run()))); });
    await settle();
    expect(screen.getByTestId(retryId)).toBeTruthy();
  });

  it('PhotoModelResult: "Tekrar dene" only for a FAILED run with onRetry', async () => {
    const onRetry = jest.fn();
    const props = { timedOut: false, onRefresh: jest.fn(), onOpen: jest.fn() };
    const failedRun = failedState().run;
    const failedView = await render(<PhotoModelResult run={failedRun} {...props} onRetry={onRetry} />);
    await fireEvent.press(failedView.getByTestId('photo-model-retry'));
    expect(onRetry).toHaveBeenCalledTimes(1);
    await cleanup();
    for (const value of [run(), READY, failedState({ status: 'CANCELLED' }).run]) {
      const view = await render(<PhotoModelResult run={value} {...props} onRetry={onRetry} />);
      expect(view.queryByTestId('photo-model-retry')).toBeNull();
      await cleanup();
    }
    const noHandler = await render(<PhotoModelResult run={failedRun} {...props} />);
    expect(noHandler.queryByTestId('photo-model-retry')).toBeNull();
  });
});

describe('§7 the test build', () => {
  it('without a product: no grid, as before; with one: the grid first, then the measure (a 404 shows no card)', async () => {
    setFlags(true, false);
    const files = jest.fn(async () => [{ name: '000.depth', uri: 'file:///c/000.depth' }]);
    const mod = nativeModule({ listProductDepthCaptureFiles: files, readProductDepthCaptureManifest: jest.fn(async () => FIXTURE) });
    jest.mocked(requireOptionalNativeModule).mockReturnValue(mod as never);
    const screen = await wrap();
    // The test build keeps its form without a product.
    expect(screen.getByTestId('guided-start')).toBeTruthy();
    await fireEvent.press(screen.getByTestId(`guided-product-${PRODUCT.id}`));
    await fireEvent.press(screen.getByTestId('guided-start'));
    await waitFor(() => expect(screen.getByTestId('photo-review')).toBeTruthy(), { timeout: 8000 });
    // The measure comes after the grid and never closes it: the confirm sheet sits beside it.
    await waitFor(() => expect(screen.getByTestId('guided-confirm-sheet')).toBeTruthy());
    expect(screen.getByTestId('photo-review')).toBeTruthy();
    const requests = fakeXhr(() => ({ status: 404, body: { code: 'NOT_FOUND' } }), { global: true });
    try {
      for (const id of ['guided-confirm-againstWall-no', 'guided-confirm-bottomVisible-yes']) if (screen.queryByTestId(id)) await fireEvent.press(screen.getByTestId(id));
      await fireEvent.press(screen.getByTestId('guided-confirm-send'));
      await waitFor(() => expect(requests.requests).toHaveLength(1));
      await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
      expect(screen.queryByTestId('skeleton-result')).toBeNull();
      expect(screen.queryByTestId('skeleton-error')).toBeNull();
      expect(screen.getByTestId('photo-review')).toBeTruthy();
    } finally { requests.restore(); }
  }, 15000);
});

/**
 * OC-17 B3 (docs/tasks/capture/OC-17-sculta-agent-engine-spec.md §9, §13 B3): the engine chips on the grid only when the
 * server offers both engines (default: the first offered), the start's `{engine}`, the choice kept through retries and the
 * pending row, `working.detailed` while a DETAILED run works. A FAST-only vendor sees and sends what it did before.
 */
describe('OC-17 B3 the engine choice', () => {
  const BOTH: PhotoModelEngine[] = ['DETAILED', 'FAST'];
  const offerBoth = () => jest.mocked(getPhotoModelRun).mockResolvedValue({ kind: 'ok', value: state(null, BOTH) });
  const startArgs = () => jest.mocked(startPhotoModel).mock.calls.map((call) => [...call]);

  it('one engine (FAST only): no chips; the start has no body, as before', async () => {
    const { screen } = await toGrid();
    expect(screen.queryByTestId('photo-engine')).toBeNull();
    await fireEvent.press(screen.getByTestId('photo-review-upload'));
    await waitFor(() => expect(pollPhotoModel).toHaveBeenCalled());
    expect(startArgs()).toEqual([[PRODUCT.id]]);
    expect(await getCaptureProduct(OWNER, CAPTURE_ID)).not.toHaveProperty('engine');
  });

  it('both engines: the chips with their title and hints, the first offered (DETAILED) selected; the start asks for it', async () => {
    // The hint with a time waits for the owner's reading; the released one is shown.
    mockLaterReleased = false;
    offerBoth();
    const { screen } = await toGrid();
    expect(screen.getByText('Model türü')).toBeTruthy();
    expect(screen.getByText('Birkaç dakikada, sade çizgilerle.')).toBeTruthy();
    expect(screen.getByText('Biraz daha uzun sürer; oyma, kavis ve profilleri de çizer.')).toBeTruthy();
    expect(screen.getByTestId('photo-engine-DETAILED').props.accessibilityState).toMatchObject({ selected: true });
    expect(screen.getByTestId('photo-engine-FAST').props.accessibilityState).toMatchObject({ selected: false });
    expect(screen.getByText('Detaylı')).toBeTruthy();
    expect(screen.getByText('Hızlı')).toBeTruthy();
    await fireEvent.press(screen.getByTestId('photo-review-upload'));
    await waitFor(() => expect(pollPhotoModel).toHaveBeenCalled());
    expect(startArgs()).toEqual([[PRODUCT.id, 'DETAILED']]);
    expect(await getCaptureProduct(OWNER, CAPTURE_ID)).toMatchObject({ setId: 'set-1', engine: 'DETAILED' });
  });

  it('"Hızlı" chosen: the start asks for FAST; retryAt\'s "Tekrar dene" asks for it again', async () => {
    offerBoth();
    jest.mocked(startPhotoModel).mockResolvedValueOnce({ kind: 'retryAt', retryAt: '2026-12-13T15:42:00.000Z' });
    const { screen } = await toGrid();
    await fireEvent.press(screen.getByTestId('photo-engine-FAST'));
    expect(screen.getByTestId('photo-engine-FAST').props.accessibilityState).toMatchObject({ selected: true });
    await fireEvent.press(screen.getByTestId('photo-review-upload'));
    await waitFor(() => expect(screen.getByTestId('photo-start-retry')).toBeTruthy());
    await fireEvent.press(screen.getByTestId('photo-start-retry'));
    await waitFor(() => expect(pollPhotoModel).toHaveBeenCalled());
    expect(startArgs()).toEqual([[PRODUCT.id, 'FAST'], [PRODUCT.id, 'FAST']]);
    expect(await getCaptureProduct(OWNER, CAPTURE_ID)).toMatchObject({ engine: 'FAST' });
  });

  it('the size retry keeps the chosen engine', async () => {
    offerBoth();
    jest.mocked(startPhotoModel).mockResolvedValueOnce({ kind: 'size' });
    const { screen } = await toGrid();
    await fireEvent.press(screen.getByTestId('photo-engine-FAST'));
    await fireEvent.press(screen.getByTestId('photo-review-upload'));
    await waitFor(() => expect(lineOf(screen)).toBe(tr('objectCapture.photoModel.run.reason.NOT_READY')));
    await fireEvent.changeText(screen.getByTestId('guided-size-depth'), '72');
    await fireEvent.press(screen.getByTestId('photo-size-retry'));
    await waitFor(() => expect(pollPhotoModel).toHaveBeenCalled());
    expect(startArgs()).toEqual([[PRODUCT.id, 'FAST'], [PRODUCT.id, 'FAST']]);
  });

  it('sentences not released: no chips and no body, even with both engines offered', async () => {
    mockDetailedReleased = false;
    offerBoth();
    const { screen } = await toGrid();
    expect(screen.queryByTestId('photo-engine')).toBeNull();
    await fireEvent.press(screen.getByTestId('photo-review-upload'));
    await waitFor(() => expect(pollPhotoModel).toHaveBeenCalled());
    expect(startArgs()).toEqual([[PRODUCT.id]]);
  });

  it('a working DETAILED run reads `working.detailed`; a FAST one its step', async () => {
    offerBoth();
    pollWith([state(run({ engine: 'DETAILED', step: 'BUILDING' }), BOTH)], true);
    const { screen } = await toGrid();
    await fireEvent.press(screen.getByTestId('photo-review-upload'));
    await waitFor(() => expect(screen.getByTestId('photo-model-line').props.children).toBe('Detaylı model hazırlanıyor. Bitince burada görünecek.'));
    const t = i18n.t.bind(i18n) as never;
    expect(photoModelRunLines(run({ engine: 'DETAILED' }), t)).toEqual([tr('objectCapture.photoModel.working.detailed')]);
    expect(photoModelRunLines(run({ engine: 'FAST' }), t)).toEqual(['Ürünün parçaları ve ölçüleri çıkarılıyor.']);
    expect(photoModelRunLines(run({ engine: 'DETAILED', status: 'READY', step: null }), t)).toEqual(['Modelin hazır.']);
    mockDetailedReleased = false;
    expect(photoModelRunLines(run({ engine: 'DETAILED' }), t)).toEqual(['Ürünün parçaları ve ölçüleri çıkarılıyor.']);
  });

  it('a draft resumed after the app was closed reads the run once for the engines: the grid shows the chips', async () => {
    offerBoth();
    const draft = JSON.stringify({ ...JSON.parse(FIXTURE), status: 'draft', segments: 2, templateNone: true, templateConfirmed: false });
    const mod = nativeModule({
      listProductDepthCaptures: jest.fn(async () => [{ captureId: CAPTURE_ID, createdAt: '2026-12-13T12:00:00.123Z', frameCount: 3, status: 'draft', templateId: 'armchair', productId: PRODUCT.id }]),
      readProductDepthCaptureDraft: jest.fn(async () => draft),
    });
    jest.mocked(requireOptionalNativeModule).mockReturnValue(mod as never);
    const screen = await wrap();
    await waitFor(() => expect(screen.getByTestId(`guided-resume-${CAPTURE_ID}`)).toBeTruthy());
    expect(getPhotoModelRun).not.toHaveBeenCalled();
    await fireEvent.press(screen.getByTestId(`guided-resume-${CAPTURE_ID}`));
    await waitFor(() => expect(screen.getByTestId('photo-review')).toBeTruthy());
    await waitFor(() => expect(screen.getByTestId('photo-engine-DETAILED').props.accessibilityState).toMatchObject({ selected: true }));
    expect(getPhotoModelRun).toHaveBeenCalledTimes(1);
  });

  it('PHOTO_MODEL_ENGINE_UNAVAILABLE: its line; the offers are read again, so the chips go and the next start has no body', async () => {
    offerBoth();
    jest.mocked(startPhotoModel).mockResolvedValueOnce({ kind: 'failed', status: 409, code: 'PHOTO_MODEL_ENGINE_UNAVAILABLE' });
    const { screen } = await toGrid();
    jest.mocked(getPhotoModelRun).mockResolvedValue({ kind: 'ok', value: state(null) });
    await fireEvent.press(screen.getByTestId('photo-review-upload'));
    await waitFor(() => expect(lineOf(screen)).toBe(tr('objectCapture.photoModel.startFailed', { code: 'PHOTO_MODEL_ENGINE_UNAVAILABLE' })));
    await waitFor(() => expect(screen.queryByTestId('photo-engine')).toBeNull());
    await fireEvent.press(screen.getByTestId('photo-review-upload'));
    await waitFor(() => expect(pollPhotoModel).toHaveBeenCalled());
    expect(startArgs()).toEqual([[PRODUCT.id, 'DETAILED'], [PRODUCT.id]]);
  });

  it('a new capture of the product opens on the default engine again', async () => {
    offerBoth();
    const { screen } = await toGrid();
    await fireEvent.press(screen.getByTestId('photo-engine-FAST'));
    expect(screen.getByTestId('photo-engine-FAST').props.accessibilityState).toMatchObject({ selected: true });
    await fireEvent.press(screen.getByTestId('guided-start'));
    await waitFor(() => expect(jest.mocked(requireOptionalNativeModule).mock.results.length).toBeGreaterThan(0));
    await waitFor(() => expect(screen.getByTestId('photo-engine-DETAILED').props.accessibilityState).toMatchObject({ selected: true }));
  });

  describe('restarts without the grid', () => {
    const finishedRow = { captureId: CAPTURE_ID, createdAt: '2026-12-13T10:00:00.000Z', frameCount: 4, status: 'finished', templateId: 'armchair', productId: PRODUCT.id };
    const OUR_SET = { id: 'set-1', createdAt: null, photoCount: 4, missing: [] };
    const bind = async (patch: Record<string, unknown>) => AsyncStorage.setItem(captureProductKey(OWNER), JSON.stringify({ [CAPTURE_ID]: {
      productId: PRODUCT.id, productName: 'Koltuk', boundAt: '2026-12-13T10:00:00.000Z', setUploadedAt: '2026-12-13T10:05:00.000Z', setId: 'set-1', startedAt: null, ...patch } }));
    const show = async () => {
      jest.mocked(requireOptionalNativeModule).mockReturnValue(nativeModule({ listProductDepthCaptures: jest.fn(async () => [finishedRow]) }) as never);
      return wrap();
    };

    it.each([
      ['FAST kept, both offered', 'FAST', BOTH, [PRODUCT.id, 'FAST']],
      ['DETAILED kept, both offered', 'DETAILED', BOTH, [PRODUCT.id, 'DETAILED']],
      ['FAST kept, only FAST offered now', 'FAST', ['FAST'], [PRODUCT.id]],
      ['no choice kept (before B3), both offered', undefined, BOTH, [PRODUCT.id]],
    ] as const)('the pending row after the app was closed: %s', async (_name, engine, engines, expected) => {
      await bind(engine ? { engine } : {});
      jest.mocked(getPhotoModelRun).mockResolvedValue({ kind: 'ok', value: state(null, [...engines]) });
      jest.mocked(getPhotoSet).mockResolvedValue({ kind: 'ok', value: OUR_SET });
      const screen = await show();
      await waitFor(() => expect(screen.getByTestId(`guided-pending-${CAPTURE_ID}`)).toBeTruthy());
      await fireEvent.press(screen.getByTestId(`guided-pending-${CAPTURE_ID}`));
      await waitFor(() => expect(startPhotoModel).toHaveBeenCalled());
      expect(startArgs()).toEqual([[...expected]]);
    });

    it('a failed DETAILED run\'s "Tekrar dene" asks for DETAILED again while it is offered', async () => {
      await bind({ startedAt: '2026-12-13T10:06:00.000Z', runId: RUN_ID });
      const failed = state(run({ status: 'FAILED', step: null, canCancel: false, reason: 'SERVICE_UNAVAILABLE', createdAt: '2026-12-13T10:06:00.000Z', engine: 'DETAILED' }), BOTH);
      jest.mocked(getPhotoModelRun).mockResolvedValue({ kind: 'ok', value: failed });
      jest.mocked(getPhotoSet).mockResolvedValue({ kind: 'ok', value: OUR_SET });
      const screen = await show();
      await waitFor(() => expect(screen.getByTestId(`guided-failed-retry-${CAPTURE_ID}`)).toBeTruthy());
      await fireEvent.press(screen.getByTestId(`guided-failed-retry-${CAPTURE_ID}`));
      await waitFor(() => expect(startPhotoModel).toHaveBeenCalled());
      expect(startArgs()).toEqual([[PRODUCT.id, 'DETAILED']]);
    });
  });
});

describe('OC-28 photos from the library on the review grid', () => {
  const libraryPhoto = (n: number): LibraryPhoto => ({ uri: `file:///cache/ImageManipulator/L${n}.jpg`, width: 2048, height: 1536, bytes: 900_000, assetId: `asset-${n}` });

  it('hidden while its sentences are held (vendor build)', async () => {
    const { screen } = await toGrid();
    expect(screen.queryByTestId('photo-review-library')).toBeNull();
  });

  it('shown once released, with its note', async () => {
    mockLibraryReleased = true;
    const { screen } = await toGrid();
    expect(screen.getByTestId('photo-review-library')).toBeTruthy();
    // The grid's button and (OC-28 §8.1) the form card's library-only start.
    expect(screen.getAllByText('Galeriden ekle')).toHaveLength(2);
    expect(screen.getByText('Galeriden eklediğin her fotoğrafın görünümünü işaretle.')).toBeTruthy();
  });

  it('shown in the test build while held', async () => {
    setFlags(true, false);
    const { screen } = await toGrid();
    expect(screen.getByTestId('photo-review-library')).toBeTruthy();
  });

  it('hidden on a build without the picker module', async () => {
    mockLibraryReleased = true;
    const mod = nativeModule();
    jest.mocked(requireOptionalNativeModule).mockImplementation(((name: string) => (name === 'ExponentImagePicker' ? null : mod)) as never);
    const screen = await wrap();
    await fireEvent.press(screen.getByTestId(`guided-product-${PRODUCT.id}`));
    await fireEvent.press(screen.getByTestId('guided-start'));
    await waitFor(() => expect(screen.getByTestId('photo-review')).toBeTruthy());
    expect(screen.queryByTestId('photo-review-library')).toBeNull();
  });

  it('picked photos become tiles without a view; a mixed upload sends the prepared copies, then the library files, slots in file order', async () => {
    mockLibraryReleased = true;
    jest.mocked(pickLibraryPhotos).mockResolvedValue({ kind: 'picked', photos: [libraryPhoto(1), libraryPhoto(2)], failed: [] });
    const { screen, mod } = await toGrid();
    await fireEvent.press(screen.getByTestId('photo-review-library'));
    await waitFor(() => expect(screen.getByTestId('photo-tile-1000')).toBeTruthy());
    expect(pickLibraryPhotos).toHaveBeenCalledWith(12, new Set());
    expect(screen.getByTestId('photo-tile-1001')).toBeTruthy();
    expect(screen.getByTestId('photo-library-tile-1000').props.children).toBe('Galeriden');
    expect(screen.getByTestId('photo-thumb-1000', { includeHiddenElements: true }).props.source).toEqual({ uri: libraryPhoto(1).uri });
    expect(screen.getByTestId('photo-slot-1000-none').props.accessibilityState).toMatchObject({ selected: true });
    expect(screen.getByTestId('photo-review-count').props.children).toBe('4 / 12 fotoğraf seçildi');
    // The back still is not used; the library photos are the right diagonal and a close-up.
    await fireEvent.press(screen.getByTestId('photo-slot-3-none'));
    await fireEvent.press(screen.getByTestId('photo-slot-1000-DIAGONAL_RIGHT'));
    await fireEvent.press(screen.getByTestId('photo-slot-1001-CLOSEUP'));
    expect(screen.getByTestId('photo-review-count').props.children).toBe('5 / 12 fotoğraf seçildi');
    await fireEvent.press(screen.getByTestId('photo-review-upload'));
    await waitFor(() => expect(uploadPhotoSet).toHaveBeenCalled());
    expect(mod.prepareProductDepthUploadStills).toHaveBeenCalledWith(OWNER, CAPTURE_ID, [0, 1, 2]);
    expect(jest.mocked(uploadPhotoSet).mock.calls[0]![0].photos).toEqual([
      { uri: uploadUri(0), slot: 'FRONT' }, { uri: uploadUri(1), slot: 'DIAGONAL_LEFT' }, { uri: uploadUri(2), slot: 'SIDE_LEFT' },
      { uri: libraryPhoto(1).uri, slot: 'DIAGONAL_RIGHT' }, { uri: libraryPhoto(2).uri, slot: 'CLOSEUP' },
    ]);
    expect(mod.clearProductDepthUploadStills).toHaveBeenCalledWith(OWNER, CAPTURE_ID);
  });

  it('a library-only selection skips prepare and clear; a second pick passes the shown asset ids and what is left of 12', async () => {
    mockLibraryReleased = true;
    jest.mocked(pickLibraryPhotos).mockResolvedValueOnce({ kind: 'picked', photos: [libraryPhoto(1), libraryPhoto(2)], failed: [] })
      .mockResolvedValueOnce({ kind: 'picked', photos: [libraryPhoto(3)], failed: [] });
    const { screen, mod } = await toGrid();
    await fireEvent.press(screen.getByTestId('photo-review-library'));
    await waitFor(() => expect(screen.getByTestId('photo-tile-1001')).toBeTruthy());
    await fireEvent.press(screen.getByTestId('photo-review-library'));
    await waitFor(() => expect(screen.getByTestId('photo-tile-1002')).toBeTruthy());
    expect(jest.mocked(pickLibraryPhotos).mock.calls[1]).toEqual([10, new Set(['asset-1', 'asset-2'])]);
    for (const index of [0, 1, 2, 3]) await fireEvent.press(screen.getByTestId(`photo-slot-${index}-none`));
    for (const [index, slot] of [[1000, 'FRONT'], [1001, 'DIAGONAL_LEFT'], [1002, 'SIDE_LEFT']] as const) await fireEvent.press(screen.getByTestId(`photo-slot-${index}-${slot}`));
    await fireEvent.press(screen.getByTestId('photo-review-upload'));
    await waitFor(() => expect(uploadPhotoSet).toHaveBeenCalled());
    expect(mod.prepareProductDepthUploadStills).not.toHaveBeenCalled();
    expect(mod.clearProductDepthUploadStills).not.toHaveBeenCalled();
    expect(jest.mocked(uploadPhotoSet).mock.calls[0]![0].photos).toEqual([
      { uri: libraryPhoto(1).uri, slot: 'FRONT' }, { uri: libraryPhoto(2).uri, slot: 'DIAGONAL_LEFT' }, { uri: libraryPhoto(3).uri, slot: 'SIDE_LEFT' },
    ]);
  });

  it('the library tiles and their views survive "Bir fotoğraf daha çek"', async () => {
    mockLibraryReleased = true;
    jest.mocked(pickLibraryPhotos).mockResolvedValue({ kind: 'picked', photos: [libraryPhoto(1)], failed: [] });
    const draft = JSON.stringify({ ...JSON.parse(FIXTURE), status: 'draft', segments: 2, templateNone: true, templateConfirmed: false });
    const { face: _face, ...back } = STILLS[3]!;
    const fifth = { ...back, index: 4, name: '004.jpg', uri: STILLS[3]!.uri.replace('003.jpg', '004.jpg'), target: 'manual' };
    const mod = nativeModule({ prepareProductDepthAppend: jest.fn(async () => undefined), readProductDepthCaptureDraft: jest.fn(async () => draft) });
    const { screen } = await toGrid(mod);
    await fireEvent.press(screen.getByTestId('photo-review-library'));
    await waitFor(() => expect(screen.getByTestId('photo-tile-1000')).toBeTruthy());
    await fireEvent.press(screen.getByTestId('photo-slot-1000-CLOSEUP'));
    mod.listProductDepthCaptureStills.mockResolvedValue([...STILLS, fifth]);
    await fireEvent.press(screen.getByTestId('photo-review-more'));
    await waitFor(() => expect(screen.getByTestId('photo-tile-4')).toBeTruthy());
    expect(screen.getByTestId('photo-tile-1000')).toBeTruthy();
    expect(screen.getByTestId('photo-slot-1000-CLOSEUP').props.accessibilityState).toMatchObject({ selected: true });
  });

  it('library tiles do not count toward the capture\'s frame cap for "Bir fotoğraf daha çek"', async () => {
    mockLibraryReleased = true;
    const many = Array.from({ length: 39 }, (_, index) => ({ ...STILLS[0]!, index, name: `${stem(index)}.jpg`, uri: STILLS[0]!.uri.replace('000.jpg', `${stem(index)}.jpg`) }));
    const draft = JSON.stringify({ ...JSON.parse(FIXTURE), status: 'draft', segments: 2, templateNone: true, templateConfirmed: false });
    const mod = nativeModule({ listProductDepthCaptureStills: jest.fn(async () => many), prepareProductDepthAppend: jest.fn(async () => undefined),
      readProductDepthCaptureDraft: jest.fn(async () => draft) }) as ReturnType<typeof nativeModule> & { prepareProductDepthAppend: jest.Mock };
    jest.mocked(pickLibraryPhotos).mockResolvedValue({ kind: 'picked', photos: [libraryPhoto(1), libraryPhoto(2)], failed: [] });
    const { screen } = await toGrid(mod);
    await fireEvent.press(screen.getByTestId('photo-review-library'));
    await waitFor(() => expect(screen.getByTestId('photo-tile-1001')).toBeTruthy());
    await fireEvent.press(screen.getByTestId('photo-review-more'));
    await waitFor(() => expect(mod.prepareProductDepthAppend).toHaveBeenCalledWith(OWNER, CAPTURE_ID));
    expect(lineOf(screen)).not.toBe(tr('objectCapture.skeleton.appendFailed.full'));
  });

  it('cancel changes nothing; failed photos and an unavailable picker get their lines; 12 library tiles is the most', async () => {
    mockLibraryReleased = true;
    const { screen } = await toGrid();
    await fireEvent.press(screen.getByTestId('photo-review-library'));
    await waitFor(() => expect(pickLibraryPhotos).toHaveBeenCalledTimes(1));
    expect(lineOf(screen)).toBeNull();
    expect(screen.queryByTestId('photo-tile-1000')).toBeNull();
    jest.mocked(pickLibraryPhotos).mockResolvedValueOnce({ kind: 'unavailable' });
    await fireEvent.press(screen.getByTestId('photo-review-library'));
    await waitFor(() => expect(lineOf(screen)).toBe('Galeri açılamadı. Tekrar dene.'));
    jest.mocked(pickLibraryPhotos).mockResolvedValueOnce({ kind: 'picked', photos: Array.from({ length: 10 }, (_, n) => libraryPhoto(n)), failed: ['METADATA', 'METADATA'] });
    await fireEvent.press(screen.getByTestId('photo-review-library'));
    await waitFor(() => expect(lineOf(screen)).toBe('2 fotoğraf eklenemedi (METADATA); başka fotoğraflar seç.'));
    expect(screen.getByTestId('photo-tile-1009')).toBeTruthy();
    jest.mocked(pickLibraryPhotos).mockResolvedValueOnce({ kind: 'picked', photos: [libraryPhoto(10), libraryPhoto(11)], failed: [] });
    await fireEvent.press(screen.getByTestId('photo-review-library'));
    await waitFor(() => expect(screen.getByTestId('photo-tile-1011')).toBeTruthy());
    expect(lineOf(screen)).toBeNull();
    await fireEvent.press(screen.getByTestId('photo-review-library'));
    expect(lineOf(screen)).toBe('Galeriden en çok 12 fotoğraf ekleyebilirsin.');
    expect(pickLibraryPhotos).toHaveBeenCalledTimes(4);
    await i18n.changeLanguage('en');
    expect(i18n.t('objectCapture.library.failed', { count: 1, code: 'UNREADABLE' })).toBe('1 photo could not be added (UNREADABLE); choose another one.');
  });
});

/**
 * OC-28 §8 (docs/tasks/capture/OC-28-mobile-photo-library-spec.md): the library-only path. "Galeriden ekle" in the form card
 * runs the start's checks without the camera and opens an empty grid with the picker; the upload is a create / replace
 * (`replace=true`) or, with the held sentences released and no run using the set, an append (`…/photos`). The binding is
 * written at the 201 with `source: 'library'`; its row resumes through the server.
 */
describe('OC-28 §8 the library-only path', () => {
  const libraryPhoto = (n: number): LibraryPhoto => ({ uri: `file:///cache/ImageManipulator/L${n}.jpg`, width: 2048, height: 1536, bytes: 900_000, assetId: `asset-${n}` });
  const SET = { id: 'set-9', createdAt: null, photoCount: 4, missing: [] };
  // The library sentences are released (owner, 2026-12-20); the library-only ones are held unless a test says otherwise.
  beforeEach(() => { mockLibraryReleased = true; });
  /** Picks the product and taps the library-only start; waits for the grid. */
  const toLibraryGrid = async (mod = nativeModule()) => {
    jest.mocked(requireOptionalNativeModule).mockReturnValue(mod as never);
    const screen = await wrap();
    await fireEvent.press(screen.getByTestId(`guided-product-${PRODUCT.id}`));
    await fireEvent.press(screen.getByTestId('guided-library-start'));
    await waitFor(() => expect(screen.getByTestId('photo-review')).toBeTruthy());
    return { screen, mod };
  };
  const choose = async (screen: Screen, pairs: [number, string][]) => {
    for (const [index, slot] of pairs) await fireEvent.press(screen.getByTestId(`photo-slot-${index}-${slot}`));
  };

  it('a model from library photos alone: no camera, no native still call; replace=true upload; the binding at the 201; then the start', async () => {
    jest.mocked(pickLibraryPhotos).mockResolvedValue({ kind: 'picked', photos: [libraryPhoto(1), libraryPhoto(2), libraryPhoto(3)], failed: [] });
    const { screen, mod } = await toLibraryGrid();
    await waitFor(() => expect(screen.getByTestId('photo-tile-1002')).toBeTruthy());
    expect(pickLibraryPhotos).toHaveBeenCalledWith(12, new Set());
    expect(screen.queryByTestId('photo-tile-0')).toBeNull();
    expect(screen.queryByTestId('photo-review-more')).toBeNull();
    expect(screen.queryByTestId('photo-set-mode')).toBeNull();
    await choose(screen, [[1000, 'FRONT'], [1001, 'DIAGONAL_RIGHT'], [1002, 'SIDE_LEFT']]);
    await fireEvent.press(screen.getByTestId('photo-review-upload'));
    await waitFor(() => expect(startPhotoModel).toHaveBeenCalled());
    const sent = jest.mocked(uploadPhotoSet).mock.calls[0]![0];
    expect(sent.photos).toEqual([{ uri: libraryPhoto(1).uri, slot: 'FRONT' }, { uri: libraryPhoto(2).uri, slot: 'DIAGONAL_RIGHT' }, { uri: libraryPhoto(3).uri, slot: 'SIDE_LEFT' }]);
    expect(sent.captureId).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(appendPhotoSet).not.toHaveBeenCalled();
    expect(mod.startProductDepthCapture).not.toHaveBeenCalled();
    expect(mod.listProductDepthCaptureStills).not.toHaveBeenCalled();
    expect(mod.prepareProductDepthUploadStills).not.toHaveBeenCalled();
    expect(mod.readProductDepthCaptureManifest).not.toHaveBeenCalled();
    expect(startPhotoModel).toHaveBeenCalledWith(PRODUCT.id);
    await waitFor(async () => expect(await getCaptureProduct(OWNER, sent.captureId)).toMatchObject({
      productId: PRODUCT.id, productName: 'Koltuk', source: 'library', setId: 'set-1' }));
  });

  it('the form\'s material hint goes to the start of a library-only set', async () => {
    jest.mocked(pickLibraryPhotos).mockResolvedValue({ kind: 'picked', photos: [libraryPhoto(1), libraryPhoto(2), libraryPhoto(3)], failed: [] });
    jest.mocked(requireOptionalNativeModule).mockReturnValue(nativeModule() as never);
    const screen = await wrap();
    await fireEvent.press(screen.getByTestId(`guided-product-${PRODUCT.id}`));
    await fireEvent.changeText(screen.getByTestId('guided-hint'), 'meşe');
    await fireEvent.press(screen.getByTestId('guided-library-start'));
    await waitFor(() => expect(screen.getByTestId('photo-tile-1002')).toBeTruthy());
    await choose(screen, [[1000, 'FRONT'], [1001, 'DIAGONAL_LEFT'], [1002, 'SIDE_LEFT']]);
    await fireEvent.press(screen.getByTestId('photo-review-upload'));
    await waitFor(() => expect(startPhotoModel).toHaveBeenCalledWith(PRODUCT.id, undefined, 'meşe'));
  });

  it('a missing required view: "Yükle" disabled with the existing line; the server\'s slotsMissing gives the same line', async () => {
    jest.mocked(pickLibraryPhotos).mockResolvedValue({ kind: 'picked', photos: [libraryPhoto(1), libraryPhoto(2), libraryPhoto(3)], failed: [] });
    const { screen } = await toLibraryGrid();
    await waitFor(() => expect(screen.getByTestId('photo-tile-1002')).toBeTruthy());
    await choose(screen, [[1000, 'FRONT'], [1001, 'SIDE_LEFT'], [1002, 'CLOSEUP']]);
    expect(screen.getByTestId('photo-review-upload').props.accessibilityState).toMatchObject({ disabled: true });
    const missing = `${tr('captureAdvice.slot.DIAGONAL_LEFT')} / ${tr('captureAdvice.slot.DIAGONAL_RIGHT')}`;
    expect(screen.getByTestId('photo-review-reason').props.children).toBe(tr('objectCapture.photoModel.slots.reason.missing', { slots: missing }));
    await fireEvent.press(screen.getByTestId('photo-review-upload'));
    expect(uploadPhotoSet).not.toHaveBeenCalled();
    // A server that still finds a view missing at the start answers with the same line.
    jest.mocked(startPhotoModel).mockResolvedValue({ kind: 'slotsMissing', missing: [['DIAGONAL_LEFT', 'DIAGONAL_RIGHT']] });
    await fireEvent.press(screen.getByTestId('photo-slot-1002-DIAGONAL_LEFT'));
    await fireEvent.press(screen.getByTestId('photo-review-upload'));
    await waitFor(() => expect(lineOf(screen)).toBe(tr('objectCapture.photoModel.slots.reason.missing', { slots: missing })));
  });

  it('cancel at the entry: an empty grid, nothing sent, nothing bound', async () => {
    const { screen } = await toLibraryGrid();
    await waitFor(() => expect(pickLibraryPhotos).toHaveBeenCalledTimes(1));
    expect(screen.queryByTestId('photo-tile-1000')).toBeNull();
    expect(screen.getByTestId('photo-review-upload').props.accessibilityState).toMatchObject({ disabled: true });
    expect(screen.getByTestId('photo-review-library')).toBeTruthy();
    expect(uploadPhotoSet).not.toHaveBeenCalled();
    expect(await listCaptureProducts(OWNER)).toEqual({});
  });

  it('a set and no run, sentences released: append (default) sends …/photos with one photo and no views; replace sends replace=true', async () => {
    mockLibraryOnlyReleased = true;
    jest.mocked(getPhotoSet).mockResolvedValue({ kind: 'ok', value: SET });
    jest.mocked(pickLibraryPhotos).mockResolvedValue({ kind: 'picked', photos: [libraryPhoto(1)], failed: [] });
    const { screen } = await toLibraryGrid();
    await waitFor(() => expect(screen.getByTestId('photo-tile-1000')).toBeTruthy());
    expect(screen.getByTestId('photo-set-stored').props.children).toBe('Bu ürün için 4 fotoğraf yüklü.');
    expect(screen.getByTestId('photo-set-append').props.accessibilityState).toMatchObject({ selected: true });
    await choose(screen, [[1000, 'CLOSEUP']]);
    expect(screen.getByTestId('photo-review-upload').props.accessibilityState).toMatchObject({ disabled: false });
    // Replace needs 3 photos with every view again.
    await fireEvent.press(screen.getByTestId('photo-set-replace'));
    expect(screen.getByTestId('photo-review-upload').props.accessibilityState).toMatchObject({ disabled: true });
    expect(screen.getByTestId('photo-review-reason').props.children).toBe(tr('objectCapture.review.needMore'));
    await fireEvent.press(screen.getByTestId('photo-set-append'));
    await fireEvent.press(screen.getByTestId('photo-review-upload'));
    await waitFor(() => expect(appendPhotoSet).toHaveBeenCalled());
    expect(jest.mocked(appendPhotoSet).mock.calls[0]![0]).toMatchObject({ productId: PRODUCT.id, stored: 4, photos: [{ uri: libraryPhoto(1).uri, slot: 'CLOSEUP' }] });
    expect(uploadPhotoSet).not.toHaveBeenCalled();
    await waitFor(() => expect(startPhotoModel).toHaveBeenCalled());
  });

  it('replace from an existing set sends replace=true with 3 photos and every view', async () => {
    mockLibraryOnlyReleased = true;
    jest.mocked(getPhotoSet).mockResolvedValue({ kind: 'ok', value: SET });
    jest.mocked(pickLibraryPhotos).mockResolvedValue({ kind: 'picked', photos: [libraryPhoto(1), libraryPhoto(2), libraryPhoto(3)], failed: [] });
    const { screen } = await toLibraryGrid();
    await waitFor(() => expect(screen.getByTestId('photo-tile-1002')).toBeTruthy());
    await fireEvent.press(screen.getByTestId('photo-set-replace'));
    await choose(screen, [[1000, 'FRONT'], [1001, 'DIAGONAL_LEFT'], [1002, 'SIDE_LEFT']]);
    await fireEvent.press(screen.getByTestId('photo-review-upload'));
    await waitFor(() => expect(uploadPhotoSet).toHaveBeenCalled());
    expect(appendPhotoSet).not.toHaveBeenCalled();
  });

  it('an append past 12 photos in all: its own limit line', async () => {
    mockLibraryOnlyReleased = true;
    jest.mocked(getPhotoSet).mockResolvedValue({ kind: 'ok', value: { ...SET, photoCount: 11 } });
    jest.mocked(pickLibraryPhotos).mockResolvedValue({ kind: 'picked', photos: [libraryPhoto(1), libraryPhoto(2)], failed: [] });
    const { screen } = await toLibraryGrid();
    await waitFor(() => expect(screen.getByTestId('photo-tile-1001')).toBeTruthy());
    await choose(screen, [[1000, 'CLOSEUP'], [1001, 'BACK']]);
    expect(screen.getByTestId('photo-review-reason').props.children).toBe('Bu ürüne en çok 1 fotoğraf daha eklenebilir.');
    expect(screen.getByTestId('photo-review-upload').props.accessibilityState).toMatchObject({ disabled: true });
  });

  it('a live run: the replace warning first; after "Devam et" append is blocked (its line) and the upload replaces', async () => {
    mockLibraryOnlyReleased = true;
    // An idle run the vendor can still cancel (the web's round): it uses the set.
    jest.mocked(getPhotoModelRun).mockResolvedValue({ kind: 'ok', value: state(run({ status: 'READY', step: null, canCancel: true })) });
    jest.mocked(getPhotoSet).mockResolvedValue({ kind: 'ok', value: SET });
    jest.mocked(pickLibraryPhotos).mockResolvedValue({ kind: 'picked', photos: [libraryPhoto(1), libraryPhoto(2), libraryPhoto(3)], failed: [] });
    jest.mocked(requireOptionalNativeModule).mockReturnValue(nativeModule() as never);
    const screen = await wrap();
    await fireEvent.press(screen.getByTestId(`guided-product-${PRODUCT.id}`));
    await fireEvent.press(screen.getByTestId('guided-library-start'));
    await waitFor(() => expect(screen.getByTestId('guided-replace-warn')).toBeTruthy());
    expect(screen.queryByTestId('photo-review')).toBeNull();
    await fireEvent.press(screen.getByTestId('guided-replace-go'));
    await waitFor(() => expect(screen.getByTestId('photo-tile-1002')).toBeTruthy());
    expect(screen.getByTestId('photo-set-append').props.accessibilityState).toMatchObject({ disabled: true });
    expect(screen.getByTestId('photo-set-replace').props.accessibilityState).toMatchObject({ selected: true });
    expect(screen.getByTestId('photo-set-append-blocked').props.children).toBe(tr('objectCapture.libraryOnly.appendBlocked'));
    await choose(screen, [[1000, 'FRONT'], [1001, 'DIAGONAL_LEFT'], [1002, 'SIDE_LEFT']]);
    await fireEvent.press(screen.getByTestId('photo-review-upload'));
    await waitFor(() => expect(uploadPhotoSet).toHaveBeenCalled());
    expect(appendPhotoSet).not.toHaveBeenCalled();
  });

  it('while the library-only sentences are held: no set line or switch; a set is replaced (approved sentences only)', async () => {
    jest.mocked(getPhotoSet).mockResolvedValue({ kind: 'ok', value: SET });
    jest.mocked(pickLibraryPhotos).mockResolvedValue({ kind: 'picked', photos: [libraryPhoto(1), libraryPhoto(2), libraryPhoto(3)], failed: [] });
    const { screen } = await toLibraryGrid();
    await waitFor(() => expect(screen.getByTestId('photo-tile-1002')).toBeTruthy());
    expect(screen.queryByTestId('photo-set-mode')).toBeNull();
    await choose(screen, [[1000, 'FRONT'], [1001, 'DIAGONAL_LEFT'], [1002, 'SIDE_LEFT']]);
    await fireEvent.press(screen.getByTestId('photo-review-upload'));
    await waitFor(() => expect(uploadPhotoSet).toHaveBeenCalled());
    expect(appendPhotoSet).not.toHaveBeenCalled();
  });

  it('another member\'s set: the append refusal shows the upload line with its code', async () => {
    mockLibraryOnlyReleased = true;
    jest.mocked(getPhotoSet).mockResolvedValue({ kind: 'ok', value: SET });
    jest.mocked(appendPhotoSet).mockResolvedValue({ kind: 'failed', status: 403, code: 'PHOTO_SET_NOT_UPLOADER' });
    jest.mocked(pickLibraryPhotos).mockResolvedValue({ kind: 'picked', photos: [libraryPhoto(1)], failed: [] });
    const { screen } = await toLibraryGrid();
    await waitFor(() => expect(screen.getByTestId('photo-tile-1000')).toBeTruthy());
    await choose(screen, [[1000, 'CLOSEUP']]);
    await fireEvent.press(screen.getByTestId('photo-review-upload'));
    await waitFor(() => expect(lineOf(screen)).toBe(tr('objectCapture.errors.upload', { code: 'PHOTO_SET_NOT_UPLOADER' })));
    expect(startPhotoModel).not.toHaveBeenCalled();
  });

  it('resume after an app restart: the pending library row; "Aç" starts on our set (its sentence only once released)', async () => {
    const id = '3f2a1b0c-9d8e-4f7a-8b6c-5d4e3f2a1b0c';
    await setCaptureProduct(OWNER, id, { productId: PRODUCT.id, productName: 'Koltuk', source: 'library' });
    await markCaptureSetUploaded(OWNER, id, 'set-9');
    jest.mocked(getPhotoSet).mockResolvedValue({ kind: 'ok', value: SET });
    jest.mocked(requireOptionalNativeModule).mockReturnValue(nativeModule() as never);
    const screen = await wrap();
    await waitFor(() => expect(screen.getByTestId(`guided-library-row-${id}`)).toBeTruthy());
    expect(screen.queryByTestId(`guided-library-pending-${id}`)).toBeNull();
    await fireEvent.press(screen.getByTestId(`guided-pending-${id}`));
    await waitFor(() => expect(startPhotoModel).toHaveBeenCalledWith(PRODUCT.id));
    await waitFor(async () => expect((await getCaptureProduct(OWNER, id))?.startedAt).not.toBeNull());
  });

  it('resume when the set is gone: an empty grid for the session; picking again uploads under the same id', async () => {
    mockLibraryOnlyReleased = true;
    const id = '3f2a1b0c-9d8e-4f7a-8b6c-5d4e3f2a1b0d';
    await setCaptureProduct(OWNER, id, { productId: PRODUCT.id, productName: 'Koltuk', source: 'library' });
    await markCaptureSetUploaded(OWNER, id, 'set-old');
    jest.mocked(pickLibraryPhotos).mockResolvedValue({ kind: 'picked', photos: [libraryPhoto(1), libraryPhoto(2), libraryPhoto(3)], failed: [] });
    jest.mocked(requireOptionalNativeModule).mockReturnValue(nativeModule() as never);
    const screen = await wrap();
    await waitFor(() => expect(screen.getByTestId(`guided-library-pending-${id}`).props.children).toBe('Koltuk: fotoğraflar yüklendi, model başlatılmadı'));
    await fireEvent.press(screen.getByTestId(`guided-pending-${id}`));
    await waitFor(() => expect(screen.getByTestId('photo-review')).toBeTruthy());
    expect(pickLibraryPhotos).not.toHaveBeenCalled();
    await fireEvent.press(screen.getByTestId('photo-review-library'));
    await waitFor(() => expect(screen.getByTestId('photo-tile-1002')).toBeTruthy());
    await choose(screen, [[1000, 'FRONT'], [1001, 'DIAGONAL_LEFT'], [1002, 'SIDE_LEFT']]);
    await fireEvent.press(screen.getByTestId('photo-review-upload'));
    await waitFor(() => expect(uploadPhotoSet).toHaveBeenCalled());
    expect(jest.mocked(uploadPhotoSet).mock.calls[0]![0].captureId).toBe(id);
  });

  it('OC-36: the material hint is kept with the set, so a start after the app was closed sends it', async () => {
    mockLibraryOnlyReleased = true;
    const id = '3f2a1b0c-9d8e-4f7a-8b6c-5d4e3f2a1b0d';
    await setCaptureProduct(OWNER, id, { productId: PRODUCT.id, productName: 'Koltuk', source: 'library' });
    await markCaptureSetUploaded(OWNER, id, 'set-1', undefined, null, 'gri kumaş');
    jest.mocked(getPhotoSet).mockResolvedValue({ kind: 'ok', value: { id: 'set-1', createdAt: null, photoCount: 4, missing: [] } });
    jest.mocked(requireOptionalNativeModule).mockReturnValue(nativeModule() as never);
    const screen = await wrap();
    await waitFor(() => expect(screen.getByTestId(`guided-pending-${id}`)).toBeTruthy());
    await fireEvent.press(screen.getByTestId(`guided-pending-${id}`));
    await waitFor(() => expect(startPhotoModel).toHaveBeenCalledWith(PRODUCT.id, undefined, 'gri kumaş'));
  });

  it('the picked tiles stay for the session: a second library start for the product reopens them without the picker', async () => {
    jest.mocked(pickLibraryPhotos).mockResolvedValue({ kind: 'picked', photos: [libraryPhoto(1), libraryPhoto(2), libraryPhoto(3)], failed: [] });
    jest.mocked(startPhotoModel).mockResolvedValue({ kind: 'reupload' });
    const { screen } = await toLibraryGrid();
    await waitFor(() => expect(screen.getByTestId('photo-tile-1002')).toBeTruthy());
    await choose(screen, [[1000, 'FRONT'], [1001, 'DIAGONAL_LEFT'], [1002, 'SIDE_LEFT']]);
    await fireEvent.press(screen.getByTestId('photo-review-upload'));
    await waitFor(() => expect(lineOf(screen)).toBe(tr('objectCapture.photoModel.setGone')));
    // The grid is still there with its tiles; a new library start for the product keeps them (and their views).
    expect(screen.getByTestId('photo-slot-1001-DIAGONAL_LEFT').props.accessibilityState).toMatchObject({ selected: true });
    await fireEvent.press(screen.getByTestId('guided-library-start'));
    await waitFor(() => expect(screen.getByTestId('photo-tile-1002')).toBeTruthy());
    expect(screen.getByTestId('photo-slot-1001-DIAGONAL_LEFT').props.accessibilityState).toMatchObject({ selected: true });
    expect(pickLibraryPhotos).toHaveBeenCalledTimes(1);
  });

  it('after a restart, a new library start for a product with a stored library binding reuses its id (no second binding)', async () => {
    const id = '3f2a1b0c-9d8e-4f7a-8b6c-5d4e3f2a1b0f';
    await setCaptureProduct(OWNER, id, { productId: PRODUCT.id, productName: 'Koltuk', source: 'library' });
    await markCaptureSetUploaded(OWNER, id, 'set-old');
    jest.mocked(pickLibraryPhotos).mockResolvedValue({ kind: 'picked', photos: [libraryPhoto(1), libraryPhoto(2), libraryPhoto(3)], failed: [] });
    jest.mocked(requireOptionalNativeModule).mockReturnValue(nativeModule() as never);
    const screen = await wrap();
    await waitFor(() => expect(screen.getByTestId(`guided-library-row-${id}`)).toBeTruthy());
    await fireEvent.press(screen.getByTestId(`guided-product-${PRODUCT.id}`));
    await fireEvent.press(screen.getByTestId('guided-library-start'));
    await waitFor(() => expect(screen.getByTestId('photo-tile-1002')).toBeTruthy());
    await choose(screen, [[1000, 'FRONT'], [1001, 'DIAGONAL_LEFT'], [1002, 'SIDE_LEFT']]);
    await fireEvent.press(screen.getByTestId('photo-review-upload'));
    await waitFor(() => expect(uploadPhotoSet).toHaveBeenCalled());
    expect(jest.mocked(uploadPhotoSet).mock.calls[0]![0].captureId).toBe(id);
    await waitFor(async () => expect(Object.keys(await listCaptureProducts(OWNER))).toEqual([id]));
  });

  it('kept tiles (already sent) reopen on replace, never append (the set would refuse them as duplicates)', async () => {
    mockLibraryOnlyReleased = true;
    jest.mocked(getPhotoSet).mockResolvedValue({ kind: 'ok', value: SET });
    jest.mocked(startPhotoModel).mockResolvedValue({ kind: 'reupload' });
    jest.mocked(pickLibraryPhotos).mockResolvedValue({ kind: 'picked', photos: [libraryPhoto(1)], failed: [] });
    const { screen } = await toLibraryGrid();
    await waitFor(() => expect(screen.getByTestId('photo-tile-1000')).toBeTruthy());
    expect(screen.getByTestId('photo-set-append').props.accessibilityState).toMatchObject({ selected: true });
    await choose(screen, [[1000, 'CLOSEUP']]);
    await fireEvent.press(screen.getByTestId('photo-review-upload'));
    await waitFor(() => expect(appendPhotoSet).toHaveBeenCalledTimes(1));
    await fireEvent.press(screen.getByTestId('guided-library-start'));
    await waitFor(() => expect(screen.getByTestId('photo-set-replace').props.accessibilityState).toMatchObject({ selected: true }));
    expect(screen.getByTestId('photo-tile-1000')).toBeTruthy();
  });

  it('review fix: tiles picked but never uploaded reopen on append, so an 8-photo set is never replaced by surprise', async () => {
    mockLibraryOnlyReleased = true;
    jest.mocked(getPhotoSet).mockResolvedValue({ kind: 'ok', value: { ...SET, photoCount: 8 } });
    jest.mocked(pickLibraryPhotos).mockResolvedValue({ kind: 'picked', photos: [libraryPhoto(1), libraryPhoto(2)], failed: [] });
    const { screen } = await toLibraryGrid();
    await waitFor(() => expect(screen.getByTestId('photo-tile-1001')).toBeTruthy());
    // Leave the grid and come back through "Galeriden ekle": the kept (unsent) tiles keep the append.
    await fireEvent.press(screen.getByTestId('guided-library-start'));
    await waitFor(() => expect(screen.getByTestId('photo-tile-1001')).toBeTruthy());
    expect(pickLibraryPhotos).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('photo-set-append').props.accessibilityState).toMatchObject({ selected: true });
    await choose(screen, [[1000, 'CLOSEUP'], [1001, 'BACK']]);
    await fireEvent.press(screen.getByTestId('photo-review-upload'));
    await waitFor(() => expect(appendPhotoSet).toHaveBeenCalledTimes(1));
    expect(uploadPhotoSet).not.toHaveBeenCalled();
  });

  it('review fix: sent tiles block the append while selected (no 409 PHOTO_DUPLICATE); a new tile alone appends', async () => {
    mockLibraryOnlyReleased = true;
    jest.mocked(getPhotoSet).mockResolvedValue({ kind: 'ok', value: SET });
    jest.mocked(startPhotoModel).mockResolvedValue({ kind: 'reupload' });
    jest.mocked(pickLibraryPhotos).mockResolvedValueOnce({ kind: 'picked', photos: [libraryPhoto(1), libraryPhoto(2), libraryPhoto(3)], failed: [] })
      .mockResolvedValueOnce({ kind: 'picked', photos: [libraryPhoto(4)], failed: [] });
    const { screen } = await toLibraryGrid();
    await waitFor(() => expect(screen.getByTestId('photo-tile-1002')).toBeTruthy());
    await fireEvent.press(screen.getByTestId('photo-set-replace'));
    await choose(screen, [[1000, 'FRONT'], [1001, 'DIAGONAL_LEFT'], [1002, 'SIDE_LEFT']]);
    await fireEvent.press(screen.getByTestId('photo-review-upload'));
    await waitFor(() => expect(uploadPhotoSet).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(lineOf(screen)).toBe(tr('objectCapture.photoModel.setGone')));
    // The three are in the set now: while one is selected, append cannot be chosen (no blocked-run line).
    expect(screen.getByTestId('photo-set-append').props.accessibilityState).toMatchObject({ disabled: true, selected: false });
    expect(screen.queryByTestId('photo-set-append-blocked')).toBeNull();
    await fireEvent.press(screen.getByTestId('photo-set-append'));
    expect(screen.getByTestId('photo-set-replace').props.accessibilityState).toMatchObject({ selected: true });
    // Unselect the sent ones, add a new photo: append is offered and sends only the new one.
    for (const index of [1000, 1001, 1002]) await fireEvent.press(screen.getByTestId(`photo-slot-${index}-none`));
    await fireEvent.press(screen.getByTestId('photo-review-library'));
    await waitFor(() => expect(screen.getByTestId('photo-tile-1003')).toBeTruthy());
    await fireEvent.press(screen.getByTestId('photo-slot-1003-CLOSEUP'));
    await fireEvent.press(screen.getByTestId('photo-set-append'));
    expect(screen.getByTestId('photo-set-append').props.accessibilityState).toMatchObject({ selected: true });
    await fireEvent.press(screen.getByTestId('photo-review-upload'));
    await waitFor(() => expect(appendPhotoSet).toHaveBeenCalledTimes(1));
    expect(jest.mocked(appendPhotoSet).mock.calls[0]![0].photos).toEqual([{ uri: libraryPhoto(4).uri, slot: 'CLOSEUP' }]);
  });

  it('review fix: a full set (12 photos) offers no append', async () => {
    mockLibraryOnlyReleased = true;
    jest.mocked(getPhotoSet).mockResolvedValue({ kind: 'ok', value: { ...SET, photoCount: 12 } });
    jest.mocked(pickLibraryPhotos).mockResolvedValue({ kind: 'picked', photos: [libraryPhoto(1)], failed: [] });
    const { screen } = await toLibraryGrid();
    await waitFor(() => expect(screen.getByTestId('photo-tile-1000')).toBeTruthy());
    expect(screen.getByTestId('photo-set-append').props.accessibilityState).toMatchObject({ disabled: true, selected: false });
    expect(screen.getByTestId('photo-set-replace').props.accessibilityState).toMatchObject({ selected: true });
  });

  it('"Sil" on a library row drops only the binding (no capture delete)', async () => {
    const id = '3f2a1b0c-9d8e-4f7a-8b6c-5d4e3f2a1b0e';
    await setCaptureProduct(OWNER, id, { productId: PRODUCT.id, productName: 'Koltuk', source: 'library' });
    await markCaptureSetUploaded(OWNER, id, 'set-9');
    const mod = nativeModule();
    jest.mocked(requireOptionalNativeModule).mockReturnValue(mod as never);
    const screen = await wrap();
    await waitFor(() => expect(screen.getByTestId(`guided-library-row-${id}`)).toBeTruthy());
    await fireEvent.press(screen.getByTestId(`guided-finished-delete-${id}`));
    await waitFor(() => expect(screen.queryByTestId(`guided-library-row-${id}`)).toBeNull());
    expect(mod.deleteProductDepthCapture).not.toHaveBeenCalled();
    expect(await getCaptureProduct(OWNER, id)).toBeNull();
  });
});

/**
 * OC-28 §9: "Yükle" that would replace a photo set no run uses asks first (the owner, 2026-12-20, as the web does); the
 * sentence (`PRODUCT_PHOTO_REPLACE_ASK_SENTENCES_RELEASED`) was approved on 2026-12-20. This file mocks the flag module, so
 * these tests release it unless they say otherwise.
 */
describe('OC-28 §9 the question before a replace', () => {
  it('the real flag is released (owner-approved 2026-12-20)', () => {
    expect(jest.requireActual<typeof UnreadSentences>('../objectCapture/unreadSentences').PRODUCT_PHOTO_REPLACE_ASK_SENTENCES_RELEASED).toBe(true);
  });
  const libraryPhoto = (n: number): LibraryPhoto => ({ uri: `file:///cache/ImageManipulator/R${n}.jpg`, width: 2048, height: 1536, bytes: 900_000, assetId: `r-${n}` });
  const SET = { id: 'set-9', createdAt: null, photoCount: 4, missing: [] };
  beforeEach(() => { mockLibraryReleased = true; mockReplaceAskReleased = true; });
  const libraryGrid = async () => {
    jest.mocked(pickLibraryPhotos).mockResolvedValue({ kind: 'picked', photos: [libraryPhoto(1), libraryPhoto(2), libraryPhoto(3)], failed: [] });
    jest.mocked(requireOptionalNativeModule).mockReturnValue(nativeModule() as never);
    const screen = await wrap();
    await fireEvent.press(screen.getByTestId(`guided-product-${PRODUCT.id}`));
    await fireEvent.press(screen.getByTestId('guided-library-start'));
    await waitFor(() => expect(screen.getByTestId('photo-tile-1002')).toBeTruthy());
    for (const [index, slot] of [[1000, 'FRONT'], [1001, 'DIAGONAL_LEFT'], [1002, 'SIDE_LEFT']] as const) await fireEvent.press(screen.getByTestId(`photo-slot-${index}-${slot}`));
    return screen;
  };

  it('a library replace of a set no run uses: the question; "Vazgeç" sends nothing, "Devam et" uploads with replace=true', async () => {
    jest.mocked(getPhotoSet).mockResolvedValue({ kind: 'ok', value: SET });
    const screen = await libraryGrid();
    await fireEvent.press(screen.getByTestId('photo-review-upload'));
    await waitFor(() => expect(screen.getByTestId('photo-replace-ask')).toBeTruthy());
    expect(screen.getByText('Şimdiki fotoğraflar silinir ve yerlerini yeni fotoğraflar alır. Devam etmek istiyor musun?')).toBeTruthy();
    await fireEvent.press(screen.getByTestId('photo-replace-keep'));
    expect(screen.queryByTestId('photo-replace-ask')).toBeNull();
    expect(uploadPhotoSet).not.toHaveBeenCalled();
    await fireEvent.press(screen.getByTestId('photo-review-upload'));
    await waitFor(() => expect(screen.getByTestId('photo-replace-ask')).toBeTruthy());
    await fireEvent.press(screen.getByTestId('photo-replace-go'));
    await waitFor(() => expect(uploadPhotoSet).toHaveBeenCalledTimes(1));
    expect(screen.queryByTestId('photo-replace-ask')).toBeNull();
  });

  it('no question for a new set', async () => {
    const screen = await libraryGrid();
    await fireEvent.press(screen.getByTestId('photo-review-upload'));
    await waitFor(() => expect(uploadPhotoSet).toHaveBeenCalledTimes(1));
    expect(screen.queryByTestId('photo-replace-ask')).toBeNull();
  });

  it('no question while the sentence is held (the replace goes through, as before)', async () => {
    mockReplaceAskReleased = false;
    jest.mocked(getPhotoSet).mockResolvedValue({ kind: 'ok', value: SET });
    const screen = await libraryGrid();
    await fireEvent.press(screen.getByTestId('photo-review-upload'));
    await waitFor(() => expect(uploadPhotoSet).toHaveBeenCalledTimes(1));
    expect(screen.queryByTestId('photo-replace-ask')).toBeNull();
  });

  it('an append never asks', async () => {
    mockLibraryOnlyReleased = true;
    jest.mocked(getPhotoSet).mockResolvedValue({ kind: 'ok', value: SET });
    jest.mocked(pickLibraryPhotos).mockResolvedValue({ kind: 'picked', photos: [libraryPhoto(1)], failed: [] });
    jest.mocked(requireOptionalNativeModule).mockReturnValue(nativeModule() as never);
    const screen = await wrap();
    await fireEvent.press(screen.getByTestId(`guided-product-${PRODUCT.id}`));
    await fireEvent.press(screen.getByTestId('guided-library-start'));
    await waitFor(() => expect(screen.getByTestId('photo-tile-1000')).toBeTruthy());
    await fireEvent.press(screen.getByTestId('photo-slot-1000-CLOSEUP'));
    await fireEvent.press(screen.getByTestId('photo-review-upload'));
    await waitFor(() => expect(appendPhotoSet).toHaveBeenCalled());
    expect(screen.queryByTestId('photo-replace-ask')).toBeNull();
  });

  it('a capture\'s grid: the set and the run are read; a set no run uses asks, then uploads', async () => {
    const { screen, mod } = await toGrid();
    jest.mocked(getPhotoSet).mockResolvedValue({ kind: 'ok', value: SET });
    await fireEvent.press(screen.getByTestId('photo-review-upload'));
    await waitFor(() => expect(screen.getByTestId('photo-replace-ask')).toBeTruthy());
    expect(mod.prepareProductDepthUploadStills).not.toHaveBeenCalled();
    await fireEvent.press(screen.getByTestId('photo-replace-go'));
    await waitFor(() => expect(uploadPhotoSet).toHaveBeenCalledTimes(1));
  });

  it('a capture\'s grid over a set a live run uses: no second question (the start asked with replaceWarnRun)', async () => {
    const { screen } = await toGrid();
    jest.mocked(getPhotoSet).mockResolvedValue({ kind: 'ok', value: SET });
    jest.mocked(getPhotoModelRun).mockResolvedValue({ kind: 'ok', value: state(run()) });
    await fireEvent.press(screen.getByTestId('photo-review-upload'));
    await waitFor(() => expect(uploadPhotoSet).toHaveBeenCalledTimes(1));
    expect(screen.queryByTestId('photo-replace-ask')).toBeNull();
  });
});

/** OC-28 §11 (owner, 2026-12-20: LiDAR no longer matters): the library-only path on an iPhone without LiDAR. */
describe('OC-28 §11 an iPhone without LiDAR', () => {
  const noDepth = () => nativeModule({ isProductDepthCaptureSupported: jest.fn(() => false) });
  const libraryPhoto = (n: number): LibraryPhoto => ({ uri: `file:///cache/ImageManipulator/N${n}.jpg`, width: 2048, height: 1536, bytes: 900_000, assetId: `n-${n}` });

  it('the vendor build opens the screen as the library-only path and builds a model from library photos', async () => {
    mockLibraryReleased = true;
    jest.mocked(pickLibraryPhotos).mockResolvedValue({ kind: 'picked', photos: [libraryPhoto(1), libraryPhoto(2), libraryPhoto(3)], failed: [] });
    const mod = noDepth();
    jest.mocked(requireOptionalNativeModule).mockReturnValue(mod as never);
    const screen = await wrap();
    await fireEvent.press(screen.getByTestId(`guided-product-${PRODUCT.id}`));
    expect(screen.queryByTestId('guided-start')).toBeNull();
    await fireEvent.press(screen.getByTestId('guided-library-start'));
    await waitFor(() => expect(screen.getByTestId('photo-tile-1002')).toBeTruthy());
    for (const [index, slot] of [[1000, 'FRONT'], [1001, 'DIAGONAL_LEFT'], [1002, 'SIDE_LEFT']] as const) await fireEvent.press(screen.getByTestId(`photo-slot-${index}-${slot}`));
    await fireEvent.press(screen.getByTestId('photo-review-upload'));
    await waitFor(() => expect(startPhotoModel).toHaveBeenCalledWith(PRODUCT.id));
    expect(mod.startProductDepthCapture).not.toHaveBeenCalled();
  });

  it('redirects while the library sentences are held', async () => {
    jest.mocked(Redirect).mockClear();
    jest.mocked(requireOptionalNativeModule).mockReturnValue(noDepth() as never);
    const held = await wrap();
    expect(held.queryByTestId('guided-capture')).toBeNull();
    expect(Redirect).toHaveBeenCalled();
  });

  it('redirects without the picker module even when released', async () => {
    mockLibraryReleased = true;
    jest.mocked(Redirect).mockClear();
    const mod = noDepth();
    jest.mocked(requireOptionalNativeModule).mockImplementation(((name: string) => (name === 'ExponentImagePicker' ? null : mod)) as never);
    const screen = await wrap();
    expect(screen.queryByTestId('guided-capture')).toBeNull();
    expect(Redirect).toHaveBeenCalled();
  });
});

/**
 * OC-28 §13 (owner, 2026-12-20): "Fotoğraf çek", plain camera stills through the same slots, grid and upload as library
 * photos, on any iPhone (no LiDAR, no AR). Its sentences are held: the button shows in the test build or once released.
 */
describe('OC-28 §13 plain camera photos', () => {
  const noDepth = () => nativeModule({ isProductDepthCaptureSupported: jest.fn(() => false) });
  const cameraPhoto = (n: number): LibraryPhoto => ({ uri: `file:///cache/ImageManipulator/C${n}.jpg`, width: 2048, height: 1536, bytes: 800_000, assetId: null });
  const shots = (...photos: LibraryPhoto[]) => {
    for (const photo of photos) jest.mocked(takeCameraPhoto).mockResolvedValueOnce({ kind: 'taken', photo });
  };
  const noLidarScreen = async () => {
    mockLibraryReleased = true;
    const mod = noDepth();
    jest.mocked(requireOptionalNativeModule).mockReturnValue(mod as never);
    const screen = await wrap();
    await fireEvent.press(screen.getByTestId(`guided-product-${PRODUCT.id}`));
    return { screen, mod };
  };

  it('held in the vendor build: no "Fotoğraf çek" at the entry or in the grid', async () => {
    jest.mocked(pickLibraryPhotos).mockResolvedValue({ kind: 'picked', photos: [cameraPhoto(1)], failed: [] });
    const { screen } = await noLidarScreen();
    expect(screen.queryByTestId('guided-camera-start')).toBeNull();
    await fireEvent.press(screen.getByTestId('guided-library-start'));
    await waitFor(() => expect(screen.getByTestId('photo-review')).toBeTruthy());
    expect(screen.queryByTestId('photo-review-camera')).toBeNull();
    expect(takeCameraPhoto).not.toHaveBeenCalled();
  });

  it('released, an iPhone without LiDAR: the entry opens the camera; the stills become tiles with their caption, take views and upload as library files', async () => {
    mockCameraReleased = true;
    shots(cameraPhoto(1), cameraPhoto(2), cameraPhoto(3));
    const { screen, mod } = await noLidarScreen();
    await fireEvent.press(screen.getByTestId('guided-camera-start'));
    await waitFor(() => expect(screen.getByTestId('photo-tile-1000')).toBeTruthy());
    expect(pickLibraryPhotos).not.toHaveBeenCalled();
    expect(screen.getByTestId('photo-camera-tile-1000').props.children).toBe(tr('objectCapture.cameraStills.tile'));
    expect(screen.queryByTestId('photo-library-tile-1000')).toBeNull();
    // One still per press; the grid's own button takes the next ones.
    await fireEvent.press(screen.getByTestId('photo-review-camera'));
    await waitFor(() => expect(screen.getByTestId('photo-tile-1001')).toBeTruthy());
    await fireEvent.press(screen.getByTestId('photo-review-camera'));
    await waitFor(() => expect(screen.getByTestId('photo-tile-1002')).toBeTruthy());
    expect(takeCameraPhoto).toHaveBeenCalledTimes(3);
    // Each starts without a view, like a library photo: nothing is selected, so "Yükle" waits.
    expect(screen.getByTestId('photo-review-count').props.children).toBe(tr('objectCapture.review.count', { count: 0 }));
    for (const [index, slot] of [[1000, 'FRONT'], [1001, 'DIAGONAL_LEFT'], [1002, 'SIDE_LEFT']] as const) await fireEvent.press(screen.getByTestId(`photo-slot-${index}-${slot}`));
    await fireEvent.press(screen.getByTestId('photo-review-upload'));
    await waitFor(() => expect(uploadPhotoSet).toHaveBeenCalledTimes(1));
    expect(jest.mocked(uploadPhotoSet).mock.calls[0]![0].photos).toEqual([
      { uri: cameraPhoto(1).uri, slot: 'FRONT' }, { uri: cameraPhoto(2).uri, slot: 'DIAGONAL_LEFT' }, { uri: cameraPhoto(3).uri, slot: 'SIDE_LEFT' },
    ]);
    await waitFor(() => expect(startPhotoModel).toHaveBeenCalledWith(PRODUCT.id));
    expect(mod.startProductDepthCapture).not.toHaveBeenCalled();
    expect(mod.prepareProductDepthUploadStills).not.toHaveBeenCalled();
  });

  it('camera and library tiles mix in one grid; the 12 added photos are shared and the camera says so when full', async () => {
    mockCameraReleased = true;
    const library = Array.from({ length: 11 }, (_, n) => ({ ...cameraPhoto(100 + n), assetId: `l-${n}` }));
    jest.mocked(pickLibraryPhotos).mockResolvedValue({ kind: 'picked', photos: library, failed: [] });
    shots(cameraPhoto(1));
    const { screen } = await noLidarScreen();
    await fireEvent.press(screen.getByTestId('guided-library-start'));
    await waitFor(() => expect(screen.getByTestId('photo-tile-1010')).toBeTruthy());
    await fireEvent.press(screen.getByTestId('photo-review-camera'));
    await waitFor(() => expect(screen.getByTestId('photo-camera-tile-1011')).toBeTruthy());
    expect(screen.getByTestId('photo-library-tile-1000')).toBeTruthy();
    await fireEvent.press(screen.getByTestId('photo-review-camera'));
    await waitFor(() => expect(lineOf(screen)).toBe(tr('objectCapture.cameraStills.full')));
    expect(takeCameraPhoto).toHaveBeenCalledTimes(1);
  });

  it('denied, unavailable and a refused still: their lines, nothing added; cancel: nothing', async () => {
    mockCameraReleased = true;
    const { screen } = await noLidarScreen();
    jest.mocked(takeCameraPhoto).mockResolvedValueOnce({ kind: 'denied' });
    await fireEvent.press(screen.getByTestId('guided-camera-start'));
    await waitFor(() => expect(lineOf(screen)).toBe(tr('objectCapture.cameraStills.denied')));
    expect(screen.getByTestId('photo-review')).toBeTruthy();
    expect(screen.queryByTestId('photo-tile-1000')).toBeNull();
    jest.mocked(takeCameraPhoto).mockResolvedValueOnce({ kind: 'unavailable' });
    await fireEvent.press(screen.getByTestId('photo-review-camera'));
    await waitFor(() => expect(lineOf(screen)).toBe(tr('objectCapture.cameraStills.unavailable')));
    jest.mocked(takeCameraPhoto).mockResolvedValueOnce({ kind: 'failed', reason: 'METADATA' });
    await fireEvent.press(screen.getByTestId('photo-review-camera'));
    await waitFor(() => expect(lineOf(screen)).toBe(tr('objectCapture.cameraStills.failed', { code: 'METADATA' })));
    jest.mocked(takeCameraPhoto).mockResolvedValueOnce({ kind: 'cancelled' });
    await fireEvent.press(screen.getByTestId('photo-review-camera'));
    await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
    expect(screen.queryByTestId('photo-tile-1000')).toBeNull();
  });

  it('the start\'s replace warning from "Fotoğraf çek": "Devam et" opens the camera again, not the picker', async () => {
    mockCameraReleased = true;
    jest.mocked(getPhotoModelRun).mockResolvedValue({ kind: 'ok', value: state(run()) });
    shots(cameraPhoto(1));
    const { screen } = await noLidarScreen();
    await fireEvent.press(screen.getByTestId('guided-camera-start'));
    await waitFor(() => expect(screen.getByTestId('guided-replace-warn')).toBeTruthy());
    expect(takeCameraPhoto).not.toHaveBeenCalled();
    await fireEvent.press(screen.getByTestId('guided-replace-go'));
    await waitFor(() => expect(takeCameraPhoto).toHaveBeenCalledTimes(1));
    expect(pickLibraryPhotos).not.toHaveBeenCalled();
  });

  it('the test build: a LiDAR capture\'s grid with the append keeps "Bir fotoğraf daha çek" alone (its own camera); without the append it offers "Fotoğraf çek"', async () => {
    setFlags(true, false);
    const { screen } = await toGrid(nativeModule({ prepareProductDepthAppend: jest.fn(async () => undefined) }));
    expect(screen.getByTestId('photo-review-more')).toBeTruthy();
    expect(screen.queryByTestId('photo-review-camera')).toBeNull();
    // The entry still offers it next to "Galeriden ekle" (a library session).
    expect(screen.getByTestId('guided-camera-start')).toBeTruthy();
    await screen.unmount();
    shots(cameraPhoto(9));
    const plain = (await toGrid()).screen;
    expect(plain.queryByTestId('photo-review-more')).toBeNull();
    await fireEvent.press(plain.getByTestId('photo-review-camera'));
    await waitFor(() => expect(plain.getByTestId('photo-camera-tile-1000')).toBeTruthy());
  });

  it('review M4: the iOS Simulator (no AR) shows no button, so the camera is never launched there', async () => {
    mockCameraReleased = true;
    mockLibraryReleased = true;
    jest.mocked(requireOptionalNativeModule).mockReturnValue(nativeModule({ isProductDepthCaptureSupported: jest.fn(() => false), isARSupported: jest.fn(() => false) }) as never);
    const screen = await wrap();
    await fireEvent.press(screen.getByTestId(`guided-product-${PRODUCT.id}`));
    expect(screen.getByTestId('guided-library-start')).toBeTruthy();
    expect(screen.queryByTestId('guided-camera-start')).toBeNull();
  });

  it('Android: no button (the picker modules are iOS-only)', async () => {
    mockCameraReleased = true;
    mockLibraryReleased = true;
    jest.replaceProperty(Platform, 'OS', 'android');
    jest.mocked(requireOptionalNativeModule).mockReturnValue(noDepth() as never);
    const screen = await wrap();
    expect(screen.queryByTestId('guided-camera-start')).toBeNull();
    expect(screen.queryByTestId('photo-review-camera')).toBeNull();
  });
});

/** OC-28 §11.7: the library-only screen's title and hint (held). */
describe('OC-28 §11.7 the library-only wording', () => {
  const noDepth = () => nativeModule({ isProductDepthCaptureSupported: jest.fn(() => false) });
  it('held: the approved vendor hint; released: the library entry\'s; with "Fotoğraf çek" released: the approved one again', async () => {
    mockLibraryReleased = true;
    jest.mocked(requireOptionalNativeModule).mockReturnValue(noDepth() as never);
    let screen = await wrap();
    expect(screen.getByTestId('guided-entry-hint').props.children).toBe(tr('objectCapture.guided.vendorEntryHint'));
    await screen.unmount();
    mockLibraryEntryReleased = true;
    screen = await wrap();
    expect(screen.getByTestId('guided-entry-hint').props.children).toBe(tr('objectCapture.libraryEntry.hint'));
    expect(screen.getByText(tr('objectCapture.libraryEntry.title'))).toBeTruthy();
    await screen.unmount();
    mockCameraReleased = true;
    screen = await wrap();
    expect(screen.getByTestId('guided-entry-hint').props.children).toBe(tr('objectCapture.guided.vendorEntryHint'));
    await screen.unmount();
  });
  it('a LiDAR phone (the camera capture) never reads it', async () => {
    mockLibraryReleased = true;
    mockLibraryEntryReleased = true;
    jest.mocked(requireOptionalNativeModule).mockReturnValue(nativeModule() as never);
    const screen = await wrap();
    expect(screen.getByTestId('guided-entry-hint').props.children).toBe(tr('objectCapture.guided.vendorEntryHint'));
  });
});

/** Review M1: a refused consent grant (CONSENT_OUTDATED with a stale /me) shows the approved line and reads /me again. */
describe('review M1 a refused consent grant', () => {
  it('shows objectCapture.consent.grantFailed and invalidates the account; a later grant clears the line', async () => {
    mockConsent = { state: 'ask', userId: OWNER, text: { type: 'OBJECT_CAPTURE', version: 2, locale: 'tr', sha256: 'a'.repeat(64), markdown: '# Metin', draft: true } };
    mockGive.mockRejectedValueOnce(Object.assign(new Error('CONSENT_OUTDATED'), { code: 'CONSENT_OUTDATED' }));
    jest.mocked(requireOptionalNativeModule).mockReturnValue(nativeModule() as never);
    jest.mocked(queryClient.invalidateQueries).mockClear();
    const screen = await wrap();
    await fireEvent.press(screen.getByTestId('guided-capture-consent-checkbox'));
    await fireEvent.press(screen.getByTestId('guided-capture-consent-grant'));
    await waitFor(() => expect(screen.getByTestId('guided-capture-consent-error').props.children).toBe(tr('objectCapture.consent.grantFailed')));
    expect(queryClient.invalidateQueries).toHaveBeenCalledWith({ queryKey: ['me'] });
    await fireEvent.press(screen.getByTestId('guided-capture-consent-grant'));
    await waitFor(() => expect(mockGive).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.getByTestId('guided-capture-consent-error').props.children || null).toBeNull());
  });
});
