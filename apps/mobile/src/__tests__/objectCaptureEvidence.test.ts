import AsyncStorage from '@react-native-async-storage/async-storage';
import { queryClient } from '../api/queryClient';
import { evidenceOutcome, EVIDENCE_PENDING_LIMIT_MS, nextEvidenceState, type EvidenceState } from '../objectCapture/evidence';
import {
  EVIDENCE_IDLE_WAIT_MS, EVIDENCE_MIN_INTERVAL_MS, EVIDENCE_RETRY_DELAY_MS, evidenceIdle, evidenceInFlight, evidenceResult, flushEvidence,
  postEvidence, purgeLocalEvidence,
} from '../objectCapture/evidenceUpload';
import * as native from '../objectCapture/objectCapture';
import type { StoredObjectCapture } from '../objectCapture/objectCapture';
import { findSentScanAsset } from '../objectCapture/products.api';
import { recoverSentUpload } from '../objectCapture/upload';
import { discardSavedCapture, readUploadReceipt, rememberUpload, type UploadReceipt } from '../objectCapture/uploadReceipts';

// OC-06 06c-2: the answer classes, the state machine, the multipart request and the outbox, against a native stub.

const mockSession = { status: 'authenticated', principal: { id: 'user-a', role: 'VENDOR_USER', vendorId: 'vendor' } as { id: string; role: string; vendorId: string } | null,
  getValidAccessToken: jest.fn(), refresh: jest.fn(), onUnauthorized: jest.fn() };
jest.mock('../auth/session', () => ({ useSession: { getState: () => mockSession }, getSessionVersion: jest.fn(), signOutSuspended: jest.fn() }));
jest.mock('../objectCapture/objectCapture', () => ({
  listObjectCapturesBrief: jest.fn(), discardObjectCapture: jest.fn(), trimObjectCaptureToEvidence: jest.fn(), removeObjectCaptureEvidence: jest.fn(),
}));
jest.mock('../api/client', () => ({ client: { GET: jest.fn(), POST: jest.fn() }, useMe: jest.fn() }));
jest.mock('../api/queryClient', () => ({ queryClient: { fetchQuery: jest.fn(), invalidateQueries: jest.fn() } }));
jest.mock('../vendor/status', () => ({ refetchVendorStatus: jest.fn() }));
jest.mock('../objectCapture/products.api', () => ({ findSentScanAsset: jest.fn() }));
jest.mock('../config', () => ({ API_URL: 'https://api.test/api/v1' }));

class FakeXHR {
  static instances: FakeXHR[] = [];
  /** Answers given to requests in order; a request without one stays open. */
  static answers: Array<{ status: number; body?: unknown } | 'network' | 'timeout'> = [];
  status = 0; responseText = ''; timeout = 0; withCredentials = true;
  headers: Record<string, string> = {};
  body: FakeFormData | null = null;
  onload: (() => void) | null = null; onerror: (() => void) | null = null;
  onabort: (() => void) | null = null; ontimeout: (() => void) | null = null;
  open = jest.fn();
  constructor() { FakeXHR.instances.push(this); }
  setRequestHeader(key: string, value: string) { this.headers[key] = value; }
  send(body: FakeFormData) {
    this.body = body;
    const answer = FakeXHR.answers.shift();
    if (answer === 'network') this.onerror?.();
    else if (answer === 'timeout') this.ontimeout?.();
    else if (answer) { this.status = answer.status; this.responseText = answer.body === undefined ? 'plain text' : JSON.stringify(answer.body); this.onload?.(); }
  }
}
class FakeFormData {
  parts: Array<[string, unknown]> = [];
  append(key: string, value: unknown) { this.parts.push([key, value]); }
}
const originalXHR = global.XMLHttpRequest;
const originalFormData = global.FormData;

const productId = '00000000-0000-4000-8000-000000000002';
const grantedAt = '2026-11-14T09:00:00.000Z';
const assetId = '00000000-0000-4000-8000-000000000003';
const frames = [{ uri: 'file:///c/Evidence/00.jpg', bytes: 300_000 }, { uri: 'file:///c/Evidence/01.jpg', bytes: 310_000 }];
let sequence = 0;
/** A fresh capture id for every test: the outbox remembers results and try times for the life of the module. */
const nextId = () => `capture-${++sequence}`;
const stored = (captureId: string, overrides: Partial<StoredObjectCapture> = {}): StoredObjectCapture => ({
  captureId, imageCount: 0, hasModel: true, bytes: 1, createdAt: '2026-11-14T10:00:00Z',
  meta: { productId, productName: 'Chair', vendorId: 'vendor', evidenceUserId: 'user-a', evidenceConsentVersion: '1', evidenceGrantedAt: grantedAt },
  evidenceCount: frames.length, evidence: frames, ...overrides,
});
const receipt = (overrides: Partial<NonNullable<UploadReceipt['evidence']>> = {}): UploadReceipt => ({
  assetId, productId, evidence: { state: 'PENDING', attempts: 0, firstAt: Date.now(), userId: 'user-a', consentVersion: 1, grantedAt, ...overrides },
});
const me = (overrides: { consents?: unknown[]; enabled?: boolean; required?: number } = {}) => ({
  consents: overrides.consents ?? [{ type: 'OBJECT_CAPTURE', grantedAt, withdrawnAt: null, textVersion: 1 }],
  objectCaptureConsent: { enabled: overrides.enabled ?? true, grantable: true, latest: 1, required: overrides.required ?? 1 },
});

beforeEach(async () => {
  jest.clearAllMocks(); jest.useRealTimers();
  await AsyncStorage.clear();
  FakeXHR.instances = []; FakeXHR.answers = [];
  global.XMLHttpRequest = FakeXHR as unknown as typeof XMLHttpRequest;
  global.FormData = FakeFormData as unknown as typeof FormData;
  mockSession.status = 'authenticated';
  mockSession.principal = { id: 'user-a', role: 'VENDOR_USER', vendorId: 'vendor' };
  mockSession.getValidAccessToken.mockResolvedValue('token');
  mockSession.refresh.mockResolvedValue('fresh');
  jest.mocked(native.listObjectCapturesBrief).mockResolvedValue([]);
  jest.mocked(native.discardObjectCapture).mockResolvedValue(undefined);
  jest.mocked(native.trimObjectCaptureToEvidence).mockResolvedValue(undefined);
  jest.mocked(native.removeObjectCaptureEvidence).mockResolvedValue(undefined);
  jest.mocked(queryClient.fetchQuery).mockResolvedValue(me());
});
afterAll(() => { global.XMLHttpRequest = originalXHR; global.FormData = originalFormData; });

describe('evidenceOutcome', () => {
  it.each([
    [201, undefined, 'sent'], [200, undefined, 'sent'],
    [0, undefined, 'retryNow'], [429, 'THROTTLED', 'retryNow'], [400, undefined, 'retryNow'], [403, undefined, 'retryNow'], [404, undefined, 'retryNow'], [413, undefined, 'retryNow'], [503, 'EVIDENCE_BUSY', 'retryNow'], [503, undefined, 'retryNow'],
    [500, undefined, 'retryNow'], [502, undefined, 'retryNow'], [401, 'UNAUTHORIZED', 'retryNow'], [408, undefined, 'retryNow'],
    [503, 'EVIDENCE_STORAGE_UNAVAILABLE', 'retryLater'],
    [400, 'OBJECT_CAPTURE_CONSENT_REQUIRED', 'final'], [400, 'OBJECT_CAPTURE_CONSENT_OUTDATED', 'final'], [400, 'EVIDENCE_ASSET_INVALID', 'final'],
    [400, 'IMAGE_FORMAT', 'final'], [403, 'VENDOR_NOT_APPROVED', 'final'], [404, 'NOT_FOUND', 'final'],
    [409, 'EVIDENCE_ASSET_APPROVED', 'final'], [409, 'EVIDENCE_LIMIT', 'final'], [409, 'EVIDENCE_EXPIRED', 'final'], [413, 'PAYLOAD_TOO_LARGE', 'final'],
  ] as const)('classes %s %s as %s', (status, code, outcome) => {
    expect(evidenceOutcome(status, code)).toBe(outcome);
  });
});

describe('nextEvidenceState', () => {
  const accepted = (frameCount: number, owner: boolean) => ({ type: 'MODEL_ACCEPTED' as const, frames: frameCount, owner });
  it.each(['MODEL_READY', 'MODEL_UNCERTAIN'] as const)('%s: an accepted model with frames of the consenting user starts the evidence upload', (state) => {
    expect(nextEvidenceState(state, accepted(10, true))).toBe('EVIDENCE_SENDING');
  });
  it('an accepted model with zero frames, or frames of another user, takes the old path', () => {
    expect(nextEvidenceState('MODEL_READY', accepted(0, true))).toBe('DONE');
    expect(nextEvidenceState('MODEL_READY', accepted(10, false))).toBe('DONE');
    expect(nextEvidenceState('MODEL_UNCERTAIN', accepted(0, false))).toBe('DONE');
  });
  it('a stored answer or a final answer ends it; a retryable one waits after the tries', () => {
    const upload = (outcome: 'sent' | 'retryNow' | 'retryLater' | 'final', triesLeft: boolean) => ({ type: 'UPLOAD' as const, outcome, triesLeft });
    expect(nextEvidenceState('EVIDENCE_SENDING', upload('sent', true))).toBe('DONE');
    expect(nextEvidenceState('EVIDENCE_SENDING', upload('final', true))).toBe('DONE');
    expect(nextEvidenceState('EVIDENCE_SENDING', upload('retryNow', true))).toBe('EVIDENCE_SENDING');
    expect(nextEvidenceState('EVIDENCE_SENDING', upload('retryNow', false))).toBe('EVIDENCE_PENDING');
    expect(nextEvidenceState('EVIDENCE_SENDING', upload('retryLater', true))).toBe('EVIDENCE_PENDING');
  });
  it('pending frames are tried again on resume, and deleted after seven days or when revoked', () => {
    expect(nextEvidenceState('EVIDENCE_PENDING', { type: 'RESUME' })).toBe('EVIDENCE_SENDING');
    for (const state of ['MODEL_READY', 'MODEL_UNCERTAIN', 'EVIDENCE_SENDING', 'EVIDENCE_PENDING'] as EvidenceState[]) {
      expect(nextEvidenceState(state, { type: 'EXPIRED' })).toBe('DONE');
      expect(nextEvidenceState(state, { type: 'REVOKED' })).toBe('DONE');
    }
    expect(nextEvidenceState('DONE', { type: 'RESUME' })).toBe('DONE');
    expect(nextEvidenceState('MODEL_READY', { type: 'RESUME' })).toBe('MODEL_READY');
  });
});

describe('upload receipt', () => {
  it('keeps the evidence part and still reads an old receipt', async () => {
    await rememberUpload('new', receipt({ attempts: 2, firstAt: 123 }));
    expect(await readUploadReceipt('new')).toEqual({ assetId, productId, evidence: { state: 'PENDING', attempts: 2, firstAt: 123, userId: 'user-a', consentVersion: 1, grantedAt } });
    await AsyncStorage.setItem('keyif.object-capture.uploaded.old', JSON.stringify({ assetId, productId }));
    expect(await readUploadReceipt('old')).toEqual({ assetId, productId });
  });
  it('reads a malformed evidence part as a plain receipt', async () => {
    await AsyncStorage.setItem('keyif.object-capture.uploaded.bad', JSON.stringify({ assetId, productId, evidence: { state: 'PENDING', userId: 7 } }));
    expect(await readUploadReceipt('bad')).toEqual({ assetId, productId });
  });
});

describe('postEvidence', () => {
  it('sends assetId before the frames, as JPEG files, without a Content-Type of its own and with a timeout', async () => {
    FakeXHR.answers = [{ status: 201, body: { id: 'set', frames: 2 } }];
    expect(await postEvidence({ productId, assetId, frames, userId: 'user-a' })).toEqual({ status: 201 });
    const request = FakeXHR.instances[0]!;
    expect(request.open).toHaveBeenCalledWith('POST', `https://api.test/api/v1/vendor/products/${productId}/capture-evidence`);
    expect(request.headers).toEqual({ Authorization: 'Bearer token' });
    expect(request.timeout).toBeGreaterThan(0);
    expect(request.body!.parts).toEqual([
      ['assetId', assetId],
      ['frames', { uri: frames[0]!.uri, name: '00.jpg', type: 'image/jpeg' }],
      ['frames', { uri: frames[1]!.uri, name: '01.jpg', type: 'image/jpeg' }],
    ]);
  });
  it('returns the error code of an answer, and 0 for a network error or a timeout', async () => {
    FakeXHR.answers = [{ status: 409, body: { code: 'EVIDENCE_ASSET_APPROVED', message: 'x' } }, 'network', 'timeout', { status: 502 }];
    expect(await postEvidence({ productId, assetId, frames, userId: 'user-a' })).toEqual({ status: 409, code: 'EVIDENCE_ASSET_APPROVED' });
    expect(await postEvidence({ productId, assetId, frames, userId: 'user-a' })).toEqual({ status: 0 });
    expect(await postEvidence({ productId, assetId, frames, userId: 'user-a' })).toEqual({ status: 0 });
    expect(await postEvidence({ productId, assetId, frames, userId: 'user-a' })).toEqual({ status: 502 });
  });
  it('refreshes once on 401, then gives up as a network error without signing the user out', async () => {
    FakeXHR.answers = [{ status: 401, body: {} }, { status: 201, body: {} }];
    expect(await postEvidence({ productId, assetId, frames, userId: 'user-a' })).toEqual({ status: 201 });
    expect(FakeXHR.instances[1]!.headers.Authorization).toBe('Bearer fresh');
    FakeXHR.answers = [{ status: 401, body: {} }, { status: 401, body: {} }];
    expect(await postEvidence({ productId, assetId, frames, userId: 'user-a' })).toEqual({ status: 0 });
    expect(mockSession.onUnauthorized).not.toHaveBeenCalled();
  });
  it('sends nothing when another user is signed in', async () => {
    mockSession.principal = { id: 'user-b', role: 'VENDOR_USER', vendorId: 'vendor' };
    expect(await postEvidence({ productId, assetId, frames, userId: 'user-a' })).toEqual({ status: 0 });
    expect(FakeXHR.instances).toHaveLength(0);
  });
});

describe('flushEvidence', () => {
  it('sends the waiting frames, then deletes the capture and its receipt', async () => {
    const id = nextId();
    await rememberUpload(id, receipt());
    jest.mocked(native.listObjectCapturesBrief).mockResolvedValue([stored(id)]);
    FakeXHR.answers = [{ status: 201, body: {} }];
    await flushEvidence();
    expect(FakeXHR.instances).toHaveLength(1);
    expect(native.discardObjectCapture).toHaveBeenCalledWith(id);
    expect(await readUploadReceipt(id)).toBeNull();
    expect(evidenceResult(assetId)).toBe('sent');
  });
  it('leaves a capture without an evidence receipt alone', async () => {
    const plain = nextId(), none = nextId();
    await rememberUpload(plain, { assetId, productId });
    jest.mocked(native.listObjectCapturesBrief).mockResolvedValue([stored(plain), stored(none)]);
    await flushEvidence();
    expect(FakeXHR.instances).toHaveLength(0);
    expect(native.discardObjectCapture).not.toHaveBeenCalled();
  });
  it('tries twice about ten seconds apart, then keeps only the frames and counts the attempts', async () => {
    jest.useFakeTimers();
    const id = nextId();
    await rememberUpload(id, receipt());
    jest.mocked(native.listObjectCapturesBrief).mockResolvedValue([stored(id)]);
    FakeXHR.answers = ['network', { status: 503, body: { code: 'EVIDENCE_BUSY' } }];
    const flush = flushEvidence();
    await jest.advanceTimersByTimeAsync(EVIDENCE_RETRY_DELAY_MS + 1);
    await flush;
    expect(FakeXHR.instances).toHaveLength(2);
    expect(native.discardObjectCapture).not.toHaveBeenCalled();
    expect(native.trimObjectCaptureToEvidence).toHaveBeenCalledWith(id);
    expect((await readUploadReceipt(id))?.evidence).toMatchObject({ state: 'PENDING', attempts: 2 });
    expect(evidenceResult(assetId)).toBe('pending');

    // A flush right after (status screen, then foreground) does not hit the throttled route again.
    await flushEvidence();
    expect(FakeXHR.instances).toHaveLength(2);
    // Later, the app returns to the foreground and the server takes the frames.
    await jest.advanceTimersByTimeAsync(EVIDENCE_MIN_INTERVAL_MS);
    FakeXHR.answers = [{ status: 201, body: {} }];
    await flushEvidence();
    expect(FakeXHR.instances).toHaveLength(3);
    expect(native.discardObjectCapture).toHaveBeenCalledWith(id);
    expect(evidenceResult(assetId)).toBe('sent');
  });
  it('waits at once when evidence storage is unavailable', async () => {
    const id = nextId();
    await rememberUpload(id, receipt());
    jest.mocked(native.listObjectCapturesBrief).mockResolvedValue([stored(id)]);
    FakeXHR.answers = [{ status: 503, body: { code: 'EVIDENCE_STORAGE_UNAVAILABLE' } }];
    await flushEvidence();
    expect(FakeXHR.instances).toHaveLength(1);
    expect(native.trimObjectCaptureToEvidence).toHaveBeenCalledWith(id);
    expect((await readUploadReceipt(id))?.evidence?.attempts).toBe(1);
  });
  it('does not try while the server says evidence storage is off', async () => {
    const id = nextId();
    await rememberUpload(id, receipt());
    jest.mocked(native.listObjectCapturesBrief).mockResolvedValue([stored(id)]);
    jest.mocked(queryClient.fetchQuery).mockResolvedValue(me({ enabled: false }));
    await flushEvidence();
    expect(FakeXHR.instances).toHaveLength(0);
    expect(native.discardObjectCapture).not.toHaveBeenCalled();
    expect(await readUploadReceipt(id)).toEqual(receipt({ firstAt: expect.any(Number) as unknown as number }));
  });
  it.each([
    [409, 'EVIDENCE_ASSET_APPROVED'], [400, 'OBJECT_CAPTURE_CONSENT_REQUIRED'], [413, 'PAYLOAD_TOO_LARGE'], [404, 'NOT_FOUND'],
  ] as const)('deletes the frames on the final answer %s %s', async (status, code) => {
    const id = nextId();
    await rememberUpload(id, receipt());
    jest.mocked(native.listObjectCapturesBrief).mockResolvedValue([stored(id)]);
    FakeXHR.answers = [{ status, body: { code, message: 'x' } }];
    await flushEvidence();
    expect(FakeXHR.instances).toHaveLength(1);
    expect(native.discardObjectCapture).toHaveBeenCalledWith(id);
    expect(await readUploadReceipt(id)).toBeNull();
    expect(evidenceResult(assetId)).toBe('failed');
  });
  it('deletes without sending when a different user is signed in', async () => {
    const id = nextId();
    await rememberUpload(id, receipt());
    jest.mocked(native.listObjectCapturesBrief).mockResolvedValue([stored(id)]);
    mockSession.principal = { id: 'user-b', role: 'VENDOR_USER', vendorId: 'vendor' };
    await flushEvidence();
    expect(FakeXHR.instances).toHaveLength(0);
    expect(queryClient.fetchQuery).not.toHaveBeenCalled();
    expect(native.discardObjectCapture).toHaveBeenCalledWith(id);
  });
  it('deletes without sending when the consent was withdrawn, is below the required version, or was withdrawn and given again', async () => {
    const regranted = me({ consents: [{ type: 'OBJECT_CAPTURE', grantedAt: '2026-11-14T12:00:00.000Z', withdrawnAt: null, textVersion: 1 }] });
    for (const account of [me({ consents: [{ type: 'OBJECT_CAPTURE', grantedAt, withdrawnAt: '2026-11-14T11:00:00Z', textVersion: 1 }] }), me({ required: 2 }), regranted]) {
      jest.mocked(native.discardObjectCapture).mockClear();
      const id = nextId();
      await rememberUpload(id, receipt());
      jest.mocked(native.listObjectCapturesBrief).mockResolvedValue([stored(id)]);
      jest.mocked(queryClient.fetchQuery).mockResolvedValue(account);
      await flushEvidence();
      expect(FakeXHR.instances).toHaveLength(0);
      expect(native.discardObjectCapture).toHaveBeenCalledWith(id);
    }
  });
  it('deletes pending frames seven days after the first attempt', async () => {
    const id = nextId();
    await rememberUpload(id, receipt({ firstAt: Date.now() - EVIDENCE_PENDING_LIMIT_MS - 1, attempts: 5 }));
    jest.mocked(native.listObjectCapturesBrief).mockResolvedValue([stored(id)]);
    await flushEvidence();
    expect(FakeXHR.instances).toHaveLength(0);
    expect(native.discardObjectCapture).toHaveBeenCalledWith(id);
    expect(evidenceResult(assetId)).toBe('failed');
  });
  it('keeps everything while signed out, while the account cannot be read, and while the native side is busy', async () => {
    const id = nextId();
    await rememberUpload(id, receipt());
    jest.mocked(native.listObjectCapturesBrief).mockResolvedValue([stored(id)]);
    mockSession.status = 'anonymous'; mockSession.principal = null;
    await flushEvidence();
    mockSession.status = 'authenticated'; mockSession.principal = { id: 'user-a', role: 'VENDOR_USER', vendorId: 'vendor' };
    jest.mocked(queryClient.fetchQuery).mockRejectedValueOnce(new Error('offline'));
    await flushEvidence();
    jest.mocked(native.listObjectCapturesBrief).mockRejectedValueOnce({ code: 'BUSY' });
    await flushEvidence();
    expect(FakeXHR.instances).toHaveLength(0);
    expect(native.discardObjectCapture).not.toHaveBeenCalled();
    expect((await readUploadReceipt(id))?.evidence).toBeDefined();
  });
  it('keeps the plain receipt when the folder cannot be deleted, so the scan screen finishes the cleanup', async () => {
    const id = nextId();
    await rememberUpload(id, receipt());
    jest.mocked(native.listObjectCapturesBrief).mockResolvedValue([stored(id)]);
    jest.mocked(native.discardObjectCapture).mockRejectedValue({ code: 'BUSY' });
    FakeXHR.answers = [{ status: 201, body: {} }];
    await flushEvidence();
    expect(await readUploadReceipt(id)).toEqual({ assetId, productId });
  });
  it('runs once more when it is asked again during a flush', async () => {
    const id = nextId();
    let release!: (captures: StoredObjectCapture[]) => void;
    jest.mocked(native.listObjectCapturesBrief).mockReturnValueOnce(new Promise((resolve) => { release = resolve; }));
    const first = flushEvidence();
    // A model is accepted meanwhile: its receipt is written and a flush is asked for.
    await rememberUpload(id, receipt());
    jest.mocked(native.listObjectCapturesBrief).mockResolvedValue([stored(id)]);
    FakeXHR.answers = [{ status: 201, body: {} }];
    const second = flushEvidence();
    // The folder was on the phone all along (a receipt is only ever written for a listed capture); it had no receipt yet.
    release([stored(id)]);
    await Promise.all([first, second]);
    expect(native.listObjectCapturesBrief).toHaveBeenCalledTimes(2);
    expect(native.discardObjectCapture).toHaveBeenCalledWith(id);
  });
});

describe('an accepted model', () => {
  const input = { captureId: 'accepted', productId, vendorId: 'vendor', uri: 'file:///c/Models/model.usdz', bytes: 2_097_152 };
  const asset = { id: assetId, status: 'PENDING' as const, rejectionReason: null };
  it('keeps the folder and writes the evidence receipt first when frames of the signed-in user wait', async () => {
    jest.mocked(findSentScanAsset).mockResolvedValue(asset);
    jest.mocked(native.listObjectCapturesBrief).mockResolvedValue([stored('accepted', { evidenceCount: 0, evidence: [] })]);
    const result = await recoverSentUpload({ ...input, evidence: { userId: 'user-a', consentVersion: 1, grantedAt, frames: 10 } }, 1, jest.fn());
    expect(result).toEqual({ asset, cleanupFailed: false });
    expect(native.discardObjectCapture).not.toHaveBeenCalled();
    expect(await readUploadReceipt('accepted')).toEqual({ assetId, productId, evidence: { state: 'PENDING', attempts: 0, firstAt: expect.any(Number), userId: 'user-a', consentVersion: 1, grantedAt } });
    await flushEvidence();
    expect(native.listObjectCapturesBrief).toHaveBeenCalled();
  });
  it.each([
    ['no frames were selected', undefined],
    ['zero frames', { userId: 'user-a', consentVersion: 1, grantedAt, frames: 0 }],
    ['the frames are another user’s', { userId: 'user-b', consentVersion: 1, grantedAt, frames: 10 }],
  ])('deletes the capture as before when %s', async (_name, evidence) => {
    jest.mocked(findSentScanAsset).mockResolvedValue(asset);
    await recoverSentUpload({ ...input, evidence }, 1, jest.fn());
    expect(native.discardObjectCapture).toHaveBeenCalledWith('accepted');
    expect(await readUploadReceipt('accepted')).toBeNull();
  });
});

describe('a flush that never settles (a slow upload)', () => {
  it('holds a waiting screen for two seconds at most, names the capture it works on, and lets a withdrawal purge beside it', async () => {
    jest.useFakeTimers();
    expect(await evidenceIdle()).toBe(true);
    const sending = nextId(), unsent = nextId();
    await rememberUpload(sending, receipt());
    jest.mocked(native.listObjectCapturesBrief).mockResolvedValue([stored(sending), stored(unsent)]);
    // No answer is queued: the request stays open, as on a connection that stalls.
    const flush = flushEvidence();
    await jest.advanceTimersByTimeAsync(1);
    expect(FakeXHR.instances).toHaveLength(1);
    expect(evidenceInFlight()).toBe(sending);

    let idle: boolean | undefined;
    void evidenceIdle().then((value) => { idle = value; });
    await jest.advanceTimersByTimeAsync(EVIDENCE_IDLE_WAIT_MS - 100);
    expect(idle).toBeUndefined();
    await jest.advanceTimersByTimeAsync(200);
    expect(idle).toBe(false);

    // Withdrawal: after the same two seconds the purge deletes this user's frames, the set on its way included.
    let purged = false;
    void purgeLocalEvidence('user-a').then(() => { purged = true; });
    await jest.advanceTimersByTimeAsync(EVIDENCE_IDLE_WAIT_MS + 100);
    expect(purged).toBe(true);
    expect(native.discardObjectCapture).toHaveBeenCalledWith(sending);
    expect(native.removeObjectCaptureEvidence).toHaveBeenCalledWith(unsent);

    // The stalled request ends at last; the flush finds its capture already gone and ends quietly.
    jest.mocked(native.discardObjectCapture).mockRejectedValue({ code: 'NOT_FOUND' });
    FakeXHR.instances[0]!.status = 201; FakeXHR.instances[0]!.responseText = '{}'; FakeXHR.instances[0]!.onload?.();
    await jest.advanceTimersByTimeAsync(1);
    await flush;
    expect(evidenceInFlight()).toBeNull();
    expect(await evidenceIdle()).toBe(true);
    expect(await readUploadReceipt(sending)).toBeNull();
  });
  it('treats a capture that is already gone as deleted, and still reports any other failure', async () => {
    await rememberUpload('gone', { assetId, productId });
    jest.mocked(native.discardObjectCapture).mockRejectedValueOnce({ code: 'NOT_FOUND' });
    await expect(discardSavedCapture('gone', { assetId, productId })).resolves.toBeUndefined();
    expect(await readUploadReceipt('gone')).toBeNull();
    jest.mocked(native.discardObjectCapture).mockRejectedValueOnce({ code: 'BUSY' });
    await expect(discardSavedCapture('busy', { assetId, productId })).rejects.toEqual({ code: 'BUSY' });
    expect(await readUploadReceipt('busy')).toEqual({ assetId, productId });
  });
});

describe('retention from the root (no scan screen opened)', () => {
  it('deletes another user’s frames, and frames nobody is on record for, of captures whose model is not sent yet', async () => {
    const foreign = nextId(), ownerless = nextId(), own = nextId(), leftover = nextId(), empty = nextId();
    const noOwner = { productId, productName: 'Chair', vendorId: 'vendor' };
    jest.mocked(native.listObjectCapturesBrief).mockResolvedValue([
      stored(foreign, { meta: { ...stored(foreign).meta, evidenceUserId: 'user-b' } }),   // model kept, frames go
      stored(ownerless, { imageCount: 30, hasModel: false, meta: noOwner }),              // images kept, frames go
      stored(own),                                                                         // untouched
      stored(leftover, { hasModel: false, meta: { ...stored(leftover).meta, evidenceUserId: 'user-b' } }), // only frames left: the folder goes
      stored(empty, { hasModel: false, meta: noOwner, evidenceCount: 0, evidence: [] }),   // nothing left: the folder goes
    ]);
    await flushEvidence();
    expect(jest.mocked(native.removeObjectCaptureEvidence).mock.calls.map(([id]) => id)).toEqual([foreign, ownerless]);
    expect(jest.mocked(native.discardObjectCapture).mock.calls.map(([id]) => id)).toEqual([leftover, empty]);
    expect(FakeXHR.instances).toHaveLength(0);
  });
  it('sweeps the stored keys of captures that are no longer on the phone', async () => {
    const kept = nextId();
    await rememberUpload(kept, { assetId, productId });
    await AsyncStorage.setItem('keyif.object-capture.uploaded.gone', JSON.stringify(receipt()));
    await AsyncStorage.setItem('keyif.object-capture.uncertain.gone', '123');
    await AsyncStorage.setItem('keyif.object-capture.consent-declined.user-a', '1');
    await AsyncStorage.setItem('keyif.locale', 'tr');
    jest.mocked(native.listObjectCapturesBrief).mockResolvedValue([stored(kept.toUpperCase())]);
    await flushEvidence();
    expect([...(await AsyncStorage.getAllKeys())].sort()).toEqual([
      'keyif.locale', 'keyif.object-capture.consent-declined.user-a', `keyif.object-capture.uploaded.${kept}`,
    ]);
  });
  it('sweeps nothing when the captures cannot be listed', async () => {
    await AsyncStorage.setItem('keyif.object-capture.uploaded.unknown', JSON.stringify(receipt()));
    jest.mocked(native.listObjectCapturesBrief).mockRejectedValue({ code: 'BUSY' });
    await flushEvidence();
    expect(await AsyncStorage.getItem('keyif.object-capture.uploaded.unknown')).not.toBeNull();
  });
  it('waits, and deletes nothing, when the server says nothing about the consent (an older server)', async () => {
    const id = nextId();
    await rememberUpload(id, receipt());
    jest.mocked(native.listObjectCapturesBrief).mockResolvedValue([stored(id)]);
    jest.mocked(queryClient.fetchQuery).mockResolvedValue({ consents: [] });
    await flushEvidence();
    expect(FakeXHR.instances).toHaveLength(0);
    expect(native.discardObjectCapture).not.toHaveBeenCalled();
    expect((await readUploadReceipt(id))?.evidence).toBeDefined();
  });
  it('retries a 4xx that carries no error code instead of deleting the frames', async () => {
    jest.useFakeTimers();
    const id = nextId();
    await rememberUpload(id, receipt());
    jest.mocked(native.listObjectCapturesBrief).mockResolvedValue([stored(id)]);
    FakeXHR.answers = [{ status: 403 }, { status: 404, body: '<html>' }];
    const flush = flushEvidence();
    await jest.advanceTimersByTimeAsync(EVIDENCE_RETRY_DELAY_MS + 1);
    await flush;
    expect(FakeXHR.instances).toHaveLength(2);
    expect(native.discardObjectCapture).not.toHaveBeenCalled();
    expect((await readUploadReceipt(id))?.evidence?.attempts).toBe(2);
  });
});

describe('purgeLocalEvidence (withdrawal)', () => {
  it('deletes the withdrawing user’s frames and ownerless frames, and nobody else’s', async () => {
    const sent = nextId(), unsent = nextId(), other = nextId(), plain = nextId(), ownerless = nextId();
    await rememberUpload(sent, receipt());
    jest.mocked(native.listObjectCapturesBrief).mockResolvedValue([
      stored(sent),                                                              // model sent, frames waiting: the whole capture goes
      stored(unsent),                                                            // model not sent yet: only the frames go
      stored(other, { meta: { ...stored(other).meta, evidenceUserId: 'user-b' } }),
      stored(plain, { meta: { productId, productName: 'Chair', vendorId: 'vendor' }, evidenceCount: 0, evidence: [] }),
      stored(ownerless, { meta: { productId, productName: 'Chair', vendorId: 'vendor' } }),
    ]);
    await purgeLocalEvidence('user-a');
    expect(native.discardObjectCapture).toHaveBeenCalledTimes(1);
    expect(native.discardObjectCapture).toHaveBeenCalledWith(sent);
    expect(await readUploadReceipt(sent)).toBeNull();
    expect(jest.mocked(native.removeObjectCaptureEvidence).mock.calls.map(([id]) => id)).toEqual([unsent, ownerless]);
  });
  it('resolves on a phone without Object Capture: there are no frames', async () => {
    jest.mocked(native.listObjectCapturesBrief).mockRejectedValueOnce({ code: 'UNSUPPORTED' });
    await expect(purgeLocalEvidence('user-a')).resolves.toBeUndefined();
  });
  it('rejects when the captures cannot be listed or a frame set cannot be deleted, after trying the rest', async () => {
    jest.mocked(native.listObjectCapturesBrief).mockRejectedValueOnce({ code: 'BUSY' });
    await expect(purgeLocalEvidence('user-a')).rejects.toEqual({ code: 'BUSY' });
    const first = nextId(), second = nextId();
    jest.mocked(native.listObjectCapturesBrief).mockResolvedValue([stored(first), stored(second)]);
    jest.mocked(native.removeObjectCaptureEvidence).mockRejectedValueOnce({ code: 'CAPTURE_FAILED' });
    await expect(purgeLocalEvidence('user-a')).rejects.toEqual({ code: 'CAPTURE_FAILED' });
    expect(native.removeObjectCaptureEvidence).toHaveBeenCalledTimes(2);
  });
});
