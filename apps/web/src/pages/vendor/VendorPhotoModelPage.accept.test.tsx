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
import { UNREAD_VENDOR_SENTENCES_RELEASED } from '../../lib/unreadSentences';
import { acceptBodyOf, acceptRequirementsOf, photoModelOf } from '../../vendor/photoModel.api';
import { VendorPhotoModelPage } from './VendorPhotoModelPage';

/**
 * OC-10a part 10 on the page, through the real hooks: the accept step, the run in review, the stored photos in the
 * compare view, and the fields added after part 10 (a point's refusal, an answer's field, a MODEL question's text in the
 * history, each failed round's own reason). Every API call is answered here.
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
const ACCEPT = (id: string) => `POST /vendor/products/${P}/photo-model/versions/${id}/accept`;

type Answer = unknown | ApiError | (() => unknown);
let answers: Record<string, Answer>;
let posts: { path: string; body: unknown }[];

const limits = (extra: Record<string, unknown> = {}) => ({ roundsLeft: 4, allowance: 'AVAILABLE', reached: null, whenReached: [], canCorrect: true, layers: ['PARTS', 'SURFACE'], ...extra });
const CHECKS = [
  { code: 'PARTS_INTERSECT', layer: 'structure', level: 'FAIL', question: true, reshoot: false, action: 'ANSWER' },
  { code: 'PARTS_INTERSECT', layer: 'structure', level: 'FAIL', question: true, reshoot: false, action: 'ANSWER' },
  { code: 'PATTERN_SEAM', layer: 'materials', level: 'FAIL', question: false, reshoot: false, action: 'TEAM' },
  { code: 'COLOUR_DIFFERS', layer: 'materials', level: 'FLAG', question: false, reshoot: false, action: 'CORRECT' },
  { code: 'DETAIL_UNCHECKED', layer: 'detail', level: 'NOT_CHECKED', question: false, reshoot: false, action: 'NONE' },
];
const version = (id: string, n: number, extra: Record<string, unknown> = {}) => ({
  id, n, parentVersionId: null, origin: 'FIRST', layer: null, createdAt: `2026-11-15T09:0${n}:00.000Z`, band: 'NEEDS_WORK', checks: CHECKS,
  uncheckedLayers: ['detail'], renders: renders(id), glbPath: `/api/v1/vendor/products/${P}/photo-model/versions/${id}/glb`, accepted: false, ...extra,
});
const run = (extra: Record<string, unknown> = {}) => ({
  id: 'run-1', status: 'READY', step: null, reason: null, resumeAt: null, createdAt: '2026-11-15T09:00:00.000Z', finishedAt: null, expiresAt: '2026-12-15T09:00:00.000Z',
  filesPurged: false, canCancel: true, inReview: false, versions: [version(V1, 1)], questions: [], rounds: [], ...extra,
});
const state = (runExtra: Record<string, unknown> = {}, limitsExtra: Record<string, unknown> = {}) => ({ run: run(runExtra), roundsLeft: 4, canStart: false, limits: limits(limitsExtra) });
const accepted = () => state({ status: 'ACCEPTED', inReview: true, versions: [version(V1, 1, { accepted: true })] });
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
const type = (element: HTMLTextAreaElement | HTMLInputElement | null, value: string) =>
  act(async () => {
    const proto = element instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(element, value);
    element!.dispatchEvent(new Event('input', { bubbles: true }));
  });

const mount = async (instance?: I18n) => {
  await act(async () => root.render(
    <QueryClientProvider client={client}>
      <I18nextProvider i18n={instance ?? i18n}>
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
const step = () => q('[data-testid="photo-model-accept"]');
const openStep = () => click(buttonIn(step(), 'Accept version 1'));
const item = (kind: 'code' | 'layer', key: string) => q(`[data-accept-item="${kind}"][data-accept-key="${key}"]`);
const tick = (kind: 'code' | 'layer', key: string) => click(item(kind, key)!.querySelector('input[type="checkbox"]'));
const sendButton = () => buttonIn(step(), EN.accept.send)!;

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

describe('acceptRequirementsOf and acceptBodyOf (pure)', () => {
  const parsed = (extra: Record<string, unknown> = {}) => photoModelOf(state(extra)).run!;
  it('every FAIL code once (TEAM ones too), every unchecked layer; FLAG and OK rows ask nothing', () => {
    const r = parsed();
    expect(acceptRequirementsOf(r, r.versions[0]!)).toEqual({ confirm: [{ code: 'PARTS_INTERSECT', team: false }, { code: 'PATTERN_SEAM', team: true }], answered: [], layers: ['detail'] });
  });
  it('a question of THIS version answered (not "no") clears its row; "no", another version\'s answer or a code without a question does not', () => {
    const answered = (yes: boolean, base = V1) => parsed({
      rounds: [{ id: 'r', origin: 'ANSWER', layer: null, baseVersionId: base, createdAt: '2026-11-15T10:00:00.000Z', state: 'DONE', versionId: V2, versionN: 2, points: [], answers: [{ questionId: 'q1', code: 'PARTS_INTERSECT', kind: 'YES_NO', answer: { yes } }] }],
    });
    const yes = answered(true);
    expect(acceptRequirementsOf(yes, yes.versions[0]!)).toMatchObject({ confirm: [{ code: 'PATTERN_SEAM' }], answered: ['PARTS_INTERSECT'] });
    const no = answered(false);
    expect(acceptRequirementsOf(no, no.versions[0]!).confirm.map((entry) => entry.code)).toEqual(['PARTS_INTERSECT', 'PATTERN_SEAM']);
    const other = answered(true, V2);
    expect(acceptRequirementsOf(other, other.versions[0]!).answered).toEqual([]);
  });
  it('the body: explicit values, empty maps left out', () => {
    expect(acceptBodyOf({ confirmed: ['A', 'A'], compared: ['detail'] })).toEqual({ confirmations: { A: 'PRODUCT_IS_LIKE_THIS' }, comparedLayers: { detail: true } });
    expect(acceptBodyOf({ confirmed: [], compared: [] })).toEqual({});
  });
});

describe('part 10: the accept step', () => {
  it('lists each unanswered FAIL with its sentence and each unchecked layer; sent once with exactly the documented body; then accepted and in review', async () => {
    answers[ACCEPT(V1)] = () => (answers[`/vendor/products/${P}/photo-model`] = accepted());
    await mount();
    expect(step()!.getAttribute('data-accept-open')).toBe('false');
    expect(body()).not.toContain('coming to this page soon');
    await openStep();
    expect([...host.querySelectorAll('[data-accept-item]')].map((li) => `${li.getAttribute('data-accept-item')}:${li.getAttribute('data-accept-key')}`)).toEqual(['code:PARTS_INTERSECT', 'code:PATTERN_SEAM', 'layer:detail']);
    expect(item('code', 'PARTS_INTERSECT')!.textContent).toBe(`${EN.version.checks.FAIL.PARTS_INTERSECT}${EN.accept.confirm}`);
    // A fault of ours: "accept as it is", with the line that our team looks at it.
    expect(item('code', 'PATTERN_SEAM')!.textContent).toBe(`${EN.version.checks.FAIL.PATTERN_SEAM}${EN.version.checks.action.TEAM}${EN.accept.confirmTeam}`);
    expect(item('layer', 'detail')!.textContent).toBe(`${EN.accept.layer.replace('{{layer}}', EN.version.layer.detail)}${EN.accept.compared}`);
    // What accepting does, before the button.
    expect(q('[data-testid="accept-what"]')!.textContent).toBe(`${EN.accept.whatTitle}${Object.values(EN.accept.what).join('')}`);
    // Nothing is ticked for the vendor; the button waits until every line is.
    expect([...host.querySelectorAll<HTMLInputElement>('[data-accept-item] input')].every((input) => !input.checked)).toBe(true);
    expect(sendButton().disabled).toBe(true);
    expect(step()!.textContent).toContain(EN.accept.needAll);
    await tick('code', 'PARTS_INTERSECT');
    await tick('code', 'PATTERN_SEAM');
    expect(sendButton().disabled).toBe(true);
    await tick('layer', 'detail');
    expect(sendButton().disabled).toBe(false);
    await act(async () => {
      sendButton().click();
      sendButton().click();
    });
    await flush();
    expect(posts).toEqual([{ path: `/vendor/products/${P}/photo-model/versions/${V1}/accept`, body: { confirmations: { PARTS_INTERSECT: 'PRODUCT_IS_LIKE_THIS', PATTERN_SEAM: 'ACCEPTED_AS_IS' }, comparedLayers: { detail: true } } }]);
    // After it: accepted and in review; the step, the form, the cancel and the photo changes are gone, each with why.
    expect(q('[data-testid="photo-model-run"]')!.getAttribute('data-run-status')).toBe('ACCEPTED');
    expect(q('[data-testid="photo-model-in-review"]')!.textContent).toBe(EN.run.inReview);
    expect(step()).toBeNull();
    expect(q('[data-testid="photo-model-round"]')).toBeNull();
    expect(q('[data-testid="round-unavailable"]')!.textContent).toBe(EN.limits.cannot.IN_REVIEW);
    expect(buttonIn(host, EN.run.cancel)).toBeUndefined();
    expect(q('[data-testid="cancel-in-review"]')!.textContent).toBe(EN.run.cancelInReview);
    expect(q('[data-testid="photo-upload-reason"]')!.textContent).toBe(EN.slots.appendBlocked.IN_REVIEW);
    expect(buttonIn(q('[data-testid="photo-slots"]'), EN.slots.replaceStart)!.disabled).toBe(true);
    expect(q('[data-testid="photo-model-version"]')!.textContent).toContain(EN.version.accepted);
  });

  it('a FAIL whose question of this version was answered needs no confirmation; one answered "no" still does', async () => {
    const answerRound = (yes: boolean) => [{ id: 'r', origin: 'ANSWER', layer: null, baseVersionId: V1, createdAt: '2026-11-15T10:00:00.000Z', state: 'DONE', versionId: V2, versionN: 2, points: [], answers: [{ questionId: 'q1', code: 'PARTS_INTERSECT', kind: 'YES_NO', answer: { yes } }] }];
    answers[`/vendor/products/${P}/photo-model`] = state({ versions: [version(V2, 2, { parentVersionId: V1, origin: 'ANSWER', checks: CHECKS.slice(2) }), version(V1, 1)], rounds: answerRound(true) });
    await mount();
    await click(buttonIn(q('[data-testid="photo-model-history"]'), 'Show version 1'));
    await openStep();
    expect(item('code', 'PARTS_INTERSECT')).toBeNull();
    expect(item('code', 'PATTERN_SEAM')).not.toBeNull();
    act(() => root.unmount());
    root = createRoot(host);
    client.clear();
    answers[`/vendor/products/${P}/photo-model`] = state({ versions: [version(V2, 2, { parentVersionId: V1, origin: 'ANSWER', checks: CHECKS.slice(2) }), version(V1, 1)], rounds: answerRound(false) });
    await mount();
    await click(buttonIn(q('[data-testid="photo-model-history"]'), 'Show version 1'));
    await openStep();
    expect(item('code', 'PARTS_INTERSECT')).not.toBeNull();
  });

  it('409 INCOMPLETE: what the server still misses is added and marked, a code without a text gets a neutral line, never its code', async () => {
    answers[`/vendor/products/${P}/photo-model`] = state({ versions: [version(V1, 1, { checks: CHECKS.slice(2, 4), uncheckedLayers: [] })] });
    answers[ACCEPT(V1)] = error(409, 'PHOTO_MODEL_ACCEPT_INCOMPLETE', { unconfirmed: ['PATTERN_SEAM', 'BUILDER_SECRET_CODE'], unticked: ['counts'] });
    await mount();
    await openStep();
    await tick('code', 'PATTERN_SEAM');
    await click(sendButton());
    await flush();
    const alert = q('[data-testid="accept-error"]')!;
    expect(alert.textContent).toBe(EN.errors.accept.PHOTO_MODEL_ACCEPT_INCOMPLETE);
    expect(item('code', 'BUILDER_SECRET_CODE')!.textContent).toBe(`${EN.accept.failOther.replace('{{n}}', '1')}${EN.accept.confirm}`);
    expect(item('code', 'BUILDER_SECRET_CODE')!.getAttribute('data-invalid')).toBe('true');
    expect(item('code', 'BUILDER_SECRET_CODE')!.getAttribute('aria-describedby')).toBe(alert.id);
    expect(item('layer', 'counts')!.getAttribute('data-invalid')).toBe('true');
    // The code reaches the DOM only as the row's data key; no text reads it.
    expect(body()).not.toContain('BUILDER_SECRET_CODE');
    expect(sendButton().disabled).toBe(true);
    await tick('code', 'BUILDER_SECRET_CODE');
    await tick('layer', 'counts');
    answers[ACCEPT(V1)] = () => (answers[`/vendor/products/${P}/photo-model`] = accepted());
    await click(sendButton());
    await flush();
    // The word of each tick shown: a fault of ours "as it is"; a code the version does not list and the 409 does not mark, the vendor's.
    expect(posts.at(-1)!.body).toEqual({ confirmations: { PATTERN_SEAM: 'ACCEPTED_AS_IS', BUILDER_SECRET_CODE: 'PRODUCT_IS_LIKE_THIS' }, comparedLayers: { counts: true } });
  });

  it('review M2: a TEAM code that only the 409 names reads "accept as it is" with the team line, from `unconfirmedChecks`', async () => {
    answers[`/vendor/products/${P}/photo-model`] = state({ versions: [version(V1, 1, { checks: CHECKS.slice(3, 4), uncheckedLayers: [] })] });
    answers[ACCEPT(V1)] = error(409, 'PHOTO_MODEL_ACCEPT_INCOMPLETE', {
      unconfirmed: ['BOUNDS_UNDERFILLED', 'SOMETHING_ELSE'],
      unconfirmedChecks: [{ code: 'BOUNDS_UNDERFILLED', team: true }, { code: 'SOMETHING_ELSE', team: false }],
      unticked: [],
    });
    await mount();
    await openStep();
    // Nothing to tick before the server answers: the version on the page has no FAIL.
    expect(host.querySelectorAll('[data-accept-item]')).toHaveLength(0);
    await click(sendButton());
    await flush();
    const team = item('code', 'BOUNDS_UNDERFILLED')!;
    expect(team.textContent).toContain(EN.version.checks.action.TEAM);
    expect(team.textContent).toContain(EN.accept.confirmTeam);
    expect(team.textContent).not.toContain(EN.accept.confirm);
    const own = item('code', 'SOMETHING_ELSE')!;
    expect(own.textContent).toContain(EN.accept.confirm);
    expect(own.textContent).not.toContain(EN.accept.confirmTeam);
    // review m4: the focus goes to the first line the refusal marks.
    expect(document.activeElement).toBe(team.querySelector('input'));
    // Sent again with the word of each tick.
    await tick('code', 'BOUNDS_UNDERFILLED');
    await tick('code', 'SOMETHING_ELSE');
    answers[ACCEPT(V1)] = () => (answers[`/vendor/products/${P}/photo-model`] = accepted());
    await click(sendButton());
    await flush();
    expect(posts.at(-1)!.body).toEqual({ confirmations: { BOUNDS_UNDERFILLED: 'ACCEPTED_AS_IS', SOMETHING_ELSE: 'PRODUCT_IS_LIKE_THIS' } });
  });

  it('review M2: a FAIL row without an action is TEAM as the API derives it; a code with one row the vendor can act on is not', async () => {
    answers[`/vendor/products/${P}/photo-model`] = state({ versions: [version(V1, 1, {
      checks: [
        { ...CHECKS[2], action: null },
        { code: 'BOUNDS_UNDERFILLED', layer: 'structure', level: 'FAIL', question: false, reshoot: false, action: 'TEAM' },
        { code: 'BOUNDS_UNDERFILLED', layer: 'structure', level: 'FAIL', question: false, reshoot: false, action: 'CORRECT' },
      ],
      uncheckedLayers: [],
    })] });
    await mount();
    await openStep();
    // A tile seam is ours.
    expect(item('code', 'PATTERN_SEAM')!.textContent).toContain(EN.accept.confirmTeam);
    // One row of the code is the vendor's: "the product is like this" (the API records PRODUCT_IS_LIKE_THIS then).
    expect(item('code', 'BOUNDS_UNDERFILLED')!.textContent).toContain(EN.accept.confirm);
    expect(item('code', 'BOUNDS_UNDERFILLED')!.textContent).not.toContain(EN.accept.confirmTeam);
  });

  it('review m4: a refusal that marks no line moves the focus to the sentence that says what went wrong', async () => {
    answers[ACCEPT(V1)] = error(409, 'PHOTO_MODEL_RUN_ENDING');
    await mount();
    await openStep();
    for (const [kind, key] of [['code', 'PARTS_INTERSECT'], ['code', 'PATTERN_SEAM'], ['layer', 'detail']] as const) await tick(kind, key);
    await click(sendButton());
    await flush();
    expect(document.activeElement).toBe(q('[data-testid="accept-error"]'));
    expect(q('[data-testid="accept-error"]')!.textContent).toBe(EN.errors.accept.PHOTO_MODEL_RUN_ENDING);
  });

  it('review m5: after a successful accept the focus lands on the line that took the step\'s place', async () => {
    answers[ACCEPT(V1)] = () => (answers[`/vendor/products/${P}/photo-model`] = accepted());
    await mount();
    await openStep();
    for (const [kind, key] of [['code', 'PARTS_INTERSECT'], ['code', 'PATTERN_SEAM'], ['layer', 'detail']] as const) await tick(kind, key);
    sendButton().focus();
    await click(sendButton());
    await flush();
    expect(step()).toBeNull();
    const note = q('[data-testid="accept-in-review"]')!;
    expect(note.textContent).toBe(EN.accept.inReviewNote);
    expect(document.activeElement).toBe(note);
  });

  it('review m5: a poll that brings a newer version while the step is open resets the ticks, says so, and puts the focus on that line', async () => {
    await mount();
    await openStep();
    await tick('code', 'PARTS_INTERSECT');
    // The vendor is on that tick (a click in jsdom does not move the focus by itself).
    act(() => item('code', 'PARTS_INTERSECT')!.querySelector('input')!.focus());
    answers[`/vendor/products/${P}/photo-model`] = state({ versions: [version(V2, 2, { parentVersionId: V1, origin: 'CORRECTION', layer: 'PARTS' }), version(V1, 1)] });
    await act(async () => { await client.invalidateQueries(); });
    await flush();
    expect(step()!.getAttribute('data-accept-open')).toBe('false');
    const reset = q('[data-testid="accept-ticks-reset"]')!;
    expect(reset.textContent).toBe(EN.accept.ticksReset.replace('{{n}}', '2'));
    expect(document.activeElement).toBe(reset);
    // Opening the new version's step starts with nothing ticked, and the line goes.
    await click(buttonIn(step(), 'Accept version 2'));
    expect([...host.querySelectorAll<HTMLInputElement>('[data-accept-item] input')].every((input) => !input.checked)).toBe(true);
    expect(q('[data-testid="accept-ticks-reset"]')).toBeNull();
  });

  it('review m6: a TEXT answer and a MODEL question\'s answer do not clear a FAIL; the check\'s own counting answer does', () => {
    const r = photoModelOf(state({
      rounds: [{
        id: 'r', origin: 'ANSWER', layer: null, baseVersionId: V1, createdAt: '2026-11-15T10:00:00.000Z', state: 'DONE', versionId: V2, versionN: 2, points: [],
        answers: [
          { questionId: 'q1', code: 'PARTS_INTERSECT', kind: 'TEXT', answer: { text: 'They touch on purpose.' }, text: null },
          { questionId: 'q2', code: 'PARTS_INTERSECT', kind: 'YES_NO', answer: { yes: true }, text: 'Do the parts touch?' },
        ],
      }],
    })).run!;
    expect(acceptRequirementsOf(r, r.versions[0]!).answered).toEqual([]);
    const counted = photoModelOf(state({
      rounds: [{ id: 'r', origin: 'ANSWER', layer: null, baseVersionId: V1, createdAt: '2026-11-15T10:00:00.000Z', state: 'DONE', versionId: V2, versionN: 2, points: [], answers: [{ questionId: 'q1', code: 'PARTS_INTERSECT', kind: 'COUNT', answer: { count: 2 }, text: null }] }],
    })).run!;
    expect(acceptRequirementsOf(counted, counted.versions[0]!).answered).toEqual(['PARTS_INTERSECT']);
  });

  it('a key the server calls unknown: that row is marked, the run is read again, and the next request leaves it out', async () => {
    answers[ACCEPT(V1)] = error(400, 'ACCEPT_CONFIRMATION_UNKNOWN', { key: 'PATTERN_SEAM', field: 'confirmations' });
    await mount();
    const reads = () => mocks.api.mock.calls.filter(([path, options]) => path === `/vendor/products/${P}/photo-model` && !options?.method).length;
    const before = reads();
    await openStep();
    for (const [kind, key] of [['code', 'PARTS_INTERSECT'], ['code', 'PATTERN_SEAM'], ['layer', 'detail']] as const) await tick(kind, key);
    await click(sendButton());
    await flush();
    expect(q('[data-testid="accept-error"]')!.textContent).toBe(EN.errors.accept.ACCEPT_CONFIRMATION_UNKNOWN);
    expect(reads()).toBeGreaterThan(before);
    // The row the server did not know is taken out of the list; what is left is still ticked.
    expect(item('code', 'PATTERN_SEAM')).toBeNull();
    answers[ACCEPT(V1)] = () => (answers[`/vendor/products/${P}/photo-model`] = accepted());
    await click(sendButton());
    await flush();
    expect(posts.at(-1)!.body).toEqual({ confirmations: { PARTS_INTERSECT: 'PRODUCT_IS_LIKE_THIS' }, comparedLayers: { detail: true } });
  });

  it.each([
    [400, 'ACCEPT_BODY_INVALID'], [400, 'ACCEPT_LAYER_UNKNOWN'], [409, 'PHOTO_MODEL_NO_RUN'], [409, 'PHOTO_MODEL_WORKING'], [409, 'PHOTO_MODEL_RUN_ENDING'],
    [409, 'PHOTO_MODEL_IN_REVIEW'], [409, 'PHOTO_MODEL_VERSION_UNAVAILABLE'], [409, 'PHOTO_SET_CONSENT_OUTDATED'], [400, 'OBJECT_CAPTURE_CONSENT_REQUIRED'],
    [400, 'OBJECT_CAPTURE_CONSENT_OUTDATED'], [503, 'PHOTO_MODEL_FILE_UNAVAILABLE'], [503, 'QUEUE_UNAVAILABLE'], [403, 'PHOTO_MODEL_NOT_OPEN'], [404, 'NOT_FOUND'],
  ])('%i %s: its own sentence, the ticks kept', async (status, code) => {
    answers[ACCEPT(V1)] = error(status, code, { key: 'detail', field: 'comparedLayers' });
    await mount();
    await openStep();
    for (const [kind, key] of [['code', 'PARTS_INTERSECT'], ['code', 'PATTERN_SEAM'], ['layer', 'detail']] as const) await tick(kind, key);
    await click(sendButton());
    await flush();
    const own = (EN.errors.accept as Record<string, string>)[code] ?? (EN.errors as unknown as Record<string, string>)[code];
    expect(own).toBeTruthy();
    expect(q('[data-testid="accept-error"]')!.textContent).toBe(own);
    expect(q('[data-testid="accept-error"]')!.getAttribute('data-error-code')).toBe(code);
  });

  it('the throttle: its sentence, and the button waits for Retry-After', async () => {
    answers[ACCEPT(V1)] = new ApiError({ statusCode: 429, code: 'RATE_LIMITED', message: 'x' }, { retryAfterSeconds: 30 });
    await mount();
    await openStep();
    for (const [kind, key] of [['code', 'PARTS_INTERSECT'], ['code', 'PATTERN_SEAM'], ['layer', 'detail']] as const) await tick(kind, key);
    await click(sendButton());
    await flush();
    expect(q('[data-testid="accept-error"]')!.textContent).toBe(EN.errors.RATE_LIMITED_in.replace('{{seconds}}', '30'));
    expect(sendButton().disabled).toBe(true);
  });

  it('PARTS_REMOVED and CHANGED_OUTSIDE_LAYER: "the product is like this" opens the step with that line ticked', async () => {
    answers[`/vendor/products/${P}/photo-model`] = state({ versions: [version(V1, 1, { checks: [{ code: 'CHANGED_OUTSIDE_LAYER', layer: 'correction', level: 'FAIL', question: false, reshoot: false, action: 'CORRECT' }], uncheckedLayers: [] })] });
    await mount();
    const row = q('[data-check-code="CHANGED_OUTSIDE_LAYER"]')!;
    expect(buttonIn(row, EN.version.checks.correct)).toBeDefined();
    vi.useFakeTimers({ toFake: ['setTimeout'] });
    try {
      await click(row.querySelector('[data-check-confirm]'));
      await act(async () => { vi.runAllTimers(); });
    } finally {
      vi.useRealTimers();
    }
    expect(step()!.getAttribute('data-accept-open')).toBe('true');
    const input = item('code', 'CHANGED_OUTSIDE_LAYER')!.querySelector<HTMLInputElement>('input')!;
    expect(input.checked).toBe(true);
    expect(document.activeElement).toBe(input);
    expect(sendButton().disabled).toBe(false);
  });

  it('while the run works: why not now; without the model file: why not at all; in review: no step', async () => {
    answers[`/vendor/products/${P}/photo-model`] = state({ status: 'WORKING', step: 'DRAFTING' }, { canCorrect: false });
    await mount();
    expect(step()).toBeNull();
    expect(q('[data-testid="accept-unavailable"]')!.textContent).toBe(EN.accept.notNow);
    act(() => root.unmount());
    root = createRoot(host);
    client.clear();
    answers[`/vendor/products/${P}/photo-model`] = state({ versions: [version(V1, 1, { glbPath: null })] });
    await mount();
    expect(q('[data-testid="accept-unavailable"]')!.textContent).toBe(EN.accept.noFile);
    act(() => root.unmount());
    root = createRoot(host);
    client.clear();
    // In review, while the API still says canCorrect (it does not read the review): nothing can be sent.
    answers[`/vendor/products/${P}/photo-model`] = accepted();
    await mount();
    expect(step()).toBeNull();
    expect(q('[data-testid="accept-unavailable"]')).toBeNull();
    expect(q('[data-testid="photo-model-round"]')).toBeNull();
    expect(buttonIn(q('[data-testid="photo-model-history"]'), EN.history.resend)).toBeUndefined();
  });

  it('a missing text never prints a key in the accept step', async () => {
    const bare = await captureTestI18n({
      lng: 'en',
      missing: ['vendorPhotoModel.accept.title', 'vendorPhotoModel.accept.what.rejected', 'vendorPhotoModel.version.layer.detail', 'vendorPhotoModel.version.checks.FAIL.PATTERN_SEAM', 'vendorPhotoModel.run.inReview'],
    });
    await mount(bare);
    await click(buttonIn(step(), 'Accept version 1'));
    expect(host.innerHTML).not.toMatch(/vendorPhotoModel\.|captureAdvice\./);
    expect(item('code', 'PATTERN_SEAM')!.textContent).toContain('one more point');
    expect(item('layer', 'detail')!.textContent).toContain('One more part');
  });
});

describe('the stored photos in the compare view', () => {
  it('the shown photo is fetched as a blob, held across polls, marked like any picture, and revoked on leaving', async () => {
    answers[`POST /vendor/products/${P}/photo-model/corrections`] = () => state({ status: 'WORKING', step: 'DRAFTING' }, { canCorrect: false });
    await mount();
    const photoCalls = () => mocks.apiBlob.mock.calls.filter(([path]) => String(path).includes('/photo-set/photos/')).length;
    expect(photoCalls()).toBe(1);
    const img = q<HTMLImageElement>('[data-testid="compare-photo"] img')!;
    // A poll brings the same set: nothing is fetched again.
    await act(async () => { await client.invalidateQueries(); });
    await flush();
    expect(photoCalls()).toBe(1);
    expect(q<HTMLImageElement>('[data-testid="compare-photo"] img')!.src).toBe(img.src);
    // Marking works on it: a keyboard mark on the photo goes into the point and the round.
    await click(buttonIn(q('[data-testid="photo-model-round"]'), EN.round.open));
    await click(q('[data-testid="photo-model-round"] input[value="PARTS"]'));
    await click(buttonIn(q('[data-testid="photo-model-round"]'), EN.round.newPoint));
    await type(q('[data-testid="photo-model-round"] textarea'), 'The seat is woven.');
    await click(buttonIn(q('[data-testid="compare-photo"]'), 'Photo: Top left'));
    await click(buttonIn(q('[data-testid="photo-model-round"]'), EN.round.addPoint));
    await click(buttonIn(q('[data-testid="photo-model-round"]'), EN.round.send));
    await flush();
    expect(posts.at(-1)!.body).toMatchObject({ points: [{ text: 'The seat is woven.', photo: { index: 0 } }] });
    const url = img.getAttribute('src')!;
    act(() => root.unmount());
    expect(revoked).toContain(url);
    root = createRoot(host);
  });

  it('review m10: flipping between photos fetches each stored photo once while the compare view stays; all revoked when it goes', async () => {
    await mount();
    const photoCalls = () => mocks.apiBlob.mock.calls.filter(([path]) => String(path).includes('/photo-set/photos/')).map(([path]) => String(path));
    const choose = async (index: string) => {
      const select = q<HTMLSelectElement>('[data-compare-side="photo"] select')!;
      await act(async () => {
        select.value = index;
        select.dispatchEvent(new Event('change', { bubbles: true }));
      });
      await flush();
    };
    await choose('1');
    await choose('0');
    await choose('1');
    expect(photoCalls().map((path) => path.split('/').at(-1))).toEqual(['0', '1']);
    expect(q<HTMLImageElement>('[data-testid="compare-photo"] img')).not.toBeNull();
    const fetched = made.slice();
    act(() => root.unmount());
    for (const url of fetched) expect(revoked).toContain(url);
    root = createRoot(host);
  });

  it('review m10: the photo heading is a label only when there is a select to label', async () => {
    answers[`/vendor/products/${P}/photo-set`] = { photoSet: { ...completeSet().photoSet, photos: [] } };
    await mount();
    const side = q('[data-compare-side="photo"]')!;
    expect(side.querySelector('label')).toBeNull();
    expect(side.textContent).toContain(EN.compare.photo);
  });

  it('review m1: a photo mark keeps its set; when the page reads another set the mark goes, with its own note', async () => {
    answers[`POST /vendor/products/${P}/photo-model/corrections`] = () => state({ status: 'WORKING', step: 'DRAFTING' }, { canCorrect: false });
    await mount();
    const round = () => q('[data-testid="photo-model-round"]');
    await click(buttonIn(round(), EN.round.open));
    await click(round()!.querySelector('input[value="PARTS"]'));
    await click(buttonIn(round(), EN.round.newPoint));
    await type(round()!.querySelector('textarea'), 'The seat is woven.');
    await click(buttonIn(q('[data-testid="compare-photo"]'), 'Photo: Top left'));
    await click(buttonIn(round(), EN.round.addPoint));
    expect(round()!.querySelector('[data-round-point="0"]')!.textContent).toContain('Mark on Photo 1');
    // A poll of the set brings another set (replaced elsewhere): photo 1 there is another picture.
    answers[`/vendor/products/${P}/photo-set`] = { photoSet: { ...completeSet().photoSet, id: 'set-2' } };
    await act(async () => { await client.invalidateQueries(); });
    await flush();
    expect(round()!.textContent).toContain(EN.round.photoMarksDropped);
    expect(round()!.textContent).not.toContain(EN.round.marksDropped);
    expect(round()!.querySelector('[data-round-point="0"]')!.textContent).not.toContain('Mark on Photo');
    await click(buttonIn(round(), EN.round.send));
    await flush();
    expect(posts.at(-1)!.body).toEqual({ layer: 'PARTS', baseVersionId: V1, points: [{ text: 'The seat is woven.' }] });
  });

  it('404: "this photo is no longer kept", no retry; another fault offers one', async () => {
    mocks.apiBlob.mockImplementation(async (path: string) => {
      if (path.endsWith('/photo-set/photos/0')) throw error(404, 'NOT_FOUND');
      if (path.endsWith('/photo-set/photos/1')) throw error(503, 'EVIDENCE_STORAGE_UNAVAILABLE');
      return new Blob(['png']);
    });
    await mount();
    const side = q('[data-compare-side="photo"]')!;
    expect(side.querySelector('[data-photo-gone]')!.textContent).toBe(EN.compare.photoGone);
    expect(buttonIn(side, EN.version.retry)).toBeUndefined();
    const select = side.querySelector('select')!;
    await act(async () => {
      select.value = '1';
      select.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await flush();
    expect(side.textContent).toContain(EN.compare.photoFailed);
    expect(buttonIn(side, EN.version.retry)).toBeDefined();
  });
});

describe('review of the committed page: the four majors and the page-level minors', () => {
  const round = () => q('[data-testid="photo-model-round"]');
  it('major 1: a poll that brings a newer version while the newest is shown drops the render marks drawn on the old one; the round goes on the new base without them', async () => {
    answers[`POST /vendor/products/${P}/photo-model/corrections`] = () => state({ status: 'WORKING', step: 'DRAFTING' }, { canCorrect: false });
    await mount();
    await click(buttonIn(round(), EN.round.open));
    await click(round()!.querySelector('input[value="PARTS"]'));
    await click(buttonIn(round(), EN.round.newPoint));
    await type(round()!.querySelector('textarea'), 'The back is taller.');
    await click(buttonIn(q('[data-testid="compare-render"]'), 'Model image: Top left'));
    await click(buttonIn(round(), EN.round.addPoint));
    expect(round()!.querySelector('[data-round-point="0"]')!.textContent).toContain('Mark on the model');
    // Not through "show": the next poll simply has version 2 as the newest.
    answers[`/vendor/products/${P}/photo-model`] = state({ versions: [version(V2, 2, { parentVersionId: V1, origin: 'CORRECTION', layer: 'PARTS' }), version(V1, 1)] });
    await act(async () => { await client.invalidateQueries(); });
    await flush();
    expect(round()!.textContent).toContain(EN.round.marksDropped);
    expect(round()!.querySelector('[data-round-point="0"]')!.textContent).not.toContain('Mark on the model');
    await click(buttonIn(round(), EN.round.send));
    await flush();
    expect(posts.at(-1)!.body).toEqual({ layer: 'PARTS', baseVersionId: V2, points: [{ text: 'The back is taller.' }] });
  });

  it.each([['start', 'OBJECT_CAPTURE_CONSENT_REQUIRED'], ['accept', 'OBJECT_CAPTURE_CONSENT_OUTDATED'], ['correction', 'CONSENT_OUTDATED']])('major 2: a %s refused for the consent (%s) reads the account again, so the consent step comes back', async (route, code) => {
    const meReads = () => mocks.api.mock.calls.filter(([path]) => path === '/users/me').length;
    if (route === 'start') {
      answers[`/vendor/products/${P}/photo-model`] = { run: null, roundsLeft: 4, canStart: true, limits: limits({ canCorrect: false }) };
      answers[`POST /vendor/products/${P}/photo-model`] = error(400, code);
    } else if (route === 'accept') answers[ACCEPT(V1)] = error(400, code);
    else answers[`POST /vendor/products/${P}/photo-model/corrections`] = error(400, code);
    await mount();
    const before = meReads();
    // The account says the consent is gone once it is read again.
    answers['/users/me'] = { id: 'u1', consents: [], objectCaptureConsent: { enabled: true, grantable: true, latest: 2, required: 1 } };
    if (route === 'start') await click(buttonIn(host, EN.start.button));
    else if (route === 'accept') {
      await openStep();
      for (const [kind, key] of [['code', 'PARTS_INTERSECT'], ['code', 'PATTERN_SEAM'], ['layer', 'detail']] as const) await tick(kind, key);
      await click(sendButton());
    } else {
      await click(buttonIn(round(), EN.round.open));
      await click(round()!.querySelector('input[value="PARTS"]'));
      await click(buttonIn(round(), EN.round.newPoint));
      await type(round()!.querySelector('textarea'), 'x');
      await click(buttonIn(round(), EN.round.addPoint));
      await click(buttonIn(round(), EN.round.send));
    }
    await flush();
    expect(meReads()).toBeGreaterThan(before);
    expect(q('[data-testid="photo-consent"]')!.getAttribute('data-consent-state')).toBe('ask');
  });

  // 9a4b0357: the server counts only a grant of the exact text (version, locale, sha256) that can be granted now, and the
  // account lists a grant by its version alone: after the refusal the account read again still shows the v2 grant.
  it.each([
    ['a new grant: the step says granted', { created: true, grantedAt: '2026-11-15T10:00:00.000Z', textVersion: 2 }, 'granted'],
    ['the refused grant kept: the step says it was not renewed', { created: false, grantedAt: '2026-11-10T00:00:00.000Z', textVersion: 2 }, 'ask'],
  ] as const)('a start refused as OBJECT_CAPTURE_CONSENT_OUTDATED while the account still lists the grant asks again; %s', async (_name, granted, after) => {
    answers[`/vendor/products/${P}/photo-model`] = { run: null, roundsLeft: 4, canStart: true, limits: limits({ canCorrect: false }) };
    answers[`POST /vendor/products/${P}/photo-model`] = error(400, 'OBJECT_CAPTURE_CONSENT_OUTDATED');
    answers['POST /vendor/consents/object-capture/grant'] = () => {
      // A written grant is a new active row beside the refused one, as the account lists it when read again.
      if (granted.created) {
        const me = answers['/users/me'] as { consents: unknown[] };
        answers['/users/me'] = { ...me, consents: [{ type: 'OBJECT_CAPTURE', grantedAt: granted.grantedAt, withdrawnAt: null, textVersion: 2 }, ...me.consents] };
      }
      return granted;
    };
    await mount();
    const consent = () => q('[data-testid="photo-consent"]')!;
    expect(consent().getAttribute('data-consent-state')).toBe('granted');
    await click(buttonIn(host, EN.start.button));
    await flush();
    expect(consent().getAttribute('data-consent-state')).toBe('ask');
    expect(q('[data-testid="photo-consent-again"]')!.textContent).toBe(EN.consent.again);
    await click(consent().querySelector('input[type="checkbox"]'));
    await click(buttonIn(consent(), EN.consent.grant));
    await flush();
    expect(posts.at(-1)!.path).toBe('/vendor/consents/object-capture/grant');
    expect(consent().getAttribute('data-consent-state')).toBe(after);
    // OC-00 rule 31: `consent.notRenewed` is read and released; it is the step's own sentence, in both languages.
    if (after === 'ask') {
      // released by the owner 2026-11-16 (plan rule 31)
      expect(UNREAD_VENDOR_SENTENCES_RELEASED).toBe(true);
      expect(consent().querySelector('[role="alert"]')!.textContent).toBe(EN.consent.notRenewed);
      expect(consent().textContent).not.toContain(en.common.error);
      await act(async () => { await i18n.changeLanguage('tr'); });
      expect(consent().querySelector('[role="alert"]')!.textContent).toBe(tr.vendorPhotoModel.consent.notRenewed);
      expect(consent().textContent).not.toContain(tr.common.error);
    }
    else expect(consent().textContent).toContain(EN.consent.granted);
  });

  it('major 3: a transient 503 of the first read is an error with a retry, not "closed"', async () => {
    answers[`/vendor/products/${P}/photo-model`] = error(503, 'EVIDENCE_STORAGE_UNAVAILABLE');
    await mount();
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 1_200)); });
    await flush();
    expect(q('[data-testid="photo-model-closed"]')).toBeNull();
    expect(q('[role="alert"]')!.textContent).toContain(EN.errors.EVIDENCE_STORAGE_UNAVAILABLE);
  });

  it('major 3: once the page is on screen, even PHOTO_MODEL_UNAVAILABLE on a poll keeps it, with the refresh line', async () => {
    await mount();
    answers[`/vendor/products/${P}/photo-model`] = error(503, 'PHOTO_MODEL_UNAVAILABLE');
    answers[`/vendor/products/${P}/photo-set`] = error(503, 'PHOTO_MODEL_UNAVAILABLE');
    await act(async () => { await client.refetchQueries(); });
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 1_200)); });
    await flush();
    expect(q('[data-testid="photo-model-closed"]')).toBeNull();
    expect(q('[data-testid="photo-model-version"]')).not.toBeNull();
    expect(body()).toContain(EN.refreshFailed);
  });

  it('minor: the consent tick does not carry over to another text (a language switch)', async () => {
    answers['/users/me'] = { id: 'u1', consents: [], objectCaptureConsent: { enabled: true, grantable: true, latest: 2, required: 1 } };
    await mount();
    const box = () => q<HTMLInputElement>('[data-testid="photo-consent"] input[type="checkbox"]')!;
    await click(box());
    expect(box().checked).toBe(true);
    await act(async () => { await i18n.changeLanguage('tr'); });
    expect(box().checked).toBe(false);
  });

  it('review M3: the cancel question takes the focus on "keep it" (never on the destructive choice); "keep it" and Escape give it back to the cancel button', async () => {
    await mount();
    const cancel = buttonIn(q('[data-testid="photo-model-run"]'), EN.run.cancel)!;
    cancel.focus();
    await click(cancel);
    const box = q('[data-testid="cancel-confirm"]')!;
    const keep = buttonIn(box, EN.run.cancelKeep)!;
    expect(document.activeElement).toBe(keep);
    expect(document.activeElement).not.toBe(buttonIn(box, EN.run.cancelConfirm));
    await click(keep);
    expect(q('[data-testid="cancel-confirm"]')).toBeNull();
    expect(document.activeElement).toBe(buttonIn(q('[data-testid="photo-model-run"]'), EN.run.cancel));
    // Escape anywhere in the question is "keep it": nothing is cancelled.
    await click(buttonIn(q('[data-testid="photo-model-run"]'), EN.run.cancel));
    expect(q('[data-testid="cancel-confirm"]')).not.toBeNull();
    await act(async () => {
      document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    expect(q('[data-testid="cancel-confirm"]')).toBeNull();
    expect(posts.some((post) => post.path.endsWith('/cancel'))).toBe(false);
    expect(document.activeElement).toBe(buttonIn(q('[data-testid="photo-model-run"]'), EN.run.cancel));
  });

  it('the closed page never names the feature', async () => {
    answers[`/vendor/products/${P}/photo-model`] = error(403, 'PHOTO_MODEL_NOT_OPEN');
    await mount();
    const closed = q('[data-testid="photo-model-closed"]')!;
    expect(closed.textContent).toContain(EN.closed);
    expect(closed.textContent).not.toContain(EN.title);
    expect(closed.textContent).not.toContain(EN.subtitle);
  });

  it('"send again" asks before replacing a draft in progress, with the focus in the question and back after', async () => {
    answers[`/vendor/products/${P}/photo-model`] = state({
      rounds: [{ id: 'r', origin: 'CORRECTION', layer: 'PARTS', baseVersionId: V1, createdAt: '2026-11-15T10:00:00.000Z', state: 'FAILED', reason: null, versionId: null, versionN: null, points: [{ text: 'Old point.', photo: null, render: null, counts: null }], answers: [] }],
    });
    await mount();
    await click(buttonIn(round(), EN.round.open));
    await click(round()!.querySelector('input[value="SURFACE"]'));
    await click(buttonIn(round(), EN.round.newPoint));
    await type(round()!.querySelector('textarea'), 'Mine.');
    await click(buttonIn(round(), EN.round.addPoint));
    const resend = buttonIn(q('[data-history-entry="CORRECTION"]'), EN.history.resend)!;
    resend.focus();
    await click(resend);
    const box = q('[data-testid="resend-confirm"]')!;
    expect(box.getAttribute('role')).toBe('alertdialog');
    expect(document.activeElement).toBe(buttonIn(box, EN.history.resendConfirm));
    // Keep mine: nothing replaced, the focus back on "send again".
    await click(buttonIn(box, EN.history.resendKeep));
    expect(q('[data-testid="resend-confirm"]')).toBeNull();
    expect(round()!.textContent).toContain('Mine.');
    expect(document.activeElement).toBe(resend);
    await click(resend);
    await click(buttonIn(q('[data-testid="resend-confirm"]'), EN.history.resendConfirm));
    expect(round()!.textContent).toContain('Old point.');
    expect(round()!.textContent).not.toContain('Mine.');
  });
});

describe('the fields added after part 10', () => {
  it('a refusal of one point marks that point only (details.point, 1-based)', async () => {
    answers[`POST /vendor/products/${P}/photo-model/corrections`] = error(400, 'TEXT_INVALID', { field: 'points', point: 2 });
    await mount();
    const round = () => q('[data-testid="photo-model-round"]');
    await click(buttonIn(round(), EN.round.open));
    await click(round()!.querySelector('input[value="PARTS"]'));
    for (const sentence of ['First point.', 'Second point.']) {
      await click(buttonIn(round(), EN.round.newPoint));
      await type(round()!.querySelector('textarea'), sentence);
      await click(buttonIn(round(), EN.round.addPoint));
    }
    await click(buttonIn(round(), EN.round.send));
    await flush();
    expect(q('[data-round-point="0"]')!.hasAttribute('data-invalid')).toBe(false);
    expect(q('[data-round-point="1"]')!.getAttribute('data-invalid')).toBe('true');
    expect(q('[data-round-point="1"]')!.getAttribute('aria-describedby')).toBe(q('[data-testid="round-error"]')!.id);
  });

  it('an answer refusal names its question and its field', async () => {
    answers[`/vendor/products/${P}/photo-model`] = state({ questions: [
      { id: 'q1', versionId: V1, source: 'CHECK', code: 'PARTS_INTERSECT', kind: 'YES_NO', options: [], photoIndex: null, text: null, params: {} },
      { id: 'q2', versionId: V1, source: 'MODEL', code: 'MODEL_LEGS', kind: 'COUNT', options: [], photoIndex: null, text: 'How many legs?', params: {} },
    ] });
    answers[`POST /vendor/products/${P}/photo-model/answers`] = error(400, 'ANSWER_INVALID', { field: 'answers', questionId: 'q2' });
    await mount();
    await click(buttonIn(q('[data-question="q1"]'), EN.answers.yes));
    await type(q('[data-question="q2"] input'), '4');
    await click(buttonIn(q('[data-testid="photo-model-questions"]'), EN.answers.send));
    await flush();
    const alert = q('[data-testid="answers-error"]')!;
    expect(alert.getAttribute('data-error-field')).toBe('answers');
    expect(alert.getAttribute('data-error-question')).toBe('q2');
    expect(q('[data-question="q2"]')!.getAttribute('data-invalid')).toBe('true');
    expect(q('[data-question="q1"]')!.hasAttribute('data-invalid')).toBe(false);
  });

  it('the history: a MODEL question\'s own text (plain text) beside its answer; a CHECK question by its code', async () => {
    answers[`/vendor/products/${P}/photo-model`] = state({
      versions: [version(V2, 2, { parentVersionId: V1, origin: 'ANSWER' }), version(V1, 1)],
      rounds: [{
        id: 'r', origin: 'ANSWER', layer: null, baseVersionId: V1, createdAt: '2026-11-15T10:00:00.000Z', state: 'DONE', versionId: V2, versionN: 2, points: [],
        answers: [
          { questionId: 'q1', code: 'PARTS_INTERSECT', kind: 'YES_NO', answer: { yes: true }, text: null },
          { questionId: 'q2', code: 'MODEL_LEGS', kind: 'COUNT', answer: { count: 4 }, text: '<b>How many</b> legs‮?' },
        ],
      }],
    });
    await mount();
    const entry = q('[data-history-entry="ANSWER"]')!;
    expect([...entry.querySelectorAll('li')].map((li) => li.textContent)).toEqual([
      `${EN.version.questions.CHECK.PARTS_INTERSECT} Answer: Yes`,
      '<b>How many</b> legs ? Answer: 4',
    ]);
    expect(entry.querySelector('b')).toBeNull();
  });

  it('rule 12 walk: an accept answer and in-review run carrying a score, a cost, a model name or internals put none of it on the page', async () => {
    const planted = { score: 87.5, costUsd: 1.42, model: 'claude-fable-5-2', promptVersion: 'pm-3', draft: { parts: ['SECRET_PART'] }, acceptance: { acceptedById: 'SECRET_USER' }, assetId: 'ASSET_SECRET', tier: 'TIER3_PHOTO_MODEL' };
    answers[ACCEPT(V1)] = () => (answers[`/vendor/products/${P}/photo-model`] = {
      ...accepted(), ...planted,
      run: { ...accepted().run, ...planted, versions: [{ ...version(V1, 1, { accepted: true }), ...planted, checks: CHECKS.map((row) => ({ ...row, detail: { depthMm: 14.9 }, calibrated: true, independent: 'partly' })) }],
        rounds: [{ id: 'r', origin: 'CORRECTION', layer: 'PARTS', baseVersionId: V1, createdAt: '2026-11-15T10:00:00.000Z', state: 'FAILED', reason: 'COULD_NOT_BUILD', versionId: null, versionN: null, points: [{ text: 'x', photo: null, render: null, counts: null }], answers: [], ...planted }] },
    });
    await mount();
    await openStep();
    for (const [kind, key] of [['code', 'PARTS_INTERSECT'], ['code', 'PATTERN_SEAM'], ['layer', 'detail']] as const) await tick(kind, key);
    await click(sendButton());
    await flush();
    expect(q('[data-testid="photo-model-in-review"]')).not.toBeNull();
    const html = host.innerHTML.toLowerCase();
    for (const leak of ['87.5', '1.42', 'claude', 'fable', 'pm-3', 'secret', 'tier3', 'score', 'cost', '14.9', 'calibrated', 'partly']) expect(html, leak).not.toContain(leak);
    // OC-27 (owner-approved 2026-12-20): the round's COULD_NOT_BUILD reads with the sentence that does not blame the photos.
    expect(body()).toContain(EN.run.buildFailure.couldNotBuild);
  });
});
