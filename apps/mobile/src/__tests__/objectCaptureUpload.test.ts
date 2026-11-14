import AsyncStorage from '@react-native-async-storage/async-storage';
import { findSentScanAsset } from '../objectCapture/products.api';
import { discardSavedCapture, readUncertainUpload, readUploadReceipt } from '../objectCapture/uploadReceipts';
import { getSessionVersion, signOutSuspended } from '../auth/session';
import { uploadObjectCapture, ScanUploadError, UploadUncertainError, recoverSentUpload, uploadErrorMessage } from '../objectCapture/upload';
import { discardObjectCapture } from '../objectCapture/objectCapture';
import { refetchVendorStatus } from '../vendor/status';
import i18n from '../i18n';

const mockSession = { status: 'authenticated', principal: { id: 'user', role: 'VENDOR_USER', vendorId: 'vendor' },
  getValidAccessToken: jest.fn(), refresh: jest.fn(), onUnauthorized: jest.fn() };
jest.mock('../auth/session', () => ({ useSession: { getState: () => mockSession }, getSessionVersion: jest.fn(), signOutSuspended: jest.fn() }));
jest.mock('../objectCapture/objectCapture', () => ({ discardObjectCapture: jest.fn() }));
jest.mock('../vendor/status', () => ({ refetchVendorStatus: jest.fn() }));
jest.mock('../api/queryClient', () => ({ queryClient: {} }));
jest.mock('../objectCapture/products.api', () => ({ findSentScanAsset: jest.fn() }));
jest.mock('../config', () => ({ API_URL: 'https://api.test/api/v1' }));
jest.mock('../objectCapture/evidenceUpload', () => ({ flushEvidence: jest.fn(async () => {}), evidenceIdle: jest.fn(async () => true), evidenceInFlight: jest.fn(() => null) }));

class FakeXHR {
  static instances: FakeXHR[] = [];
  status = 0; responseText = ''; timeout = 0; withCredentials = true;
  headers: Record<string, string> = {};
  upload = { onprogress: null as ((event: { lengthComputable: boolean; loaded: number; total: number }) => void) | null };
  onload: (() => void) | null = null; onerror: (() => void) | null = null;
  onabort: (() => void) | null = null; ontimeout: (() => void) | null = null;
  open = jest.fn(); send = jest.fn(); abort = jest.fn(() => this.onabort?.());
  constructor() { FakeXHR.instances.push(this); }
  setRequestHeader(key: string, value: string) { this.headers[key] = value; }
  respond(status: number, body: unknown) { this.status = status; this.responseText = JSON.stringify(body); this.onload?.(); }
}
class FakeFormData {
  parts: Array<[string, unknown]> = [];
  append(key: string, value: unknown) { this.parts.push([key, value]); }
}
const originalXHR = global.XMLHttpRequest;
const originalFormData = global.FormData;
const asset = { id: '00000000-0000-4000-8000-000000000003', status: 'PENDING' as const, rejectionReason: null };
const input = { captureId: 'capture', productId: '00000000-0000-4000-8000-000000000002', vendorId: 'vendor', uri: 'file:///container/model.usdz', bytes: 2097152 };
const settle = async () => { for (let i = 0; i < 8; i++) await Promise.resolve(); };
beforeEach(async () => {
  jest.clearAllMocks(); await AsyncStorage.clear(); FakeXHR.instances = [];
  jest.mocked(getSessionVersion).mockReturnValue(7);
  jest.mocked(findSentScanAsset).mockResolvedValue(null);
  global.XMLHttpRequest = FakeXHR as unknown as typeof XMLHttpRequest;
  global.FormData = FakeFormData as unknown as typeof FormData;
  mockSession.status = 'authenticated'; mockSession.principal = { id: 'user', role: 'VENDOR_USER', vendorId: 'vendor' };
  mockSession.getValidAccessToken.mockResolvedValue('valid'); mockSession.refresh.mockResolvedValue('refreshed');
  mockSession.onUnauthorized.mockResolvedValue(undefined);
  jest.mocked(discardObjectCapture).mockResolvedValue(undefined);
  await i18n.changeLanguage('en');
});
afterEach(() => { global.XMLHttpRequest = originalXHR; global.FormData = originalFormData; });
function start() { const onProgress = jest.fn(); const onAccepted = jest.fn(); return { ...uploadObjectCapture(input, { onProgress, onAccepted }), onProgress, onAccepted }; }

it('uses the exact multipart file, a 300 s timeout, progress and 202-before-discard ordering', async () => {
  const op = start(); await settle(); const request = FakeXHR.instances[0]!;
  expect(request.open).toHaveBeenCalledWith('POST', `https://api.test/api/v1/vendor/products/${input.productId}/assets/upload`);
  expect(request.timeout).toBe(300000); expect(request.withCredentials).toBe(false);
  expect(request.headers).toEqual({ Authorization: 'Bearer valid' });
  expect((request.send.mock.calls[0]![0] as FakeFormData).parts).toEqual([['file', { uri: input.uri, name: 'model.usdz', type: 'model/vnd.usdz+zip' }]]);
  request.upload.onprogress?.({ lengthComputable: true, loaded: 20, total: 80 });
  expect(op.onProgress).toHaveBeenLastCalledWith(0.25);
  request.upload.onprogress?.({ lengthComputable: false, loaded: 50, total: 0 }); expect(op.onProgress).toHaveBeenCalledTimes(1);
  jest.mocked(discardObjectCapture).mockImplementation(async () => { expect(op.onAccepted).toHaveBeenCalledWith(asset);
    expect(await readUploadReceipt(input.captureId)).toEqual({ assetId: asset.id, productId: input.productId }); });
  request.respond(202, asset);
  expect(await op.promise).toEqual({ asset, cleanupFailed: false });
  expect(discardObjectCapture).toHaveBeenCalledWith('capture');
  expect(await readUploadReceipt(input.captureId)).toBeNull();
});
it('refreshes once on 401 and retries with a fresh XHR and bearer', async () => {
  const op = start(); await settle(); FakeXHR.instances[0]!.respond(401, {}); await settle();
  expect(mockSession.refresh).toHaveBeenCalledTimes(1); expect(FakeXHR.instances).toHaveLength(2);
  expect(FakeXHR.instances[1]!.headers.Authorization).toBe('Bearer refreshed');
  expect(FakeXHR.instances[1]!.timeout).toBe(300000);
  FakeXHR.instances[1]!.respond(202, asset); await op.promise;
  expect(mockSession.onUnauthorized).not.toHaveBeenCalled();
});
it('ends the session after the retry also returns 401 and keeps the local model', async () => {
  const op = start(); const failure = expect(op.promise).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
  await settle(); FakeXHR.instances[0]!.respond(401, {}); await settle(); FakeXHR.instances[1]!.respond(401, {});
  await failure; expect(mockSession.refresh).toHaveBeenCalledTimes(1); expect(mockSession.onUnauthorized).toHaveBeenCalledTimes(1);
  expect(discardObjectCapture).not.toHaveBeenCalled();
});
it('calls onUnauthorized when refresh resolves null, with no second upload', async () => {
  mockSession.refresh.mockResolvedValue(null);
  const op = start(); const failure = expect(op.promise).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
  await settle(); FakeXHR.instances[0]!.respond(401, {}); await failure;
  expect(mockSession.onUnauthorized).toHaveBeenCalledTimes(1); expect(FakeXHR.instances).toHaveLength(1);
});
it('reports NETWORK when refresh throws and preserves the session and model', async () => {
  mockSession.refresh.mockRejectedValue(new Error('offline'));
  const op = start(); const failure = expect(op.promise).rejects.toMatchObject({ code: 'NETWORK' });
  await settle(); FakeXHR.instances[0]!.upload.onprogress?.({ lengthComputable: true, loaded: 100, total: 100 });
  FakeXHR.instances[0]!.respond(401, {}); await failure;
  expect(mockSession.onUnauthorized).not.toHaveBeenCalled(); expect(discardObjectCapture).not.toHaveBeenCalled();
  expect(findSentScanAsset).not.toHaveBeenCalled(); expect(FakeXHR.instances).toHaveLength(1);
});
it('refreshes vendor status for VENDOR_NOT_APPROVED 403', async () => {
  const op = start(); const failure = expect(op.promise).rejects.toMatchObject({ code: 'FORBIDDEN' });
  await settle(); const body = { code: 'VENDOR_NOT_APPROVED' }; FakeXHR.instances[0]!.respond(403, body); await failure;
  expect(refetchVendorStatus).toHaveBeenCalledWith(expect.anything(), 403, body);
  expect(discardObjectCapture).not.toHaveBeenCalled();
});
it.each([[413, {}, 'TOO_LARGE'], [400, { code: 'ASSET_FORMAT' }, 'ASSET_FORMAT'], [500, {}, 'FAILED']] as const)('keeps the model after HTTP %s', async (status, body, code) => {
  const op = start(); const failure = expect(op.promise).rejects.toMatchObject({ code });
  await settle(); FakeXHR.instances[0]!.respond(status, body); await failure;
  expect(discardObjectCapture).not.toHaveBeenCalled(); expect(op.onAccepted).not.toHaveBeenCalled();
  expect(uploadErrorMessage(new ScanUploadError(code))).not.toContain('objectCapture.flow.');
});
it('aborts on Cancel and keeps the model', async () => {
  const op = start(); const failure = expect(op.promise).rejects.toMatchObject({ code: 'CANCELLED' });
  await settle(); op.cancel(); await failure;
  expect(FakeXHR.instances[0]!.abort).toHaveBeenCalledTimes(1); expect(discardObjectCapture).not.toHaveBeenCalled();
});
it('cancel during token lookup prevents an upload', async () => {
  let token!: (value: string) => void;
  mockSession.getValidAccessToken.mockReturnValue(new Promise<string>((resolve) => { token = resolve; }));
  const op = start(); const failure = expect(op.promise).rejects.toMatchObject({ code: 'CANCELLED' });
  op.cancel(); await failure; expect(FakeXHR.instances).toHaveLength(0);
  token('late'); await settle(); expect(FakeXHR.instances).toHaveLength(0);
});
it('does not upload or refresh for a switched account', async () => {
  let token!: (value: string) => void;
  mockSession.getValidAccessToken.mockReturnValue(new Promise<string>((resolve) => { token = resolve; }));
  const op = start(); const failure = expect(op.promise).rejects.toMatchObject({ code: 'ACCOUNT_CHANGED' });
  mockSession.principal = { id: 'other', role: 'VENDOR_USER', vendorId: 'other-vendor' }; token('other-token');
  await failure; expect(FakeXHR.instances).toHaveLength(0); expect(mockSession.onUnauthorized).not.toHaveBeenCalled();
});
it('keeps the accepted asset id even if local cleanup fails; never offers a network retry', async () => {
  jest.mocked(discardObjectCapture).mockRejectedValue({ code: 'BUSY' });
  const op = start(); await settle(); FakeXHR.instances[0]!.respond(202, asset);
  expect(await op.promise).toEqual({ asset, cleanupFailed: true }); expect(op.onAccepted).toHaveBeenCalledWith(asset);
  expect(FakeXHR.instances).toHaveLength(1);
  expect(await readUploadReceipt(input.captureId)).toEqual({ assetId: asset.id, productId: input.productId });
});
it.each(['onerror', 'ontimeout'] as const)('keeps the model after %s', async (event) => {
  const op = start(); const failure = expect(op.promise).rejects.toMatchObject({ code: event === 'onerror' ? 'NETWORK' : 'TIMEOUT' });
  await settle(); FakeXHR.instances[0]![event]?.(); await failure; expect(discardObjectCapture).not.toHaveBeenCalled();
});

it('signs out ACCOUNT_SUSPENDED using the version captured before the request', async () => {
  const op = start(); const failure = expect(op.promise).rejects.toMatchObject({ code: 'FORBIDDEN' });
  await settle(); jest.mocked(getSessionVersion).mockReturnValue(8);
  FakeXHR.instances[0]!.respond(403, { code: 'ACCOUNT_SUSPENDED' }); await failure;
  expect(signOutSuspended).toHaveBeenCalledWith(7); expect(refetchVendorStatus).not.toHaveBeenCalled();
});
it('does not refetch vendor status for a stale-session response', async () => {
  const op = start(); const failure = expect(op.promise).rejects.toMatchObject({ code: 'FORBIDDEN' });
  await settle(); jest.mocked(getSessionVersion).mockReturnValue(8);
  FakeXHR.instances[0]!.respond(403, { code: 'VENDOR_NOT_APPROVED' }); await failure;
  expect(refetchVendorStatus).not.toHaveBeenCalled();
});
it.each(['onerror', 'ontimeout'] as const)('recovers an accepted upload after fully sent %s without sending another copy', async (event) => {
  const startedBefore = Date.now();
  jest.mocked(findSentScanAsset).mockResolvedValue(asset);
  jest.mocked(discardObjectCapture).mockRejectedValue({ code: 'BUSY' });
  const op = start(); await settle(); const xhr = FakeXHR.instances[0]!;
  xhr.upload.onprogress?.({ lengthComputable: true, loaded: 100, total: 100 });
  xhr[event]?.();
  expect(await op.promise).toEqual({ asset, cleanupFailed: true });
  expect(findSentScanAsset).toHaveBeenCalledWith(input.productId, input.bytes, expect.any(Number));
  expect(jest.mocked(findSentScanAsset).mock.calls[0]![2]).toBeGreaterThanOrEqual(startedBefore);
  expect(op.onAccepted).toHaveBeenCalledWith(asset);
  expect(await readUploadReceipt(input.captureId)).toEqual({ assetId: asset.id, productId: input.productId });
  expect(FakeXHR.instances).toHaveLength(1);
});
it('checks fully sent failures before allowing a retry, even when no matching asset is found', async () => {
  const op = start(); const failure = expect(op.promise).rejects.toMatchObject({ code: 'TIMEOUT' });
  await settle(); const xhr = FakeXHR.instances[0]!;
  xhr.upload.onprogress?.({ lengthComputable: true, loaded: 100, total: 100 }); xhr.ontimeout?.(); await failure;
  expect(findSentScanAsset).toHaveBeenCalledTimes(1); expect(discardObjectCapture).not.toHaveBeenCalled();
});
it('reports uncertain acceptance when the post-send check fails and can check again without a POST', async () => {
  jest.mocked(findSentScanAsset).mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce(asset);
  const op = start(); let uncertain!: UploadUncertainError;
  const failure = op.promise.catch((error: UploadUncertainError) => { uncertain = error; });
  await settle(); const xhr = FakeXHR.instances[0]!;
  xhr.upload.onprogress?.({ lengthComputable: true, loaded: 100, total: 100 }); xhr.onerror?.(); await failure;
  expect(uncertain).toBeInstanceOf(UploadUncertainError); expect(discardObjectCapture).not.toHaveBeenCalled();
  expect(await readUncertainUpload(input.captureId)).toBe(uncertain.startedAt);
  const onAccepted = jest.fn();
  expect(await recoverSentUpload(input, uncertain.startedAt, onAccepted)).toEqual({ asset, cleanupFailed: false });
  expect(onAccepted).toHaveBeenCalledWith(asset); expect(FakeXHR.instances).toHaveLength(1);
  expect(await readUncertainUpload(input.captureId)).toBeNull();
});
it('keeps the local model and a protected receipt if persistence fails before discard', async () => {
  const write = jest.spyOn(AsyncStorage, 'setItem').mockRejectedValueOnce(new Error('storage full'));
  const op = start(); await settle(); FakeXHR.instances[0]!.respond(202, asset);
  expect(await op.promise).toEqual({ asset, cleanupFailed: true });
  expect(discardObjectCapture).not.toHaveBeenCalled();
  expect(await readUploadReceipt(input.captureId)).toEqual({ assetId: asset.id, productId: input.productId });
  write.mockRestore();
  // Retry persistence/cleanup to clear the in-process fallback for subsequent tests.
  await discardSavedCapture(input.captureId, { assetId: asset.id, productId: input.productId });
});

it('records uncertain acceptance when confirmed leaving cancels a fully sent request', async () => {
  const op = start(); const failure = expect(op.promise).rejects.toMatchObject({ code: 'CANCELLED' });
  await settle(); const xhr = FakeXHR.instances[0]!;
  xhr.upload.onprogress?.({ lengthComputable: true, loaded: 100, total: 100 });
  op.cancel(); await failure;
  expect(xhr.abort).toHaveBeenCalledTimes(1);
  expect(await readUncertainUpload(input.captureId)).toEqual(expect.any(Number));
  expect(discardObjectCapture).not.toHaveBeenCalled();
});
