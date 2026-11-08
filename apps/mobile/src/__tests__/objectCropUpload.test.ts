import { requireOptionalNativeModule } from 'expo';
import { Platform } from 'react-native';
import { cropFiles, cropsFlagged, pairSavedObjects, uploadObjectCrops, type CropUploadDeps } from '../capture/objectCropUpload';
import { objectCropStats } from '../capture/objectCrops';

jest.mock('expo', () => ({ requireOptionalNativeModule: jest.fn() }));
jest.mock('../api/client', () => ({ client: { PUT: jest.fn() } }));
jest.mock('../capture/objectCrops', () => ({ objectCropStats: jest.fn() }));

const A = '0198F1A2-3B4C-7D5E-8F60-123456789ABC';
const B = '0198F1A2-3B4C-7D5E-8F60-123456789ABD';
const SAVED_A = '3ae7c38f-3abd-4157-8cb4-b4e4b4401574';
const keptA = new Map([[A.toLowerCase(), SAVED_A]]);
const manifest = {
  version: 1, scanId: 'scan',
  objects: [
    { objectId: A, crops: [{ file: `${A}/0.jpg`, azimuthBin: 1, score: 0.9 }, { file: `${A}/1.jpg`, azimuthBin: 4, score: 0.7 }] },
    { objectId: B, crops: [{ file: `${B}/0.jpg`, azimuthBin: 2, score: 0.5 }] },
  ],
};
const stats = { objects: 2, crops: 3, bytes: 1000, manifest };

function deps(overrides: Partial<CropUploadDeps> = {}) {
  const d = {
    now: () => 0,
    sleep: jest.fn(async (_ms: number) => {}),
    put: jest.fn(async (..._args: Parameters<CropUploadDeps['put']>) => ({ status: 200 })),
    manifest: jest.fn(async () => {}),
    read: jest.fn(async (_o: string, _s: string, file: string) => ({ base64: btoa(file), sha256: 'a'.repeat(64), bytes: file.length })),
    owner: () => 'owner',
    flagged: () => true,
    ...overrides,
  } satisfies CropUploadDeps;
  return d;
}
const job = { roomId: 'room', rawScanId: 'scan', ownerKey: 'owner', keptObjects: keptA };

beforeEach(() => {
  jest.clearAllMocks();
  jest.replaceProperty(Platform, 'OS', 'ios');
  jest.mocked(requireOptionalNativeModule).mockReturnValue(null);
  jest.mocked(objectCropStats).mockResolvedValue(stats);
});

describe('cropFiles', () => {
  it('keeps only crops of kept objects, renames them to the saved id and takes the index from the file name', () => {
    const files = cropFiles(manifest, keptA);
    expect(files.map((f) => [f.objectId, f.index, f.azimuthBin, f.file])).toEqual([[SAVED_A, 0, 1, `${A}/0.jpg`], [SAVED_A, 1, 4, `${A}/1.jpg`]]);
    expect(files[0]!.meta).toEqual({ azimuthBin: 1, score: 0.9 });
  });
  it('ignores malformed entries (path outside the object folder, bad bin, bad shape)', () => {
    const bad = { objects: [{ objectId: A, crops: [{ file: `${B}/0.jpg`, azimuthBin: 1 }, { file: `${A}/9.jpg`, azimuthBin: 1 }, { file: `${A}/../x.jpg`, azimuthBin: 1 }, { file: `${A}/0.jpg`, azimuthBin: 8 }] }, 'x'] };
    expect(cropFiles(bad, keptA)).toEqual([]);
    expect(cropFiles(null, keptA)).toEqual([]);
    expect(cropFiles({ objects: 5 }, keptA)).toEqual([]);
  });
});

describe('pairSavedObjects', () => {
  it('pairs by position, skips objects without a RoomPlan id and lower-cases both ids', () => {
    const pairs = pairSavedObjects(
      [{ sourceId: A, category: 'seating.sofa' }, { sourceId: undefined, category: 'lighting.lamp' }, { sourceId: B, category: 'tables.table' }],
      { capturedObjects: [{ id: 'S1', category: 'seating.sofa' }, { id: 'S2', category: 'lighting.lamp' }, { id: 'S3', category: 'tables.table' }] });
    expect([...pairs]).toEqual([[A.toLowerCase(), 's1'], [B.toLowerCase(), 's3']]);
  });
  it('pairs nothing on a count or category mismatch or a missing document', () => {
    const sent = [{ sourceId: A, category: 'seating.sofa' }, { sourceId: B, category: 'tables.table' }];
    expect(pairSavedObjects(sent, { capturedObjects: [{ id: 'S1', category: 'seating.sofa' }] }).size).toBe(0);
    expect(pairSavedObjects(sent, { capturedObjects: [{ id: 'S1', category: 'seating.sofa' }, { id: 'S2', category: 'seating.chair' }] }).size).toBe(0);
    expect(pairSavedObjects(sent, { capturedObjects: [{ id: 'S1', category: 'seating.sofa' }, { id: 7, category: 'tables.table' }] }).size).toBe(0);
    expect(pairSavedObjects(sent, undefined).size).toBe(0);
  });
});

describe('uploadObjectCrops', () => {
  it('flag off: nothing is read, listed or sent', async () => {
    const d = deps({ flagged: () => false });
    expect(await uploadObjectCrops(job, d)).toEqual({ skipped: 'off', uploaded: 0, failed: 0 });
    expect(objectCropStats).not.toHaveBeenCalled();
    expect(d.put).not.toHaveBeenCalled();
    expect(cropsFlagged({ entitlements: { captureEnabled: true } as never, features: [] })).toBe(false);
    expect(cropsFlagged({ entitlements: { captureEnabled: false } as never, features: ['ROOM_DETECTOR'] })).toBe(false);
    expect(cropsFlagged({ entitlements: { captureEnabled: true } as never, features: ['ROOM_DETECTOR'] })).toBe(true);
    expect(cropsFlagged(undefined)).toBe(false);
  });
  it('no raw scan or no native module: skipped', async () => {
    expect((await uploadObjectCrops({ ...job, rawScanId: null }, deps())).skipped).toBe('none');
    jest.mocked(objectCropStats).mockResolvedValue(null as never);
    expect((await uploadObjectCrops(job, deps())).skipped).toBe('unsupported');
  });
  it('uploads the kept objects crops one by one with decoded bytes, then sends the manifest metadata', async () => {
    const d = deps();
    expect(await uploadObjectCrops(job, d)).toEqual({ skipped: null, uploaded: 2, failed: 0 });
    expect(d.put).toHaveBeenCalledTimes(2);
    const [roomId, crop, bytes] = (d.put as jest.Mock).mock.calls[0] as unknown as [string, { objectId: string; index: number; azimuthBin: number }, Uint8Array];
    expect([roomId, crop.objectId, crop.index, crop.azimuthBin]).toEqual(['room', SAVED_A, 0, 1]);
    expect(Buffer.from(bytes).toString()).toBe(`${A}/0.jpg`);
    expect(d.manifest).toHaveBeenCalledWith('room', { objects: [{ objectRef: SAVED_A, crops: [{ index: 0, meta: { azimuthBin: 1, score: 0.9 } }, { index: 1, meta: { azimuthBin: 4, score: 0.7 } }] }] });
  });
  it('retries a network error or 5xx with backoff, and succeeds', async () => {
    const put = jest.fn().mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce({ status: 503 }).mockResolvedValue({ status: 200 });
    const d = deps({ put });
    const result = await uploadObjectCrops({ ...job, keptObjects: new Map([[A.toLowerCase(), SAVED_A]]) }, d);
    expect(result.uploaded).toBe(2);
    expect(put).toHaveBeenCalledTimes(4);
    expect(d.sleep).toHaveBeenNthCalledWith(1, 1000);
    expect(d.sleep).toHaveBeenNthCalledWith(2, 3000);
  });
  it('gives up on a crop after three attempts and does not retry a 4xx; a failure never throws', async () => {
    const d = deps({ put: jest.fn(async () => ({ status: 500 })) });
    expect(await uploadObjectCrops(job, d)).toEqual({ skipped: null, uploaded: 0, failed: 2 });
    expect(d.put).toHaveBeenCalledTimes(6);
    expect(d.manifest).not.toHaveBeenCalled();
    const bad = deps({ put: jest.fn(async () => ({ status: 400, code: 'INVALID_CROP' })) });
    expect((await uploadObjectCrops(job, bad)).failed).toBe(2);
    expect(bad.put).toHaveBeenCalledTimes(2);
    const boom = deps({ read: jest.fn(async () => { throw new Error('native'); }) });
    await expect(uploadObjectCrops(job, boom)).resolves.toMatchObject({ failed: 2 });
  });
  it('stops at 404 (flag or room gone) and when the signed-in account changes', async () => {
    const gone = deps({ put: jest.fn(async () => ({ status: 404, code: 'CROPS_DISABLED' })) });
    expect((await uploadObjectCrops(job, gone)).uploaded).toBe(0);
    expect(gone.put).toHaveBeenCalledTimes(1);
    const switched = deps({ owner: () => 'someone-else' });
    expect(await uploadObjectCrops(job, switched)).toMatchObject({ skipped: 'owner' });
    expect(switched.put).not.toHaveBeenCalled();
  });
  it('keeps the local crops: no delete call exists on this path', async () => {
    const d = deps();
    await uploadObjectCrops(job, d);
    expect(Object.keys(d)).not.toContain('delete');
  });
});
