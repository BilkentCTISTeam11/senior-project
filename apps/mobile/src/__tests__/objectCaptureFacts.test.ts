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

// OC-11 rule 34(a) spike: the native `Evidence/poses.json` of a poses build.
const frame0 = {
  frame: 0, source: 'IMG_0004.HEIC', image: { width: 4032, height: 3024, orientation: 6 }, evidenceFrame: { width: 1200, height: 1600 },
  pose: { translation: [0.12, 0.4, -0.85], rotation: [0, 0.707107, 0, 0.707107] }, intrinsics: [2900.5, 2900.5, 2016, 1512],
  intrinsicsSource: 'pose', captureTransform: Array.from({ length: 16 }, (_, i) => (i % 5 === 0 ? 1 : 0)),
  captureBoundingBox: Array.from({ length: 16 }, (_, i) => (i % 5 === 0 ? 0.5 : 0)),
};
const posesFile = (frames: unknown[], status = 'OK') => JSON.stringify({ schemaVersion: 1, posesStatus: status, frames });

describe('the frame poses (OC-11 rule 34a)', () => {
  const withPoses = { ...hallway, framePoses: posesFile([frame0, { frame: 1, evidenceFrame: { width: 1200, height: 1600 } }]) };
  it('sends v2 with the poses when asked, without the phone file names', () => {
    const facts = captureFactsOf(withPoses, { poses: true });
    const { source: _source, ...sent } = frame0;
    expect(facts).toEqual({
      schemaVersion: 2, userCompletedScanPass: false, shotsTaken: 23, scanPasses: 1, completedScanPasses: 0, framePosesStatus: 'OK',
      framePoses: [sent, { frame: 1, evidenceFrame: { width: 1200, height: 1600 } }],
    });
    expect(JSON.stringify(facts)).not.toContain('IMG_0004');
  });
  it('stays v1 when not asked (production builds) or when the build flag is off', () => {
    expect(captureFactsOf(withPoses, { poses: false })?.schemaVersion).toBe(1);
    const saved = process.env.EXPO_PUBLIC_OBJECT_CAPTURE_POSES;
    delete process.env.EXPO_PUBLIC_OBJECT_CAPTURE_POSES;
    try { expect(captureFactsOf(withPoses)?.schemaVersion).toBe(1); }
    finally { if (saved !== undefined) process.env.EXPO_PUBLIC_OBJECT_CAPTURE_POSES = saved; }
  });
  it('keeps a failed poses request on record: the frames carry their sizes only', () => {
    const facts = captureFactsOf({ ...hallway, framePoses: posesFile([{ frame: 0, image: frame0.image }], 'FAILED') }, { poses: true });
    expect(facts).toMatchObject({ schemaVersion: 2, framePosesStatus: 'FAILED', framePoses: [{ frame: 0, image: frame0.image }] });
  });
  it.each([
    ['not JSON', '{'],
    ['another file version', JSON.stringify({ schemaVersion: 2, posesStatus: 'OK', frames: [] })],
    ['an unknown status', posesFile([], 'MAYBE')],
    ['a slot out of range', posesFile([{ ...frame0, frame: 10 }])],
    ['a repeated slot', posesFile([frame0, frame0])],
    ['eleven frames', posesFile(Array.from({ length: 11 }, (_, frame) => ({ frame: frame % 10 })))],
    ['a short translation', posesFile([{ ...frame0, pose: { translation: [0, 0], rotation: frame0.pose.rotation } }])],
    ['a non-number in a matrix', posesFile([{ ...frame0, captureTransform: [...frame0.captureTransform.slice(1), 'x'] }])],
    ['intrinsics without their source', posesFile([{ ...frame0, intrinsicsSource: undefined }])],
    ['a zero focal length', posesFile([{ ...frame0, intrinsics: [0, 2900, 2016, 1512] }])],
    ['an orientation out of range', posesFile([{ ...frame0, image: { ...frame0.image, orientation: 9 } }])],
    ['an extra key in the image', posesFile([{ ...frame0, image: { ...frame0.image, exif: 'x' } }])],
  ])('falls back to v1 for %s: a poses problem never costs the scan its facts', (_name, text) => {
    expect(captureFactsOf({ ...hallway, framePoses: text }, { poses: true })).toEqual(captureFactsOf(hallway, { poses: false }));
  });
  it('gives nothing with poses but without valid facts', () => {
    expect(captureFactsOf({ framePoses: posesFile([frame0]) }, { poses: true })).toBeUndefined();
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
