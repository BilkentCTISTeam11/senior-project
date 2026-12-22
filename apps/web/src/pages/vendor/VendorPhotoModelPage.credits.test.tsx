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

// OC-36: the credit lines as they show once the owner has read them.
vi.mock('../../lib/unreadSentences', async (original) => ({ ...(await original<object>()), VENDOR_CREDIT_SENTENCES_RELEASED: true }));


/**
 * OC-36: the prices and the balance on the model page: a start, a correction and the answers; each button is off when it
 * cannot be paid. A server that sends no `credits` leaves the page as it was.
 */
const mocks = vi.hoisted(() => ({ api: vi.fn(), apiBlob: vi.fn() }));
vi.mock('../../api/client', async (original) => ({ ...(await original<typeof Client>()), api: mocks.api, apiBlob: mocks.apiBlob }));
vi.mock('../../components/catalog/ModelCanvas', () => ({ default: ({ url }: { url: string }) => <div data-testid="model-canvas" data-url={url} /> }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const P = '22222222-2222-4222-8222-222222222222';
const V = '55555555-5555-4555-8555-555555555555';
const EN = en.vendorPhotoModel;
const base = `/api/v1/vendor/products/${P}/photo-model/versions/${V}`;
const MODEL = `/vendor/products/${P}/photo-model`;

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

const credits = (balance: number, correction = 5) => ({ balance, start: { FAST: 10, DETAILED: 20 }, correction });
const note = (kind: string) => q(`[data-credit-kind="${kind}"]`);
const text = (key: 'start' | 'correction' | 'answers', price: number, balance: number) =>
  EN.credits[key].replace('{{price}}', String(price)).replace('{{balance}}', String(balance));
const none = (value: unknown) => ({ run: null, engines: ['DETAILED', 'FAST'], roundsLeft: 6, canStart: true, credits: value });

it('a detailed model says how long it usually takes, before the start and while it is made; a fast one keeps the released line', async () => {
  await mount();
  expect(host.textContent).toContain(EN.wait.intro);
  expect(host.textContent).not.toContain(EN.start.intro);
  for (const [engine, line, other] of [['DETAILED', EN.wait.running, EN.run.workingNote], ['FAST', EN.run.workingNote, EN.wait.running]] as const) {
    answers[MODEL] = { ...view(engine, { status: 'WORKING', step: 'DRAFTING', versions: [], questions: [] }) };
    await act(async () => { await client.invalidateQueries(); });
    await flush();
    expect(q('[data-testid="photo-model-working"]')?.textContent).toContain(line);
    expect(q('[data-testid="photo-model-working"]')?.textContent).not.toContain(other);
  }
});

describe('the start', () => {
  it('0 credits: the price, the balance and what to do; the start is off and tied to the line', async () => {
    answers[MODEL] = none(credits(0));
    await mount();
    expect(note('start')!.textContent).toBe(`${text('start', 20, 0)}${EN.credits.low}`);
    const start = button(EN.start.button)!;
    expect(start.disabled).toBe(true);
    expect(start.getAttribute('aria-describedby')).toContain(note('start')!.id);
  });

  it('exact credits: the start is on', async () => {
    answers[MODEL] = none(credits(20));
    answers[`POST ${MODEL}`] = {};
    await mount();
    expect(note('start')!.textContent).toBe(text('start', 20, 20));
    await click(button(EN.start.button));
    expect(posts).toHaveLength(1);
  });

  it('the price follows the engine: 15 credits pay for Fast only', async () => {
    answers[MODEL] = none(credits(15));
    await mount();
    expect(button(EN.start.button)!.disabled).toBe(true);
    await click(q('input[value="FAST"]'));
    expect(note('start')!.textContent).toBe(text('start', 10, 15));
    expect(button(EN.start.button)!.disabled).toBe(false);
  });

  it('an older API without `credits`: no line, the start as before', async () => {
    await mount();
    expect(q('[data-testid="photo-model-credits"]')).toBeNull();
    expect(button(EN.start.button)!.disabled).toBe(false);
  });
});

describe('a DETAILED correction', () => {
  const box = () => q('[data-testid="photo-model-revise"] textarea') ?? q('textarea');
  it('the first one is free, also with 0 credits', async () => {
    answers[MODEL] = { ...view('DETAILED'), credits: credits(0, 0) };
    await mount();
    expect(note('correction')!.textContent).toBe(EN.credits.correctionFree);
    await type(box(), 'Rounder edges.');
    expect(button(EN.revise.send)!.disabled).toBe(false);
  });

  it('a paid one: on with exact credits, off with one fewer', async () => {
    answers[MODEL] = { ...view('DETAILED'), credits: credits(5) };
    await mount();
    expect(note('correction')!.textContent).toBe(text('correction', 5, 5));
    expect(button(EN.revise.send)!.disabled).toBe(false);
    answers[MODEL] = { ...view('DETAILED'), credits: credits(4) };
    await act(async () => { await client.refetchQueries(); });
    await flush();
    expect(note('correction')!.textContent).toBe(`${text('correction', 5, 4)}${EN.credits.low}`);
    await type(box(), 'Rounder edges.');
    expect(button(EN.revise.send)!.disabled).toBe(true);
    expect(posts).toEqual([]);
  });

  it('without `credits`: no line, the button as before', async () => {
    answers[MODEL] = view('DETAILED');
    await mount();
    expect(q('[data-testid="photo-model-credits"]')).toBeNull();
    expect(button(EN.revise.send)!.disabled).toBe(false);
  });
});

describe('a FAST run', () => {
  it('the correction form and the answers both carry the price of the next round, and are off when it cannot be paid', async () => {
    answers[MODEL] = { ...view('FAST'), credits: credits(4) };
    await mount();
    await click(button(EN.round.open));
    for (const kind of ['correction', 'answers'] as const) {
      expect(note(kind)!.textContent).toBe(`${text(kind, 5, 4)}${EN.credits.low}`);
      const described = [...host.querySelectorAll<HTMLButtonElement>('button[aria-describedby]')].filter((b) => b.getAttribute('aria-describedby')!.split(' ').includes(note(kind)!.id));
      expect(described).toHaveLength(1);
      expect(described[0]!.disabled).toBe(true);
    }
  });

  it('answers: free while the first round is free', async () => {
    answers[MODEL] = { ...view('FAST'), credits: credits(0, 0) };
    await mount();
    await click(button(EN.round.open));
    expect(note('answers')!.textContent).toBe(EN.credits.answersFree);
    expect(note('correction')!.textContent).toBe(EN.credits.correctionFree);
  });
});
