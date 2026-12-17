import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { requireOptionalNativeModule } from 'expo';
import { Platform } from 'react-native';
import {
  deleteProductDepthCapture, isProductDepthCaptureSupported, listProductDepthCaptures, parseProductCaptureManifest,
  productCaptureManifestOf, productDepthCaptureEnabled, readProductDepthManifest, PRODUCT_CAPTURE_MAX_FRAMES,
} from '../objectCapture/depthCapture';
import { PRODUCT_DEPTH_CAPTURE_SENTENCES_RELEASED } from '../objectCapture/unreadSentences';

jest.mock('expo', () => ({ requireOptionalNativeModule: jest.fn() }));

// OC-12 S4R-1: the server reader (packages/photo-model/src/fit/capture.ts) is tested against the same two files.
const FIXTURES = resolve(__dirname, '../../../../packages/photo-model/src/fit/__fixtures__');
const VALID_TEXT = readFileSync(resolve(FIXTURES, 'capture-manifest-v2.json'), 'utf8');
type Json = Record<string | number, unknown>;
type Case = { name: string; json?: string; path?: (string | number)[]; value?: unknown; delete?: boolean };
const INVALID = JSON.parse(readFileSync(resolve(FIXTURES, 'capture-manifest-v2.invalid.json'), 'utf8')) as Case[];
const valid = () => JSON.parse(VALID_TEXT) as Json & { frames: Json[] };
const CAPTURE_ID = '0b5c7a2e-3f41-4d6b-9a8e-1c2d3e4f5a6b';

function mutated(c: Case): string {
  if (c.json !== undefined) return c.json;
  const root = valid();
  let node: Json = root;
  const path = c.path ?? [];
  for (const key of path.slice(0, -1)) node = node[key] as Json;
  const last = path[path.length - 1]!;
  if (c.delete) delete node[last];
  else node[last] = c.value;
  return JSON.stringify(root);
}

const flag = process.env.EXPO_PUBLIC_PRODUCT_DEPTH_CAPTURE;
const setFlag = (value: string | undefined) => {
  if (value === undefined) delete process.env.EXPO_PUBLIC_PRODUCT_DEPTH_CAPTURE;
  else process.env.EXPO_PUBLIC_PRODUCT_DEPTH_CAPTURE = value;
};
const fullModule = () => ({
  isProductDepthCaptureSupported: jest.fn(() => true),
  listProductDepthCaptures: jest.fn(async () => [
    { captureId: CAPTURE_ID, createdAt: '2026-11-26T12:00:00.123Z', frameCount: 12, status: 'finished', templateId: 'box_cabinet' },
    { captureId: CAPTURE_ID, createdAt: '2026-11-26T11:00:00.123Z', frameCount: 0, status: 'draft', templateId: 'four_leg_chair' },
    { captureId: '../x' }, { captureId: CAPTURE_ID, createdAt: 'x', frameCount: 1, status: 'open', templateId: 'box_cabinet' },
    { captureId: CAPTURE_ID, createdAt: 'x', frameCount: 1, status: 'draft', templateId: 'sofa' },
  ]),
  readProductDepthCaptureManifest: jest.fn(async () => VALID_TEXT),
  readProductDepthCaptureDraft: jest.fn(async () => VALID_TEXT),
  deleteProductDepthCapture: jest.fn(async () => undefined),
});

beforeEach(() => {
  jest.replaceProperty(Platform, 'OS', 'ios');
  jest.mocked(requireOptionalNativeModule).mockReset();
});
afterEach(() => { setFlag(flag); jest.restoreAllMocks(); });

describe('parseProductCaptureManifest (manifest v2, the shared fixture)', () => {
  it('accepts the shared fixture and returns it unchanged', () => {
    expect(parseProductCaptureManifest(VALID_TEXT)).toEqual(valid());
  });
  it('drops unknown keys', () => {
    const value = valid();
    const parsed = parseProductCaptureManifest(JSON.stringify({ ...value, extra: 1, frames: value.frames.map((f) => ({ ...f, extra: 2 })) }));
    expect(parsed).toEqual(valid());
    expect(parsed).not.toHaveProperty('extra');
    expect(parsed?.frames[0]).not.toHaveProperty('extra');
  });
  it('accepts a null declared size, a null box, empty lists and hints, 1 and 40 frames, and refuses 41', () => {
    const base = valid();
    expect(productCaptureManifestOf({ ...base, declared: null, box: null, declaredUnseen: [], notShot: [], materialHints: {} }))
      .toMatchObject({ declared: null, box: null, declaredUnseen: [], notShot: [] });
    expect(productCaptureManifestOf({ ...base, frames: [base.frames[0]] })?.frames).toHaveLength(1);
    const many = Array.from({ length: PRODUCT_CAPTURE_MAX_FRAMES + 1 }, (_, i) => {
      const f = valid().frames[1]!;
      return { ...f, index: i, image: { ...(f.image as Json), file: `${String(i).padStart(3, '0')}.jpg` } };
    });
    expect(productCaptureManifestOf({ ...base, frames: many.slice(0, 40) })?.frames).toHaveLength(40);
    expect(productCaptureManifestOf({ ...base, frames: many })).toBeNull();
  });
  it('reads the same invalid list as the server', () => {
    expect(INVALID.length).toBeGreaterThanOrEqual(80);
    expect(new Set(INVALID.map((c) => c.name)).size).toBe(INVALID.length);
  });
  it.each(INVALID.map((c) => [c.name, c] as const))('rejects %s', (_name, c) => {
    expect(parseProductCaptureManifest(mutated(c))).toBeNull();
  });
});

describe('productDepthCaptureEnabled', () => {
  it.each<[string | undefined, boolean]>([['1', true], [undefined, false], ['0', false], ['true', false], ['', false]])(
    'reads EXPO_PUBLIC_PRODUCT_DEPTH_CAPTURE=%s as %s', (value, expected) => {
      setFlag(value);
      expect(productDepthCaptureEnabled()).toBe(expected);
    });
  it('holds its sentences: they are unread, so only the test-stack flag shows them', () => {
    expect(PRODUCT_DEPTH_CAPTURE_SENTENCES_RELEASED).toBe(false);
  });
});

describe('the stored captures bridge', () => {
  it.each([null, {}, { ...fullModule(), deleteProductDepthCapture: undefined }])('treats a client without every function as unsupported: %#', async (native) => {
    jest.mocked(requireOptionalNativeModule).mockReturnValue(native);
    expect(isProductDepthCaptureSupported()).toBe(false);
    await expect(listProductDepthCaptures('vendor-user-1')).resolves.toEqual([]);
    await expect(readProductDepthManifest('vendor-user-1', CAPTURE_ID)).rejects.toMatchObject({ code: 'UNSUPPORTED' });
  });
  it('is unsupported off iOS without looking up the module', () => {
    jest.replaceProperty(Platform, 'OS', 'android');
    expect(isProductDepthCaptureSupported()).toBe(false);
    expect(requireOptionalNativeModule).not.toHaveBeenCalled();
  });
  it('lists finished captures and drafts, reads a v2 manifest and deletes', async () => {
    const native = fullModule();
    jest.mocked(requireOptionalNativeModule).mockReturnValue(native);
    expect(isProductDepthCaptureSupported()).toBe(true);
    await expect(listProductDepthCaptures('vendor-user-1')).resolves.toEqual([
      { captureId: CAPTURE_ID, createdAt: '2026-11-26T12:00:00.123Z', frameCount: 12, status: 'finished', templateId: 'box_cabinet' },
      { captureId: CAPTURE_ID, createdAt: '2026-11-26T11:00:00.123Z', frameCount: 0, status: 'draft', templateId: 'four_leg_chair' },
    ]);
    await expect(readProductDepthManifest('vendor-user-1', CAPTURE_ID)).resolves.toEqual(valid());
    native.readProductDepthCaptureManifest.mockResolvedValueOnce('{"schemaVersion":1}');
    await expect(readProductDepthManifest('vendor-user-1', CAPTURE_ID)).resolves.toBeNull();
    await deleteProductDepthCapture('vendor-user-1', CAPTURE_ID);
    expect(native.deleteProductDepthCapture).toHaveBeenCalledWith('vendor-user-1', CAPTURE_ID);
  });
});
