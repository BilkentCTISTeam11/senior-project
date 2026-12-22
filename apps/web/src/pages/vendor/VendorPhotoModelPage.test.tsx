// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { i18n as I18n } from 'i18next';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { I18nextProvider } from 'react-i18next';
import { MemoryRouter, Route, Routes } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type * as Client from '../../api/client';
import { ApiError } from '../../api/client';
import { useAuthStore } from '../../auth/auth.store';
import { captureTestI18n } from '../../components/capture/captureTestI18n';
import en from '../../i18n/locales/en.json';
import { VendorPhotoModelPage } from './VendorPhotoModelPage';

const mocks = vi.hoisted(() => ({ api: vi.fn(), apiBlob: vi.fn() }));
vi.mock('../../api/client', async (original) => ({ ...(await original<typeof Client>()), api: mocks.api, apiBlob: mocks.apiBlob }));
vi.mock('../../components/catalog/ModelCanvas', () => ({ default: () => null }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const P = '22222222-2222-4222-8222-222222222222';
const V = '55555555-5555-4555-8555-555555555555';
const EN = en.vendorPhotoModel;
const base = `/api/v1/vendor/products/${P}/photo-model/versions/${V}`;

type Answer = unknown | ApiError | (() => unknown);
let answers: Record<string, Answer>;
let posts: { path: string; body: unknown }[];

const product = (extra: Record<string, unknown> = {}) => ({ id: P, name: 'Rattan chair', kind: 'OBJECT', width: 0.56, depth: 0.6, height: 0.82, ...extra });
const policy = (extra: Record<string, unknown> = {}) => ({ enabled: true, grantable: true, latest: 2, required: 1, ...extra });
const me = (extra: Record<string, unknown> = {}) => ({
  id: 'u1', consents: [{ type: 'OBJECT_CAPTURE', grantedAt: '2026-11-10T00:00:00.000Z', withdrawnAt: null, textVersion: 2 }], objectCaptureConsent: policy(), ...extra,
});
const completeSet = (extra: Record<string, unknown> = {}) => ({
  photoSet: {
    id: 'set-1', createdAt: '2026-11-15T09:00:00.000Z', expiresAt: '2026-12-15T09:00:00.000Z', frontIndex: 0,
    photos: ['FRONT', 'DIAGONAL_LEFT', 'SIDE'].map((slot, index) => ({ index, slot, width: 2048, height: 1536 })), missing: [], maxPhotos: 12, ...extra,
  },
});
const readyRun = (extra: Record<string, unknown> = {}) => ({
  id: 'run-1', status: 'READY', step: null, reason: null, resumeAt: null, createdAt: '2026-11-15T09:00:00.000Z', finishedAt: null, expiresAt: '2026-12-15T09:00:00.000Z',
  filesPurged: false, canCancel: true,
  versions: [{
    id: V, n: 1, origin: 'FIRST', layer: null, createdAt: '2026-11-15T09:05:00.000Z', band: 'NEEDS_WORK',
    checks: [{ code: 'PARTS_INTERSECT', layer: 'structure', level: 'FAIL', question: true, reshoot: false, action: 'ANSWER' }, { code: 'DETAIL_UNCHECKED', layer: 'detail', level: 'NOT_CHECKED', question: false, reshoot: false, action: 'NONE' }],
    uncheckedLayers: ['detail'],
    renders: ['front', 'front_left', 'front_right', 'left', 'top_front', 'back_left'].map((view) => ({ view, path: `${base}/renders/${view}` })),
    glbPath: `${base}/glb`, accepted: false,
  }],
  questions: [{ id: 'q1', versionId: V, source: 'CHECK', code: 'PARTS_INTERSECT', kind: 'YES_NO', options: [], photoIndex: null, text: null, params: { count: 2 } }],
  ...extra,
});

let i18n: I18n;
let root: Root;
let host: HTMLDivElement;
let client: QueryClient;
const body = () => host.textContent ?? '';
const button = (name: string) => [...host.querySelectorAll('button')].find((b) => b.textContent === name) as HTMLButtonElement | undefined;
const flush = () => act(async () => { for (let i = 0; i < 4; i += 1) await new Promise((resolve) => setTimeout(resolve, 0)); });
const error = (statusCode: number, code: string, details?: unknown) => new ApiError({ statusCode, code, message: code, details });

const mount = async () => {
  await act(async () => root.render(
    <QueryClientProvider client={client}>
      <I18nextProvider i18n={i18n}>
        <MemoryRouter initialEntries={[`/vendor/products/${P}/photo-model`]}>
          <Routes>
            <Route path="/vendor/products/:id/photo-model" element={<VendorPhotoModelPage />} />
          </Routes>
        </MemoryRouter>
      </I18nextProvider>
    </QueryClientProvider>,
  ));
  await flush();
};

beforeEach(async () => {
  i18n = await captureTestI18n({ lng: 'en' });
  posts = [];
  answers = {
    [`/vendor/products/${P}`]: product(),
    [`/vendor/products/${P}/photo-model`]: { run: null, roundsLeft: 6, canStart: true },
    [`/vendor/products/${P}/photo-set`]: completeSet(),
    '/users/me': me(),
  };
  mocks.api.mockReset();
  mocks.api.mockImplementation(async (path: string, options?: { method?: string; body?: unknown }) => {
    const key = options?.method === 'POST' ? `POST ${path}` : path;
    if (options?.method === 'POST') posts.push({ path, body: options.body });
    const answer = answers[key];
    if (answer === undefined) throw error(404, 'NOT_FOUND');
    if (answer instanceof ApiError) throw answer;
    return typeof answer === 'function' ? (answer as () => unknown)() : answer;
  });
  mocks.apiBlob.mockReset();
  mocks.apiBlob.mockImplementation(async () => new Blob(['png'], { type: 'image/png' }));
  vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: vi.fn(() => 'blob:test/1'), revokeObjectURL: vi.fn() }));
  useAuthStore.setState({ accessToken: 'token', principal: { sub: 'u1' } as never });
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  client.clear();
  useAuthStore.setState({ accessToken: null, principal: null });
  vi.unstubAllGlobals();
});

describe('VendorPhotoModelPage: the feature is hidden where the server does not open it', () => {
  it.each([[403, 'PHOTO_MODEL_NOT_OPEN'], [503, 'PHOTO_MODEL_UNAVAILABLE']])('the run\'s read answers %i %s: one calm sentence, nothing else, and the set is not asked', async (status, code) => {
    answers[`/vendor/products/${P}/photo-model`] = error(status, code);
    await mount();
    expect(host.querySelector('[data-testid="photo-model-closed"]')!.textContent).toContain(EN.closed);
    expect(host.querySelector('[role="alert"]')).toBeNull();
    expect(host.querySelector('[data-testid="photo-slots"], [data-testid="photo-model-run"], [data-testid="photo-consent"]')).toBeNull();
    expect(mocks.api.mock.calls.map(([path]) => path)).not.toContain(`/vendor/products/${P}/photo-set`);
  });

  it('the set\'s read is the one that learns it: closed as well, not an error', async () => {
    answers[`/vendor/products/${P}/photo-set`] = error(403, 'PHOTO_MODEL_NOT_OPEN');
    await mount();
    expect(host.querySelector('[data-testid="photo-model-closed"]')).not.toBeNull();
    expect(host.querySelector('[role="alert"]')).toBeNull();
  });

  it('another failure of the first read is an error with a retry, never a blank page', async () => {
    // A 4xx is not retried by the hook (a 5xx is, once, after a second).
    answers[`/vendor/products/${P}/photo-model`] = error(404, 'NOT_FOUND');
    await mount();
    expect(host.querySelector('[role="alert"]')!.textContent).toContain(EN.errors.NOT_FOUND);
    expect(button(en.common.retry)).toBeDefined();
  });
});

describe('VendorPhotoModelPage: consent, size and the start', () => {
  it('everything there: the size in cm with its link, the consent given, and "Build my model" starts by POST', async () => {
    answers[`POST /vendor/products/${P}/photo-model`] = {};
    await mount();
    const size = host.querySelector('[data-testid="photo-model-size"]')!;
    expect(size.textContent).toContain('Width 56 cm · Depth 60 cm · Height 82 cm');
    expect(size.querySelector('a')!.getAttribute('href')).toBe(`/vendor/products/${P}`);
    expect(host.querySelector('[data-testid="photo-consent"]')!.getAttribute('data-consent-state')).toBe('granted');
    const start = button(EN.start.button)!;
    expect(start.disabled).toBe(false);
    expect(posts).toEqual([]);
    await act(async () => start.click());
    await flush();
    expect(posts).toEqual([{ path: `/vendor/products/${P}/photo-model`, body: {} }]);
  });

  it('the start is disabled and lists why until photos, consent and size are there', async () => {
    answers[`/vendor/products/${P}`] = product({ width: null });
    answers[`/vendor/products/${P}/photo-set`] = { photoSet: null };
    answers['/users/me'] = me({ consents: [] });
    await mount();
    const start = button(EN.start.button)!;
    expect(start.disabled).toBe(true);
    const needs = [...host.querySelectorAll('[data-testid="photo-model-start"] li')].map((li) => li.textContent);
    expect(needs).toEqual([EN.start.need.photos, EN.start.need.consent, EN.start.need.size]);
    expect(start.getAttribute('aria-describedby')).toBe('photo-model-needs');
    expect(host.querySelector('[data-testid="photo-model-size"]')!.textContent).toContain(EN.size.missing);
    // The consent is asked for, with the legal text.
    expect(host.querySelector('[data-testid="photo-consent"]')!.getAttribute('data-consent-state')).toBe('ask');
    expect(host.querySelector('[data-testid="photo-consent-text"]')).not.toBeNull();
  });

  it('a set with a missing view: that view is named among the reasons', async () => {
    answers[`/vendor/products/${P}/photo-set`] = completeSet({ photos: [{ index: 0, slot: 'FRONT', width: 1, height: 1 }], missing: [['DIAGONAL_LEFT', 'DIAGONAL_RIGHT'], ['SIDE']] });
    await mount();
    expect(body()).toContain('Add a photo of the missing view: Front left diagonal / Front right diagonal; Side.');
  });

  it.each([
    ['unreleased', policy({ latest: 1 }), EN.consent.unreleased],
    ['unreleased', policy({ grantable: false }), EN.consent.unreleased],
    ['off', policy({ enabled: false }), EN.consent.off],
  ] as const)('consent %s: not available yet, no error, no upload and no start', async (state, objectCaptureConsent, sentence) => {
    answers['/users/me'] = me({ consents: [], objectCaptureConsent });
    await mount();
    expect(host.querySelector('[data-testid="photo-consent"]')!.getAttribute('data-consent-state')).toBe(state);
    expect(body()).toContain(sentence);
    expect(host.querySelector('[role="alert"]')).toBeNull();
    expect(host.querySelector('[data-testid="photo-slots"]')).toBeNull();
    expect(host.querySelector('[data-testid="photo-model-start"]')).toBeNull();
  });

  it('a start refused by the throttle (429 with Retry-After): its sentence, and the button waits that long', async () => {
    answers[`POST /vendor/products/${P}/photo-model`] = new ApiError({ statusCode: 429, code: 'ThrottlerException', message: 'x' }, { retryAfterSeconds: 30 });
    await mount();
    await act(async () => button(EN.start.button)!.click());
    await flush();
    expect(host.querySelector('[data-testid="photo-model-start"] [role="alert"]')!.textContent).toBe('Too many attempts. Try again in 30 seconds.');
    expect(button(EN.start.button)!.disabled).toBe(true);
  });

  it('the server says on a start that the text is unreleased: the page shows "not available yet", not an error', async () => {
    answers[`POST /vendor/products/${P}/photo-model`] = error(503, 'PHOTO_MODEL_CONSENT_TEXT_UNRELEASED');
    answers['/users/me'] = me({ consents: [{ type: 'OBJECT_CAPTURE', grantedAt: 'x', withdrawnAt: null, textVersion: 1 }] });
    // A grant of version 1 asks; grant it through the step, then start.
    answers['POST /vendor/consents/object-capture/grant'] = error(503, 'PHOTO_MODEL_CONSENT_TEXT_UNRELEASED');
    await mount();
    await act(async () => host.querySelector<HTMLInputElement>('[data-testid="photo-consent"] input[type="checkbox"]')!.click());
    await act(async () => button(EN.consent.grant)!.click());
    await flush();
    expect(host.querySelector('[data-testid="photo-consent"]')!.getAttribute('data-consent-state')).toBe('unreleased');
    expect(host.querySelector('[role="alert"]')).toBeNull();
    expect(host.querySelector('[data-testid="photo-slots"]')).toBeNull();
  });

  it.each([
    [409, 'PHOTO_MODEL_PREVIOUS_RUN_ENDING', { retryAt: '2026-11-15T10:20:00.000Z' }, /^The product's previous model run is still closing\. Try again after \D*\d.*20/],
    [400, 'PHOTO_SLOTS_MISSING', { missing: [['SIDE']] }, /Side/],
    [400, 'PRODUCT_SIZE_REQUIRED', undefined, EN.errors.PRODUCT_SIZE_REQUIRED],
    [409, 'PHOTO_MODEL_RUN_EXISTS', undefined, EN.errors.PHOTO_MODEL_RUN_EXISTS],
    [409, 'PHOTO_MODEL_DAY_LIMIT', undefined, EN.errors.PHOTO_MODEL_DAY_LIMIT],
    [503, 'PHOTO_MODEL_UNAVAILABLE', undefined, EN.errors.PHOTO_MODEL_UNAVAILABLE],
    [409, 'PHOTO_MODEL_PRODUCT_LIMIT', undefined, EN.errors.PHOTO_MODEL_PRODUCT_LIMIT],
    [503, 'PHOTO_MODEL_PAUSED', undefined, EN.errors.PHOTO_MODEL_PAUSED],
  ] as const)('a refused start (%i %s) says why in its own sentence', async (status, code, details, expected) => {
    answers[`POST /vendor/products/${P}/photo-model`] = error(status, code, details);
    await mount();
    await act(async () => button(EN.start.button)!.click());
    await flush();
    const alert = host.querySelector('[data-testid="photo-model-start"] [role="alert"]')!;
    if (typeof expected === 'string') expect(alert.textContent).toBe(expected);
    else expect(alert.textContent).toMatch(expected);
    expect(alert.textContent).not.toContain(code);
  });
});

describe('VendorPhotoModelPage: the run', () => {
  it('a ready run: its status, the files\' date, the first version with its band, checks, questions and the accept step (no "coming" line)', async () => {
    answers[`/vendor/products/${P}/photo-model`] = { run: readyRun(), roundsLeft: 6, canStart: false };
    await mount();
    expect(host.querySelector('[data-testid="photo-model-run"]')!.getAttribute('data-run-status')).toBe('READY');
    expect(host.querySelector('[data-testid="photo-model-expires"]')).not.toBeNull();
    expect(host.querySelector('[data-testid="photo-model-start"]')).toBeNull();
    const version = host.querySelector('[data-testid="photo-model-version"]')!;
    expect(version.querySelector('[data-capture-band]')!.textContent).toBe('Needs work');
    expect(version.textContent).toContain(`${EN.version.checks.FAIL.PARTS_INTERSECT}${EN.version.checks.action.ANSWER}`);
    expect(version.textContent).toContain(EN.version.questions.CHECK.PARTS_INTERSECT);
    expect(version.querySelector('[data-testid="photo-model-soon"]')).toBeNull();
    expect(version.querySelector('[data-testid="photo-model-accept"]')!.getAttribute('data-accept-open')).toBe('false');
    // The shown render was fetched through the API with the token, as a blob.
    expect(mocks.apiBlob.mock.calls.map(([path]) => path)).toContain(`/vendor/products/${P}/photo-model/versions/${V}/renders/front`);
  });

  it('a working run while the photos are in use: the step, the cancel, and adding photos refused with its reason', async () => {
    answers[`/vendor/products/${P}/photo-model`] = { run: readyRun({ status: 'WORKING', step: 'BUILDING', versions: [], questions: [] }), roundsLeft: 6, canStart: false };
    await mount();
    expect(host.querySelector('[data-run-step]')!.textContent).toBe(EN.run.step.BUILDING);
    expect(button(EN.run.cancel)).toBeDefined();
    expect(host.querySelector('[data-testid="photo-upload-reason"]')!.textContent).toBe(EN.slots.appendBlocked.WORKING);
    expect(host.querySelector('[data-testid="photo-model-version"]')).toBeNull();
  });

  it('cancel asks first, then POSTs the cancel route', async () => {
    answers[`/vendor/products/${P}/photo-model`] = { run: readyRun(), roundsLeft: 6, canStart: false };
    answers[`POST /vendor/products/${P}/photo-model/cancel`] = {};
    await mount();
    await act(async () => button(EN.run.cancel)!.click());
    expect(posts).toEqual([]);
    await act(async () => button(EN.run.cancelConfirm)!.click());
    await flush();
    expect(posts).toEqual([{ path: `/vendor/products/${P}/photo-model/cancel`, body: {} }]);
  });

  it('an ended run: why, no version, and the start offered again', async () => {
    answers[`/vendor/products/${P}/photo-model`] = { run: readyRun({ status: 'CANCELLED', reason: 'PHOTOS_REPLACED', canCancel: false, filesPurged: true }), roundsLeft: 6, canStart: true };
    await mount();
    expect(host.querySelector('[data-testid="photo-model-ended"]')!.textContent).toBe(`${EN.run.CANCELLED}${EN.run.reason.PHOTOS_REPLACED}`);
    expect(host.querySelector('[data-testid="photo-model-version"]')).toBeNull();
    expect(button(EN.start.button)).toBeDefined();
  });

  it('OC-00 rule 12 end to end: a poisoned run and set through the real hooks put none of it on the page', async () => {
    const extra = { score: 87.5, layoutScore: 71, cost: 1.42, costUsd: '1.42 USD', model: 'claude-fable-5-2', draft: { parts: ['SECRET_PART'] }, buildReport: { tris: 41234 }, promptVersion: 'pm-v3', operationId: 'pm-run-1', failureCode: 'AI_MAX_TOKENS' };
    const run = readyRun({ ...extra });
    run.versions = run.versions.map((version) => ({ ...version, ...extra, checks: version.checks.map((row) => ({ ...row, ...extra, detail: { parts: ['SECRET_PART'], depthMm: 14.9 } })) }));
    run.questions = run.questions.map((question) => ({ ...question, ...extra, text: 'SECRET_CHECK_TEXT' as never, params: { count: 2, part: 'SECRET_PART' } as never }));
    answers[`/vendor/products/${P}/photo-model`] = { run, roundsLeft: 6, canStart: false, ...extra };
    answers[`/vendor/products/${P}/photo-set`] = completeSet({ ...extra, uploadedById: 'SECRET_USER', frames: ['evidence/SECRET_KEY/00.jpg'] });
    await mount();
    const html = host.innerHTML.toLowerCase();
    for (const leak of ['87.5', '1.42', 'usd', 'claude', 'fable', 'secret', '41234', 'pm-v3', 'pm-run-1', 'ai_max_tokens', '14.9', 'score', 'cost', 'draft', 'prompt', 'evidence/']) {
      expect(html, leak).not.toContain(leak);
    }
    expect(host.querySelector('[data-capture-band]')!.textContent).toBe('Needs work');
  });

  it('a failed poll after the page has loaded keeps the page and says the status cannot be updated', async () => {
    answers[`/vendor/products/${P}/photo-model`] = { run: readyRun(), roundsLeft: 6, canStart: false };
    await mount();
    answers[`/vendor/products/${P}/photo-model`] = error(500, 'ERROR');
    await act(async () => { await client.refetchQueries({ queryKey: ['vendor', 'products', P, 'photo-model'] }); });
    await flush();
    expect(body()).toContain(EN.refreshFailed);
    expect(host.querySelector('[data-testid="photo-model-version"]')).not.toBeNull();
  });

  it('a missing text never prints a key', async () => {
    i18n = await captureTestI18n({ lng: 'en', missing: ['vendorPhotoModel.subtitle', 'vendorPhotoModel.size.note', 'vendorPhotoModel.run.title', 'vendorPhotoModel.start.intro', 'vendorPhotoModel.consent.title'] });
    await mount();
    expect(host.innerHTML).not.toMatch(/vendorPhotoModel\.|captureAdvice\./);
  });
});
