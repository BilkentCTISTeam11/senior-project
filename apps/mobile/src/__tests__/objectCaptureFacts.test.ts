import { captureFactsOf } from '../objectCapture/captureFacts';
import { uploadObjectCapture } from '../objectCapture/upload';

/** OC-07 07e: what the phone shot, read from the native record and sent with the model. */
const mockSession = { status: 'authenticated', principal: { id: 'user', role: 'VENDOR_USER', vendorId: 'vendor' },
  getValidAccessToken: jest.fn(async () => 'valid'), refresh: jest.fn(), onUnauthorized: jest.fn() };
jest.mock('../auth/session', () => ({ useSession: { getState: () => mockSession }, getSessionVersion: jest.fn(() => 1), signOutSuspended: jest.fn() }));
jest.mock('../objectCapture/objectCapture', () => ({ discardObjectCapture: jest.fn() }));
jest.mock('../vendor/status', () => ({ refetchVendorStatus: jest.fn() }));
jest.mock('../api/queryClient', () => ({ queryClient: {} }));
jest.mock('../objectCapture/products.api', () => ({ findSentScanAsset: jest.fn() }));
jest.mock('../config', () => ({ API_URL: 'https://api.test/api/v1' }));
jest.mock('../objectCapture/evidenceUpload', () => ({ flushEvidence: jest.fn(async () => {}) }));

// The native record of the owner's hallway chair: Finish after 20+ shots, no completed pass.
const hallway = { captureFactsVersion: '1', captureUserCompletedScanPass: 'false', captureShotsTaken: '23', captureScanPasses: '1', captureCompletedScanPasses: '0' };

describe('captureFactsOf', () => {
  it('reads the native strings into the closed shape the server parses', () => {
    expect(captureFactsOf(hallway)).toEqual({ schemaVersion: 1, userCompletedScanPass: false, shotsTaken: 23, scanPasses: 1, completedScanPasses: 0 });
    expect(captureFactsOf({ ...hallway, captureUserCompletedScanPass: 'true', captureScanPasses: '2', captureCompletedScanPasses: '1' }))
      .toEqual({ schemaVersion: 1, userCompletedScanPass: true, shotsTaken: 23, scanPasses: 2, completedScanPasses: 1 });
  });
  it('gives nothing for a capture made before the facts were kept: the server reads that as unknown, never complete', () => {
    expect(captureFactsOf(undefined)).toBeUndefined();
    expect(captureFactsOf({})).toBeUndefined();
    expect(captureFactsOf({ uri: 'file:///m.usdz', bytes: 1 } as never)).toBeUndefined();
  });
  it.each([
    ['another version', { captureFactsVersion: '2' }],
    ['a flag that is not a boolean', { captureUserCompletedScanPass: 'yes' }],
    ['a negative count', { captureShotsTaken: '-1' }],
    ['a count out of range', { captureShotsTaken: '10001' }],
    ['no pass begun', { captureScanPasses: '0' }],
    ['more completed than begun', { captureCompletedScanPasses: '2' }],
    ['a completed pass without the flag', { captureCompletedScanPasses: '1' }],
    ['the flag without a completed pass', { captureUserCompletedScanPass: 'true' }],
    ['a fraction', { captureShotsTaken: '2.5' }],
  ])('gives nothing for %s', (_name, change) => {
    expect(captureFactsOf({ ...hallway, ...change })).toBeUndefined();
  });
});

describe('the model upload', () => {
  class FakeXHR {
    static last: FakeXHR | undefined;
    upload = { onprogress: null }; timeout = 0; withCredentials = true;
    open = jest.fn(); send = jest.fn(); setRequestHeader = jest.fn(); abort = jest.fn();
    constructor() { FakeXHR.last = this; }
  }
  class FakeFormData {
    parts: Array<[string, unknown]> = [];
    append(key: string, value: unknown) { this.parts.push([key, value]); }
  }
  const originalXHR = global.XMLHttpRequest;
  const originalFormData = global.FormData;
  beforeEach(() => {
    global.XMLHttpRequest = FakeXHR as unknown as typeof XMLHttpRequest;
    global.FormData = FakeFormData as unknown as typeof FormData;
  });
  afterEach(() => { global.XMLHttpRequest = originalXHR; global.FormData = originalFormData; });
  const input = { captureId: 'capture', productId: '00000000-0000-4000-8000-000000000002', vendorId: 'vendor', uri: 'file:///container/model.usdz', bytes: 10 };
  const settle = async () => { for (let i = 0; i < 8; i++) await Promise.resolve(); };
  const file = ['file', { uri: input.uri, name: 'model.usdz', type: 'model/vnd.usdz+zip' }];

  it('sends the facts as one JSON text field before the file', async () => {
    const op = uploadObjectCapture({ ...input, captureFacts: captureFactsOf(hallway) }, { onProgress: jest.fn(), onAccepted: jest.fn() });
    await settle();
    const parts = (FakeXHR.last!.send.mock.calls[0]![0] as FakeFormData).parts;
    expect(parts).toEqual([
      ['captureFacts', '{"schemaVersion":1,"userCompletedScanPass":false,"shotsTaken":23,"scanPasses":1,"completedScanPasses":0}'],
      file,
    ]);
    op.cancel();
    await op.promise.catch(() => {});
  });
  it('sends only the file when the facts are absent', async () => {
    const op = uploadObjectCapture(input, { onProgress: jest.fn(), onAccepted: jest.fn() });
    await settle();
    expect((FakeXHR.last!.send.mock.calls[0]![0] as FakeFormData).parts).toEqual([file]);
    op.cancel();
    await op.promise.catch(() => {});
  });
});
