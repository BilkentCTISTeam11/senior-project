import { client } from '../api/client';
import {
  appendPhotoSet, getPhotoModelRun, getPhotoSet, failedRunAction, newestRenderUrl, offersEngineChoice, pendingRowAction, runIsOurs, photoModelRenderUrl, photoModelPollLimitMs,
  cannotStartAny, photoModelStateOf, pollPhotoModel, startPriceOf, PHOTO_MODEL_DETAILED_POLL_LIMIT_MS, PHOTO_MODEL_POLL_LIMIT_MS, PHOTO_MODEL_POLL_MS, PHOTO_SET_UPLOAD_TIMEOUT_MS, startEngine,
  PHOTO_MODEL_HINT_MAX, startHintOf, startPhotoModel, uploadPhotoSet, type PhotoModelEngine, type PhotoModelRun, type PhotoModelState, type PhotoSet, type ReadResult, type UploadDeps, type UploadPhoto,
} from '../objectCapture/photoModel.api';

// OC-15 P2 §6 with §14 B2 and items 1, 5, 6, 11: upload, start, reads, poll, render link and the pending row.

jest.mock('../auth/session', () => ({ useSession: { getState: jest.fn() }, getSessionVersion: jest.fn(), signOutSuspended: jest.fn() }));
jest.mock('../api/client', () => ({ client: { GET: jest.fn(), POST: jest.fn() }, useMe: jest.fn() }));
jest.mock('../config', () => ({ API_URL: 'https://api.test/api/v1' }));
// The C3 module's own tests cover the shape check; here only "returned by the latest prepare" matters.
const mockPrepared = new Set<string>();
jest.mock('../objectCapture/depthCapture', () => ({ isPreparedUploadUri: jest.fn((_captureId: string, uri: string) => mockPrepared.has(uri)), markUploadInFlight: jest.fn() }));
// OC-28: the library encoder's pins (libraryPhotos tests cover the pinning itself).
const mockLibrary = new Set<string>();
jest.mock('../objectCapture/libraryPhotos', () => ({ isLibraryUploadUri: jest.fn((uri: string) => mockLibrary.has(uri)) }));

class FakeFormData {
  parts: Array<[string, unknown]> = [];
  append(key: string, value: unknown) { this.parts.push([key, value]); }
}
type Answer = { status: number; body?: unknown } | 'network' | 'timeout';
class FakeXHR {
  static instances: FakeXHR[] = [];
  static answers: Answer[] = [];
  status = 0; responseText = ''; timeout = 0; withCredentials = true;
  method = ''; url = '';
  headers: Record<string, string> = {};
  body: FakeFormData | null = null;
  onload: (() => void) | null = null; onerror: (() => void) | null = null;
  onabort: (() => void) | null = null; ontimeout: (() => void) | null = null;
  constructor() { FakeXHR.instances.push(this); }
  open(method: string, url: string) { this.method = method; this.url = url; }
  setRequestHeader(key: string, value: string) { this.headers[key] = value; }
  abort() { /* nothing */ }
  send(body: FakeFormData) {
    this.body = body;
    const answer = FakeXHR.answers.shift();
    if (answer === 'network') this.onerror?.();
    else if (answer === 'timeout') this.ontimeout?.();
    else if (answer) { this.status = answer.status; this.responseText = answer.body === undefined ? 'plain' : JSON.stringify(answer.body); this.onload?.(); }
  }
}
const originalFormData = global.FormData;
beforeAll(() => { (global as unknown as { FormData: unknown }).FormData = FakeFormData; });
afterAll(() => { global.FormData = originalFormData; });

const productId = '00000000-0000-4000-8000-000000000002';
const versionId = '00000000-0000-4000-8000-000000000009';
const captureId = '00000000-0000-4000-8000-0000000000aa';
const photoUri = (n: number) => `file:///var/mobile/Containers/Data/ProductCaptures/owner/${captureId}/upload/${String(n).padStart(3, '0')}.jpg`;
const photos = [
  { uri: photoUri(0), slot: 'FRONT' as const },
  { uri: photoUri(4), slot: 'DIAGONAL_LEFT' as const },
  { uri: photoUri(7), slot: 'SIDE' as const },
];
const setBody = { id: 'set-1', createdAt: '2026-12-13T10:00:00.000Z', expiresAt: '2026-12-20T10:00:00.000Z', photos: [{ index: 0 }, { index: 1 }, { index: 2 }], missing: [], maxPhotos: 12 };

let deps: UploadDeps & { token: jest.Mock; refresh: jest.Mock; active: jest.Mock };
beforeEach(() => {
  mockPrepared.clear();
  for (let n = 0; n < 13; n += 1) mockPrepared.add(photoUri(n));
  mockLibrary.clear();
  FakeXHR.instances = [];
  FakeXHR.answers = [];
  deps = {
    token: jest.fn().mockResolvedValue('tok-1'), refresh: jest.fn().mockResolvedValue('tok-2'), active: jest.fn().mockReturnValue(true),
    xhr: () => new FakeXHR() as unknown as XMLHttpRequest,
  };
  jest.mocked(client.GET).mockReset();
  jest.mocked(client.POST).mockReset();
});
const upload = (over: Partial<Parameters<typeof uploadPhotoSet>[0]> = {}) => uploadPhotoSet({ productId, captureId, userId: 'u1', photos, ...over }, deps);

describe('uploadPhotoSet', () => {
  it('sends slots, replace=true, then the photos in slot order, with the bearer and a 180 s deadline', async () => {
    FakeXHR.answers = [{ status: 201, body: setBody }];
    expect(await upload()).toEqual({ kind: 'uploaded', set: { id: 'set-1', createdAt: setBody.createdAt, photoCount: 3, missing: [] } });
    const [request] = FakeXHR.instances;
    expect(request!.method).toBe('POST');
    expect(request!.url).toBe(`https://api.test/api/v1/vendor/products/${productId}/photo-set`);
    expect(request!.headers.Authorization).toBe('Bearer tok-1');
    expect(request!.timeout).toBe(PHOTO_SET_UPLOAD_TIMEOUT_MS);
    expect(request!.body!.parts).toEqual([
      ['slots', 'FRONT,DIAGONAL_LEFT,SIDE'],
      ['replace', 'true'],
      ['photos', { uri: photoUri(0), name: '00.jpg', type: 'image/jpeg' }],
      ['photos', { uri: photoUri(4), name: '01.jpg', type: 'image/jpeg' }],
      ['photos', { uri: photoUri(7), name: '02.jpg', type: 'image/jpeg' }],
    ]);
  });

  it('a 401 refreshes once and sends again', async () => {
    FakeXHR.answers = [{ status: 401, body: { code: 'UNAUTHORIZED' } }, { status: 201, body: setBody }];
    expect((await upload()).kind).toBe('uploaded');
    expect(deps.refresh).toHaveBeenCalledTimes(1);
    expect(FakeXHR.instances.map((request) => request.headers.Authorization)).toEqual(['Bearer tok-1', 'Bearer tok-2']);
  });

  it('a second 401, a failed refresh or another user: UNAUTHORIZED', async () => {
    FakeXHR.answers = [{ status: 401 }, { status: 401 }];
    expect(await upload()).toEqual({ kind: 'failed', status: 401, code: 'UNAUTHORIZED' });
    FakeXHR.answers = [{ status: 401 }];
    deps.refresh.mockRejectedValueOnce(new Error('x'));
    expect(await upload()).toEqual({ kind: 'failed', status: 401, code: 'UNAUTHORIZED' });
    FakeXHR.answers = [{ status: 401 }];
    deps.active.mockReturnValueOnce(true).mockReturnValueOnce(false);
    expect(await upload()).toEqual({ kind: 'failed', status: 401, code: 'UNAUTHORIZED' });
    FakeXHR.instances = [];
    deps.token.mockResolvedValueOnce(null);
    expect(await upload()).toEqual({ kind: 'failed', status: 401, code: 'UNAUTHORIZED' });
    expect(FakeXHR.instances).toHaveLength(0);
  });

  it('marks the upload in flight while sending and clears it afterwards, also on failure', async () => {
    const { markUploadInFlight } = jest.requireMock('../objectCapture/depthCapture') as { markUploadInFlight: jest.Mock };
    markUploadInFlight.mockClear();
    FakeXHR.answers = ['network'];
    await upload();
    expect(markUploadInFlight.mock.calls.map((call) => call[1])).toEqual([true, false]);
  });

  it('timeout and network failures: no read, no resend', async () => {
    FakeXHR.answers = ['timeout'];
    expect(await upload()).toMatchObject({ kind: 'failed', status: 0, code: 'TIMEOUT' });
    FakeXHR.answers = ['network'];
    expect(await upload()).toMatchObject({ kind: 'failed', status: 0, code: 'NETWORK' });
    expect(FakeXHR.instances).toHaveLength(2);
    expect(client.GET).not.toHaveBeenCalled();
  });

  it.each([
    [503, 'PHOTO_MODEL_UNAVAILABLE', { kind: 'closed', code: 'PHOTO_MODEL_UNAVAILABLE' }],
    [403, 'PHOTO_MODEL_NOT_OPEN', { kind: 'closed', code: 'PHOTO_MODEL_NOT_OPEN' }],
    [503, 'PHOTO_MODEL_CONSENT_TEXT_UNRELEASED', { kind: 'closed', code: 'PHOTO_MODEL_CONSENT_TEXT_UNRELEASED' }],
    [400, 'OBJECT_CAPTURE_CONSENT_REQUIRED', { kind: 'consent', code: 'OBJECT_CAPTURE_CONSENT_REQUIRED' }],
    [400, 'OBJECT_CAPTURE_CONSENT_OUTDATED', { kind: 'consent', code: 'OBJECT_CAPTURE_CONSENT_OUTDATED' }],
    [409, 'PHOTO_MODEL_IN_REVIEW', { kind: 'inReview' }],
    [503, 'EVIDENCE_STORAGE_UNAVAILABLE', { kind: 'failed', status: 503, code: 'EVIDENCE_STORAGE_UNAVAILABLE' }],
    [503, 'EVIDENCE_BUSY', { kind: 'failed', status: 503, code: 'EVIDENCE_BUSY' }],
    [400, 'PHOTO_SLOTS_INVALID', { kind: 'failed', status: 400, code: 'PHOTO_SLOTS_INVALID' }],
    [413, undefined, { kind: 'failed', status: 413, code: 'HTTP_ERROR' }],
  ])('%i %s is mapped', async (status, code, expected) => {
    FakeXHR.answers = [{ status, body: code ? { code, message: 'm' } : undefined }];
    expect(await upload()).toEqual(expected);
  });

  it('sends only URIs the latest prepare returned (§14 item 6)', async () => {
    const { isPreparedUploadUri } = jest.requireMock('../objectCapture/depthCapture') as { isPreparedUploadUri: jest.Mock };
    mockPrepared.delete(photoUri(7)); // shape-valid, never prepared (or cleared since)
    expect(await upload()).toEqual({ kind: 'failed', status: 0, code: 'INVALID_PHOTOS' });
    expect(isPreparedUploadUri).toHaveBeenCalledWith(captureId, photoUri(7));
    expect(await upload({ photos: [...photos.slice(0, 2), { uri: `file:///x/${captureId}/007.jpg`, slot: 'SIDE' }] }))
      .toEqual({ kind: 'failed', status: 0, code: 'INVALID_PHOTOS' });
    expect(FakeXHR.instances).toHaveLength(0);
  });

  it('OC-28: sends a library photo the encoder pinned next to prepared copies, in the given order; an unpinned file is refused', async () => {
    const libraryUri = 'file:///var/mobile/Containers/Data/Library/Caches/ImageManipulator/5B1F0C2E.jpg';
    const mixed = [...photos.slice(0, 2), { uri: libraryUri, slot: 'SIDE' as const }];
    expect(await upload({ photos: mixed })).toEqual({ kind: 'failed', status: 0, code: 'INVALID_PHOTOS' });
    expect(FakeXHR.instances).toHaveLength(0);
    mockLibrary.add(libraryUri);
    FakeXHR.answers = [{ status: 201, body: setBody }];
    expect((await upload({ photos: mixed })).kind).toBe('uploaded');
    const parts = FakeXHR.instances[0]!.body!.parts;
    expect(parts.find(([key]) => key === 'slots')?.[1]).toBe('FRONT,DIAGONAL_LEFT,SIDE');
    expect(parts.filter(([key]) => key === 'photos').map(([, value]) => (value as { uri: string }).uri)).toEqual([photoUri(0), photoUri(4), libraryUri]);
  });

  it('OC-28 §8.3: appendPhotoSet posts …/photo-set/photos with slots and no replace; 1 to 12 - stored photos, else nothing is sent', async () => {
    const libraryUri = 'file:///var/mobile/Containers/Data/Library/Caches/ImageManipulator/A1.jpg';
    mockLibrary.add(libraryUri);
    const append = (photosToSend: UploadPhoto[], stored: number) => appendPhotoSet({ productId, captureId, userId: 'u1', photos: photosToSend, stored }, deps);
    expect(await append([], 4)).toEqual({ kind: 'failed', status: 0, code: 'INVALID_PHOTOS' });
    expect(await append([{ uri: libraryUri, slot: 'CLOSEUP' }, ...photos], 9)).toEqual({ kind: 'failed', status: 0, code: 'INVALID_PHOTOS' });
    expect(await append([{ uri: 'file:///elsewhere/x.jpg', slot: 'CLOSEUP' }], 4)).toEqual({ kind: 'failed', status: 0, code: 'INVALID_PHOTOS' });
    expect(FakeXHR.instances).toHaveLength(0);
    FakeXHR.answers = [{ status: 201, body: { ...setBody, photos: [...setBody.photos, { index: 3 }] } }];
    expect(await append([{ uri: libraryUri, slot: 'CLOSEUP' }], 3)).toEqual({ kind: 'uploaded', set: { id: 'set-1', createdAt: setBody.createdAt, photoCount: 4, missing: [] } });
    const [request] = FakeXHR.instances;
    expect(request!.url).toBe(`https://api.test/api/v1/vendor/products/${productId}/photo-set/photos`);
    expect(request!.body!.parts.map(([key]) => key)).toEqual(['slots', 'photos']);
    expect(request!.body!.parts[0]![1]).toBe('CLOSEUP');
    // Another member's set: the server's refusal keeps its code.
    FakeXHR.answers = [{ status: 403, body: { code: 'PHOTO_SET_NOT_UPLOADER', message: 'm' } }];
    expect(await append([{ uri: libraryUri, slot: 'CLOSEUP' }], 3)).toMatchObject({ kind: 'failed', status: 403, code: 'PHOTO_SET_NOT_UPLOADER' });
  });

  it('refuses fewer than 3 or more than 12 photos and unknown slots before sending', async () => {
    expect((await upload({ photos: photos.slice(0, 2) })).kind).toBe('failed');
    expect((await upload({ photos: Array.from({ length: 13 }, (_u, n) => ({ uri: photoUri(n), slot: 'FRONT' as const })) })).kind).toBe('failed');
    expect((await upload({ photos: [...photos.slice(0, 2), { uri: photoUri(9), slot: 'WHATEVER' as never }] })).kind).toBe('failed');
    expect(FakeXHR.instances).toHaveLength(0);
  });
});

const ok = (data: unknown, status = 200) => Promise.resolve({ data, response: { ok: true, status } as Response });
const refused = (status: number, code: string, details?: unknown) =>
  Promise.resolve({ error: { statusCode: status, code, message: 'm', ...(details ? { details } : {}) }, response: { ok: false, status } as Response });
const runBody = (status: string, over: Record<string, unknown> = {}) => ({
  run: { id: 'run-1', status, step: status === 'WORKING' ? 'BUILDING' : null, reason: null, resumeAt: null, createdAt: '2026-12-13T10:05:00.000Z',
    canCancel: true, inReview: false, versions: [], questions: [], rounds: [], ...over },
  roundsLeft: 3, canStart: false, limits: {},
});

describe('startPhotoModel', () => {
  it('starts through the typed client', async () => {
    jest.mocked(client.POST).mockReturnValueOnce(ok(runBody('WORKING'), 201) as never);
    const result = await startPhotoModel(productId);
    expect(client.POST).toHaveBeenCalledWith('/api/v1/vendor/products/{productId}/photo-model', { params: { path: { productId } } });
    expect(result).toMatchObject({ kind: 'started', state: { run: { id: 'run-1', status: 'WORKING', step: 'BUILDING' } } });
  });

  it('OC-17 B3: with an engine the body is exactly {engine}; without one there is no body', async () => {
    jest.mocked(client.POST).mockClear().mockReturnValueOnce(ok(runBody('WORKING', { engine: 'FAST' }), 201) as never);
    expect(await startPhotoModel(productId, 'FAST')).toMatchObject({ kind: 'started', state: { run: { engine: 'FAST' } } });
    expect(client.POST).toHaveBeenLastCalledWith('/api/v1/vendor/products/{productId}/photo-model', { params: { path: { productId } }, body: { engine: 'FAST' } });
    jest.mocked(client.POST).mockReturnValueOnce(ok(runBody('WORKING'), 201) as never);
    await startPhotoModel(productId);
    expect(jest.mocked(client.POST).mock.calls.at(-1)?.[1]).toEqual({ params: { path: { productId } } });
    expect(jest.mocked(client.POST).mock.calls.at(-1)?.[1]).not.toHaveProperty('body');
    jest.mocked(client.POST).mockReturnValueOnce(refused(409, 'PHOTO_MODEL_ENGINE_UNAVAILABLE') as never);
    expect(await startPhotoModel(productId, 'DETAILED')).toEqual({ kind: 'failed', status: 409, code: 'PHOTO_MODEL_ENGINE_UNAVAILABLE' });
  });

  it('OC-24: the material hint is sent as hint (with or without an engine) only when something is left of it', async () => {
    const path = '/api/v1/vendor/products/{productId}/photo-model';
    const init = { params: { path: { productId } } };
    jest.mocked(client.POST).mockClear().mockReturnValue(ok(runBody('WORKING'), 201) as never);
    await startPhotoModel(productId, undefined, '  kahve kumaş,\n ahşap ayak ');
    expect(client.POST).toHaveBeenLastCalledWith(path, { ...init, body: { hint: 'kahve kumaş, ahşap ayak' } });
    await startPhotoModel(productId, 'DETAILED', 'ayaklar şampanya altını #CDB696');
    expect(client.POST).toHaveBeenLastCalledWith(path, { ...init, body: { engine: 'DETAILED', hint: 'ayaklar şampanya altını #CDB696' } });
    await startPhotoModel(productId, 'FAST', ' \u200b ');
    expect(client.POST).toHaveBeenLastCalledWith(path, { ...init, body: { engine: 'FAST' } });
    await startPhotoModel(productId, undefined, '');
    expect(jest.mocked(client.POST).mock.calls.at(-1)?.[1]).not.toHaveProperty('body');
    await startPhotoModel(productId, undefined, null);
    expect(jest.mocked(client.POST).mock.calls.at(-1)?.[1]).not.toHaveProperty('body');
  });

  it('OC-24: startHintOf: one line, control and invisible characters out, at most 200 code points', () => {
    expect(startHintOf('a\u202eb\u0000c\u2028d')).toBe('a b c d');
    expect(startHintOf('x'.repeat(250))).toBe('x'.repeat(200));
    expect([...startHintOf('ş'.repeat(199) + '🙂🙂')!].length).toBe(200);
    expect(startHintOf('   ')).toBeNull();
    expect(startHintOf(undefined)).toBeNull();
    expect(PHOTO_MODEL_HINT_MAX).toBe(200);
  });

  it.each([
    [409, 'PHOTO_MODEL_PREVIOUS_RUN_ENDING', { retryAt: '2026-12-13T10:10:00.000Z' }, { kind: 'retryAt', retryAt: '2026-12-13T10:10:00.000Z' }],
    [409, 'PHOTO_MODEL_PREVIOUS_RUN_ENDING', { retryAt: 'soon' }, { kind: 'retryAt', retryAt: null }],
    [409, 'PHOTO_MODEL_DAY_LIMIT', undefined, { kind: 'dayLimit' }],
    [409, 'PHOTO_MODEL_PRODUCT_LIMIT', undefined, { kind: 'productLimit' }],
    [409, 'PHOTO_SLOTS_MISSING', { missing: [['DIAGONAL_LEFT', 'DIAGONAL_RIGHT'], ['NOPE']] }, { kind: 'slotsMissing', missing: [['DIAGONAL_LEFT', 'DIAGONAL_RIGHT']] }],
    [409, 'PHOTO_MODEL_IN_REVIEW', undefined, { kind: 'inReview' }],
    [403, 'VENDOR_SCAN_CREDITS_EXHAUSTED', { needed: 20 }, { kind: 'credits' }],
    [503, 'PHOTO_MODEL_PAUSED', undefined, { kind: 'generic', code: 'PHOTO_MODEL_PAUSED' }],
    [409, 'PHOTO_MODEL_RUN_EXISTS', undefined, { kind: 'generic', code: 'PHOTO_MODEL_RUN_EXISTS' }],
    [409, 'PHOTO_SET_BUSY', undefined, { kind: 'generic', code: 'PHOTO_SET_BUSY' }],
    [409, 'PHOTO_SET_CONSENT_OUTDATED', undefined, { kind: 'generic', code: 'PHOTO_SET_CONSENT_OUTDATED' }],
    [503, 'PHOTO_MODEL_CONSENT_TEXT_UNRELEASED', undefined, { kind: 'generic', code: 'PHOTO_MODEL_CONSENT_TEXT_UNRELEASED' }],
    [503, 'PHOTO_MODEL_UNAVAILABLE', undefined, { kind: 'closed', code: 'PHOTO_MODEL_UNAVAILABLE' }],
    [403, 'PHOTO_MODEL_NOT_OPEN', undefined, { kind: 'closed', code: 'PHOTO_MODEL_NOT_OPEN' }],
    [400, 'OBJECT_CAPTURE_CONSENT_OUTDATED', undefined, { kind: 'consent', code: 'OBJECT_CAPTURE_CONSENT_OUTDATED' }],
    [409, 'PHOTO_SET_REQUIRED', undefined, { kind: 'reupload' }],
    [409, 'PRODUCT_SIZE_REQUIRED', undefined, { kind: 'size' }],
    [409, 'PHOTO_DUPLICATE', undefined, { kind: 'failed', status: 409, code: 'PHOTO_DUPLICATE' }],
  ])('%i %s → %j', async (status, code, details, expected) => {
    jest.mocked(client.POST).mockReturnValueOnce(refused(status, code, details) as never);
    expect(await startPhotoModel(productId)).toEqual(expected);
  });

  it('a network failure is failed, never thrown', async () => {
    jest.mocked(client.POST).mockReturnValueOnce(Promise.reject(new Error('offline')) as never);
    expect(await startPhotoModel(productId)).toEqual({ kind: 'failed', status: 0, code: 'NETWORK_ERROR' });
  });
});

describe('reads', () => {
  it('reads the run and the set', async () => {
    jest.mocked(client.GET).mockReturnValueOnce(ok(runBody('READY', {
      versions: [{ id: versionId, n: 1, createdAt: '2026-12-13T10:20:00.000Z', accepted: false,
        renders: [{ view: 'front', path: `/api/v1/vendor/products/${productId}/photo-model/versions/${versionId}/renders/front` }] }],
    })) as never);
    const run = await getPhotoModelRun(productId);
    expect(client.GET).toHaveBeenCalledWith('/api/v1/vendor/products/{productId}/photo-model', { params: { path: { productId } } });
    expect(run).toMatchObject({ kind: 'ok', value: { canStart: false, run: { status: 'READY', versions: [{ n: 1, renders: [{ view: 'front' }] }] } } });
    jest.mocked(client.GET).mockReturnValueOnce(ok({ photoSet: setBody }) as never);
    expect(await getPhotoSet(productId)).toEqual({ kind: 'ok', value: { id: 'set-1', createdAt: setBody.createdAt, photoCount: 3, missing: [] } });
    jest.mocked(client.GET).mockReturnValueOnce(ok({ photoSet: null }) as never);
    expect(await getPhotoSet(productId)).toEqual({ kind: 'ok', value: null });
  });

  it('a run this build cannot read is no run', async () => {
    jest.mocked(client.GET).mockReturnValueOnce(ok({ run: { id: 'r', status: 'NEW_STATE' }, canStart: true }) as never);
    expect(await getPhotoModelRun(productId)).toEqual({ kind: 'ok', value: { run: null, canStart: true, engines: ['FAST'] } });
  });

  it('OC-17 B3: reads the run\'s engine and the offered engines (known ones, in order, once each; none known: FAST)', async () => {
    jest.mocked(client.GET).mockReturnValueOnce(ok({ ...runBody('WORKING', { engine: 'DETAILED' }), engines: ['DETAILED', 'FAST'] }) as never);
    expect(await getPhotoModelRun(productId)).toMatchObject({ kind: 'ok', value: { engines: ['DETAILED', 'FAST'], run: { engine: 'DETAILED' } } });
    jest.mocked(client.GET).mockReturnValueOnce(ok({ ...runBody('READY'), engines: ['FAST', 'SLOW', 'FAST'] }) as never);
    expect(await getPhotoModelRun(productId)).toMatchObject({ kind: 'ok', value: { engines: ['FAST'], run: { engine: 'FAST' } } });
    expect(photoModelStateOf({ run: null, canStart: true, engines: 'DETAILED' })).toEqual({ run: null, canStart: true, engines: ['FAST'] });
    expect(photoModelStateOf({ run: { id: 'r', status: 'READY', engine: 'TURBO' }, engines: [] }).run?.engine).toBe('FAST');
  });

  it('OC-36: the credits are read when they are whole; an older API or an unreadable value leaves them out', () => {
    const wire = (credits: unknown) => photoModelStateOf({ run: null, canStart: true, engines: ['DETAILED', 'FAST'], credits });
    expect(wire({ balance: 25, start: { FAST: 10, DETAILED: 20 }, correction: 0 }).credits).toEqual({ balance: 25, start: { FAST: 10, DETAILED: 20 } });
    for (const bad of [undefined, null, 'x', {}, { balance: -1, start: { FAST: 10, DETAILED: 20 } }, { balance: 5, start: { FAST: 10 } }, { balance: '5', start: { FAST: 10, DETAILED: 20 } }]) {
      expect(wire(bad)).toEqual({ run: null, canStart: true, engines: ['DETAILED', 'FAST'] });
    }
  });

  it('OC-36: startPriceOf prices the engine the start asks for (else the default); exact credits are enough', () => {
    const credits = (balance: number) => ({ balance, start: { FAST: 10, DETAILED: 20 } });
    expect(startPriceOf(credits(20), ['DETAILED', 'FAST'])).toEqual({ price: 20, balance: 20, low: false });
    expect(startPriceOf(credits(19), ['DETAILED', 'FAST'], 'DETAILED')).toEqual({ price: 20, balance: 19, low: true });
    expect(startPriceOf(credits(19), ['DETAILED', 'FAST'], 'FAST')).toEqual({ price: 10, balance: 19, low: false });
    // An engine that is not offered is not sent: the default's price.
    expect(startPriceOf(credits(19), ['FAST'], 'DETAILED')).toEqual({ price: 10, balance: 19, low: false });
    expect(startPriceOf(undefined, ['FAST'])).toBeNull();
    expect(cannotStartAny({ engines: ['DETAILED', 'FAST'], credits: credits(9) })).toBe(true);
    expect(cannotStartAny({ engines: ['DETAILED', 'FAST'], credits: credits(10) })).toBe(false);
    expect(cannotStartAny({ engines: ['FAST'] })).toBe(false);
  });

  it('OC-17 B3: offersEngineChoice and startEngine (a start asks for an engine only when there is a choice that lists it)', () => {
    expect(offersEngineChoice(['FAST'])).toBe(false);
    expect(offersEngineChoice(['DETAILED', 'FAST'])).toBe(true);
    expect(startEngine(['DETAILED', 'FAST'], 'FAST')).toBe('FAST');
    expect(startEngine(['DETAILED', 'FAST'], 'DETAILED')).toBe('DETAILED');
    expect(startEngine(['FAST'], 'FAST')).toBeUndefined();
    expect(startEngine(['FAST'], 'DETAILED')).toBeUndefined();
    expect(startEngine(['DETAILED', 'FAST'], undefined)).toBeUndefined();
    expect(startEngine(null, 'FAST')).toBeUndefined();
  });

  it('the gate is closed; anything else failed', async () => {
    jest.mocked(client.GET).mockReturnValueOnce(refused(403, 'PHOTO_MODEL_NOT_OPEN') as never);
    expect(await getPhotoModelRun(productId)).toEqual({ kind: 'closed', code: 'PHOTO_MODEL_NOT_OPEN' });
    jest.mocked(client.GET).mockReturnValueOnce(refused(503, 'PHOTO_MODEL_UNAVAILABLE') as never);
    expect(await getPhotoSet(productId)).toEqual({ kind: 'closed', code: 'PHOTO_MODEL_UNAVAILABLE' });
    jest.mocked(client.GET).mockReturnValueOnce(refused(503, 'EVIDENCE_STORAGE_UNAVAILABLE') as never);
    expect(await getPhotoSet(productId)).toEqual({ kind: 'failed', status: 503, code: 'EVIDENCE_STORAGE_UNAVAILABLE' });
  });
});

const state = (status: string | null, engine: PhotoModelEngine = 'FAST'): PhotoModelState => ({
  run: status ? { id: 'r', status: status as never, step: null, reason: null, resumeAt: null, createdAt: null, canCancel: false, inReview: false, versions: [], engine } : null,
  canStart: !status, engines: ['FAST'],
});

describe('pollPhotoModel', () => {
  function harness(reads: ReadResult<PhotoModelState>[]) {
    let clock = 0;
    const sleeps: number[] = [];
    const read = jest.fn(async () => reads.shift() ?? reads[reads.length - 1] ?? { kind: 'ok' as const, value: state('WORKING') });
    const seen: PhotoModelState[] = [];
    const poll = pollPhotoModel(productId, (value) => seen.push(value), {
      read, now: () => clock, sleep: async (ms) => { sleeps.push(ms); clock += ms; },
    });
    return { poll, read, seen, sleeps };
  }

  it.each(['READY', 'WAITING_ANSWER', 'ACCEPTED', 'FAILED', 'CANCELLED', 'EXPIRED'])('stops on %s', async (status) => {
    const { poll, seen, sleeps } = harness([{ kind: 'ok', value: state('WORKING') }, { kind: 'ok', value: state('WAITING_BUDGET') }, { kind: 'ok', value: state(status) }]);
    expect(await poll.done).toEqual({ kind: 'stopped', state: state(status) });
    expect(seen.map((value) => value.run?.status)).toEqual(['WORKING', 'WAITING_BUDGET', status]);
    expect(sleeps).toEqual([PHOTO_MODEL_POLL_MS, PHOTO_MODEL_POLL_MS]);
  });

  it('stops when there is no run', async () => {
    const { poll } = harness([{ kind: 'ok', value: state(null) }]);
    expect(await poll.done).toEqual({ kind: 'stopped', state: state(null) });
  });

  it('stops on the gate and on a lasting refusal; skips transient failures', async () => {
    expect(await harness([{ kind: 'closed', code: 'PHOTO_MODEL_NOT_OPEN' }]).poll.done).toEqual({ kind: 'closed', code: 'PHOTO_MODEL_NOT_OPEN' });
    expect(await harness([{ kind: 'failed', status: 404, code: 'NOT_FOUND' }]).poll.done).toEqual({ kind: 'failed', status: 404, code: 'NOT_FOUND' });
    const { poll, read } = harness([
      { kind: 'failed', status: 0, code: 'NETWORK_ERROR' }, { kind: 'failed', status: 502, code: 'HTTP_502' },
      { kind: 'failed', status: 429, code: 'TOO_MANY' }, { kind: 'ok', value: state('READY') },
    ]);
    expect((await poll.done).kind).toBe('stopped');
    expect(read).toHaveBeenCalledTimes(4);
  });

  it('gives up after 15 minutes with the last good read', async () => {
    const { poll, read } = harness([{ kind: 'ok', value: state('WORKING') }]);
    expect(await poll.done).toEqual({ kind: 'timeout', state: state('WORKING') });
    expect(read).toHaveBeenCalledTimes(PHOTO_MODEL_POLL_LIMIT_MS / PHOTO_MODEL_POLL_MS + 1);
  });

  it('OC-17 B3: a DETAILED run is polled for 30 minutes (spec §5.1 rev 3.1), then the same timeout', async () => {
    expect(PHOTO_MODEL_DETAILED_POLL_LIMIT_MS).toBe(30 * 60_000);
    let clock = 0;
    const sleeps: number[] = [];
    const read = jest.fn(async () => ({ kind: 'ok' as const, value: state('WORKING', 'DETAILED') }));
    const poll = pollPhotoModel(productId, () => {}, { read, now: () => clock, sleep: async (ms) => { sleeps.push(ms); clock += ms; } });
    expect(await poll.done).toEqual({ kind: 'timeout', state: state('WORKING', 'DETAILED') });
    expect(read).toHaveBeenCalledTimes(PHOTO_MODEL_DETAILED_POLL_LIMIT_MS / PHOTO_MODEL_POLL_MS + 1);
    expect(sleeps.reduce((sum, ms) => sum + ms, 0)).toBe(PHOTO_MODEL_DETAILED_POLL_LIMIT_MS);
    expect(photoModelPollLimitMs(null)).toBe(PHOTO_MODEL_POLL_LIMIT_MS);
    expect(photoModelPollLimitMs(state('WORKING'))).toBe(PHOTO_MODEL_POLL_LIMIT_MS);
  });

  it('cancel ends it during the wait (real timers)', async () => {
    jest.useFakeTimers();
    try {
      const read = jest.fn(async () => ({ kind: 'ok' as const, value: state('WORKING') }));
      const poll = pollPhotoModel(productId, () => {}, { read });
      await Promise.resolve(); await Promise.resolve();
      expect(read).toHaveBeenCalledTimes(1);
      poll.cancel();
      expect(await poll.done).toEqual({ kind: 'cancelled' });
      jest.advanceTimersByTime(PHOTO_MODEL_POLL_MS * 4);
      expect(read).toHaveBeenCalledTimes(1);
    } finally { jest.useRealTimers(); }
  });

  it('a cancel during a read drops its answer', async () => {
    let release!: (value: ReadResult<PhotoModelState>) => void;
    const onState = jest.fn();
    const poll = pollPhotoModel(productId, onState, { read: () => new Promise((resolve) => { release = resolve; }), now: () => 0, sleep: async () => {} });
    await Promise.resolve();
    poll.cancel();
    release({ kind: 'ok', value: state('READY') });
    expect(await poll.done).toEqual({ kind: 'cancelled' });
    expect(onState).not.toHaveBeenCalled();
  });
});

describe('render URL', () => {
  const path = `/api/v1/vendor/products/${productId}/photo-model/versions/${versionId}/renders/front`;
  it('is the API origin plus the path (which already has /api/v1)', () => {
    expect(photoModelRenderUrl(path)).toBe(`https://api.test${path}`);
    expect(photoModelRenderUrl(path, 'https://api.test/api/v1/')).toBe(`https://api.test${path}`);
    expect(photoModelRenderUrl(path, 'http://10.0.0.2:3100/api/v1')).toBe(`http://10.0.0.2:3100${path}`);
  });
  it('refuses anything that is not a render route of this API', () => {
    for (const bad of [
      `https://evil.test${path}`, path.replace('/api/v1', ''), `${path}?x=1`, `/api/v1/vendor/products/${productId}/photo-model/versions/${versionId}/glb`,
      '//evil.test/api/v1/x', 42, null,
    ]) expect(photoModelRenderUrl(bad)).toBeNull();
  });
  it('takes the newest version with the view', () => {
    const run = state('READY').run!;
    run.versions = [
      { id: versionId, n: 1, createdAt: null, accepted: false, renders: [{ view: 'front', path }] },
      { id: versionId, n: 2, createdAt: null, accepted: false, renders: [{ view: 'left', path: path.replace('front', 'left') }] },
      { id: versionId, n: 3, createdAt: null, accepted: false, renders: [] },
    ];
    expect(newestRenderUrl(run)).toBe(`https://api.test${path}`);
    expect(newestRenderUrl(run, 'left')).toBe(`https://api.test${path.replace('front', 'left')}`);
    expect(newestRenderUrl(null)).toBeNull();
  });
});

describe('pending row (B2)', () => {
  const set: PhotoSet = { id: 'set-ours', createdAt: '2026-12-13T10:00:00.000Z', photoCount: 3, missing: [] };
  const otherSet: PhotoSet = { ...set, id: 'set-other', createdAt: '2026-12-13T10:30:00.000Z' };
  const run = (status: string, createdAt: string | null = '2026-12-13T10:05:00.000Z'): PhotoModelState => {
    const value = state(status);
    value.run!.createdAt = createdAt;
    return value;
  };
  const boundAt = '2026-12-13T09:30:00.000Z';
  const none = { boundAt, setUploadedAt: null, setId: null, startedAt: null };
  const uploaded = { boundAt, setUploadedAt: '2026-12-13T10:00:01.000Z', setId: 'set-ours', startedAt: null };
  const started = { ...uploaded, startedAt: '2026-12-13T10:05:01.000Z' };
  const ENDED = ['FAILED', 'CANCELLED', 'EXPIRED'];

  it.each(['WORKING', 'WAITING_BUDGET', 'WAITING_ANSWER', 'READY', 'ACCEPTED'])('a live %s run is polled, whatever the marks and the set', (status) => {
    for (const binding of [none, uploaded, started]) for (const s of [set, otherSet, null]) {
      expect(pendingRowAction(binding, run(status), s)).toBe('poll');
      expect(pendingRowAction(binding, run(status, '2020-01-01T00:00:00.000Z'), s)).toBe('poll');
    }
  });

  it('an ended run without a readable createdAt: poll', () => {
    for (const createdAt of [null, 'garbage']) for (const binding of [none, uploaded, started]) {
      expect(pendingRowAction(binding, run('FAILED', createdAt), set)).toBe('poll');
    }
  });

  it('neither a set nor a run: upload', () => {
    for (const binding of [none, uploaded, started]) expect(pendingRowAction(binding, state(null), null)).toBe('upload');
  });

  it('our set (same id) and no run: start', () => {
    expect(pendingRowAction(uploaded, state(null), set)).toBe('start');
  });

  it('a set someone else replaced ours with, or a set we never uploaded: upload', () => {
    expect(pendingRowAction(uploaded, state(null), otherSet)).toBe('upload');
    expect(pendingRowAction(none, state(null), set)).toBe('upload');
  });

  it.each(ENDED)('our own %s run: retry on our set, upload when the set is gone or not ours', (status) => {
    expect(pendingRowAction(started, run(status, '2026-12-13T10:05:00.000Z'), set)).toBe('retry');
    expect(pendingRowAction(started, run(status, '2026-12-13T10:05:00.000Z'), null)).toBe('upload');
    expect(pendingRowAction(started, run(status, '2026-12-13T10:05:00.000Z'), otherSet)).toBe('upload');
    // The start's mark was lost: a run made from our upload on is still ours.
    expect(pendingRowAction(uploaded, run(status, '2026-12-13T10:05:00.000Z'), set)).toBe('retry');
  });

  it.each(ENDED)('a %s run older than our upload or binding is not ours', (status) => {
    // Older than our upload (replace=true ended it, or it had ended): our set decides.
    expect(pendingRowAction(uploaded, run(status, '2026-12-13T09:45:00.000Z'), set)).toBe('start');
    expect(pendingRowAction(started, run(status, '2026-12-13T09:45:00.000Z'), set)).toBe('start');
    expect(pendingRowAction(uploaded, run(status, '2026-12-13T09:45:00.000Z'), null)).toBe('upload');
    // Not uploaded, not started: never ours, whatever its time.
    expect(pendingRowAction(none, run(status, '2026-12-13T09:00:00.000Z'), null)).toBe('upload');
    expect(pendingRowAction(none, run(status, '2026-12-13T10:05:00.000Z'), set)).toBe('upload');
  });
  it('a run about 60 s "older" than our upload is still ours (phone clock ahead), 10 min older is not', () => {
    expect(pendingRowAction(uploaded, run('FAILED', '2026-12-13T09:59:01.000Z'), set)).toBe('retry');
    expect(pendingRowAction(uploaded, run('FAILED', '2026-12-13T09:50:01.000Z'), set)).toBe('start');
  });
});

describe('OC-16b runIsOurs and failedRunAction', () => {
  const boundAt = '2026-12-13T09:30:00.000Z';
  const started = { boundAt, setUploadedAt: '2026-12-13T10:00:01.000Z', setId: 'set-ours', startedAt: '2026-12-13T10:05:01.000Z' };
  const failed = (patch: Partial<PhotoModelRun> = {}): PhotoModelState => ({
    run: { id: 'r-1', status: 'FAILED', step: null, reason: 'SERVICE_UNAVAILABLE', resumeAt: null, createdAt: '2026-12-13T10:05:00.000Z',
      canCancel: false, inReview: false, versions: [], engine: 'FAST', ...patch },
    canStart: true, engines: ['FAST'],
  });

  it('runIsOurs (test 16): the run id decides whatever the times; without it, the time test with a 120 s tolerance', () => {
    const ours = { ...started, runId: 'r-1' };
    expect(runIsOurs(ours, { id: 'r-1', createdAt: '2020-01-01T00:00:00.000Z' })).toBe(true);
    expect(runIsOurs(ours, { id: 'r-2', createdAt: '2026-12-13T10:06:00.000Z' })).toBe(false);
    expect(runIsOurs(started, { id: 'x', createdAt: '2026-12-13T09:59:01.000Z' })).toBe(true);
    expect(runIsOurs({ ...started, runId: null }, { id: 'x', createdAt: '2026-12-13T09:50:01.000Z' })).toBe(false);
    expect(runIsOurs({ boundAt, setUploadedAt: null, startedAt: null }, { id: 'x', createdAt: '2026-12-13T10:05:00.000Z' })).toBe(false);
  });

  it.each<[string | null, string]>([
    ['SERVICE_UNAVAILABLE', 'again'], ['INTERNAL', 'again'], [null, 'again'], ['COULD_NOT_RENDER', 'again'], ['SOMETHING_NEW', 'again'],
    // OC-27 (owner, 2026-12-20): a build failure starts again on the same photos; only unreadable photos open the grid.
    ['COULD_NOT_BUILD', 'again'], ['PHOTOS_UNREADABLE', 'photos'], ['PRODUCT_LIMIT', 'none'],
  ])('our FAILED run with reason %s: %s', (reason, action) => {
    expect(failedRunAction(started, failed({ reason }))).toBe(action);
    expect(failedRunAction({ ...started, runId: 'r-1' }, failed({ reason }))).toBe(action);
  });

  it('null: not started, a live run, CANCELLED, EXPIRED, no readable createdAt, older than our upload, another run id', () => {
    expect(failedRunAction({ ...started, startedAt: null }, failed())).toBeNull();
    for (const status of ['WORKING', 'READY', 'CANCELLED', 'EXPIRED'] as const) expect(failedRunAction(started, failed({ status }))).toBeNull();
    expect(failedRunAction(started, { run: null })).toBeNull();
    expect(failedRunAction(started, failed({ createdAt: null }))).toBeNull();
    expect(failedRunAction(started, failed({ createdAt: 'garbage' }))).toBeNull();
    expect(failedRunAction(started, failed({ createdAt: '2026-12-13T09:45:00.000Z' }))).toBeNull();
    expect(failedRunAction({ ...started, runId: 'r-0' }, failed())).toBeNull();
  });
});

describe('OC-27 failureClass', () => {
  it('only CONFIGURATION is read, as the API marks it (test stacks); otherwise the run has no such field', () => {
    const view = (extra: Record<string, unknown>) => photoModelStateOf({ run: { id: 'r', status: 'FAILED', reason: 'SERVICE_UNAVAILABLE', ...extra }, engines: ['FAST'] }).run!;
    expect(view({ failureClass: 'CONFIGURATION' }).failureClass).toBe('CONFIGURATION');
    for (const other of [{}, { failureClass: 'configuration' }, { failureClass: 'OTHER' }, { failureClass: null }]) expect(view(other)).not.toHaveProperty('failureClass');
  });
});
