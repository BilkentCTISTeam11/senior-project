import { requireOptionalNativeModule } from 'expo';
import { Platform } from 'react-native';
import { useSession } from '../auth/session';
import {
  isPreparedUploadUri, isProductCaptureUploadUri, listProductDepthCaptures, markUploadInFlight, productCaptureStillSource,
} from '../objectCapture/depthCapture';

jest.mock('expo', () => ({ requireOptionalNativeModule: jest.fn() }));
type Principal = { id: string } | null;
type Listener = (state: { principal: Principal }, previous: { principal: Principal }) => void;
jest.mock('../auth/session', () => {
  const listeners: Listener[] = [];
  return { useSession: { listeners, subscribe: (listener: Listener) => { listeners.push(listener); return () => undefined; } } };
});
const sessionChange = (from: Principal, to: Principal) =>
  (useSession as unknown as { listeners: Listener[] }).listeners.forEach((listener) => listener({ principal: to }, { principal: from }));

// OC-15 P2 §4 / §14.6 (C3): the JS wrappers of the native stills listing and the upload copies.
const ID = '0b5c7a2e-3f41-4d6b-9a8e-1c2d3e4f5a6b';
const OTHER = '1b5c7a2e-3f41-4d6b-9a8e-1c2d3e4f5a6b';
const PRODUCT = '9a1b2c3d-4e5f-4a6b-8c7d-0e1f2a3b4c5d';
const BASE = `file:///var/mobile/Containers/Data/Application/APP/Documents/ProductDepth/${'a'.repeat(64)}/${ID}`;
const still = (index: number, extra: Record<string, unknown> = {}) => {
  const name = `${String(index).padStart(3, '0')}.jpg`;
  return { index, name, uri: `${BASE}/${name}`, role: 'view', target: 'manual', sharpness: 0.4, auto: false, width: 4032, height: 3024, turns: 3, ...extra };
};
const upload = (index: number, extra: Record<string, unknown> = {}) =>
  ({ index, uri: `${BASE}/upload/${String(index).padStart(3, '0')}.jpg`, bytes: 1_100_000, width: 1536, height: 2048, ...extra });

const nativeModule = (extra: Record<string, unknown> = {}) => ({
  isProductDepthCaptureSupported: jest.fn(() => true),
  listProductDepthCaptures: jest.fn(async () => []),
  readProductDepthCaptureManifest: jest.fn(),
  readProductDepthCaptureDraft: jest.fn(),
  deleteProductDepthCapture: jest.fn(),
  listProductDepthCaptureStills: jest.fn(async () => [] as unknown),
  prepareProductDepthUploadStills: jest.fn(async () => [] as unknown),
  clearProductDepthUploadStills: jest.fn(async () => undefined),
  ...extra,
});

beforeEach(() => {
  jest.replaceProperty(Platform, 'OS', 'ios');
  jest.mocked(requireOptionalNativeModule).mockReset();
});

describe('productCaptureStillSource', () => {
  it('is null without the native functions (an older build) or off iOS', () => {
    jest.mocked(requireOptionalNativeModule).mockReturnValue(nativeModule({ prepareProductDepthUploadStills: undefined }));
    expect(productCaptureStillSource()).toBeNull();
    jest.mocked(requireOptionalNativeModule).mockReturnValue(nativeModule());
    expect(productCaptureStillSource()).not.toBeNull();
    jest.replaceProperty(Platform, 'OS', 'android');
    expect(productCaptureStillSource()).toBeNull();
  });

  it('lists only well-formed still rows', async () => {
    const mod = nativeModule({
      listProductDepthCaptureStills: jest.fn(async () => [
        still(0, { face: 'front' }),
        still(1, { turns: 0, role: 'closeup', target: 'closeup_detail' }),
        still(2, { name: '002.depth' }),
        still(3, { name: '004.jpg', uri: `${BASE}/004.jpg` }),
        still(5, { uri: `https://example.com/${ID}/005.jpg` }),
        still(6, { uri: `file:///x/ProductDepthRecordings/${ID}/006.jpg` }),
        still(7, { turns: 4 }),
        still(8, { face: 'side' }),
        still(9, { width: 0 }),
        still(40),
        'nope',
      ]),
    });
    jest.mocked(requireOptionalNativeModule).mockReturnValue(mod);
    const rows = await productCaptureStillSource()!.list('owner', ID);
    expect(rows.map((row) => row.index)).toEqual([0, 1]);
    expect(rows[0]).toEqual({ ...still(0), face: 'front' });
    expect(rows[1]!.turns).toBe(0);
    expect(mod.listProductDepthCaptureStills).toHaveBeenCalledWith('owner', ID);
  });

  it('a non-array answer lists nothing', async () => {
    jest.mocked(requireOptionalNativeModule).mockReturnValue(nativeModule({ listProductDepthCaptureStills: jest.fn(async () => null) }));
    await expect(productCaptureStillSource()!.list('owner', ID)).resolves.toEqual([]);
  });

  it('prepare returns the pinned upload copies in the order asked and pins them', async () => {
    const mod = nativeModule({ prepareProductDepthUploadStills: jest.fn(async () => [upload(4), upload(0)]) });
    jest.mocked(requireOptionalNativeModule).mockReturnValue(mod);
    const source = productCaptureStillSource()!;
    const out = await source.prepare('owner', ID, [4, 0]);
    expect(out).toEqual([upload(4), upload(0)]);
    expect(mod.prepareProductDepthUploadStills).toHaveBeenCalledWith('owner', ID, [4, 0]);
    expect(isPreparedUploadUri(ID, upload(4).uri)).toBe(true);
    // The original still and another capture's copy are never accepted.
    expect(isPreparedUploadUri(ID, `${BASE}/004.jpg`)).toBe(false);
    expect(isPreparedUploadUri(OTHER, upload(4).uri)).toBe(false);
    // A copy not returned by this prepare (same shape) is refused.
    expect(isProductCaptureUploadUri(ID, upload(7).uri)).toBe(true);
    expect(isPreparedUploadUri(ID, upload(7).uri)).toBe(false);
    // clear forgets the pins and calls the native clear.
    await source.clear('owner', ID);
    expect(mod.clearProductDepthUploadStills).toHaveBeenCalledWith('owner', ID);
    expect(isPreparedUploadUri(ID, upload(4).uri)).toBe(false);
  });

  it.each([
    ['a row for another index', [upload(1), upload(0)]],
    ['a shorter list', [upload(4)]],
    ['the original still', [{ ...upload(4), uri: `${BASE}/004.jpg` }, upload(0)]],
    ['a recording', [{ ...upload(4), uri: `file:///x/ProductDepthRecordings/${ID}/upload/004.jpg` }, upload(0)]],
    ['another capture', [{ ...upload(4), uri: upload(4).uri.replace(ID, OTHER) }, upload(0)]],
    ['a parent segment', [{ ...upload(4), uri: `${BASE}/upload/../004.jpg` }, upload(0)]],
    ['over the cap', [upload(4, { bytes: 2 * 1024 * 1024 }), upload(0)]],
    ['over 2048 px', [upload(4, { width: 4032 }), upload(0)]],
    ['not an array', null],
  ])('prepare refuses %s, clears natively and pins nothing', async (_name, rows) => {
    const mod = nativeModule({ prepareProductDepthUploadStills: jest.fn(async () => rows) });
    jest.mocked(requireOptionalNativeModule).mockReturnValue(mod);
    await expect(productCaptureStillSource()!.prepare('owner', ID, [4, 0])).rejects.toMatchObject({ code: 'INVALID_RESPONSE' });
    expect(mod.clearProductDepthUploadStills).toHaveBeenCalledWith('owner', ID);
    expect(isPreparedUploadUri(ID, upload(0).uri)).toBe(false);
  });

  it.each([
    ['no index', []],
    ['13 indices', Array.from({ length: 13 }, (_, i) => i)],
    ['a repeat', [1, 1]],
    ['out of range', [40]],
    ['not an integer', [1.5]],
  ])('prepare refuses %s before the native call', async (_name, indices) => {
    const mod = nativeModule();
    jest.mocked(requireOptionalNativeModule).mockReturnValue(mod);
    await expect(productCaptureStillSource()!.prepare('owner', ID, indices)).rejects.toMatchObject({ code: 'INVALID_ARGUMENT' });
    expect(mod.prepareProductDepthUploadStills).not.toHaveBeenCalled();
  });

  it('a new prepare drops the earlier pins', async () => {
    const prepare = jest.fn(async () => [upload(4)] as unknown);
    jest.mocked(requireOptionalNativeModule).mockReturnValue(nativeModule({ prepareProductDepthUploadStills: prepare }));
    const source = productCaptureStillSource()!;
    await source.prepare('owner', ID, [4]);
    prepare.mockResolvedValueOnce([upload(2)]);
    await source.prepare('owner', ID, [2]);
    expect(isPreparedUploadUri(ID, upload(2).uri)).toBe(true);
    expect(isPreparedUploadUri(ID, upload(4).uri)).toBe(false);
  });
});

describe('isProductCaptureUploadUri', () => {
  it('takes only file://…/<captureId>/upload/NNN.jpg', () => {
    expect(isProductCaptureUploadUri(ID, upload(0).uri)).toBe(true);
    for (const uri of [
      `${BASE}/000.jpg`, `${BASE}/upload/000.depth`, `${BASE}/upload/0000.jpg`, `${BASE}/upload/000.jpg?x=1`, `${BASE}/upload/000.jpg#a`,
      `${BASE}/upload/%2E%2E/000.jpg`, `${BASE}/upload/./000.jpg`, `https://x/${ID}/upload/000.jpg`, `file:///x/productdepthrecordings/${ID}/upload/000.jpg`,
      `${BASE}/upload/000.jpg\n`,
    ]) expect(isProductCaptureUploadUri(ID, uri)).toBe(false);
    expect(isProductCaptureUploadUri('not-a-uuid', upload(0).uri)).toBe(false);
    expect(isProductCaptureUploadUri('.*', upload(0).uri)).toBe(false);
  });
});

describe('listProductDepthCaptures productId (§14.2)', () => {
  it('keeps a UUID productId and drops anything else', async () => {
    const row = { captureId: ID, createdAt: '2026-12-13T10:00:00.000Z', frameCount: 3, status: 'finished', templateId: 'armchair', templateNone: true };
    jest.mocked(requireOptionalNativeModule).mockReturnValue(nativeModule({
      listProductDepthCaptures: jest.fn(async () => [{ ...row, productId: PRODUCT }, { ...row, captureId: OTHER, productId: 'x' }]),
    }));
    const entries = await listProductDepthCaptures('owner');
    expect(entries[0]).toEqual({ ...row, productId: PRODUCT });
    expect(entries[1]).not.toHaveProperty('productId');
  });
});

describe('pins across sessions and uploads (review)', () => {
  const prepared = async () => {
    const mod = nativeModule({ prepareProductDepthUploadStills: jest.fn(async () => [upload(4)]) });
    jest.mocked(requireOptionalNativeModule).mockReturnValue(mod);
    const source = productCaptureStillSource()!;
    await source.prepare('owner', ID, [4]);
    expect(isPreparedUploadUri(ID, upload(4).uri)).toBe(true);
    return { mod, source };
  };

  it('a sign-out or an account switch forgets the pins; a token refresh keeps them', async () => {
    await prepared();
    sessionChange({ id: 'u1' }, { id: 'u1' });
    expect(isPreparedUploadUri(ID, upload(4).uri)).toBe(true);
    sessionChange({ id: 'u1' }, { id: 'u2' });
    expect(isPreparedUploadUri(ID, upload(4).uri)).toBe(false);
    await prepared();
    sessionChange({ id: 'u1' }, null);
    expect(isPreparedUploadUri(ID, upload(4).uri)).toBe(false);
  });

  it('prepare and clear refuse BUSY while the capture is uploading; other captures are free', async () => {
    const { mod, source } = await prepared();
    markUploadInFlight(ID, true);
    await expect(source.prepare('owner', ID, [4])).rejects.toMatchObject({ code: 'BUSY' });
    await expect(source.clear('owner', ID)).rejects.toMatchObject({ code: 'BUSY' });
    expect(mod.clearProductDepthUploadStills).not.toHaveBeenCalled();
    expect(mod.prepareProductDepthUploadStills).toHaveBeenCalledTimes(1);
    // The pins stay usable for the upload in flight.
    expect(isPreparedUploadUri(ID, upload(4).uri)).toBe(true);
    await expect(source.clear('owner', OTHER)).resolves.toBeUndefined();
    markUploadInFlight(ID, false);
    await source.clear('owner', ID);
    expect(mod.clearProductDepthUploadStills).toHaveBeenCalledWith('owner', ID);
    expect(isPreparedUploadUri(ID, upload(4).uri)).toBe(false);
  });

  it('a session change also drops the in-flight marks', async () => {
    const { source } = await prepared();
    markUploadInFlight(ID, true);
    sessionChange({ id: 'u1' }, null);
    await expect(source.clear('owner', ID)).resolves.toBeUndefined();
  });
});
