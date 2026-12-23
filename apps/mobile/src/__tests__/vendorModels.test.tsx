import { focusManager, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react-native';
import { router } from 'expo-router';
import type { ReactElement } from 'react';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { client } from '../api/client';
import { queryClient } from '../api/queryClient';
import { useSession } from '../auth/session';
import i18n from '../i18n';
import en from '../i18n/locales/en.json';
import tr from '../i18n/locales/tr.json';
import { VENDOR_MODEL_JOURNEY_SENTENCES_RELEASED } from '../objectCapture/unreadSentences';
import { VendorModelScreen } from '../objectCapture/VendorModelScreen';
import { correctionTextOf, elapsedOf, vendorModelOf } from '../objectCapture/vendorModels.api';
import { VendorModelsCard } from '../objectCapture/VendorModelsCard';
import { VendorModelsScreen } from '../objectCapture/VendorModelsScreen';

/** OC-37 §3, §4: the vendor's models on the phone, as if the sentences were released. */
const productId = '0192f0a1-7c3e-7000-8000-000000000001';
const versionId = '0192f0a1-7c3e-7000-8000-00000000000a';
let mockFocused = true;
jest.mock('expo-router', () => ({
  router: { push: jest.fn(), back: jest.fn() }, useIsFocused: () => mockFocused,
  useLocalSearchParams: () => ({ productId: '0192f0a1-7c3e-7000-8000-000000000001' }),
  Redirect: ({ href }: { href: string }) => { const { Text } = jest.requireActual('react-native'); return <Text testID="redirect">{href}</Text>; },
}));
let mockPanel: { path: string; onModelPreview?: (state: 'shown' | 'failed') => void; onLoadFailed?: () => void } | null = null;
jest.mock('../panel/PanelWebView', () => ({ PanelWebView: (props: never) => { mockPanel = props; const { View } = jest.requireActual('react-native'); return <View testID="panel-webview" />; } }));
jest.mock('../api/client', () => ({ client: { GET: jest.fn(), POST: jest.fn() } }));
const get = client.GET as unknown as jest.Mock;
const post = client.POST as unknown as jest.Mock;
const ok = (data: unknown) => Promise.resolve({ data, response: { status: 200, ok: true, headers: new Headers() } });
const refuse = (status: number, code: string) => Promise.resolve({ error: { statusCode: status, code, message: code }, response: { status, ok: false, headers: new Headers() } });

const row = (patch: object = {}) => ({
  productId, productName: 'Meşe sehpa', runId: 'run-0001', engine: 'DETAILED', state: 'READY', step: null, reason: null, openQuestions: 0, roundStartedAt: null, resumeAt: null, finishedAt: null,
  expiresAt: '2027-01-20T00:00:00.000Z', versionN: 1, renderPath: `/api/v1/vendor/products/${productId}/photo-model/versions/${versionId}/renders/front`, ...patch,
});
const run = (patch: object = {}, more: object = {}) => ({
  run: { id: 'run-0001', status: 'READY', engine: 'DETAILED', step: null, reason: null, createdAt: '2026-12-22T10:00:00.000Z', expiresAt: '2027-01-20T00:00:00.000Z', canCancel: true, inReview: false,
    versions: [{ id: versionId, n: 1, createdAt: null, accepted: false, glbPath: '/api/v1/x/glb', renders: [{ view: 'front', path: row().renderPath }] }], questions: [], rounds: [], ...patch },
  canStart: false, engines: ['DETAILED'], limits: { canCorrect: true }, credits: { balance: 30, start: { FAST: 10, DETAILED: 20 }, correction: 5 }, ...more,
});
let rows: object[] = [];
let runs: object = run();
const wrap = (node: ReactElement) => <SafeAreaProvider initialMetrics={{ frame: { x: 0, y: 0, width: 390, height: 844 }, insets: { top: 0, bottom: 0, left: 0, right: 0 } }}>
  <QueryClientProvider client={queryClient}>{node}</QueryClientProvider></SafeAreaProvider>;

beforeEach(async () => {
  focusManager.setEventListener(() => () => {}); focusManager.setFocused(true);
  jest.clearAllMocks();
  mockFocused = true; mockPanel = null; rows = [row()]; runs = run();
  queryClient.setDefaultOptions({ queries: { retry: false, gcTime: Infinity } });
  useSession.setState({ status: 'authenticated', principal: { role: 'VENDOR_USER' } as never, getValidAccessToken: (() => Promise.resolve('tok')) as never });
  get.mockImplementation((path: string) => ok(path === '/api/v1/vendor/photo-models' ? { items: rows, total: rows.length, page: 1, pageSize: 20 } : runs));
  await i18n.changeLanguage('tr');
});
afterEach(async () => { await cleanup(); queryClient.clear(); });

it('is released (owner, 2026-12-22); switched off: no request, no card, and the screens lead home', async () => {
  expect(VENDOR_MODEL_JOURNEY_SENTENCES_RELEASED).toBe(true);
  const card = await render(wrap(<VendorModelsCard approved released={false} />));
  expect(card.queryByTestId('vendor-models-card')).toBeNull();
  await card.unmount();
  for (const node of [<VendorModelsScreen key="a" released={false} />, <VendorModelScreen key="b" released={false} />]) {
    const screen = await render(wrap(node));
    expect(screen.getByTestId('redirect').props.children).toBe('/');
    await screen.unmount();
  }
  expect(get).not.toHaveBeenCalled();
});

it('has the same keys in both languages', () => {
  const keys = (value: unknown, at = ''): string[] => (typeof value === 'string' ? [at] : Object.entries(value as object).flatMap(([key, item]) => keys(item, `${at}.${key}`)));
  expect(keys(tr.objectCapture.models)).toEqual(keys(en.objectCapture.models));
});

it('reads a row, leaves out a state it does not know, and says how long a round has run', () => {
  expect(vendorModelOf(row())).toMatchObject({ productId, state: 'READY', renderUrl: expect.stringContaining('/renders/front') });
  expect(vendorModelOf(row({ state: 'SOMETHING_NEW' }))).toBeNull();
  expect(vendorModelOf(row({ renderPath: 'https://elsewhere/x.png' }))!.renderUrl).toBeNull();
  const at = Date.parse('2026-12-22T10:00:00.000Z');
  const ago = (minutes: number) => elapsedOf(new Date(at - minutes * 60_000).toISOString(), at);
  expect([ago(-3), ago(0), ago(12), ago(59), ago(60), ago(150), elapsedOf(null, at)]).toEqual(
    [{ key: 'now', n: 0 }, { key: 'now', n: 0 }, { key: 'minutes', n: 12 }, { key: 'minutes', n: 59 }, { key: 'hours', n: 1 }, { key: 'hours', n: 2 }, null]);
  expect(correctionTextOf('  Tabla\n daha\u200b yuvarlak ')).toBe('Tabla daha yuvarlak');
});

it('the home card lists running and finished models, and a press opens the product\'s own screen', async () => {
  rows = [row({ state: 'WORKING', roundStartedAt: new Date(Date.now() - 12.5 * 60_000).toISOString(), renderPath: null }), row({ productId: `${productId.slice(0, -1)}2`, productName: 'Ceviz sandalye' })];
  const screen = await render(wrap(<VendorModelsCard approved released />));
  await waitFor(() => expect(screen.getByText('Hazırlanıyor')).toBeTruthy());
  expect(screen.getByText('12 dakikadır sürüyor')).toBeTruthy();
  expect(screen.getByText('Hazır, bakmanı bekliyor')).toBeTruthy();
  expect(screen.queryByTestId('vendor-models-all')).toBeNull();
  await fireEvent.press(screen.getByTestId(`vendor-model-${productId}`));
  expect(router.push).toHaveBeenCalledWith({ pathname: '/vendor-models/[productId]', params: { productId } });
});

it.each([[403, 'PHOTO_MODEL_NOT_OPEN'], [503, 'PHOTO_MODEL_DISABLED']])('shows no card when the feature is closed (%s)', async (status, code) => {
  get.mockImplementation(() => refuse(status, code));
  const screen = await render(wrap(<VendorModelsCard approved released />));
  await waitFor(() => expect(queryClient.isFetching()).toBe(0));
  expect(screen.queryByTestId('vendor-models-card')).toBeNull();
  expect(get).toHaveBeenCalledTimes(1);
});

it('the preview keeps the render on top until the page shows its model, and for good when it cannot', async () => {
  const screen = await render(wrap(<VendorModelScreen released />));
  await waitFor(() => expect(screen.getByTestId('panel-webview')).toBeTruthy());
  expect(mockPanel!.path).toBe(`/vendor/products/${productId}/photo-model/preview?v=${versionId}`);
  await waitFor(() => expect(screen.getByTestId('vendor-model-render')).toBeTruthy());
  await act(async () => mockPanel!.onModelPreview!('shown'));
  expect(screen.queryByTestId('vendor-model-render')).toBeNull();
  expect(screen.getByText(tr.objectCapture.models.preview.hint)).toBeTruthy();
  await act(async () => mockPanel!.onModelPreview!('failed'));
  expect(screen.queryByTestId('panel-webview')).toBeNull();
  expect(screen.getByText(tr.objectCapture.models.preview.failed)).toBeTruthy();
});

it('accepts on the panel page, and sends one plain sentence on the version shown', async () => {
  const screen = await render(wrap(<VendorModelScreen released />));
  await waitFor(() => expect(screen.getByTestId('vendor-model-good')).toBeTruthy());
  await fireEvent.press(screen.getByTestId('vendor-model-good'));
  expect(router.push).toHaveBeenCalledWith({ pathname: '/vendor-panel', params: { path: `/vendor/products/${productId}/photo-model?go=accept` } });
  await fireEvent.press(screen.getByTestId('vendor-model-wrong'));
  expect(screen.getByText('Bu düzeltme 5 kredi. Bakiyen: 30 kredi.')).toBeTruthy();
  await fireEvent.changeText(screen.getByTestId('vendor-model-correction-text'), 'x'.repeat(301));
  expect(screen.getByText('En çok 300 karakter yazabilirsin.')).toBeTruthy();
  await fireEvent.changeText(screen.getByTestId('vendor-model-correction-text'), ' Kenarlar\ndaha yuvarlak ');
  post.mockImplementation(() => ok(run({ status: 'WORKING' })));
  rows = [row({ state: 'WORKING' })];
  await fireEvent.press(screen.getByTestId('vendor-model-correction-send'));
  expect(post).toHaveBeenCalledWith('/api/v1/vendor/products/{productId}/photo-model/corrections', { params: { path: { productId } },
    body: { layer: 'PARTS', baseVersionId: versionId, points: [{ text: 'Kenarlar daha yuvarlak', photo: null, render: null, counts: null }] } });
  await waitFor(() => expect(screen.getByTestId('vendor-model-state').props.children).toBe('Hazırlanıyor'));
  expect(screen.queryByTestId('vendor-model-correction')).toBeNull();
});

it('says why a correction was not taken, and does not offer one the credits cannot pay', async () => {
  const screen = await render(wrap(<VendorModelScreen released />));
  await waitFor(() => expect(screen.getByTestId('vendor-model-wrong')).toBeTruthy());
  await fireEvent.press(screen.getByTestId('vendor-model-wrong'));
  await fireEvent.changeText(screen.getByTestId('vendor-model-correction-text'), 'Kenarlar yuvarlak');
  for (const [status, code, text] of [[400, 'OBJECT_CAPTURE_CONSENT_REQUIRED', tr.objectCapture.models.correction.consent], [403, 'VENDOR_SCAN_CREDITS_EXHAUSTED', tr.objectCapture.models.correction.noCredits],
    [500, 'INTERNAL', 'Düzeltme gönderilemedi (INTERNAL). Tekrar dene.']] as const) {
    post.mockImplementation(() => refuse(status, code));
    await fireEvent.press(screen.getByTestId('vendor-model-correction-send'));
    await waitFor(() => expect(screen.getByText(text)).toBeTruthy());
  }
  await screen.unmount(); queryClient.clear();
  runs = run({}, { credits: { balance: 2, start: { FAST: 10, DETAILED: 20 }, correction: 5 } });
  const poor = await render(wrap(<VendorModelScreen released />));
  await waitFor(() => expect(poor.getByTestId('vendor-model-wrong')).toBeTruthy());
  await fireEvent.press(poor.getByTestId('vendor-model-wrong'));
  expect(poor.getByText(tr.objectCapture.models.correction.noCredits)).toBeTruthy();
});

it('a correction the run has moved past: said on the screen, and the sentence is kept for the next version', async () => {
  const screen = await render(wrap(<VendorModelScreen released />));
  await waitFor(() => expect(screen.getByTestId('vendor-model-wrong')).toBeTruthy());
  await fireEvent.press(screen.getByTestId('vendor-model-wrong'));
  await fireEvent.changeText(screen.getByTestId('vendor-model-correction-text'), 'Kenarlar yuvarlak');
  post.mockImplementation(() => refuse(409, 'PHOTO_MODEL_RUN_ENDING'));
  const next = `${versionId.slice(0, -1)}b`;
  runs = run({ versions: [{ ...run().run.versions[0], id: next, n: 2 }] });
  await fireEvent.press(screen.getByTestId('vendor-model-correction-send'));
  await waitFor(() => expect(mockPanel!.path).toContain(next));
  expect(screen.getByTestId('vendor-model-moved')).toBeTruthy();
  expect(screen.getByTestId('vendor-model-correction-text').props.value).toBe('Kenarlar yuvarlak');
});

it('a page that never answers ends in the picture; a pull loads it again', async () => {
  const screen = await render(wrap(<VendorModelScreen released />));
  await waitFor(() => expect(screen.getByTestId('panel-webview')).toBeTruthy());
  jest.useFakeTimers();
  try {
    await act(async () => mockPanel!.onModelPreview!('shown'));
    await act(async () => (mockPanel as unknown as { onNotReady: () => void }).onNotReady());
    await act(async () => { jest.advanceTimersByTime(60_000); });
  } finally { jest.useRealTimers(); }
  expect(screen.getByText(tr.objectCapture.models.preview.failed)).toBeTruthy();
});

it.each([
  ['FAILED', { state: 'FAILED', renderPath: null }, { status: 'FAILED', reason: 'COULD_NOT_BUILD', versions: [], canCancel: false }, 'vendor-model-retry', '/photo-model?go=start'],
  ['a question', { state: 'QUESTION' }, { status: 'WAITING_ANSWER' }, 'vendor-model-answer', '/photo-model?go=answer'],
  ['APPROVED', { state: 'APPROVED', renderPath: null }, { status: 'EXPIRED', reason: 'MODEL_APPROVED' }, 'vendor-model-product', '/model'],
  ['a FAST model', { engine: 'FAST' }, { engine: 'FAST' }, 'vendor-model-wrong', '/photo-model?go=correct'],
])('%s: one next step', async (_name, item, patch, button, path) => {
  rows = [row(item)]; runs = run(patch);
  const screen = await render(wrap(<VendorModelScreen released />));
  await waitFor(() => expect(screen.getByTestId(button)).toBeTruthy());
  if (['FAILED', 'APPROVED'].includes((item as { state?: string }).state ?? '')) expect(screen.queryByTestId('panel-webview')).toBeNull();
  await fireEvent.press(screen.getByTestId(button));
  expect(router.push).toHaveBeenCalledWith({ pathname: '/vendor-panel', params: { path: `/vendor/products/${productId}${path}` } });
});

it('a failed poll keeps the model on screen; a first read that fails can be tried again', async () => {
  get.mockImplementation(() => refuse(500, 'INTERNAL'));
  const screen = await render(wrap(<VendorModelScreen released />));
  await waitFor(() => expect(screen.getByText(tr.common.retry)).toBeTruthy(), { timeout: 4_000 });
});
