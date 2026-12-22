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

/**
 * OC-10a parts 12 and 13 on the page, through the real hooks: the compare view and marking, a correction round, the
 * answers, the size question, the limits and the history. Every API call is answered here.
 */
const mocks = vi.hoisted(() => ({ api: vi.fn(), apiBlob: vi.fn() }));
vi.mock('../../api/client', async (original) => ({ ...(await original<typeof Client>()), api: mocks.api, apiBlob: mocks.apiBlob }));
vi.mock('../../components/catalog/ModelCanvas', () => ({ default: () => null }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const P = '22222222-2222-4222-8222-222222222222';
const V1 = '55555555-5555-4555-8555-555555555555';
const V2 = '66666666-6666-4666-8666-666666666666';
const EN = en.vendorPhotoModel;
const VIEWS = ['front', 'front_left', 'front_right', 'left', 'top_front', 'back_left'] as const;
const renders = (id: string) => VIEWS.map((view) => ({ view, path: `/api/v1/vendor/products/${P}/photo-model/versions/${id}/renders/${view}` }));

type Answer = unknown | ApiError | (() => unknown);
let answers: Record<string, Answer>;
let posts: { path: string; body: unknown }[];

// The API's layers since part 8 (`VENDOR_CORRECTION_LAYERS`).
const limits = (extra: Record<string, unknown> = {}) => ({ roundsLeft: 4, allowance: 'AVAILABLE', reached: null, whenReached: [], canCorrect: true, layers: ['PARTS', 'SURFACE', 'FRAME'], ...extra });
const version = (id: string, n: number, extra: Record<string, unknown> = {}) => ({
  id, n, parentVersionId: null, origin: 'FIRST', layer: null, createdAt: `2026-11-15T09:0${n}:00.000Z`, band: 'NEEDS_WORK',
  checks: [
    { code: 'PARTS_INTERSECT', layer: 'structure', level: 'FAIL', question: true, reshoot: false, action: 'ANSWER' },
    { code: 'COLOUR_DIFFERS', layer: 'materials', level: 'FLAG', question: false, reshoot: false, action: 'CORRECT' },
    { code: 'DETAIL_UNCHECKED', layer: 'detail', level: 'NOT_CHECKED', question: false, reshoot: false, action: 'NONE' },
  ],
  uncheckedLayers: ['detail'], renders: renders(id), glbPath: `/api/v1/vendor/products/${P}/photo-model/versions/${id}/glb`, accepted: false, ...extra,
});
const run = (extra: Record<string, unknown> = {}) => ({
  id: 'run-1', status: 'READY', step: null, reason: null, resumeAt: null, createdAt: '2026-11-15T09:00:00.000Z', finishedAt: null, expiresAt: '2026-12-15T09:00:00.000Z',
  filesPurged: false, canCancel: true, versions: [version(V1, 1)], questions: [], rounds: [], ...extra,
});
const state = (runExtra: Record<string, unknown> = {}, limitsExtra: Record<string, unknown> = {}) => ({ run: run(runExtra), roundsLeft: 4, canStart: false, limits: limits(limitsExtra) });
const completeSet = () => ({
  photoSet: { id: 'set-1', createdAt: '2026-11-15T09:00:00.000Z', expiresAt: '2026-12-15T09:00:00.000Z', photos: ['FRONT', 'DIAGONAL_LEFT', 'SIDE'].map((slot, index) => ({ index, slot, width: 2048, height: 1536 })), missing: [], maxPhotos: 12 },
});

let i18n: I18n;
let root: Root;
let host: HTMLDivElement;
let client: QueryClient;
let made: string[];
let revoked: string[];
const body = () => host.textContent ?? '';
const q = <T extends Element = HTMLElement>(selector: string) => host.querySelector(selector) as T | null;
const buttonIn = (scope: Element | null, name: string) => [...(scope ?? host).querySelectorAll('button')].find((b) => b.textContent === name || b.getAttribute('aria-label') === name) as HTMLButtonElement | undefined;
const click = (element: Element | null | undefined) => act(async () => { (element as HTMLElement).click(); });
const flush = () => act(async () => { for (let i = 0; i < 5; i += 1) await new Promise((resolve) => setTimeout(resolve, 0)); });
const error = (statusCode: number, code: string, details?: unknown) => new ApiError({ statusCode, code, message: code, details });
/** Types into a controlled field the way a user does. */
const type = (element: HTMLTextAreaElement | HTMLInputElement | null, value: string) =>
  act(async () => {
    const proto = element instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(element, value);
    element!.dispatchEvent(new Event('input', { bubbles: true }));
  });
const key = (element: Element | null, name: string, init: KeyboardEventInit = {}) => act(async () => { element!.dispatchEvent(new KeyboardEvent('keydown', { key: name, bubbles: true, ...init })); });

const mount = async (instance?: I18n, search = '') => {
  await act(async () => root.render(
    <QueryClientProvider client={client}>
      <I18nextProvider i18n={instance ?? i18n}>
        <MemoryRouter initialEntries={[`/vendor/products/${P}/photo-model${search}`]}>
          <Routes>
            <Route path="/vendor/products/:id/photo-model" element={<VendorPhotoModelPage />} />
          </Routes>
        </MemoryRouter>
      </I18nextProvider>
    </QueryClientProvider>,
  ));
  await flush();
};
const round = () => q('[data-testid="photo-model-round"]');
const openForm = async () => click(buttonIn(round(), EN.round.open));

beforeEach(async () => {
  i18n = await captureTestI18n({ lng: 'en' });
  posts = [];
  made = [];
  revoked = [];
  answers = {
    [`/vendor/products/${P}`]: { id: P, name: 'Rattan chair', kind: 'OBJECT', width: 0.56, depth: 0.6, height: 0.82 },
    [`/vendor/products/${P}/photo-model`]: state(),
    [`/vendor/products/${P}/photo-set`]: completeSet(),
    '/users/me': { id: 'u1', consents: [{ type: 'OBJECT_CAPTURE', grantedAt: '2026-11-10T00:00:00.000Z', withdrawnAt: null, textVersion: 2 }], objectCaptureConsent: { enabled: true, grantable: true, latest: 2, required: 1 } },
  };
  mocks.api.mockReset();
  mocks.api.mockImplementation(async (path: string, options?: { method?: string; body?: unknown }) => {
    const name = options?.method === 'POST' ? `POST ${path}` : path;
    if (options?.method === 'POST') posts.push({ path, body: JSON.parse(JSON.stringify(options.body)) });
    const answer = answers[name];
    if (answer === undefined) throw error(404, 'NOT_FOUND');
    if (answer instanceof ApiError) throw answer;
    return typeof answer === 'function' ? (answer as () => unknown)() : answer;
  });
  mocks.apiBlob.mockReset();
  mocks.apiBlob.mockImplementation(async () => new Blob(['png'], { type: 'image/png' }));
  vi.stubGlobal('URL', Object.assign(URL, {
    createObjectURL: vi.fn(() => (made.push(`blob:test/${made.length + 1}`), made.at(-1)!)),
    revokeObjectURL: vi.fn((url: string) => void revoked.push(url)),
  }));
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

describe('part 12: the compare view', () => {
  it('a photo beside the render of its side; a stored photo the page does not hold is fetched through the API, only the one shown', async () => {
    await mount();
    const compare = q('[data-testid="photo-model-compare"]')!;
    const select = compare.querySelector('select')!;
    expect([...select.options].map((option) => option.textContent)).toEqual(['Photo 1 · Front', 'Photo 2 · Front left diagonal', 'Photo 3 · Side']);
    // The stored photo of the set, as a blob with the token: only the one shown (photo 1), never the others.
    const photoCalls = () => mocks.apiBlob.mock.calls.map(([path]) => path as string).filter((path) => path.includes('/photo-set/photos/'));
    expect(photoCalls()).toEqual([`/vendor/products/${P}/photo-set/photos/0`]);
    expect(compare.querySelector('[data-testid="compare-photo"] img')!.getAttribute('src')).toMatch(/^blob:test\//);
    // The front photo shows the front render; the diagonal shows the front-left one.
    const checked = () => compare.querySelector('[data-compare-side="render"] [role="radio"][aria-checked="true"]')!.textContent;
    expect(checked()).toBe(EN.version.view.front);
    await act(async () => {
      select.value = '1';
      select.dispatchEvent(new Event('change', { bubbles: true }));
    });
    expect(checked()).toBe(EN.version.view.front_left);
    // Any view can be paired by hand.
    await click(buttonIn(compare, EN.version.view.top_front));
    expect(checked()).toBe(EN.version.view.top_front);
    expect(mocks.apiBlob).toHaveBeenLastCalledWith(`/vendor/products/${P}/photo-model/versions/${V1}/renders/top_front`, expect.anything());
  });

  it('a version whose files are purged: its record, without images', async () => {
    answers[`/vendor/products/${P}/photo-model`] = state({ versions: [version(V1, 1, { renders: [], glbPath: null })] }, { canCorrect: false });
    await mount();
    expect(q('[data-testid="compare-purged"]')!.textContent).toBe(EN.compare.purged);
    expect(q('[data-testid="photo-model-checks"]')).not.toBeNull();
    // No render is asked for; the stored photo still is (the set is live).
    expect(mocks.apiBlob.mock.calls.map(([path]) => path)).toEqual([`/vendor/products/${P}/photo-set/photos/0`]);
  });
});

describe('part 12: writing and sending a round', () => {
  it('layers first (only those offered), two points with a keyboard mark and a count, sent once with exactly the documented body', async () => {
    let reads = 0;
    answers[`POST /vendor/products/${P}/photo-model/corrections`] = () => {
      reads += 1;
      // The server's view from now on, for the read that follows as well.
      return (answers[`/vendor/products/${P}/photo-model`] = state({ status: 'WORKING', step: 'DRAFTING', rounds: [{ id: 'r1', origin: 'CORRECTION', layer: 'PARTS', baseVersionId: V1, createdAt: '2026-11-15T10:00:00.000Z', state: 'WORKING', versionId: null, versionN: null, points: [], answers: [] }] }, { canCorrect: false }));
    };
    await mount();
    await openForm();
    // Every layer `limits.layers` lists, FRAME among them (part 8).
    const layers = [...round()!.querySelectorAll<HTMLInputElement>('input[type="radio"]')];
    expect(layers.map((input) => input.value)).toEqual(['PARTS', 'SURFACE', 'FRAME']);
    expect(round()!.textContent).toContain(EN.round.layer.PARTS.hint);
    expect(buttonIn(round(), EN.round.send)!.disabled).toBe(true);
    await click(layers[0]);

    // Point 1: a sentence, a mark on the render put without a pointer, moved with an arrow key.
    await click(buttonIn(round(), EN.round.newPoint));
    await type(round()!.querySelector('textarea'), 'Three bars join the small ring.');
    expect(q('[data-testid="round-counter"]')!.textContent).toBe('31 / 300');
    await click(buttonIn(q('[data-testid="compare-render"]'), 'Model image: Centre'));
    const mark = q('[data-testid="compare-render"] [data-mark-rect]')!;
    expect(document.activeElement).toBe(mark);
    expect(mark.getAttribute('data-mark-rect')).toBe('0.3333,0.3333,0.3333,0.3333');
    await key(mark, 'ArrowRight');
    await key(q('[data-testid="compare-render"] [data-mark-rect]'), 'ArrowDown', { shiftKey: true });
    expect(q('[data-testid="compare-render"] [data-mark-rect]')!.getAttribute('data-mark-rect')).toBe('0.3833,0.3333,0.3333,0.3833');
    await click(buttonIn(round(), EN.round.addPoint));

    // Point 2: a count; BARS_AT_MARK needs a mark and says so.
    await click(buttonIn(round(), EN.round.newPoint));
    await type(round()!.querySelector('textarea'), 'The cushion floats.');
    const bars = [...round()!.querySelectorAll<HTMLInputElement>('input[type="number"]')];
    expect(bars.at(-1)!.disabled).toBe(true);
    expect(round()!.textContent).toContain(EN.round.countNeedsMark);
    expect(round()!.textContent).toContain(EN.round.countNotChecked);
    await type(bars[4]!, '1');
    await click(buttonIn(round(), EN.round.addPoint));
    expect([...round()!.querySelectorAll('[data-round-point]')].map((li) => li.querySelector('p:nth-child(2)')!.textContent)).toEqual(['Three bars join the small ring.', 'The cushion floats.']);

    // Two clicks in the same moment: one request.
    const send = buttonIn(round(), EN.round.send)!;
    expect(send.disabled).toBe(false);
    await act(async () => {
      send.click();
      send.click();
    });
    await flush();
    const sent = posts.filter((post) => post.path.endsWith('/corrections'));
    expect(sent).toHaveLength(1);
    expect(reads).toBe(1);
    expect(sent[0]!.body).toEqual({
      layer: 'PARTS',
      baseVersionId: V1,
      points: [
        { text: 'Three bars join the small ring.', render: { versionId: V1, view: 'front', rect: { x: 0.3833, y: 0.3333, w: 0.3333, h: 0.3833 } } },
        { text: 'The cushion floats.', counts: { CUSHIONS: 1 } },
      ],
    });
    // The server's answer is on the page at once: the round works, the form is gone, the history lists the round.
    expect(q('[data-testid="photo-model-working"]')).not.toBeNull();
    expect(q('[data-testid="photo-model-round"]')).toBeNull();
    expect(q('[data-history-entry="CORRECTION"]')!.getAttribute('data-round-state')).toBe('WORKING');
  });

  it('a point can be edited and removed before sending; a sentence over 300 is not added; the counter counts as the API does', async () => {
    await mount();
    await openForm();
    await click(round()!.querySelector('input[value="SURFACE"]'));
    await click(buttonIn(round(), EN.round.newPoint));
    await type(round()!.querySelector('textarea'), 'é'.repeat(301));
    expect(q('[data-testid="round-counter"]')!.textContent).toContain('301 / 300');
    await click(buttonIn(round(), EN.round.addPoint));
    expect(round()!.querySelectorAll('[data-round-point]')).toHaveLength(0);
    expect(round()!.querySelector('[role="alert"]')!.textContent).toBe(EN.round.tooLong.replace('{{max}}', '300').replace('{{over}}', '1'));
    // Control characters and runs of spaces count as the server stores them: one space.
    await type(round()!.querySelector('textarea'), '  The legs\u0007 are   oak.  ');
    expect(q('[data-testid="round-counter"]')!.textContent).toBe('17 / 300');
    await click(buttonIn(round(), EN.round.addPoint));
    await click(buttonIn(round(), 'Edit point 1'));
    await type(round()!.querySelector('textarea'), 'The legs are walnut.');
    await click(buttonIn(round(), EN.round.savePoint));
    expect(round()!.querySelector('[data-round-point="0"]')!.textContent).toContain('The legs are walnut.');
    await click(buttonIn(round(), 'Remove point 1'));
    expect(round()!.querySelectorAll('[data-round-point]')).toHaveLength(0);
    expect(round()!.textContent).toContain(EN.round.needPoint);
  });

  it('a layer the API does not list is not offered', async () => {
    answers[`/vendor/products/${P}/photo-model`] = state({}, { layers: ['PARTS', 'SURFACE'] });
    await mount();
    await openForm();
    expect([...round()!.querySelectorAll<HTMLInputElement>('input[type="radio"]')].map((input) => input.value)).toEqual(['PARTS', 'SURFACE']);
  });

  it('a FRAME round is sent like the others; no count says it is checked (plan rule 32(f): no frame is measured from a scan)', async () => {
    answers[`POST /vendor/products/${P}/photo-model/corrections`] = state({ status: 'WORKING', step: 'DRAFTING' }, { canCorrect: false });
    await mount();
    await openForm();
    const frame = round()!.querySelector<HTMLInputElement>('input[value="FRAME"]')!;
    // Its label and help say what the layer is, and name no scan.
    expect(frame.closest('label')!.textContent).toBe(`${EN.round.layer.FRAME.title}${EN.round.layer.FRAME.hint}`);
    expect(EN.round.layer.FRAME.hint).not.toMatch(/scan/i);
    await click(frame);
    await click(buttonIn(round(), EN.round.newPoint));
    await type(round()!.querySelector('textarea'), 'The chair has four legs.');
    const notes = [...round()!.querySelectorAll('[data-testid="round-draft"] details p')].map((p) => p.textContent);
    // No count is checked automatically (BARS_AT_MARK first asks for a mark).
    expect(notes).toEqual([EN.round.countNotChecked, EN.round.countNotChecked, EN.round.countNotChecked, EN.round.countNotChecked, EN.round.countNotChecked, EN.round.countNeedsMark]);
    await type(round()!.querySelectorAll<HTMLInputElement>('input[type="number"]')[0]!, '4');
    await click(buttonIn(round(), EN.round.addPoint));
    await click(buttonIn(round(), EN.round.send));
    await flush();
    expect(posts.filter((post) => post.path.endsWith('/corrections')).map((post) => post.body)).toEqual([
      { layer: 'FRAME', baseVersionId: V1, points: [{ text: 'The chair has four legs.', counts: { LEGS: 4 } }] },
    ]);
  });

  it('COUNT_DIFFERS (counts) and FRAME_END_LOOSE (frame) lead into the form with FRAME chosen; no question box for the loose end', async () => {
    answers[`/vendor/products/${P}/photo-model`] = state({
      versions: [version(V1, 1, { layer: null, checks: [
        { code: 'FRAME_END_LOOSE', layer: 'frame', level: 'FAIL', question: true, reshoot: false, action: 'CORRECT' },
        { code: 'COUNT_DIFFERS', layer: 'counts', level: 'FAIL', question: false, reshoot: false, action: 'CORRECT' },
      ], uncheckedLayers: [] })],
    });
    await mount();
    const checks = q('[data-testid="photo-model-checks"]')!;
    expect([...checks.querySelectorAll('li')].map((li) => li.firstChild!.textContent)).toEqual([EN.version.checks.FAIL.FRAME_END_LOOSE, EN.version.checks.FAIL.COUNT_DIFFERS]);
    expect(q('[data-testid="photo-model-questions"]')).toBeNull();
    expect(checks.querySelector('[data-check-note]')).toBeNull();
    for (const code of ['COUNT_DIFFERS', 'FRAME_END_LOOSE']) {
      vi.useFakeTimers({ toFake: ['setTimeout'] });
      try {
        await click(buttonIn(checks.querySelector(`[data-check-code="${code}"]`), EN.version.checks.correct));
        await act(async () => { vi.runAllTimers(); });
      } finally {
        vi.useRealTimers();
      }
      expect(round()!.querySelector<HTMLInputElement>('input[value="FRAME"]')!.checked, code).toBe(true);
      await click(round()!.querySelector('input[value="PARTS"]'));
    }
    // Both FAILs are lines to confirm in the accept step, each with its own sentence.
    await click(buttonIn(q('[data-testid="accept-actions"]'), 'Accept version 1'));
    const step = q('[data-testid="accept-actions"]')!;
    expect(step.querySelector('[data-accept-key="COUNT_DIFFERS"]')!.textContent).toContain(EN.version.checks.FAIL.COUNT_DIFFERS);
    expect(step.querySelector('[data-accept-key="FRAME_END_LOOSE"]')!.textContent).toContain(EN.version.checks.FAIL.FRAME_END_LOOSE);
    expect(step.textContent).not.toContain('one more point to look at');
  });

  it('second review of part 8: a COUNT_DIFFERS FLAG reads its sentence, leads into the form with FRAME, and is no line of the accept step', async () => {
    answers[`/vendor/products/${P}/photo-model`] = state({
      versions: [version(V1, 1, { layer: null, band: 'GOOD', checks: [
        { code: 'COUNT_DIFFERS', layer: 'counts', level: 'FLAG', question: false, reshoot: false, action: 'CORRECT', sources: ['SCAN'] },
      ], uncheckedLayers: [] })],
    });
    await mount();
    const checks = q('[data-testid="photo-model-checks"]')!;
    expect([...checks.querySelectorAll('li')].map((li) => li.firstChild!.textContent)).toEqual([EN.version.checks.FLAG.COUNT_DIFFERS]);
    expect(checks.querySelector('[data-check-explain], [data-check-confirm]')).toBeNull();
    vi.useFakeTimers({ toFake: ['setTimeout'] });
    try {
      await click(buttonIn(checks.querySelector('[data-check-code="COUNT_DIFFERS"]'), EN.version.checks.correct));
      await act(async () => { vi.runAllTimers(); });
    } finally {
      vi.useRealTimers();
    }
    expect(round()!.querySelector<HTMLInputElement>('input[value="FRAME"]')!.checked).toBe(true);
    await click(buttonIn(q('[data-testid="accept-actions"]'), 'Accept version 1'));
    expect(q('[data-testid="accept-actions"]')!.querySelector('[data-accept-key="COUNT_DIFFERS"]')).toBeNull();
  });

  it('review of bee8df2b (m8): without FRAME offered, a frame or counts row chooses no layer and drops PARTS chosen by a structure row', async () => {
    answers[`/vendor/products/${P}/photo-model`] = state({
      versions: [version(V1, 1, { layer: null, checks: [
        { code: 'PART_FLOATS', layer: 'structure', level: 'FAIL', question: false, reshoot: false, action: 'CORRECT' },
        { code: 'COUNT_DIFFERS', layer: 'counts', level: 'FAIL', question: false, reshoot: false, action: 'CORRECT' },
      ], uncheckedLayers: [] })],
    }, { layers: ['PARTS', 'SURFACE'] });
    await mount();
    const checks = q('[data-testid="photo-model-checks"]')!;
    const openFrom = async (code: string) => {
      vi.useFakeTimers({ toFake: ['setTimeout'] });
      try {
        await click(buttonIn(checks.querySelector(`[data-check-code="${code}"]`), EN.version.checks.correct));
        await act(async () => { vi.runAllTimers(); });
      } finally {
        vi.useRealTimers();
      }
    };
    const chosen = () => [...round()!.querySelectorAll<HTMLInputElement>('input[type="radio"]')].filter((input) => input.checked).map((input) => input.value);
    await openFrom('PART_FLOATS');
    expect(chosen()).toEqual(['PARTS']);
    await openFrom('COUNT_DIFFERS');
    expect(chosen()).toEqual([]);
  });

  const withPoint = async (mark: boolean) => {
    await mount();
    await openForm();
    await click(round()!.querySelector('input[value="PARTS"]'));
    await click(buttonIn(round(), EN.round.newPoint));
    await type(round()!.querySelector('textarea'), 'This must be an L, not a triangle.');
    if (mark) await click(buttonIn(q('[data-testid="compare-render"]'), 'Model image: Top left'));
    await click(buttonIn(round(), EN.round.addPoint));
    await click(buttonIn(round(), EN.round.send));
    await flush();
  };
  it.each([
    [400, 'LAYER_INVALID', 'layer'], [400, 'LAYERS_MIXED', 'layer'], [400, 'BASE_INVALID', 'base'],
    [400, 'RENDER_MARK_INVALID', 'point'], [400, 'TEXT_INVALID', 'point'], [400, 'POINTS_COUNT', 'points'], [400, 'ROUND_INVALID', 'form'], [400, 'COUNTS_INVALID', 'form'],
    [409, 'PHOTO_MODEL_WORKING', 'form'], [409, 'PHOTO_MODEL_RUN_ENDING', 'form'], [409, 'PHOTO_MODEL_NO_RUN', 'form'], [409, 'PHOTO_MODEL_IN_REVIEW', 'form'], [400, 'PHOTO_MARK_INVALID', 'form'],
  ])('%i %s: its own sentence, tied to the %s it names, and the form kept', async (status, code, target) => {
    answers[`POST /vendor/products/${P}/photo-model/corrections`] = new ApiError({ statusCode: status, code, message: code, field: 'points' });
    await withPoint(true);
    const alert = q('[data-testid="round-error"]')!;
    const own = (EN.errors.round as Record<string, string>)[code] ?? (EN.errors as unknown as Record<string, string>)[code];
    expect(alert.textContent).toBe(own);
    const id = alert.id;
    if (target === 'layer') expect(q('[data-testid="round-layers"]')!.getAttribute('aria-describedby')).toBe(id);
    if (target === 'base') expect(q('[data-testid="round-base"]')!.getAttribute('aria-invalid')).toBe('true');
    if (target === 'point') expect(q('[data-round-point="0"]')!.getAttribute('aria-describedby')).toBe(id);
    if (target === 'points') expect(q('[data-testid="round-points"]')!.getAttribute('aria-invalid')).toBe('true');
    // Nothing was lost: the point is still there to correct and send again.
    expect(q('[data-round-point="0"]')).not.toBeNull();
    expect(buttonIn(round(), EN.round.send)!.disabled).toBe(false);
  });

  it('a mark refusal points only at the points that have such a mark', async () => {
    answers[`POST /vendor/products/${P}/photo-model/corrections`] = error(400, 'PHOTO_MARK_INVALID');
    await withPoint(true);
    // The one point has a render mark, not a photo mark: it is not marked as the faulty one.
    expect(q('[data-round-point="0"]')!.hasAttribute('data-invalid')).toBe(false);
  });

  it('the cap: which one was reached, never an amount', async () => {
    answers[`POST /vendor/products/${P}/photo-model/corrections`] = error(409, 'PHOTO_MODEL_CAP_REACHED', { reason: 'SPEND', options: ['ACCEPT_EXISTING', 'ASK_TEAM'] });
    await withPoint(false);
    expect(q('[data-testid="round-error"]')!.textContent).toBe(EN.errors.PHOTO_MODEL_CAP_REACHED_SPEND);
    expect(body()).not.toMatch(/USD|\$/);
  });

  it('a CORRECT row leads into the form with its layer chosen; PARTS_REMOVED says what happened and both ways out', async () => {
    answers[`/vendor/products/${P}/photo-model`] = state({
      versions: [version(V1, 1, { checks: [
        { code: 'COLOUR_DIFFERS', layer: 'materials', level: 'FLAG', question: false, reshoot: false, action: 'CORRECT' },
        { code: 'PARTS_REMOVED', layer: 'structure', level: 'FAIL', question: false, reshoot: false, action: 'CORRECT' },
      ] })],
    });
    await mount();
    const checks = q('[data-testid="photo-model-checks"]')!;
    expect(checks.textContent).not.toContain('coming to this page soon.Asking');
    const removed = checks.querySelector('[data-check-code="PARTS_REMOVED"]')!;
    expect(removed.querySelector('[data-check-explain]')!.textContent).toBe(EN.version.checks.explain.PARTS_REMOVED);
    // Both ways out for real: correct it, or confirm it (which ticks it in the accept step).
    expect(removed.querySelector('[data-check-confirm]')!.textContent).toBe(EN.version.checks.confirm);
    expect(removed.querySelector('[data-check-confirm-soon]')).toBeNull();
    vi.useFakeTimers({ toFake: ['setTimeout'] });
    try {
      await click(buttonIn(checks.querySelector('[data-check-code="COLOUR_DIFFERS"]'), EN.version.checks.correct));
      await act(async () => { vi.runAllTimers(); });
    } finally {
      vi.useRealTimers();
    }
    expect(round()!.getAttribute('data-round-open')).toBe('true');
    expect(round()!.querySelector<HTMLInputElement>('input[value="SURFACE"]')!.checked).toBe(true);
  });

  it('canCorrect false: no form, the reason instead; a reached cap says which and what the vendor can do', async () => {
    answers[`/vendor/products/${P}/photo-model`] = state({}, { canCorrect: false, reached: 'ROUNDS', roundsLeft: 0, whenReached: ['ACCEPT_EXISTING', 'ASK_TEAM'] });
    await mount();
    expect(round()).toBeNull();
    expect(q('[data-testid="round-unavailable"]')!.textContent).toBe(EN.limits.reached.ROUNDS);
    const card = q('[data-testid="photo-model-limits"]')!;
    expect(card.getAttribute('data-reached')).toBe('ROUNDS');
    expect(card.querySelector('[data-testid="rounds-left"]')!.textContent).toBe(EN.limits.roundsNone);
    expect([...card.querySelectorAll('li')].map((li) => li.textContent)).toEqual([EN.limits.option.ACCEPT_EXISTING, `${EN.limits.option.ASK_TEAM}${EN.limits.askTeamLink}`]);
    // "Ask our team" names a real way: the model request of the 3D support page.
    expect(card.querySelector('[data-cap-option="ASK_TEAM"] a')!.getAttribute('href')).toBe('/vendor/3d-support');
    expect(card.textContent).not.toMatch(/USD|\$|cost/i);
  });

  it('rounds left in words and numbers; a working run says why no round can start', async () => {
    answers[`/vendor/products/${P}/photo-model`] = state({ status: 'WORKING', step: 'BUILDING' }, { canCorrect: false });
    await mount();
    expect(q('[data-testid="rounds-left"]')!.textContent).toBe('You have 4 rounds left for this product.');
    expect(q('[data-testid="cannot-correct"]')!.textContent).toBe(EN.limits.cannot.WORKING);
  });
});

describe('part 12: answering the questions', () => {
  const questions = [
    { id: 'q1', versionId: V1, source: 'CHECK', code: 'PARTS_INTERSECT', kind: 'YES_NO', options: [], photoIndex: null, text: null, params: { count: 2 } },
    { id: 'q2', versionId: V1, source: 'MODEL', code: 'MODEL_LEG_COUNT', kind: 'COUNT', options: [], photoIndex: 1, text: 'How many legs stand on the floor?', params: {} },
    // The stored option holds a zero-width joiner: it is shown cleaned and sent back as stored.
    { id: 'q3', versionId: V1, source: 'MODEL', code: 'MODEL_MATERIAL', kind: 'CHOICE', options: ['Me‍tal', 'Wood'], photoIndex: null, text: 'Metal or wood?', params: {} },
    { id: 'q4', versionId: V1, source: 'MODEL', code: 'UNCERTAIN', kind: 'TEXT', options: [], photoIndex: null, text: 'What is under the seat?', params: {} },
    { id: 'q5', versionId: V1, source: 'CHECK', code: 'BAR_END', kind: 'CHOICE', options: ['FLOOR', 'RING'], photoIndex: null, text: null, params: {} },
  ];
  it('closed kinds as buttons or a number, TEXT as a sentence; one sitting is sent together, once', async () => {
    answers[`/vendor/products/${P}/photo-model`] = state({ questions });
    answers[`POST /vendor/products/${P}/photo-model/answers`] = () => (answers[`/vendor/products/${P}/photo-model`] = state({ status: 'WORKING', step: 'PREPARING' }, { canCorrect: false }));
    await mount();
    const form = q('[data-testid="photo-model-questions"]')!;
    expect(form.getAttribute('data-answerable')).toBe('true');
    // A check's choice without texts for its options cannot be answered here, and says so.
    expect(form.querySelector('[data-question="q5"]')!.textContent).toContain(EN.answers.unanswerable);
    await click(buttonIn(form.querySelector('[data-question="q1"]'), EN.answers.yes));
    expect(buttonIn(form.querySelector('[data-question="q1"]'), EN.answers.yes)!.getAttribute('aria-pressed')).toBe('true');
    await type(form.querySelector('[data-question="q2"] input'), '3');
    // Shown as plain text (the joiner becomes a space), sent back as stored.
    await click(buttonIn(form.querySelector('[data-question="q3"]'), 'Me tal'));
    await type(form.querySelector('[data-question="q4"] textarea'), 'A crossbar, 1/2 of the width.');
    const send = buttonIn(form, EN.answers.send)!;
    await act(async () => {
      send.click();
      send.click();
    });
    await flush();
    const sent = posts.filter((post) => post.path.endsWith('/answers'));
    expect(sent).toHaveLength(1);
    expect(sent[0]!.body).toEqual({
      versionId: V1,
      answers: [
        { questionId: 'q1', answer: { yes: true } },
        { questionId: 'q2', answer: { count: 3 } },
        { questionId: 'q3', answer: { choice: 'Me‍tal' } },
        { questionId: 'q4', answer: { text: 'A crossbar, 1/2 of the width.' } },
      ],
    });
    expect(q('[data-testid="photo-model-working"]')).not.toBeNull();
  });

  it('a refusal that names a question is shown at that question; a count out of range is caught before sending', async () => {
    answers[`/vendor/products/${P}/photo-model`] = state({ questions });
    answers[`POST /vendor/products/${P}/photo-model/answers`] = error(400, 'ANSWER_INVALID', { questionId: 'q2' });
    await mount();
    const form = q('[data-testid="photo-model-questions"]')!;
    await type(form.querySelector('[data-question="q2"] input'), '120');
    await click(buttonIn(form, EN.answers.send));
    expect(posts).toHaveLength(0);
    expect(form.querySelector('[data-question="q2"]')!.textContent).toContain(EN.answers.countInvalid);
    await type(form.querySelector('[data-question="q2"] input'), '4');
    await click(buttonIn(form, EN.answers.send));
    await flush();
    const alert = q('[data-testid="answers-error"]')!;
    expect(alert.textContent).toBe(EN.errors.answers.ANSWER_INVALID);
    expect(q('[data-question="q2"]')!.getAttribute('data-invalid')).toBe('true');
    expect(q('[data-question="q2"] [role="group"], [data-question="q2"] input')!.getAttribute('aria-describedby')).toContain(alert.id);
  });

  it.each(['ANSWERS_INVALID', 'BASE_INVALID', 'QUESTION_UNKNOWN', 'PHOTO_MODEL_WORKING', 'PHOTO_MODEL_IN_REVIEW'])('%s has its own sentence', async (code) => {
    answers[`/vendor/products/${P}/photo-model`] = state({ questions: questions.slice(0, 1) });
    answers[`POST /vendor/products/${P}/photo-model/answers`] = error(code.startsWith('PHOTO_') ? 409 : 400, code, { questionId: 'q1' });
    await mount();
    await click(buttonIn(q('[data-question="q1"]'), EN.answers.no));
    await click(buttonIn(q('[data-testid="photo-model-questions"]'), EN.answers.send));
    await flush();
    expect(q('[data-testid="answers-error"]')!.textContent).toBe((EN.errors.answers as Record<string, string>)[code]);
  });
});

describe('part 12: the size question', () => {
  const waiting = () =>
    state({
      status: 'WAITING_ANSWER', versions: [],
      questions: [{ id: 'size', versionId: null, source: 'CHECK', code: 'SIZE_MISMATCH', kind: 'CHOICE', options: ['KEEP_ENTERED', 'USE_SCAN', 'NEW_SIZE'], photoIndex: null, text: null, params: { scanLongMm: 812, scanShortMm: 455, scanHeightMm: 905, declaredLongMm: 600, declaredShortMm: 560, declaredHeightMm: 820 } }],
    }, { canCorrect: false });

  it('both sizes side by side in centimetres, as long and short side; a new size is sent in metres', async () => {
    answers[`/vendor/products/${P}/photo-model`] = waiting();
    answers[`POST /vendor/products/${P}/photo-model/size-answer`] = state({ status: 'WORKING', step: 'DRAFTING', versions: [] }, { canCorrect: false });
    await mount();
    const card = q('[data-testid="photo-model-size-question"]')!;
    const rows = [...card.querySelectorAll('tbody tr')].map((tr) => [...tr.children].map((cell) => cell.textContent));
    expect(rows).toEqual([['Long side', '60 cm', '81.2 cm'], ['Short side', '56 cm', '45.5 cm'], ['Height', '82 cm', '90.5 cm']]);
    await click(card.querySelector('input[value="NEW_SIZE"]'));
    const fields = [...card.querySelectorAll<HTMLInputElement>('input[inputmode="decimal"]')];
    await type(fields[0]!, '58');
    await type(fields[1]!, '61,5');
    await type(fields[2]!, '0');
    await click(buttonIn(card, EN.sizeQuestion.send));
    expect(posts).toHaveLength(0);
    expect(card.textContent).toContain(EN.sizeQuestion.sizeInvalid);
    await type(fields[2]!, '90');
    await click(buttonIn(card, EN.sizeQuestion.send));
    await flush();
    expect(posts).toEqual([{ path: `/vendor/products/${P}/photo-model/size-answer`, body: { choice: 'NEW_SIZE', size: { width: 0.58, depth: 0.615, height: 0.9 } } }]);
  });

  it.each(['SIZE_ANSWER_INVALID', 'SIZE_INVALID', 'SIZE_SCAN_UNKNOWN', 'OPENING_SPEC_INVALID', 'PHOTO_MODEL_NOT_WAITING'])('%s has its own sentence', async (code) => {
    answers[`/vendor/products/${P}/photo-model`] = waiting();
    answers[`POST /vendor/products/${P}/photo-model/size-answer`] = error(code === 'PHOTO_MODEL_NOT_WAITING' ? 409 : 400, code);
    await mount();
    const card = q('[data-testid="photo-model-size-question"]')!;
    await click(card.querySelector('input[value="USE_SCAN"]'));
    await click(buttonIn(card, EN.sizeQuestion.send));
    await flush();
    expect(posts[0]!.body).toEqual({ choice: 'USE_SCAN' });
    expect(card.textContent).toContain((EN.errors.size as Record<string, string>)[code]);
  });
});

describe('part 13: the history', () => {
  const v2 = () => version(V2, 2, {
    parentVersionId: V1, origin: 'CORRECTION', layer: 'PARTS',
    checks: [{ code: 'PART_FLOATS', layer: 'structure', level: 'FAIL', question: false, reshoot: false, action: 'CORRECT' }, { code: 'DETAIL_UNCHECKED', layer: 'detail', level: 'NOT_CHECKED', question: false, reshoot: false, action: 'NONE' }],
  });
  const rounds = [
    { id: 'r1', origin: 'CORRECTION', layer: 'PARTS', baseVersionId: V1, createdAt: '2026-11-15T10:00:00.000Z', state: 'DONE', versionId: V2, versionN: 2,
      points: [{ text: 'Three bars join the small ring.', photo: { index: 1, rect: { x: 0.1, y: 0.1, w: 0.2, h: 0.2 } }, render: null, counts: { BARS_AT_MARK: 3 } }], answers: [] },
    { id: 'r2', origin: 'CORRECTION', layer: 'SURFACE', baseVersionId: V2, createdAt: '2026-11-15T11:00:00.000Z', state: 'FAILED', reason: 'CONSENT_WITHDRAWN', versionId: null, versionN: null,
      points: [
        { text: 'The cushion is linen.', photo: null, render: { versionId: V2, view: 'front_left', rect: { x: 0.5, y: 0.5, w: 0.2, h: 0.2 } }, counts: null },
        { text: 'The legs are oak.', photo: null, render: { versionId: V1, view: 'front', rect: { x: 0.1, y: 0.1, w: 0.1, h: 0.1 } }, counts: null },
      ], answers: [] },
  ];

  it('rounds oldest first with what the vendor wrote and what each made; old beside new with the checks that changed', async () => {
    answers[`/vendor/products/${P}/photo-model`] = state({ versions: [v2(), version(V1, 1)], rounds, reason: 'COULD_NOT_RENDER' });
    await mount();
    const history = q('[data-testid="photo-model-history"]')!;
    expect([...history.querySelectorAll('[data-history-entry]')].map((li) => li.getAttribute('data-history-entry'))).toEqual(['FIRST', 'CORRECTION', 'CORRECTION']);
    const done = history.querySelectorAll('[data-history-entry]')[1]!;
    expect(done.textContent).toContain('Correction · Parts and structure');
    expect(done.textContent).toContain('Made version 2');
    expect(done.textContent).toContain('Three bars join the small ring.');
    expect(done.textContent).toContain('Mark on Photo 2');
    expect(done.textContent).toContain('Bars meeting in the marked region: 3');
    // The failed round: failed, its own reason (not the run's), and "send again".
    const failed = history.querySelectorAll('[data-history-entry]')[2]!;
    expect(failed.getAttribute('data-round-state')).toBe('FAILED');
    expect(failed.textContent).toContain(EN.history.state.FAILED);
    expect(failed.textContent).toContain(EN.run.reason.CONSENT_WITHDRAWN);
    expect(failed.textContent).not.toContain(EN.run.reason.COULD_NOT_RENDER);
    // Old beside new: both versions' renders through the API, and the checks that changed.
    const before = mocks.apiBlob.mock.calls.length;
    await click(buttonIn(done, 'Compare version 2 with the previous one'));
    const pair = done.querySelector('[data-testid="old-beside-new"]')!;
    expect(pair.getAttribute('data-before')).toBe('1');
    expect([...pair.querySelectorAll('figcaption')].map((caption) => caption.textContent)).toEqual(['Version 1 (previous)', 'Version 2']);
    expect(pair.querySelectorAll('[role="radio"]')).toHaveLength(6);
    await flush();
    // Only the shown view of each version is fetched; another view when it is chosen.
    // (Counted from the comparison's opening: the compare view above holds version 2's front render already.)
    const fetched = (id: string, view: string) => mocks.apiBlob.mock.calls.slice(before).filter(([path]) => path === `/vendor/products/${P}/photo-model/versions/${id}/renders/${view}`).length;
    expect([fetched(V1, 'front'), fetched(V2, 'front'), fetched(V1, 'back_left'), fetched(V2, 'back_left')]).toEqual([1, 1, 0, 0]);
    await click(buttonIn(pair, EN.version.view.back_left));
    await flush();
    expect([fetched(V1, 'back_left'), fetched(V2, 'back_left')]).toEqual([1, 1]);
    expect([...pair.querySelectorAll('[data-change]')].map((li) => li.textContent)).toEqual([
      `New: ${EN.version.checks.FAIL.PART_FLOATS}`, `Fixed: ${EN.version.checks.FAIL.PARTS_INTERSECT}`, `Fixed: ${EN.version.checks.FLAG.COLOUR_DIFFERS}`,
    ]);
    // Fixed cameras: the scan review's note about the file's axes does not apply.
    expect(pair.textContent).not.toContain(en.captureReview.axesNote);
  });

  it('part 8: a FRAME round and its version: the layer\'s label in the history, the version card, and old beside new with its rows', async () => {
    const framed = version(V2, 2, {
      parentVersionId: V1, origin: 'CORRECTION', layer: 'FRAME',
      checks: [
        { code: 'COUNT_DIFFERS', layer: 'counts', level: 'FAIL', question: false, reshoot: false, action: 'CORRECT' },
        { code: 'PARTS_REMOVED', layer: 'structure', level: 'FAIL', question: false, reshoot: false, action: 'CORRECT' },
        { code: 'FRAME_UNMEASURED', layer: 'frame', level: 'OK', question: false, reshoot: false, action: 'NONE' },
      ],
      uncheckedLayers: [],
    });
    const frameRound = { id: 'rf', origin: 'CORRECTION', layer: 'FRAME', baseVersionId: V1, createdAt: '2026-11-15T10:00:00.000Z', state: 'DONE', versionId: V2, versionN: 2,
      points: [{ text: 'Four legs, not three.', photo: null, render: null, counts: { LEGS: 4 } }], answers: [] };
    answers[`/vendor/products/${P}/photo-model`] = state({ versions: [framed, version(V1, 1)], rounds: [frameRound] });
    await mount();
    const entry = q('[data-history-entry="CORRECTION"]')!;
    expect(entry.textContent).toContain(`${EN.history.origin.CORRECTION} · ${EN.round.layer.FRAME.title}`);
    expect(entry.textContent).toContain('Legs: 4');
    // The version card shows the FRAME version's rows like any other.
    const card = q('[data-testid="photo-model-version"]')!;
    expect(card.getAttribute('data-version')).toBe('2');
    expect(card.querySelector('[data-check-code="COUNT_DIFFERS"]')!.firstChild!.textContent).toBe(EN.version.checks.FAIL.COUNT_DIFFERS);
    expect(card.querySelector('[data-check-code="PARTS_REMOVED"]')!.firstChild!.textContent).toBe(EN.version.checks.FAIL.PARTS_REMOVED);
    expect(q('[data-testid="photo-model-compare"]')).not.toBeNull();
    await click(buttonIn(entry, 'Compare version 2 with the previous one'));
    const pair = entry.querySelector('[data-testid="old-beside-new"]')!;
    expect([...pair.querySelectorAll('[data-change="added"]')].map((li) => li.textContent)).toEqual([
      `New: ${EN.version.checks.FAIL.COUNT_DIFFERS}`, `New: ${EN.version.checks.FAIL.PARTS_REMOVED}`,
    ]);
    expect(pair.querySelector('[data-change="other"]')).toBeNull();
    expect(host.innerHTML).not.toMatch(/COUNT_DIFFERS<|>FRAME<|vendorPhotoModel\./);
  });

  it('part 8 review: a FRAME correction run as parts says so in the history, on the card and beside its parent; each row reads what it found, in the accept step too', async () => {
    const framed = version(V2, 2, {
      parentVersionId: V1, origin: 'CORRECTION', layer: 'FRAME', ranAs: 'PARTS',
      checks: [
        { code: 'COUNT_DIFFERS', layer: 'counts', level: 'FAIL', question: false, reshoot: false, action: 'CORRECT', sources: ['STATED'] },
        { code: 'PARTS_REMOVED', layer: 'structure', level: 'FAIL', question: false, reshoot: false, action: 'CORRECT', sources: ['PARTS'] },
        { code: 'FRAME_UNMEASURED', layer: 'frame', level: 'NOT_CHECKED', question: false, reshoot: false, action: 'NONE', reason: 'NOT_MEASURED' },
      ],
      uncheckedLayers: ['frame'],
    });
    const frameRound = { id: 'rf', origin: 'CORRECTION', layer: 'FRAME', baseVersionId: V1, createdAt: '2026-11-15T10:00:00.000Z', state: 'DONE', versionId: V2, versionN: 2,
      points: [{ text: 'Four legs, not three.', photo: null, render: null, counts: { LEGS: 4 } }], answers: [] };
    answers[`/vendor/products/${P}/photo-model`] = state({ versions: [framed, version(V1, 1)], rounds: [frameRound] });
    await mount();
    const entry = q('[data-history-entry="CORRECTION"]')!;
    expect(entry.querySelector('[data-history-ran-as]')!.textContent).toBe(EN.version.ranAsParts);
    const card = q('[data-testid="photo-model-version"]')!;
    expect(card.querySelector('[data-testid="photo-model-version-origin"]')!.textContent).toBe(`${EN.history.origin.CORRECTION} · ${EN.round.layer.FRAME.title}`);
    expect(card.querySelector('[data-testid="photo-model-version-ran-as"]')!.textContent).toBe(EN.version.ranAsParts);
    expect(card.querySelector('[data-check-code="COUNT_DIFFERS"]')!.firstChild!.textContent).toBe(EN.version.checks.source.COUNT_DIFFERS.STATED);
    expect([...card.querySelectorAll('[data-testid="photo-model-unchecked"] li')].map((li) => li.textContent)).toEqual([EN.version.checks.reason.FRAME_UNMEASURED.OTHER]);
    await click(buttonIn(entry, 'Compare version 2 with the previous one'));
    const origins = entry.querySelector('[data-testid="old-beside-new-origins"]')!;
    // Review of bee8df2b (m9): the new side is the entry's own version; its origin and "made as parts" are said once, above.
    expect([...origins.querySelectorAll('li')].map((li) => li.textContent)).toEqual([`Version 1 (previous) · ${EN.history.first}`]);
    expect(entry.textContent!.split(EN.version.ranAsParts)).toHaveLength(2);
    expect(entry.textContent!.split(EN.round.layer.FRAME.title)).toHaveLength(2);
    // The accept step reads the row's own sentence, as the card does.
    await click(buttonIn(card, EN.accept.open.replace('{{n}}', '2')));
    const step = q('[data-testid="photo-model-accept"]')!;
    expect(step.querySelector('[data-accept-key="COUNT_DIFFERS"] p')!.textContent).toBe(EN.version.checks.source.COUNT_DIFFERS.STATED);
    expect(step.querySelector('[data-accept-key="PARTS_REMOVED"] p')!.textContent).toBe(EN.version.checks.FAIL.PARTS_REMOVED);
    expect(host.innerHTML).not.toMatch(/NO_SCAN|STATED<|vendorPhotoModel\./);
  });

  it('review of bee8df2b: the round\'s own ranAs comes first; a failed FRAME round that ran as parts says it was tried as one', async () => {
    // The version does not say (an older projection); the round does.
    const framed = version(V2, 2, { parentVersionId: V1, origin: 'CORRECTION', layer: 'FRAME', checks: [], uncheckedLayers: [] });
    const done = { id: 'rf', origin: 'CORRECTION', layer: 'FRAME', ranAs: 'PARTS', baseVersionId: V1, createdAt: '2026-11-15T10:00:00.000Z', state: 'DONE', versionId: V2, versionN: 2,
      points: [{ text: 'Four legs, not three.', photo: null, render: null, counts: null }], answers: [] };
    const failed = { id: 'rg', origin: 'CORRECTION', layer: 'FRAME', ranAs: 'PARTS', baseVersionId: V2, createdAt: '2026-11-15T11:00:00.000Z', state: 'FAILED', reason: 'COULD_NOT_RENDER', versionId: null, versionN: null,
      points: [{ text: 'A crossbar.', photo: null, render: null, counts: null }], answers: [] };
    // A round the frame layer took: nothing said, whatever the version says.
    const asFrame = { id: 'rh', origin: 'CORRECTION', layer: 'FRAME', ranAs: 'FRAME', baseVersionId: V2, createdAt: '2026-11-15T12:00:00.000Z', state: 'FAILED', reason: null, versionId: null, versionN: null,
      points: [{ text: 'Two rings.', photo: null, render: null, counts: null }], answers: [] };
    answers[`/vendor/products/${P}/photo-model`] = state({ versions: [framed, version(V1, 1)], rounds: [done, failed, asFrame] });
    await mount();
    const entries = [...q('[data-testid="photo-model-history"]')!.querySelectorAll('[data-history-entry="CORRECTION"]')];
    expect(entries.map((entry) => entry.querySelector('[data-history-ran-as]')?.textContent ?? null)).toEqual([EN.version.ranAsParts, EN.history.ranAsPartsFailed, null]);
  });

  it('send again puts the failed round\'s points back; a render mark of another version is dropped and the form says so', async () => {
    answers[`/vendor/products/${P}/photo-model`] = state({ versions: [v2(), version(V1, 1)], rounds });
    await mount();
    await click(buttonIn(q('[data-history-entry="CORRECTION"][data-round-state="FAILED"]'), EN.history.resend));
    await flush();
    expect(round()!.getAttribute('data-round-open')).toBe('true');
    expect(round()!.querySelector<HTMLInputElement>('input[value="SURFACE"]')!.checked).toBe(true);
    const points = [...round()!.querySelectorAll('[data-round-point]')];
    expect(points.map((li) => li.querySelector('p:nth-child(2)')!.textContent)).toEqual(['The cushion is linen.', 'The legs are oak.']);
    expect(points[0]!.textContent).toContain('Mark on the model, Front left view');
    expect(points[1]!.textContent).not.toContain('Mark on the model');
    expect(round()!.textContent).toContain(EN.round.refilled);
    expect(round()!.textContent).toContain(EN.round.marksDropped);
  });

  it('an earlier version can be shown: it is the base, the form says later corrections are left out, and render marks do not follow', async () => {
    answers[`/vendor/products/${P}/photo-model`] = state({ versions: [v2(), version(V1, 1)], rounds: rounds.slice(0, 1) });
    await mount();
    expect(q('[data-testid="photo-model-version"]')!.getAttribute('data-version')).toBe('2');
    await openForm();
    await click(round()!.querySelector('input[value="PARTS"]'));
    await click(buttonIn(round(), EN.round.newPoint));
    await type(round()!.querySelector('textarea'), 'Go back.');
    await click(buttonIn(q('[data-testid="compare-render"]'), 'Model image: Centre'));
    await click(buttonIn(round(), EN.round.addPoint));
    // OC-39: the version stands above the history, so choosing one there brings it into view.
    const into = vi.fn(), before = Element.prototype.scrollIntoView;
    Element.prototype.scrollIntoView = into;
    await click(buttonIn(q('[data-history-entry="FIRST"]'), 'Show version 1'));
    expect(q('[data-testid="photo-model-version"]')!.getAttribute('data-version')).toBe('1');
    expect(q('[data-testid="version-older"]')!.textContent).toContain('Showing version 1.');
    await act(async () => { await new Promise((done) => setTimeout(done, 5)); });
    Element.prototype.scrollIntoView = before;
    expect((into.mock.contexts as Element[]).some((element) => element.contains(q('[data-testid="photo-model-version"]')))).toBe(true);
    expect(q('[data-history-entry="FIRST"]')!.textContent).toContain('This version is open');
    expect(q('[data-testid="version-older"]')!.textContent).toContain(EN.round.olderBase);
    expect(q('[data-testid="round-base"]')!.textContent).toBe('Version 1 will be corrected.');
    expect(q('[data-testid="round-older-base"]')!.textContent).toBe(EN.round.olderBase);
    expect(q('[data-round-point="0"]')!.textContent).not.toContain('Mark on the model');
    expect(round()!.textContent).toContain(EN.round.marksDropped);
    answers[`POST /vendor/products/${P}/photo-model/corrections`] = state({ status: 'WORKING' }, { canCorrect: false });
    await click(buttonIn(round(), EN.round.send));
    await flush();
    expect(posts[0]!.body).toEqual({ layer: 'PARTS', baseVersionId: V1, points: [{ text: 'Go back.' }] });
  });

  it('an ended run keeps its records in the history, without images', async () => {
    answers[`/vendor/products/${P}/photo-model`] = { run: run({ status: 'EXPIRED', canCancel: false, filesPurged: true, versions: [version(V2, 2, { parentVersionId: V1, renders: [], glbPath: null }), version(V1, 1, { renders: [], glbPath: null })], rounds: rounds.slice(0, 1) }), roundsLeft: 4, canStart: true, limits: limits({ canCorrect: false }) };
    await mount();
    const history = q('[data-testid="photo-model-history"]')!;
    expect(history.textContent).toContain(EN.history.purged);
    expect(history.textContent).toContain('Three bars join the small ring.');
    await click(buttonIn(history, 'Compare version 2 with the previous one'));
    expect(history.querySelector('[data-testid="old-beside-new"]')!.textContent).toContain(EN.history.purged);
    expect(mocks.apiBlob).not.toHaveBeenCalled();
    // No "send again" on an ended run.
    expect(q('[data-testid="photo-model-round"]')).toBeNull();
  });
});

describe('OC-00 rules 12 and 19 for the new fields', () => {
  it('a response carrying cost, tokens, model, draft or another user\'s id in the rounds, points, answers and limits: none of it reaches the DOM', async () => {
    const planted = { cost: 1.42, costUsd: '1.42 USD', tokens: 31234, outputTokens: 23249, model: 'claude-fable-5-2', draft: { parts: ['SECRET_PART'] }, createdById: 'SECRET_USER_7', answeredById: 'OTHER_USER_9', score: 87.5 };
    answers[`/vendor/products/${P}/photo-model`] = {
      ...state({
        ...planted,
        versions: [{ ...version(V2, 2, { parentVersionId: V1, origin: 'CORRECTION', layer: 'PARTS' }), ...planted }, version(V1, 1)],
        questions: [{ id: 'q1', versionId: V2, source: 'MODEL', code: 'MODEL_X', kind: 'TEXT', options: [], photoIndex: null, text: 'Is it so?', params: { count: 1 }, ...planted }],
        rounds: [{
          id: 'r1', origin: 'CORRECTION', layer: 'PARTS', baseVersionId: V1, createdAt: '2026-11-15T10:00:00.000Z', state: 'DONE', versionId: V2, versionN: 2, ...planted,
          points: [{ text: 'Three bars.', photo: { index: 0, rect: { x: 0.1, y: 0.1, w: 0.2, h: 0.2, ...planted } }, render: null, counts: { LEGS: 3, TOKENS: 31234 }, ...planted }],
          answers: [{ questionId: 'q0', code: 'PARTS_INTERSECT', kind: 'YES_NO', answer: { yes: true, ...planted }, ...planted }],
        }],
      }),
      limits: { ...limits(), ...planted, spentUsd: 4.2, capUsd: 6 },
      ...planted,
    };
    await mount();
    await click(buttonIn(q('[data-history-entry="CORRECTION"]'), 'Compare version 2 with the previous one'));
    await flush();
    const html = host.innerHTML.toLowerCase();
    for (const leak of ['1.42', 'usd', '31234', '23249', 'claude', 'fable', 'secret', 'other_user', '87.5', '4.2', 'score', 'cost', 'token', 'draft']) expect(html, leak).not.toContain(leak);
    expect(body()).toContain('Three bars.');
    expect(body()).toContain('Legs: 3');
  });

  it('a missing text never prints a key in the new sections', async () => {
    const bare = await captureTestI18n({
      lng: 'en',
      missing: [
        'vendorPhotoModel.compare.title', 'vendorPhotoModel.compare.photoOption', 'vendorPhotoModel.round.title', 'vendorPhotoModel.round.layer.SURFACE.hint', 'vendorPhotoModel.limits.title',
        'vendorPhotoModel.limits.roundsLeft_one', 'vendorPhotoModel.limits.roundsLeft_other', 'vendorPhotoModel.history.title', 'vendorPhotoModel.history.origin.CORRECTION', 'vendorPhotoModel.answers.title',
        'vendorPhotoModel.mark.cell.4', 'vendorPhotoModel.history.changed.title', 'vendorPhotoModel.version.checks.correct', 'captureReview.loading',
      ],
    });
    answers[`/vendor/products/${P}/photo-model`] = state({
      versions: [version(V2, 2, { parentVersionId: V1, origin: 'CORRECTION', layer: 'PARTS' }), version(V1, 1)],
      questions: [{ id: 'q1', versionId: V2, source: 'CHECK', code: 'PARTS_INTERSECT', kind: 'YES_NO', options: [], photoIndex: null, text: null, params: {} }],
      rounds: [{ id: 'r1', origin: 'CORRECTION', layer: 'PARTS', baseVersionId: V1, createdAt: '2026-11-15T10:00:00.000Z', state: 'DONE', versionId: V2, versionN: 2, points: [{ text: 'x', photo: null, render: null, counts: null }], answers: [] }],
    });
    await mount(bare);
    await openForm();
    await click(round()?.querySelector('input[value="PARTS"]'));
    await click(buttonIn(round(), 'Write a new point'));
    await click(buttonIn(q('[data-history-entry="CORRECTION"]'), 'Compare version 2 with the previous one'));
    expect(host.innerHTML).not.toMatch(/vendorPhotoModel\.|captureAdvice\.|captureReview\./);
    // A layer without its sentence is not offered; a grid cell without its name cannot be pressed.
    expect([...round()!.querySelectorAll<HTMLInputElement>('input[type="radio"]')].map((input) => input.value)).toEqual(['PARTS', 'FRAME']);
  });
});

describe('OC-37: the phone opens the page at one section (?go=)', () => {
  const scrolled: Element[] = [];
  beforeEach(() => {
    scrolled.length = 0;
    Element.prototype.scrollIntoView = function scroll(this: Element) { scrolled.push(this); };
  });
  afterEach(() => { delete (Element.prototype as { scrollIntoView?: unknown }).scrollIntoView; });

  it('goes to the accept step once, and stays where the vendor scrolls after that', async () => {
    await mount(undefined, '?go=accept');
    expect(scrolled.map((element) => element.getAttribute('data-testid'))).toEqual(['accept-actions']);
    await openForm();
    expect(scrolled).toHaveLength(1);
  });

  it('opens the correction form with its marking', async () => {
    await mount(undefined, '?go=correct');
    expect(scrolled.map((element) => element.getAttribute('data-go'))).toEqual(['correct']);
    expect(round()?.getAttribute('data-round-open')).toBe('true');
  });

  it('leaves the page at its top for an unknown word, and for a section the run has not got', async () => {
    await mount(undefined, '?go=constructor');
    await act(async () => root.unmount());
    root = createRoot(host);
    await mount(undefined, '?go=answer');
    expect(scrolled).toEqual([]);
  });
});
