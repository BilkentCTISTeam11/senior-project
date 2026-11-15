import AsyncStorage from '@react-native-async-storage/async-storage';
import { queryClient } from '../api/queryClient';
import {
  evidenceResult, flushEvidence, forgetCloseUpHolds, holdEvidenceForCloseUp, purgeLocalEvidence, resendWithCloseUps,
} from '../objectCapture/evidenceUpload';
import { readLeaveAdvice, rememberLeaveAdvice } from '../objectCapture/leaveAdvice';
import { leaveCheckOutcome } from '../objectCapture/leaveCheck.api';
import * as native from '../objectCapture/objectCapture';
import type { StoredObjectCapture } from '../objectCapture/objectCapture';
import { photoTargetSize } from '../objectCapture/photos';
import { precheckAnswerOf, runPrecheck } from '../objectCapture/precheck.api';
import { readUploadReceipt, rememberUpload, type UploadReceipt } from '../objectCapture/uploadReceipts';

// OC-06 06c-3 with 06f: frames kept for a close-up, the re-send; the pre-check request; the photo size rule.

const mockSession = { status: 'authenticated', principal: { id: 'user-a', role: 'VENDOR_USER', vendorId: 'vendor' } as { id: string; role: string; vendorId: string } | null,
  getValidAccessToken: jest.fn(), refresh: jest.fn(), onUnauthorized: jest.fn() };
jest.mock('../auth/session', () => ({ useSession: { getState: () => mockSession }, getSessionVersion: jest.fn(), signOutSuspended: jest.fn() }));
jest.mock('../objectCapture/objectCapture', () => ({
  listObjectCapturesBrief: jest.fn(), discardObjectCapture: jest.fn(), trimObjectCaptureToEvidence: jest.fn(), removeObjectCaptureEvidence: jest.fn(),
}));
jest.mock('../objectCapture/leaveCheck.api', () => ({ leaveCheckOutcome: jest.fn(() => null) }));
jest.mock('../api/client', () => ({ client: { GET: jest.fn(), POST: jest.fn() }, useMe: jest.fn() }));
jest.mock('../api/queryClient', () => ({ queryClient: { fetchQuery: jest.fn(), invalidateQueries: jest.fn() } }));
jest.mock('../vendor/status', () => ({ refetchVendorStatus: jest.fn() }));
jest.mock('../objectCapture/products.api', () => ({ findSentScanAsset: jest.fn() }));
jest.mock('../config', () => ({ API_URL: 'https://api.test/api/v1' }));

class FakeXHR {
  static instances: FakeXHR[] = [];
  static answers: Array<{ status: number; body?: unknown } | 'network'> = [];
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
    else if (answer) { this.status = answer.status; this.responseText = answer.body === undefined ? 'plain' : JSON.stringify(answer.body); this.onload?.(); }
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
let sequence = 0;
const nextAsset = () => `00000000-0000-4000-8000-${String(++sequence).padStart(12, '0')}`;
const frames = [{ uri: 'file:///c/Evidence/00.jpg', bytes: 300_000 }, { uri: 'file:///c/Evidence/01.jpg', bytes: 310_000 }];
const stored = (captureId: string): StoredObjectCapture => ({
  captureId, imageCount: 0, hasModel: true, bytes: 1, createdAt: '2026-11-14T10:00:00Z',
  meta: { productId, productName: 'Chair', vendorId: 'vendor', evidenceUserId: 'user-a', evidenceConsentVersion: '1', evidenceGrantedAt: grantedAt },
  evidenceCount: frames.length, evidence: frames,
});
const receipt = (assetId: string, state: 'PENDING' | 'SENT' = 'PENDING'): UploadReceipt => ({
  assetId, productId, evidence: { state, attempts: 0, firstAt: Date.now(), userId: 'user-a', consentVersion: 1, grantedAt },
});
const me = (grant = grantedAt) => ({
  consents: [{ type: 'OBJECT_CAPTURE', grantedAt: grant, withdrawnAt: null, textVersion: 1 }],
  objectCaptureConsent: { enabled: true, grantable: true, latest: 1, required: 1 },
});

beforeEach(async () => {
  jest.clearAllMocks(); forgetCloseUpHolds();
  await AsyncStorage.clear();
  FakeXHR.instances = []; FakeXHR.answers = [];
  global.XMLHttpRequest = FakeXHR as unknown as typeof XMLHttpRequest;
  global.FormData = FakeFormData as unknown as typeof FormData;
  mockSession.status = 'authenticated';
  mockSession.principal = { id: 'user-a', role: 'VENDOR_USER', vendorId: 'vendor' };
  mockSession.getValidAccessToken.mockResolvedValue('token');
  mockSession.refresh.mockResolvedValue('fresh');
  jest.mocked(leaveCheckOutcome).mockReturnValue(null);
  jest.mocked(native.discardObjectCapture).mockResolvedValue(undefined);
  jest.mocked(native.trimObjectCaptureToEvidence).mockResolvedValue(undefined);
  jest.mocked(native.removeObjectCaptureEvidence).mockResolvedValue(undefined);
  jest.mocked(queryClient.fetchQuery).mockResolvedValue(me());
});
afterAll(() => { global.XMLHttpRequest = originalXHR; global.FormData = originalFormData; });

describe('frames kept for a close-up (06c-3)', () => {
  it('without a hold the 201 deletes them, as before', async () => {
    const assetId = nextAsset();
    await rememberUpload('c1', receipt(assetId));
    jest.mocked(native.listObjectCapturesBrief).mockResolvedValue([stored('c1')]);
    FakeXHR.answers = [{ status: 201, body: {} }];
    await flushEvidence();
    expect(native.discardObjectCapture).toHaveBeenCalledWith('c1');
    expect(evidenceResult(assetId)).toBe('sent');
  });

  it('with a hold they stay, trimmed, until the check answers without a close-up request', async () => {
    const assetId = nextAsset();
    const release = holdEvidenceForCloseUp(assetId);
    await rememberUpload('c2', receipt(assetId));
    jest.mocked(native.listObjectCapturesBrief).mockResolvedValue([stored('c2')]);
    FakeXHR.answers = [{ status: 201, body: {} }];
    await flushEvidence();
    expect(evidenceResult(assetId)).toBe('sent');
    expect(native.discardObjectCapture).not.toHaveBeenCalled();
    expect(native.trimObjectCaptureToEvidence).toHaveBeenCalledWith('c2');
    expect((await readUploadReceipt('c2'))?.evidence?.state).toBe('SENT');
    // The check is still running: kept, and nothing is sent again.
    jest.mocked(leaveCheckOutcome).mockReturnValue('pending');
    await flushEvidence();
    expect(native.discardObjectCapture).not.toHaveBeenCalled();
    expect(leaveCheckOutcome).toHaveBeenCalledWith(assetId, 'user-a');
    // Answered, and no close-up asked for: they go.
    jest.mocked(leaveCheckOutcome).mockReturnValue([{ code: 'SHOOT_BLURRED', params: {} }]);
    await flushEvidence();
    expect(native.discardObjectCapture).toHaveBeenCalledWith('c2');
    expect(FakeXHR.instances).toHaveLength(1);
    release();
  });

  it('a close-up request keeps them while the screen holds them; leaving the screen lets them go', async () => {
    const assetId = nextAsset();
    const release = holdEvidenceForCloseUp(assetId);
    await rememberUpload('c3', receipt(assetId, 'SENT'));
    jest.mocked(native.listObjectCapturesBrief).mockResolvedValue([stored('c3')]);
    jest.mocked(leaveCheckOutcome).mockReturnValue([{ code: 'TAKE_CLOSEUP', params: { part: 'HANDLE' } }]);
    await flushEvidence();
    expect(native.discardObjectCapture).not.toHaveBeenCalled();
    release();
    await flushEvidence();
    expect(native.discardObjectCapture).toHaveBeenCalledWith('c3');
  });

  it('another signed-in user, or a restart (no hold), deletes them', async () => {
    const assetId = nextAsset();
    await rememberUpload('c4', receipt(assetId, 'SENT'));
    jest.mocked(native.listObjectCapturesBrief).mockResolvedValue([stored('c4')]);
    await flushEvidence();
    expect(native.discardObjectCapture).toHaveBeenCalledWith('c4');

    const other = nextAsset();
    holdEvidenceForCloseUp(other);
    await rememberUpload('c5', receipt(other, 'SENT'));
    jest.mocked(native.listObjectCapturesBrief).mockResolvedValue([stored('c5')]);
    mockSession.principal = { id: 'user-b', role: 'VENDOR_USER', vendorId: 'vendor' };
    await flushEvidence();
    expect(native.discardObjectCapture).toHaveBeenCalledWith('c5');
  });
});

describe('resendWithCloseUps', () => {
  const setUp = async () => {
    const assetId = nextAsset();
    holdEvidenceForCloseUp(assetId);
    await rememberUpload('r1', receipt(assetId, 'SENT'));
    jest.mocked(native.listObjectCapturesBrief).mockResolvedValue([stored('r1')]);
    return assetId;
  };
  it('sends the kept frames with the close-ups after them, once, then deletes the frames', async () => {
    const assetId = await setUp();
    FakeXHR.answers = [{ status: 201, body: {} }];
    const closeUps = [{ uri: 'file:///cache/a.jpg', bytes: 0 }, { uri: 'file:///cache/b.jpg', bytes: 0 }, { uri: 'file:///cache/c.jpg', bytes: 0 }];
    await expect(resendWithCloseUps(assetId, closeUps)).resolves.toBe(true);
    expect(FakeXHR.instances[0]!.body!.parts).toEqual([
      ['assetId', assetId],
      ['frames', { uri: frames[0]!.uri, name: '00.jpg', type: 'image/jpeg' }],
      ['frames', { uri: frames[1]!.uri, name: '01.jpg', type: 'image/jpeg' }],
      ['frames', { uri: 'file:///cache/a.jpg', name: '02.jpg', type: 'image/jpeg' }],
      ['frames', { uri: 'file:///cache/b.jpg', name: '03.jpg', type: 'image/jpeg' }],
    ]);
    expect(native.discardObjectCapture).toHaveBeenCalledWith('r1');
    await expect(resendWithCloseUps(assetId, closeUps)).resolves.toBe(false);
    expect(FakeXHR.instances).toHaveLength(1);
  });
  it('sends nothing when the grant the frames were selected under is gone, and deletes them', async () => {
    const assetId = await setUp();
    jest.mocked(queryClient.fetchQuery).mockResolvedValue(me('2026-11-15T09:00:00.000Z'));
    await expect(resendWithCloseUps(assetId, [{ uri: 'file:///cache/a.jpg', bytes: 0 }])).resolves.toBe(false);
    expect(FakeXHR.instances).toHaveLength(0);
    expect(native.discardObjectCapture).toHaveBeenCalledWith('r1');
  });
  it('false for an answer that is not a 201, and when no frames are kept for the asset', async () => {
    const assetId = await setUp();
    FakeXHR.answers = [{ status: 409, body: { code: 'EVIDENCE_ASSET_APPROVED' } }];
    await expect(resendWithCloseUps(assetId, [{ uri: 'file:///cache/a.jpg', bytes: 0 }])).resolves.toBe(false);
    await expect(resendWithCloseUps(nextAsset(), [{ uri: 'file:///cache/a.jpg', bytes: 0 }])).resolves.toBe(false);
  });
});

it('withdrawal removes the kept leave-check answers of that user', async () => {
  jest.mocked(native.listObjectCapturesBrief).mockResolvedValue([]);
  await rememberLeaveAdvice('user-a', productId, 'asset', [{ code: 'SHOOT_BLURRED', params: {} }]);
  await rememberLeaveAdvice('user-b', productId, 'asset', [{ code: 'SHOOT_BLURRED', params: {} }]);
  await purgeLocalEvidence('user-a');
  expect(await readLeaveAdvice('user-a', productId, 'asset')).toBeNull();
  expect(await readLeaveAdvice('user-b', productId, 'asset')).not.toBeNull();
});

describe('the pre-check request (06f)', () => {
  const photos = [{ uri: 'file:///cache/1.jpg', width: 1600, height: 1200 }, { uri: 'file:///cache/2.jpg', width: 1600, height: 1200 }, { uri: 'file:///cache/3.jpg', width: 1, height: 1 }];
  it('posts at most two JPEGs in `photos` to the pre-check route and reads route, warning, blockers and advice only', async () => {
    FakeXHR.answers = [{ status: 200, body: { id: 'x', route: 'EITHER', scanWarning: false, blockers: ['MIRROR', 'NEW'], size: 'OK',
      advice: [{ code: 'CHECK_SIZE', params: {} }, { code: 'NEW' }], photos: { slots: ['FRONT'], missingFromThese: [['SIDE']] }, score: 9 } }];
    await expect(runPrecheck(productId, photos)).resolves.toEqual({ route: 'EITHER', scanWarning: false, blockers: ['MIRROR'], advice: [{ code: 'CHECK_SIZE', params: {} }] });
    const request = FakeXHR.instances[0]!;
    expect(request.open).toHaveBeenCalledWith('POST', `https://api.test/api/v1/vendor/products/${productId}/capture-precheck`);
    expect(request.headers).toEqual({ Authorization: 'Bearer token' });
    expect(request.timeout).toBe(45_000);
    expect(request.body!.parts).toEqual([
      ['photos', { uri: 'file:///cache/1.jpg', name: '0.jpg', type: 'image/jpeg' }],
      ['photos', { uri: 'file:///cache/2.jpg', name: '1.jpg', type: 'image/jpeg' }],
    ]);
  });
  it.each([
    ['a 503', [{ status: 503, body: { code: 'CAPTURE_PRECHECK_UNAVAILABLE' } }]],
    ['a 429', [{ status: 429, body: { code: 'CAPTURE_PRECHECK_DAILY_LIMIT' } }]],
    ['a network error', ['network']],
    ['a 401 twice', [{ status: 401, body: {} }, { status: 401, body: {} }]],
  ] as const)('null for %s', async (_case, answers) => {
    FakeXHR.answers = [...answers];
    await expect(runPrecheck(productId, photos)).resolves.toBeNull();
  });
  it('refreshes once on a 401; sends nothing without photos or a session', async () => {
    FakeXHR.answers = [{ status: 401, body: {} }, { status: 200, body: { route: 'SCAN', scanWarning: true, blockers: [], advice: [] } }];
    await expect(runPrecheck(productId, photos)).resolves.toEqual({ route: 'SCAN', scanWarning: true, blockers: [], advice: [] });
    expect(FakeXHR.instances[1]!.headers.Authorization).toBe('Bearer fresh');
    await expect(runPrecheck(productId, [])).resolves.toBeNull();
    mockSession.principal = null;
    await expect(runPrecheck(productId, photos)).resolves.toBeNull();
    expect(FakeXHR.instances).toHaveLength(2);
  });
  it.each([null, [], 'x', { scanWarning: 'true' }])('reads %p safely', (value) => {
    const answer = precheckAnswerOf(value);
    expect(answer === null || answer.scanWarning === false).toBe(true);
  });
});

it('a phone photo is sent at most 1600 px on its long side and never enlarged', () => {
  expect(photoTargetSize(4032, 3024)).toEqual({ width: 1600, height: 1200 });
  expect(photoTargetSize(3024, 4032)).toEqual({ width: 1200, height: 1600 });
  expect(photoTargetSize(800, 600)).toEqual({ width: 800, height: 600 });
  expect(photoTargetSize(0, 600)).toBeNull();
});
