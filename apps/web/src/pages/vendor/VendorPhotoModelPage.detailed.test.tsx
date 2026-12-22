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
import tr from '../../i18n/locales/tr.json';
import { DETAILED_ENGINE_SENTENCES_RELEASED } from '../../lib/unreadSentences';
import { photoModelOf, startBodyOf, startHintOf } from '../../vendor/photoModel.api';
import { engineChoiceOf, PhotoModelRunCard } from './photoModel/PhotoModelRunCard';
import { photoModelErrorText, photoModelText } from './photoModel/photoModelText';
import { revisionInput } from './photoModel/PhotoModelReviseForm';
import { VendorPhotoModelPage } from './VendorPhotoModelPage';

/**
 * OC-17 part A6 (spec §9): the web vendor panel for the DETAILED engine. The engine choice on the start, GLB-first, the
 * revision box (one sentence, layer PARTS, nothing else), the DETAILED working line, the FAST-only controls hidden, the
 * owner's nine sentences word for word, and the new refusal codes read with existing lines. FAST stays as it was.
 */
const mocks = vi.hoisted(() => ({ api: vi.fn(), apiBlob: vi.fn() }));
vi.mock('../../api/client', async (original) => ({ ...(await original<typeof Client>()), api: mocks.api, apiBlob: mocks.apiBlob }));
vi.mock('../../components/catalog/ModelCanvas', () => ({ default: ({ url }: { url: string }) => <div data-testid="model-canvas" data-url={url} /> }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const P = '22222222-2222-4222-8222-222222222222';
const V = '55555555-5555-4555-8555-555555555555';
const EN = en.vendorPhotoModel;
const TR = tr.vendorPhotoModel;
const base = `/api/v1/vendor/products/${P}/photo-model/versions/${V}`;
const MODEL = `/vendor/products/${P}/photo-model`;

/** The owner's sentences of 2026-12-13, word for word (spec §9). */
const OWNER = {
  tr: {
    'engine.title': 'Model türü', 'engine.fast': 'Hızlı', 'engine.fastHint': 'Birkaç dakikada, sade çizgilerle.', 'engine.detailed': 'Detaylı',
    'engine.detailedHint': 'Biraz daha uzun sürer; oyma, kavis ve profilleri de çizer.', 'revise.label': 'Neyi değiştirelim?',
    'revise.placeholder': 'Örnek: Tabla kenarları daha yuvarlak olmalı.', 'revise.send': 'Düzeltmeyi gönder',
    'working.detailed': 'Detaylı model hazırlanıyor. Bitince burada görünecek.',
    'version.preview.show3d': "3D'yi göster",
    'errors.VENDOR_SCAN_CREDITS_EXHAUSTED': 'Kredin bitti. Yeni kredi için bizimle iletişime geç.',
    'errors.PHOTO_MODEL_ENGINE_UNAVAILABLE': 'Detaylı model şu an hazırlanamıyor. Hızlı modeli seçebilirsin.',
  },
  en: {
    'engine.title': 'Model type', 'engine.fast': 'Fast', 'engine.fastHint': 'Ready in a few minutes, with simple lines.', 'engine.detailed': 'Detailed',
    'engine.detailedHint': 'Takes a little longer; also draws carvings, curves and profiles.', 'revise.label': 'What should we change?',
    'revise.placeholder': "Example: The top's edges should be rounder.", 'revise.send': 'Send the change',
    'working.detailed': 'The detailed model is being made. It will appear here when ready.',
    'version.preview.show3d': 'Show 3D',
    'errors.VENDOR_SCAN_CREDITS_EXHAUSTED': 'Your credits are used up. Contact us for new credits.',
    'errors.PHOTO_MODEL_ENGINE_UNAVAILABLE': "The detailed model can't be made right now. You can choose the fast model.",
  },
} as const;

type Answer = unknown | ApiError | (() => unknown);
let answers: Record<string, Answer>;
let posts: { path: string; body: unknown }[];

const product = () => ({ id: P, name: 'Oak table', kind: 'OBJECT', width: 1.2, depth: 0.8, height: 0.75 });
const me = () => ({
  id: 'u1', consents: [{ type: 'OBJECT_CAPTURE', grantedAt: '2026-11-10T00:00:00.000Z', withdrawnAt: null, textVersion: 2 }],
  objectCaptureConsent: { enabled: true, grantable: true, latest: 2, required: 1 },
});
const completeSet = () => ({
  photoSet: {
    id: 'set-1', createdAt: '2026-11-15T09:00:00.000Z', expiresAt: '2026-12-15T09:00:00.000Z', frontIndex: 0,
    photos: ['FRONT', 'DIAGONAL_LEFT', 'SIDE'].map((slot, index) => ({ index, slot, width: 2048, height: 1536 })), missing: [], maxPhotos: 12,
  },
});
const limits = (extra: Record<string, unknown> = {}) => ({ roundsLeft: 4, allowance: 'AVAILABLE', reached: null, whenReached: [], canCorrect: true, layers: ['PARTS', 'SURFACE', 'FRAME'], ...extra });
const version = (engine: 'FAST' | 'DETAILED') => ({
  id: V, n: 1, engine, origin: 'FIRST', layer: null, createdAt: '2026-11-15T09:05:00.000Z', band: 'NEEDS_WORK',
  checks: [{ code: 'PARTS_INTERSECT', layer: 'structure', level: 'FAIL', question: true, reshoot: false, action: 'ANSWER' }],
  uncheckedLayers: [],
  renders: ['front', 'front_left', 'front_right', 'left', 'top_front', 'back_left'].map((view) => ({ view, path: `${base}/renders/${view}` })),
  glbPath: `${base}/glb`, accepted: false,
});
const run = (engine: 'FAST' | 'DETAILED', extra: Record<string, unknown> = {}) => ({
  id: 'run-1', status: 'READY', engine, step: null, reason: null, resumeAt: null, createdAt: '2026-11-15T09:00:00.000Z', finishedAt: null, expiresAt: '2026-12-15T09:00:00.000Z',
  filesPurged: false, canCancel: true, versions: [version(engine)],
  // A question a DETAILED run never has: the panel still shows nothing of it there (the answers are FAST-only).
  questions: [{ id: 'q1', versionId: V, source: 'CHECK', code: 'PARTS_INTERSECT', kind: 'YES_NO', options: [], photoIndex: null, text: null, params: { count: 2 } }],
  rounds: [],
  ...extra,
});
const view = (engine: 'FAST' | 'DETAILED', extra: Record<string, unknown> = {}) => ({ run: run(engine, extra), engines: ['DETAILED', 'FAST'], roundsLeft: 4, canStart: false, limits: limits() });

let i18n: I18n;
let root: Root;
let host: HTMLDivElement;
let client: QueryClient;
const q = (selector: string) => host.querySelector(selector);
const button = (name: string) => [...host.querySelectorAll('button')].find((b) => b.textContent === name) as HTMLButtonElement | undefined;
const flush = () => act(async () => { for (let i = 0; i < 5; i += 1) await new Promise((resolve) => setTimeout(resolve, 0)); });
const click = async (element: Element | null | undefined) => { await act(async () => (element as HTMLElement).click()); await flush(); };
const error = (statusCode: number, code: string) => new ApiError({ statusCode, code, message: code });
const type = (element: Element | null, value: string) =>
  act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(element, value);
    element!.dispatchEvent(new Event('input', { bubbles: true }));
  });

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
    [MODEL]: { run: null, engines: ['DETAILED', 'FAST'], roundsLeft: 6, canStart: true },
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
  mocks.apiBlob.mockImplementation(async () => new Blob(['glb'], { type: 'model/gltf-binary' }));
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

describe('the owner\'s DETAILED sentences (2026-12-13 and 2026-12-14), released and word for word', () => {
  it('are released, and tr and en hold them exactly', () => {
    expect(DETAILED_ENGINE_SENTENCES_RELEASED).toBe(true);
    for (const [lang, tree] of [['tr', TR], ['en', EN]] as const) {
      for (const [key, sentence] of Object.entries(OWNER[lang])) {
        const found = key.split('.').reduce<unknown>((node, part) => (node as Record<string, unknown>)[part], tree);
        expect(found, `${lang} ${key}`).toBe(sentence);
      }
    }
  });
});

describe('the start: the engine choice', () => {
  it('both engines offered: two radio cards with their sentences, DETAILED (engines[0]) chosen; the start sends it', async () => {
    answers[`POST ${MODEL}`] = {};
    await mount();
    const choice = q('[data-testid="photo-model-engine"]')!;
    expect(choice.querySelector('legend')!.textContent).toBe(EN.engine.title);
    expect([...choice.querySelectorAll('label')].map((label) => [label.getAttribute('data-engine'), label.textContent])).toEqual([
      ['DETAILED', `${EN.engine.detailed}${EN.wait.detailedHint}`],
      ['FAST', `${EN.engine.fast}${EN.engine.fastHint}`],
    ]);
    expect((choice.querySelector('input[value="DETAILED"]') as HTMLInputElement).checked).toBe(true);
    await click(button(EN.start.button));
    expect(posts).toEqual([{ path: MODEL, body: { engine: 'DETAILED' } }]);
  });

  it('the vendor picks Fast: the start sends FAST', async () => {
    answers[`POST ${MODEL}`] = {};
    await mount();
    await click(q('[data-testid="photo-model-engine"] input[value="FAST"]'));
    expect((q('input[value="FAST"]') as HTMLInputElement).checked).toBe(true);
    await click(button(EN.start.button));
    expect(posts).toEqual([{ path: MODEL, body: { engine: 'FAST' } }]);
  });

  it.each([[['FAST']], [undefined]])('engines %j: no choice, and the start body stays {} (FAST unchanged)', async (engines) => {
    answers[MODEL] = { run: null, ...(engines ? { engines } : {}), roundsLeft: 6, canStart: true };
    answers[`POST ${MODEL}`] = {};
    await mount();
    expect(q('[data-testid="photo-model-engine"]')).toBeNull();
    await click(button(EN.start.button));
    expect(posts).toEqual([{ path: MODEL, body: {} }]);
  });

  it('a pick the server no longer offers falls back to engines[0]; the parser keeps known engines only', () => {
    expect(engineChoiceOf(['DETAILED', 'FAST'], null)).toBe('DETAILED');
    expect(engineChoiceOf(['DETAILED', 'FAST'], 'FAST')).toBe('FAST');
    expect(engineChoiceOf(['FAST'], 'DETAILED')).toBeNull();
    expect(photoModelOf({ engines: ['TURBO', 'FAST', 'DETAILED', 'FAST'] }).engines).toEqual(['FAST', 'DETAILED']);
    expect(photoModelOf({ engines: 'DETAILED' }).engines).toEqual(['FAST']);
    expect(startBodyOf(null)).toEqual({});
    expect(startBodyOf('DETAILED')).toEqual({ engine: 'DETAILED' });
  });

  it('in Turkish the choice reads the owner\'s Turkish sentences', async () => {
    await i18n.changeLanguage('tr');
    await act(async () => root.render(
      <I18nextProvider i18n={i18n}>
        <PhotoModelRunCard state={photoModelOf({ run: null, engines: ['DETAILED', 'FAST'], canStart: true })} needs={[]} starting={false} startError={null} onStart={() => {}} cancelling={false} cancelError={null} onCancel={() => {}} />
      </I18nextProvider>,
    ));
    const choice = q('[data-testid="photo-model-engine"]')!;
    expect(choice.textContent).toBe(`${OWNER.tr['engine.title']}${OWNER.tr['engine.detailed']}10–30 dakika sürer; oyma, kavis ve profilleri de çizer.${OWNER.tr['engine.fast']}${OWNER.tr['engine.fastHint']}`);
  });
});

describe('a DETAILED run', () => {
  it('while it works: the DETAILED working line (a FAST run keeps its own)', async () => {
    answers[MODEL] = view('DETAILED', { status: 'WORKING', step: 'DRAFTING', versions: [], questions: [] });
    await mount();
    expect(q('[data-testid="photo-model-working"]')!.textContent).toContain(EN.working.detailed);
    expect(q('[data-testid="photo-model-working"]')!.textContent).not.toContain(EN.run.working);
  });

  it('a FAST run that works keeps "Your model is being built."', async () => {
    answers[MODEL] = view('FAST', { status: 'WORKING', step: 'DRAFTING', versions: [], questions: [] });
    await mount();
    expect(q('[data-testid="photo-model-working"]')!.textContent).toContain(EN.run.working);
    expect(q('[data-testid="photo-model-working"]')!.textContent).not.toContain(EN.working.detailed);
  });

  it('GLB-first: the 3D view is open above the renders and its file fetched at once; the six renders stay', async () => {
    answers[MODEL] = view('DETAILED');
    await mount();
    const card = q('[data-testid="photo-model-version"]')!;
    const preview = card.querySelector('[data-testid="photo-model-preview"]')!;
    const compare = card.querySelector('[data-testid="photo-model-compare"]') ?? card.querySelector('[role="radiogroup"]')!;
    expect(preview.compareDocumentPosition(compare) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(mocks.apiBlob.mock.calls.map(([path]) => path)).toContain(`/vendor/products/${P}/photo-model/versions/${V}/glb`);
    expect(card.querySelector('[data-testid="model-canvas"]')).not.toBeNull();
    expect(card.querySelectorAll('[role="radiogroup"] [role="radio"]').length).toBe(6);
  });

  describe('GLB loading (owner, 2026-12-14): by itself only for the newest version on a wide screen', () => {
    const glbFetched = () => mocks.apiBlob.mock.calls.map(([path]) => path).includes(`/vendor/products/${P}/photo-model/versions/${V}/glb`);
    const narrow = (matches: boolean) => vi.stubGlobal('matchMedia', (query: string) => ({ matches: matches && query.includes('max-width'), media: query, addEventListener: () => {}, removeEventListener: () => {} }));

    it('a phone-width screen: nothing loads until "Show 3D" is tapped', async () => {
      narrow(true);
      answers[MODEL] = view('DETAILED');
      await mount();
      expect(glbFetched()).toBe(false);
      expect(q('[data-testid="model-canvas"]')).toBeNull();
      await click(button(EN.version.preview.show3d));
      expect(glbFetched()).toBe(true);
      expect(q('[data-testid="model-canvas"]')).not.toBeNull();
    });

    it('a wide screen loads it by itself (as above); inside the phone\'s WebView it waits for the tap even when wide', async () => {
      narrow(false);
      vi.stubGlobal('ReactNativeWebView', { postMessage: () => {} });
      answers[MODEL] = view('DETAILED');
      await mount();
      expect(glbFetched()).toBe(false);
      expect(button(EN.version.preview.show3d)).toBeDefined();
    });

    it('the browser\'s data saver: it waits for the tap', async () => {
      vi.stubGlobal('navigator', Object.assign(Object.create(navigator), { connection: { saveData: true } }));
      answers[MODEL] = view('DETAILED');
      await mount();
      expect(glbFetched()).toBe(false);
      expect(button(EN.version.preview.show3d)).toBeDefined();
    });

    it('an earlier version chosen in the history waits for the tap; the newest loads by itself', async () => {
      const V0 = '44444444-4444-4444-8444-444444444444';
      const older = { ...version('DETAILED'), id: V0, n: 1, renders: version('DETAILED').renders.map((render) => ({ ...render, path: render.path.replace(V, V0) })), glbPath: `/api/v1/vendor/products/${P}/photo-model/versions/${V0}/glb` };
      const newer = { ...version('DETAILED'), n: 2, origin: 'CORRECTION', layer: 'PARTS', parentVersionId: V0 };
      answers[MODEL] = { ...view('DETAILED'), run: { ...run('DETAILED'), versions: [newer, older], questions: [] } };
      await mount();
      expect(glbFetched()).toBe(true);
      const calls = mocks.apiBlob.mock.calls.length;
      const entry = q('[data-history-entry="FIRST"]')!;
      await click([...entry.querySelectorAll('button')].find((b) => b.textContent !== EN.history.resend));
      expect(q('[data-testid="photo-model-version"]')!.getAttribute('data-version')).toBe('1');
      expect(mocks.apiBlob.mock.calls.slice(calls).map(([path]) => path)).not.toContain(`/vendor/products/${P}/photo-model/versions/${V0}/glb`);
      expect(button(EN.version.preview.show3d)).toBeDefined();
    });
  });

  it('while a revision is sent the box stays enabled (read-only, busy), so the focus stays in it', async () => {
    let finish: (value: unknown) => void = () => {};
    answers[MODEL] = view('DETAILED');
    answers[`POST ${MODEL}/corrections`] = () => new Promise((resolve) => { finish = resolve; });
    await mount();
    const box = () => q('[data-testid="photo-model-revise"] textarea') as HTMLTextAreaElement;
    await type(box(), 'The legs should be thinner.');
    await act(async () => button(EN.revise.send)!.click());
    expect(box().disabled).toBe(false);
    expect(box().readOnly).toBe(true);
    expect(box().getAttribute('aria-busy')).toBe('true');
    await act(async () => finish(view('DETAILED', { status: 'WORKING', step: 'PREPARING' })));
    await flush();
  });

  it('a FAST version keeps the renders first and the 3D view closed until opened', async () => {
    answers[MODEL] = view('FAST');
    await mount();
    const card = q('[data-testid="photo-model-version"]')!;
    const preview = card.querySelector('[data-testid="photo-model-preview"]')!;
    const views = card.querySelector('[role="radiogroup"]')!;
    expect(preview.compareDocumentPosition(views) & Node.DOCUMENT_POSITION_PRECEDING).toBeTruthy();
    expect(mocks.apiBlob.mock.calls.map(([path]) => path)).not.toContain(`/vendor/products/${P}/photo-model/versions/${V}/glb`);
    // FAST keeps its correction form and its answers; no revision box.
    expect(q('[data-testid="photo-model-round"]')).not.toBeNull();
    expect(q('[data-testid="photo-model-answers"], [data-testid="photo-model-questions"]') ?? host.textContent!.includes(EN.version.questions.CHECK.PARTS_INTERSECT)).toBeTruthy();
    expect(q('[data-testid="photo-model-revise"]')).toBeNull();
    expect(button(EN.slots.append)).toBeDefined();
  });

  it('FAST-only controls are hidden: no questions or answers, no correction form or marks, no adding photos (replacing stays); accept stays', async () => {
    answers[MODEL] = view('DETAILED');
    await mount();
    expect(q('[data-testid="photo-model-round"]')).toBeNull();
    expect(host.textContent).not.toContain(EN.version.questions.CHECK.PARTS_INTERSECT);
    expect(q('[data-testid="photo-model-questions"]')).toBeNull();
    expect(button(EN.round.open)).toBeUndefined();
    expect(button(EN.slots.append)).toBeUndefined();
    expect(button(EN.slots.choose)).toBeUndefined();
    expect(q('[data-testid="append-round"]')).toBeNull();
    expect(q('[data-testid="photo-upload-reason"]')).toBeNull();
    expect(button(EN.slots.replaceStart)).toBeDefined();
    expect(q('[data-testid="photo-model-accept"]')).not.toBeNull();
    expect(q('[data-testid="photo-model-revise"]')).not.toBeNull();
  });

  it('the revision box: its label, example and button; an empty send says "write a sentence" and sends nothing', async () => {
    answers[MODEL] = view('DETAILED');
    await mount();
    const box = q('[data-testid="photo-model-revise"]')!;
    expect(box.querySelector('label')!.textContent).toBe(EN.revise.label);
    expect(box.querySelector('textarea')!.getAttribute('placeholder')).toBe(EN.revise.placeholder);
    await click(button(EN.revise.send));
    expect(box.querySelector('[data-testid="revise-empty"]')!.textContent).toBe(EN.round.empty);
    expect(posts).toEqual([]);
  });

  it('over 300 characters: the counter says by how much, and the button is disabled', async () => {
    answers[MODEL] = view('DETAILED');
    await mount();
    await type(q('[data-testid="photo-model-revise"] textarea'), 'a'.repeat(305));
    expect(q('[data-testid="revise-counter"]')!.textContent).toContain(EN.round.tooLong.replace('{{max}}', '300').replace('{{over}}', '5'));
    expect(button(EN.revise.send)!.disabled).toBe(true);
    expect(posts).toEqual([]);
  });

  it('a sentence is sent as exactly one PARTS text point on the version shown, nothing else; the box empties', async () => {
    answers[MODEL] = view('DETAILED');
    answers[`POST ${MODEL}/corrections`] = () => view('DETAILED', { status: 'WORKING', step: 'PREPARING' });
    await mount();
    await type(q('[data-testid="photo-model-revise"] textarea'), '  The top\u0007 edges should be rounder.  ');
    await click(button(EN.revise.send));
    expect(posts).toEqual([{ path: `${MODEL}/corrections`, body: { layer: 'PARTS', baseVersionId: V, points: [{ text: 'The top edges should be rounder.' }] } }]);
    expect(revisionInput('x', V)).toEqual({ layer: 'PARTS', baseVersionId: V, points: [{ text: 'x', photo: null, render: null, counts: null }] });
  });

  it.each([
    [400, 'CORRECTION_DETAILED_TEXT_ONLY', EN.errors.round.TEXT_INVALID],
    [403, 'VENDOR_SCAN_CREDITS_EXHAUSTED', 'Your credits are used up. Contact us for new credits.'],
    [503, 'PHOTO_MODEL_PAUSED', EN.errors.PHOTO_MODEL_PAUSED],
  ])('a refused revision (%i %s) reads an existing line', async (status, code, sentence) => {
    answers[MODEL] = view('DETAILED');
    answers[`POST ${MODEL}/corrections`] = error(status, code);
    await mount();
    await type(q('[data-testid="photo-model-revise"] textarea'), 'The legs should be thinner.');
    await click(button(EN.revise.send));
    expect(q('[data-testid="photo-model-revise"] [role="alert"]')!.textContent).toBe(sentence);
    // The sentence stays, so it can be sent again.
    expect((q('[data-testid="photo-model-revise"] textarea') as HTMLTextAreaElement).value).toBe('The legs should be thinner.');
  });

  it('a start refused with PHOTO_MODEL_ENGINE_UNAVAILABLE reads its own sentence, never the server\'s English', async () => {
    answers[`POST ${MODEL}`] = error(409, 'PHOTO_MODEL_ENGINE_UNAVAILABLE');
    await mount();
    await click(button(EN.start.button));
    expect(host.querySelector('[data-testid="photo-model-start"] [role="alert"]')?.textContent ?? host.textContent).toContain("The detailed model can't be made right now. You can choose the fast model.");
  });

  it('in review: no adding photos, and the set\'s in-review line is still said', async () => {
    answers[MODEL] = view('DETAILED', { inReview: true });
    await mount();
    expect(button(EN.slots.append)).toBeUndefined();
    expect(q('[data-testid="photo-upload-reason"]')!.textContent).toBe(EN.slots.appendBlocked.IN_REVIEW);
    expect(q('[data-testid="photo-model-revise"]')).toBeNull();
  });

  it('a CORRECT row leads into the revision box (its textarea gets the focus), never into the FAST form', async () => {
    const detailed = view('DETAILED');
    detailed.run.versions[0]!.checks = [{ code: 'PARTS_INTERSECT', layer: 'structure', level: 'FAIL', question: false, reshoot: false, action: 'CORRECT' }];
    answers[MODEL] = detailed;
    await mount();
    await click(button(EN.version.checks.correct));
    expect(document.activeElement).toBe(q('[data-testid="photo-model-revise"] textarea'));
    expect(q('[data-testid="photo-model-round"]')).toBeNull();
  });

  it('a failed revision of the history goes back into the box; over a sentence being written it asks first', async () => {
    const failed = {
      id: 'r1', origin: 'CORRECTION', layer: 'PARTS', baseVersionId: V, createdAt: '2026-11-15T10:00:00.000Z', state: 'FAILED', reason: null, versionId: null, versionN: null,
      points: [{ text: 'The top should be rounder.', photo: null, render: null, counts: null }], answers: [],
    };
    answers[MODEL] = view('DETAILED', { rounds: [failed] });
    await mount();
    const textarea = () => q('[data-testid="photo-model-revise"] textarea') as HTMLTextAreaElement;
    const resend = () => [...q('[data-history-entry="CORRECTION"]')!.querySelectorAll('button')].find((b) => b.textContent === EN.history.resend)!;
    await click(resend());
    expect(textarea().value).toBe('The top should be rounder.');
    await type(textarea(), 'Something else.');
    await click(resend());
    expect(q('[data-testid="resend-confirm"]')).not.toBeNull();
    expect(textarea().value).toBe('Something else.');
    await click(button(EN.history.resendConfirm));
    expect(textarea().value).toBe('The top should be rounder.');
    expect(q('[data-testid="photo-model-round"]')).toBeNull();
  });

  it('nothing about a price is said', async () => {
    answers[MODEL] = view('DETAILED');
    await mount();
    expect(q('[data-testid="photo-model-revise"]')!.textContent).not.toMatch(/credit|kredi|free|ücretsiz|\b5\b/i);
  });
});

describe('photoModelErrorText: the DETAILED codes (spec §9: no new sentence)', () => {
  it.each([
    ['PHOTO_MODEL_ENGINE_UNAVAILABLE', 409, (t: typeof EN) => t.errors.PHOTO_MODEL_ENGINE_UNAVAILABLE],
    ['CORRECTION_DETAILED_TEXT_ONLY', 400, (t: typeof EN) => t.errors.round.TEXT_INVALID],
    ['VENDOR_SCAN_CREDITS_EXHAUSTED', 403, (t: typeof EN) => t.errors.VENDOR_SCAN_CREDITS_EXHAUSTED],
    ['PHOTO_MODEL_PAUSED', 503, (t: typeof EN) => t.errors.PHOTO_MODEL_PAUSED],
  ] as const)('%s', async (code, status, expected) => {
    for (const [lang, tree] of [['en', EN], ['tr', TR]] as const) {
      await i18n.changeLanguage(lang);
      const sentence = photoModelErrorText((key, options) => photoModelText(i18n, key, options), lang, error(status, code), 'round');
      expect(sentence).toBe(expected(tree as unknown as typeof EN));
    }
  });
});

describe('OC-24: the material hint on the start (both engines) and on the run', () => {
  const field = () => q('[data-testid="photo-model-hint-field"] input') as HTMLInputElement;
  const typeInput = (element: Element | null, value: string) =>
    act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(element, value);
      element!.dispatchEvent(new Event('input', { bubbles: true }));
    });

  it('the proposed sentences (awaiting the owner) are in tr and en', () => {
    expect(TR.hint).toEqual({ label: 'Malzeme ve renk (isteğe bağlı)', placeholder: 'Örnek: Tabla ceviz, ayaklar şampanya altını #CDB696' });
    expect(EN.hint).toEqual({ label: 'Material and colour (optional)', placeholder: 'Example: walnut top, champagne-gold legs #CDB696' });
  });

  it('one optional line with its label, placeholder and a 200 counter; written, it is sent as hint with the engine', async () => {
    answers[`POST ${MODEL}`] = {};
    await mount();
    const input = field();
    expect(input.type).toBe('text');
    expect(input.maxLength).toBe(200);
    expect(input.placeholder).toBe(EN.hint.placeholder);
    expect(q(`label[for="${input.id}"]`)!.textContent).toBe(EN.hint.label);
    expect(q('[data-testid="photo-model-hint-count"]')!.textContent).toBe('0/200');
    await typeInput(input, '  walnut top,\n champagne-gold legs #CDB696  ');
    expect(q('[data-testid="photo-model-hint-count"]')!.textContent).toBe(`${[...field().value].length}/200`);
    await click(button(EN.start.button));
    expect(posts).toEqual([{ path: MODEL, body: { engine: 'DETAILED', hint: 'walnut top, champagne-gold legs #CDB696' } }]);
  });

  it('empty or blank: no hint key at all', async () => {
    answers[`POST ${MODEL}`] = {};
    await mount();
    await typeInput(field(), ' ​  ');
    await click(button(EN.start.button));
    expect(posts).toEqual([{ path: MODEL, body: { engine: 'DETAILED' } }]);
  });

  it('with one engine (no choice shown) the field is still there and the body is {hint} alone', async () => {
    answers[MODEL] = { run: null, engines: ['FAST'], roundsLeft: 6, canStart: true };
    answers[`POST ${MODEL}`] = {};
    await mount();
    expect(q('[data-testid="photo-model-engine"]')).toBeNull();
    await typeInput(field(), 'brown fabric');
    await click(button(EN.start.button));
    expect(posts).toEqual([{ path: MODEL, body: { hint: 'brown fabric' } }]);
  });

  it('startBodyOf / startHintOf: one line, control and invisible characters out, capped at 200 code points', () => {
    expect(startBodyOf(null, '')).toEqual({});
    expect(startBodyOf(null, '   ')).toEqual({});
    expect(startBodyOf('FAST', null)).toEqual({ engine: 'FAST' });
    expect(startBodyOf('FAST', ' krom\tayak ')).toEqual({ engine: 'FAST', hint: 'krom ayak' });
    expect(startHintOf('a‮b\u0000c d')).toBe('a b c d');
    expect(startHintOf('x'.repeat(250))).toBe('x'.repeat(200));
    expect([...startHintOf('ş'.repeat(199) + '🙂🙂')!].length).toBe(200);
    expect(startHintOf(42)).toBeNull();
  });

  it('the run shows its hint read-only, as plain text; a run without one shows no line', async () => {
    answers[MODEL] = view('DETAILED', { hint: 'ayaklar şampanya altını #CDB696 <b>x</b>' });
    await mount();
    const line = q('[data-testid="photo-model-hint"]')!;
    expect(line.textContent).toBe(`${EN.hint.label}: ayaklar şampanya altını #CDB696 <b>x</b>`);
    expect(line.querySelector('b')).toBeNull();
    expect(line.querySelector('input, textarea')).toBeNull();
    expect(photoModelOf({ run: run('FAST', { hint: 'a\nb' }) }).run!.hint).toBe('a b');
    expect(photoModelOf({ run: run('FAST', { hint: 7 }) }).run!.hint).toBeNull();
    expect(photoModelOf({ run: run('FAST') }).run!.hint).toBeNull();
  });

  it('a FAST run without a hint: no hint line', async () => {
    answers[MODEL] = view('FAST');
    await mount();
    expect(q('[data-testid="photo-model-hint"]')).toBeNull();
  });
});
