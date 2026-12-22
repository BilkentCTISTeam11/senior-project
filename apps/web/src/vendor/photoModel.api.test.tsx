// @vitest-environment jsdom
import { focusManager, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type * as Client from '../api/client';
import { ApiError } from '../api/client';
import {
  ME_QUERY_KEY, PHOTO_CONSENT_REFUSED_KEY, PHOTO_MODEL_RESTING_POLL_MS, PHOTO_MODEL_STATUSES, PHOTO_MODEL_WAITING_POLL_MS, PHOTO_MODEL_WORKING_POLL_MS, photoModelClosed, photoModelFilePath, photoModelOf, photoModelPollInterval,
  photoSetOf, plainModelText, refreshConsentOn, uploadPhotoSet, usePhotoModel, usePhotoSet,
} from './photoModel.api';

const mocks = vi.hoisted(() => ({ api: vi.fn(), upload: vi.fn() }));
vi.mock('../api/client', async (original) => ({ ...(await original<typeof Client>()), api: mocks.api, apiUploadWithProgress: mocks.upload }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const P = '22222222-2222-4222-8222-222222222222';
const V = '55555555-5555-4555-8555-555555555555';
const base = `/api/v1/vendor/products/${P}/photo-model/versions/${V}`;
const VIEWS = ['front', 'front_left', 'front_right', 'left', 'top_front', 'back_left'];

/** A run as part 7's projection sends it, with whatever a later or a faulty server might add. */
const wireRun =(extra: Record<string, unknown> = {}) => ({
  id: 'run-1', status: 'READY', step: null, reason: null, resumeAt: null, createdAt: '2026-11-15T09:00:00.000Z', finishedAt: null, expiresAt: '2026-12-14T09:00:00.000Z',
  filesPurged: false, canCancel: true,
  versions: [{
    id: V, n: 1, origin: 'FIRST', layer: null, createdAt: '2026-11-15T09:05:00.000Z', band: 'NEEDS_WORK',
    checks: [
      { code: 'PARTS_INTERSECT', layer: 'structure', level: 'FAIL', question: true, reshoot: false, action: 'ANSWER' },
      // A server older than the action field: tolerated.
      { code: 'DETAIL_UNCHECKED', layer: 'detail', level: 'NOT_CHECKED', question: false, reshoot: false },
    ],
    uncheckedLayers: ['detail'],
    renders: VIEWS.map((view) => ({ view, path: `${base}/renders/${view}` })),
    glbPath: `${base}/glb`, accepted: false,
  }],
  questions: [{ id: 'q1', versionId: V, source: 'CHECK', code: 'PARTS_INTERSECT', kind: 'YES_NO', options: [], photoIndex: null, text: null, params: { count: 2 } }],
  ...extra,
});

describe('photoModelOf (OC-00 rule 12: only what a vendor may see is kept)', () => {
  it('reads the projection of part 7', () => {
    const state = photoModelOf({ run: wireRun(), roundsLeft: 6, canStart: false });
    expect(state.roundsLeft).toBe(6);
    expect(state.canStart).toBe(false);
    expect(state.run).toMatchObject({ id: 'run-1', status: 'READY', canCancel: true, filesPurged: false, expiresAt: '2026-12-14T09:00:00.000Z' });
    const version = state.run!.versions[0]!;
    expect(version.renders.map((render) => render.view)).toEqual(VIEWS);
    // The path below /api/v1, as `apiBlob` wants it.
    expect(version.renders[0]!.apiPath).toBe(`/vendor/products/${P}/photo-model/versions/${V}/renders/front`);
    expect(version.glbApiPath).toBe(`/vendor/products/${P}/photo-model/versions/${V}/glb`);
    expect(version.checks).toEqual([
      { code: 'PARTS_INTERSECT', layer: 'structure', level: 'FAIL', question: true, reshoot: false, action: 'ANSWER' },
      { code: 'DETAIL_UNCHECKED', layer: 'detail', level: 'NOT_CHECKED', question: false, reshoot: false, action: null },
    ]);
    expect(state.run!.questions[0]).toMatchObject({ id: 'q1', source: 'CHECK', code: 'PARTS_INTERSECT', kind: 'YES_NO', text: null, params: { count: 2 } });
  });

  it('drops every key it does not name, at every depth: a score, a cost, a model, a draft', () => {
    const secret = { score: 87, cost: 1.42, costUsd: 1.42, model: 'claude-fable-5-2', draft: { parts: ['SECRET_PART'] }, buildReport: { tris: 9 }, prompt: 'SECRET_PROMPT', tokens: 31000 };
    const run = wireRun(secret);
    run.versions = run.versions.map((version) => ({ ...version, ...secret, checks: version.checks.map((row) => ({ ...row, ...secret, detail: { parts: ['SECRET_PART'], gapMm: 14.9 } })), renders: version.renders.map((render) => ({ ...render, ...secret, key: 'review/photo-model/SECRET_KEY' })) }));
    run.questions = run.questions.map((question) => ({ ...question, ...secret, params: { count: 2, part: 'SECRET_PART', nested: { score: 5 } } as never }));
    const parsed = photoModelOf({ run, roundsLeft: 6, canStart: false, ...secret });
    const flat = JSON.stringify(parsed);
    for (const word of ['score', 'cost', 'claude', 'draft', 'SECRET', 'buildReport', 'prompt', 'tokens', '87', '1.42', '14.9']) expect(flat, word).not.toContain(word);
    expect(Object.keys(parsed).sort()).toEqual(['canStart', 'engines', 'limits', 'roundsLeft', 'run']);
    expect(Object.keys(parsed.run!.versions[0]!.checks[0]!).sort()).toEqual(['action', 'code', 'layer', 'level', 'question', 'reshoot']);
    expect(parsed.run!.questions[0]!.params).toEqual({ count: 2 });
  });

  it('a check\'s question text is never taken from the wire; a MODEL question\'s is, as plain text', () => {
    const state = photoModelOf({
      run: wireRun({
        questions: [
          { id: 'c', versionId: V, source: 'CHECK', code: 'PART_FLOATS', kind: 'YES_NO', options: ['x'], photoIndex: null, text: 'injected', params: {} },
          { id: 'm', versionId: V, source: 'MODEL', code: 'MATERIAL', kind: 'CHOICE', options: ['Meşe\u0007', '<b>Ceviz</b>', 7], photoIndex: 2, text: '  Ayaklar‮ metal\nmi?\u0000  ', params: {} },
        ],
      }),
    });
    const [check, model] = state.run!.questions;
    expect(check).toMatchObject({ text: null, options: [] });
    expect(model).toMatchObject({ text: 'Ayaklar metal mi?', options: ['Meşe', '<b>Ceviz</b>'], photoIndex: 2 });
  });

  it('OC-36: the credits are read when they are whole; an older API or an unreadable value leaves them out', () => {
    const wire = (credits: unknown) => photoModelOf({ run: null, canStart: true, credits });
    const whole = { balance: 25, start: { FAST: 10, DETAILED: 20 }, correction: 0 };
    expect(wire({ ...whole, secret: 1 }).credits).toEqual(whole);
    for (const bad of [undefined, null, 'x', {}, { ...whole, balance: -1 }, { ...whole, start: { FAST: 10 } }, { ...whole, correction: undefined }]) {
      expect(wire(bad)).not.toHaveProperty('credits');
    }
  });

  it('leaves out what it cannot read: an unknown status is no run, an unknown level no row, an unknown view no render', () => {
    expect(photoModelOf({ run: wireRun({ status: 'PAUSED_BY_MOON' }) }).run).toBeNull();
    expect(photoModelOf(null)).toEqual({ run: null, engines: ['FAST'], roundsLeft: null, canStart: false, limits: null });
    expect(photoModelOf({ run: null, roundsLeft: 3, canStart: true })).toEqual({ run: null, engines: ['FAST'], roundsLeft: 3, canStart: true, limits: null });
    const run = wireRun();
    run.versions[0]!.checks.push({ code: 'NEW_CHECK', layer: 'structure', level: 'MAYBE', question: false, reshoot: false }, { code: 'bad code!', layer: 'x', level: 'FAIL', question: false, reshoot: false });
    run.versions[0]!.renders.push({ view: 'underneath', path: `${base}/renders/underneath` });
    const version = photoModelOf({ run }).run!.versions[0]!;
    expect(version.checks).toHaveLength(2);
    expect(version.renders).toHaveLength(6);
    expect(photoModelOf({ run: wireRun({ step: 'THINKING', status: 'WORKING' }) }).run).toMatchObject({ status: 'WORKING', step: null });
  });

  it('plainModelText: control and direction characters out, whitespace folded, cut at the limit', () => {
    expect(plainModelText('a\u0000b​c‮d')).toBe('a b c d');
    expect(plainModelText('   ')).toBeNull();
    expect(plainModelText(12)).toBeNull();
    expect(plainModelText('x'.repeat(500))).toHaveLength(300);
  });
});

describe('photoModelFilePath: only a file route of this API is ever requested', () => {
  it('accepts the routes of the projection and gives the path below /api/v1', () => {
    expect(photoModelFilePath(`${base}/renders/front_left`, 'front_left')).toBe(`/vendor/products/${P}/photo-model/versions/${V}/renders/front_left`);
    expect(photoModelFilePath(`${base}/glb`, 'glb')).toBe(`/vendor/products/${P}/photo-model/versions/${V}/glb`);
  });

  it.each([
    'https://evil.test/api/v1/vendor/products/x/photo-model/versions/y/glb',
    `//evil.test${base}/glb`,
    `${base}/glb?redirect=https://evil.test`,
    `${base}/../../../../admin/assets`,
    '/api/v1/admin/assets/1',
    'javascript:alert(1)',
    'https://storage.test/review/photo-model/run/1/model.glb?X-Amz-Signature=1',
    '', null, 7,
  ])('refuses %j', (value) => {
    expect(photoModelFilePath(value, 'glb')).toBeNull();
    expect(photoModelFilePath(value, 'front')).toBeNull();
  });

  it('a render path is not a GLB and the view must be the one asked for', () => {
    expect(photoModelFilePath(`${base}/renders/front`, 'glb')).toBeNull();
    expect(photoModelFilePath(`${base}/glb`, 'front')).toBeNull();
    expect(photoModelFilePath(`${base}/renders/left`, 'front')).toBeNull();
  });
});

describe('photoSetOf', () => {
  it('reads photos, slots and the missing groups, and nothing else', () => {
    const set = photoSetOf({
      id: 'set-1', createdAt: '2026-11-15T08:00:00.000Z', expiresAt: '2026-12-15T08:00:00.000Z', frontIndex: 0, maxPhotos: 12,
      photos: [{ index: 0, slot: 'FRONT', width: 2048, height: 1536, key: 'evidence/x/00.jpg', sha256: 'abc' }, { index: 1, slot: 'UNDERNEATH', width: 1, height: 1 }, { slot: 'SIDE' }],
      missing: [['DIAGONAL_LEFT', 'DIAGONAL_RIGHT'], ['SIDE'], ['WHATEVER'], 'x'], consentVersion: 2, uploaderId: 'u',
    });
    expect(set).toEqual({
      id: 'set-1', createdAt: '2026-11-15T08:00:00.000Z', expiresAt: '2026-12-15T08:00:00.000Z', maxPhotos: 12,
      photos: [{ index: 0, slot: 'FRONT', width: 2048, height: 1536 }, { index: 1, slot: null, width: 1, height: 1 }],
      missing: [['DIAGONAL_LEFT', 'DIAGONAL_RIGHT'], ['SIDE']],
    });
    expect(photoSetOf(null)).toBeNull();
    expect(photoSetOf({ id: 'x' })).toBeNull();
  });
});

describe('photoModelClosed (owner: hide the feature on 403 PHOTO_MODEL_NOT_OPEN and on 503)', () => {
  const error = (statusCode: number, code: string) => new ApiError({ statusCode, code, message: code });
  it('the account\'s query key restated here is the auth module\'s', async () => {
    const { meQueryKey } = await import('../auth/auth.api');
    expect(ME_QUERY_KEY).toEqual(meQueryKey);
  });

  it('a write refused for the consent remembers the active grants the account shows (9a4b0357), and nothing else does', async () => {
    const { PHOTO_CONSENT_TYPE } = await import('./photoConsent');
    const queryClient = new QueryClient();
    queryClient.setQueryData(ME_QUERY_KEY, {
      consents: [
        { type: PHOTO_CONSENT_TYPE, grantedAt: 'a', withdrawnAt: null, textVersion: 2 },
        { type: PHOTO_CONSENT_TYPE, grantedAt: 'b', withdrawnAt: 'c', textVersion: 2 },
        { type: 'CAPTURE', grantedAt: 'd', withdrawnAt: null, textVersion: 4 },
      ],
    });
    refreshConsentOn(queryClient, error(409, 'PHOTO_MODEL_RUN_EXISTS'));
    expect(queryClient.getQueryData(PHOTO_CONSENT_REFUSED_KEY)).toBeUndefined();
    refreshConsentOn(queryClient, error(400, 'OBJECT_CAPTURE_CONSENT_OUTDATED'));
    refreshConsentOn(queryClient, error(400, 'OBJECT_CAPTURE_CONSENT_REQUIRED'));
    expect(queryClient.getQueryData(PHOTO_CONSENT_REFUSED_KEY)).toEqual(['a']);
  });

  it('is true for the two answers that mean "not for this vendor now", and for nothing else', () => {
    expect(photoModelClosed(error(403, 'PHOTO_MODEL_NOT_OPEN'))).toBe(true);
    expect(photoModelClosed(error(503, 'PHOTO_MODEL_UNAVAILABLE'))).toBe(true);
    // Review major 3: a transient 503 (storage, a gateway) is a fault, not "closed".
    expect(photoModelClosed(error(503, 'ERROR'))).toBe(false);
    expect(photoModelClosed(error(503, 'EVIDENCE_STORAGE_UNAVAILABLE'))).toBe(false);
    expect(photoModelClosed(error(403, 'FORBIDDEN'))).toBe(false);
    expect(photoModelClosed(error(404, 'NOT_FOUND'))).toBe(false);
    expect(photoModelClosed(error(500, 'ERROR'))).toBe(false);
    expect(photoModelClosed(new TypeError('Failed to fetch'))).toBe(false);
    // The unreleased consent text is "not available yet", which the consent step says; it does not hide the page.
    expect(photoModelClosed(error(503, 'PHOTO_MODEL_CONSENT_TEXT_UNRELEASED'))).toBe(false);
  });
});

describe('photoModelPollInterval', () => {
  const run = (status: string) => ({ run: photoModelOf({ run: wireRun({ status }) }).run });
  it('2.5 s while the run works, a minute while it waits for a date, five minutes while it rests, never once it has ended', () => {
    expect(photoModelPollInterval(run('WORKING'))).toBe(2_500);
    expect(photoModelPollInterval(run('WAITING_BUDGET'))).toBe(60_000);
    for (const status of ['WAITING_ANSWER', 'READY', 'ACCEPTED']) expect(photoModelPollInterval(run(status)), status).toBe(300_000);
    for (const status of ['FAILED', 'CANCELLED', 'EXPIRED']) expect(photoModelPollInterval(run(status)), status).toBe(false);
    expect(photoModelPollInterval({ run: null })).toBe(false);
    expect(photoModelPollInterval(undefined)).toBe(false);
  });

  it('is not one interval: a constant would poll an ended run, or poll a working one too slowly', () => {
    const paces = new Set(PHOTO_MODEL_STATUSES.map((status) => photoModelPollInterval(run(status))));
    expect(paces.size).toBeGreaterThanOrEqual(4);
    expect(PHOTO_MODEL_WORKING_POLL_MS).toBeLessThan(PHOTO_MODEL_WAITING_POLL_MS);
    expect(PHOTO_MODEL_WAITING_POLL_MS).toBeLessThan(PHOTO_MODEL_RESTING_POLL_MS);
  });
});

/** The wiring: the real hooks with a real query client and a mocked API. A constant interval fails these. */
describe('usePhotoModel', () => {
  let status: string | null;
  let failure: ApiError | null;
  let client: QueryClient;
  let root: Root;
  let seen: { data: unknown; isError: boolean } = { data: undefined, isError: false };
  function Probe({ id, watch }: { id: string; watch?: boolean }) {
    const query = usePhotoModel(id, watch === undefined ? undefined : { watch });
    seen = { data: query.data, isError: query.isError };
    return null;
  }
  const mount = (id: string, watch?: boolean) => act(async () => root.render(<QueryClientProvider client={client}><Probe id={id} watch={watch} /></QueryClientProvider>));
  const pass = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
  const calls = () => mocks.api.mock.calls.length;

  beforeEach(() => {
    vi.useFakeTimers();
    status = 'WORKING';
    failure = null;
    mocks.api.mockReset();
    mocks.api.mockImplementation(async () => {
      if (failure) throw failure;
      return { run: status ? wireRun({ status, step: status === 'WORKING' ? 'DRAFTING' : null }) : null, roundsLeft: 6, canStart: status === null };
    });
    client = new QueryClient({ defaultOptions: { queries: { retry: 1, staleTime: 30_000, refetchOnWindowFocus: false } } });
    root = createRoot(document.createElement('div'));
    focusManager.setFocused(true);
  });
  afterEach(() => {
    act(() => root.unmount());
    client.clear();
    focusManager.setFocused(undefined);
    vi.useRealTimers();
  });

  it('asks the product\'s photo-model route and polls every 2.5 s while the run works', async () => {
    await mount(P);
    await pass(0);
    expect(mocks.api.mock.calls[0]![0]).toBe(`/vendor/products/${P}/photo-model`);
    expect(calls()).toBe(1);
    await pass(25_000);
    expect(calls()).toBe(11);
  });

  it('slows down when the version is ready, and stops when the run has ended', async () => {
    await mount(P);
    await pass(2_500);
    expect(calls()).toBe(2);
    status = 'READY';
    await pass(2_500);
    expect(calls()).toBe(3);
    // Ready: not every 2.5 s any more, but still looked at (its expiry, the team's end).
    await pass(60_000);
    expect(calls()).toBe(3);
    await pass(240_000);
    expect(calls()).toBe(4);
    status = 'EXPIRED';
    await pass(300_000);
    expect(calls()).toBe(5);
    await pass(3_600_000);
    expect(calls()).toBe(5);
  });

  it('waiting for a date: once a minute', async () => {
    status = 'WAITING_BUDGET';
    await mount(P);
    await pass(0);
    await pass(10 * 60_000);
    expect(calls()).toBe(11);
  });

  it('no run: one read, no polling', async () => {
    status = null;
    await mount(P);
    await pass(3_600_000);
    expect(calls()).toBe(1);
  });

  it('a hidden tab does not poll; the run is read again when the tab shows', async () => {
    await mount(P);
    await pass(0);
    expect(calls()).toBe(1);
    await act(async () => focusManager.setFocused(false));
    await pass(600_000);
    expect(calls()).toBe(1);
    await act(async () => focusManager.setFocused(true));
    await pass(0);
    expect(calls()).toBe(2);
    await pass(5_000);
    expect(calls()).toBe(4);
  });

  it('watch: false (the link on other pages): one read, never a poll, and nothing on becoming visible', async () => {
    await mount(P, false);
    await pass(600_000);
    expect(calls()).toBe(1);
    await act(async () => focusManager.setFocused(false));
    await act(async () => focusManager.setFocused(true));
    await pass(0);
    expect(calls()).toBe(1);
  });

  it.each([[403, 'PHOTO_MODEL_NOT_OPEN'], [503, 'PHOTO_MODEL_UNAVAILABLE']])('a closed feature (%i %s) is an answer: asked once, not retried, not polled', async (statusCode, code) => {
    failure = new ApiError({ statusCode, code, message: code });
    await mount(P);
    await pass(3_600_000);
    expect(calls()).toBe(1);
    expect(seen).toEqual({ data: undefined, isError: true });
  });

  it('a server fault is tried once more, as elsewhere in the app', async () => {
    failure = new ApiError({ statusCode: 500, code: 'ERROR', message: 'x' });
    await mount(P);
    await pass(60_000);
    expect(calls()).toBe(2);
    expect(seen.isError).toBe(true);
  });

  it('what the hook gives is the parsed state, without anything else of the response', async () => {
    mocks.api.mockImplementation(async () => ({ run: wireRun({ score: 91, model: 'claude-x' }), roundsLeft: 6, canStart: false, cost: 2 }));
    await mount(P);
    await pass(0);
    expect(JSON.stringify(seen.data)).not.toMatch(/score|claude|cost|91/);
    expect((seen.data as { run: { status: string } }).run.status).toBe('READY');
  });
});

describe('usePhotoSet and uploadPhotoSet', () => {
  it('reads `photoSet` of the response, null when there is none', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const root = createRoot(document.createElement('div'));
    let data: unknown = 'unset';
    function Probe() {
      data = usePhotoSet(P).data;
      return null;
    }
    mocks.api.mockReset();
    mocks.api.mockResolvedValue({ photoSet: null });
    await act(async () => root.render(<QueryClientProvider client={client}><Probe /></QueryClientProvider>));
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 30)); });
    expect(mocks.api.mock.calls[0]![0]).toBe(`/vendor/products/${P}/photo-set`);
    expect(data).toBeNull();
    act(() => root.unmount());
  });

  const photo = (slot: 'FRONT' | 'SIDE' | 'DIAGONAL_LEFT' | 'CLOSEUP') => ({ blob: new Blob([slot], { type: 'image/jpeg' }), slot });
  const sent = () => mocks.upload.mock.calls[0] as [string, FormData, (sent: number | null) => void];

  beforeEach(() => {
    mocks.upload.mockReset();
    mocks.upload.mockResolvedValue({});
  });

  it('create: the files in `photos`, their views in one `slots` field in the same order, no replace', async () => {
    const progress = vi.fn();
    await uploadPhotoSet(P, 'create', [photo('FRONT'), photo('DIAGONAL_LEFT'), photo('SIDE')], progress);
    const [path, body, onProgress] = sent();
    expect(path).toBe(`/vendor/products/${P}/photo-set`);
    expect(body.get('slots')).toBe('FRONT,DIAGONAL_LEFT,SIDE');
    expect(body.has('replace')).toBe(false);
    const files = body.getAll('photos') as File[];
    expect(files).toHaveLength(3);
    expect(files.map((file) => file.name)).toEqual(['photo-01.jpg', 'photo-02.jpg', 'photo-03.jpg']);
    expect(files.every((file) => file.type === 'image/jpeg')).toBe(true);
    // The fields come before the files in the body.
    expect([...body.keys()][0]).toBe('slots');
    expect(onProgress).toBe(progress);
  });

  it('replace: the same route with replace=true; append: the photos route, without it', async () => {
    await uploadPhotoSet(P, 'replace', [photo('FRONT'), photo('DIAGONAL_LEFT'), photo('SIDE')], vi.fn());
    expect(sent()[0]).toBe(`/vendor/products/${P}/photo-set`);
    expect(sent()[1].get('replace')).toBe('true');
    mocks.upload.mockClear();
    await uploadPhotoSet(P, 'append', [photo('CLOSEUP')], vi.fn());
    expect(sent()[0]).toBe(`/vendor/products/${P}/photo-set/photos`);
    expect(sent()[1].get('slots')).toBe('CLOSEUP');
    expect(sent()[1].has('replace')).toBe(false);
  });
});
