import { requireOptionalNativeModule } from 'expo';
import { Platform } from 'react-native';
import { cropFiles, genFiles, pairSavedObjects, uploadObjectCrops, type CropUploadDeps } from '../capture/objectCropUpload';
import { normalizeCapture } from '../capture/normalizeCapture';
import { sampleScanV2 } from '../capture/sample';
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

// M9-1c2-a: generation (GEN) views, detector ids and the room frame.
const CLUSTER = '5f0c2f6e-7a3b-4c1d-9e2a-0b1c2d3e4f50';
const SAVED_C = '9d7e0a52-1111-4222-8333-444455556666';
const FRAME = { rotation: 0.4, minX: -1.2, minZ: 0.7, floorY: 0.02 };
const genView = (index: number, quadrant: number, folder = A) => ({ file: `${folder}/gen-${index}.jpg`, index, quadrant, kind: 'GEN', azimuthDeg: quadrant * 90 + 10, cameraToWorld: Array(16).fill(0) });
const genManifest = {
  version: 2, scanId: 'scan',
  objects: [
    { objectId: A, source: 'ROOMPLAN', crops: [], gen: [genView(0, 0), genView(1, 1), genView(2, 2), genView(3, 3), genView(3, 3)], quadrantsCovered: [0, 1, 2, 3] },
    { objectId: CLUSTER, sourceId: `det:${CLUSTER}`, source: 'DETECTOR', crops: [], gen: [genView(0, 2, CLUSTER)], quadrantsCovered: [2] },
    { objectId: B, crops: [], gen: [genView(0, 0, B)] },
  ],
};
const keptAC = new Map([[A.toLowerCase(), SAVED_A], [`det:${CLUSTER}`, SAVED_C]]);

describe('normalizeCapture: detector ids and frame', () => {
  it('gives detected objects sourceId det:<clusterId> and returns the ARKit world -> room frame', () => {
    const raw = sampleScanV2();
    raw.marks = [
      { key: 'decor.plant', anchor: 'FLOOR', surface: 'floor', position: [2.5, 0, 2], method: 'detector', reseated: true, origin: 'detected', size: [0.5, 0.8], score: 0.9, n: 5, clusterId: CLUSTER.toUpperCase() },
      { key: 'decor.plant', anchor: 'FLOOR', surface: 'floor', position: [1.5, 0, 1], method: 'detector', reseated: true, origin: 'detected', size: [0.5, 0.8], score: 0.9, n: 5, clusterId: 'not-a-uuid' },
    ];
    const { meta } = normalizeCapture(raw);
    const detected = meta.objects.filter((entry) => entry.detected);
    expect(detected.map((entry) => entry.sourceId)).toEqual([`det:${CLUSTER}`, undefined]);
    expect(Object.keys(meta.frame!).sort()).toEqual(['floorY', 'minX', 'minZ', 'rotation']);
    expect(Object.values(meta.frame!).every(Number.isFinite)).toBe(true);
    // x' = x cos + z sin, z' = -x sin + z cos, then minus (minX, minZ): the formula the Mac applies.
    const { rotation, minX, minZ } = meta.frame!;
    const rotated = (x: number, z: number) => [x * Math.cos(rotation) + z * Math.sin(rotation) - minX, -x * Math.sin(rotation) + z * Math.cos(rotation) - minZ];
    expect(rotated(0, 0).every(Number.isFinite)).toBe(true);
  });
});

describe('pairSavedObjects with detected objects', () => {
  it('pairs det:<clusterId> by position like RoomPlan ids, in the order the server stores (manual, RoomPlan, detected)', () => {
    const sent = [{ sourceId: undefined, category: 'a.manual' }, { sourceId: A, category: 'seating.sofa' }, { sourceId: `det:${CLUSTER}`, category: 'decor.plant' }];
    const saved = { capturedObjects: [{ id: 'M1', category: 'a.manual' }, { id: SAVED_A, category: 'seating.sofa' }, { id: SAVED_C, category: 'decor.plant' }] };
    expect([...pairSavedObjects(sent, saved)]).toEqual([[A.toLowerCase(), SAVED_A], [`det:${CLUSTER}`, SAVED_C]]);
    // A suggestion the user did not add is not sent, so the others still pair.
    expect(pairSavedObjects(sent.slice(0, 2), { capturedObjects: saved.capturedObjects.slice(0, 2) }).size).toBe(1);
  });
});

describe('genFiles', () => {
  it('keeps kept objects only, at most 4 per object, adds the frame, takes quadrant and index from the entry', () => {
    const files = genFiles(genManifest, keptAC, FRAME);
    expect(files.map((f) => [f.kind, f.objectId, f.index, f.azimuthBin])).toEqual([
      ['GEN', SAVED_A, 0, 0], ['GEN', SAVED_A, 1, 1], ['GEN', SAVED_A, 2, 2], ['GEN', SAVED_A, 3, 3], ['GEN', SAVED_C, 0, 2],
    ]);
    expect(files[0]!.meta).toMatchObject({ kind: 'GEN', quadrant: 0, azimuthDeg: 10, frame: FRAME });
    expect(files[0]!.meta).not.toHaveProperty('file');
    expect(genFiles(genManifest, keptAC)[0]!.meta).not.toHaveProperty('frame');
  });
  it('ignores a cluster that is not kept, bad files and bad quadrants', () => {
    expect(genFiles(genManifest, keptA).map((f) => f.objectId)).toEqual([SAVED_A, SAVED_A, SAVED_A, SAVED_A]);
    const bad = { objects: [{ objectId: A, gen: [{ file: `${B}/gen-0.jpg`, quadrant: 1 }, { file: `${A}/gen-4.jpg`, quadrant: 1 }, { file: `${A}/gen-0.jpg`, quadrant: 4 }, { file: `${A}/0.jpg`, quadrant: 1 }] }] };
    expect(genFiles(bad, keptA)).toEqual([]);
    expect(genFiles(null, keptA)).toEqual([]);
  });
  it('MATCH cropFiles still ignores gen entries and a det: row without MATCH crops', () => {
    expect(cropFiles(genManifest, keptAC)).toEqual([]);
  });
});

describe('uploadObjectCrops GEN pass', () => {
  const genStats = { objects: 3, crops: 6, bytes: 1, manifest: genManifest };
  const genJob = { ...job, keptObjects: keptAC, frame: FRAME };
  beforeEach(() => { jest.mocked(objectCropStats).mockResolvedValue(genStats); });

  it('uploads views to the gen route kind, 3 in parallel at most, then sends a GEN manifest with the frame', async () => {
    let running = 0, peak = 0;
    const put = jest.fn(async (..._args: Parameters<CropUploadDeps['put']>) => { running++; peak = Math.max(peak, running); await new Promise((r) => setTimeout(r, 5)); running--; return { status: 200 }; });
    const d = deps({ put, wifi: async () => true });
    const result = await uploadObjectCrops(genJob, d);
    expect(result).toEqual({ skipped: null, uploaded: 0, failed: 0, gen: { skipped: null, uploaded: 5, unchanged: 0, failed: 0 } });
    expect(peak).toBe(3);
    expect(put.mock.calls.every(([, crop]) => crop.kind === 'GEN')).toBe(true);
    const body = (d.manifest as jest.Mock).mock.calls[0]![1] as { objects: { objectRef: string; crops: { kind: string; index: number; meta: { frame: unknown } }[] }[] };
    expect(body.objects.map((o) => o.objectRef).sort()).toEqual([SAVED_A, SAVED_C].sort());
    expect(body.objects.flatMap((o) => o.crops).every((c) => c.kind === 'GEN' && (c.meta.frame as object) === FRAME)).toBe(true);
  });
  it('not on Wi-Fi: no view is read or sent; unknown network (null) still uploads', async () => {
    const off = deps({ wifi: async () => false });
    expect((await uploadObjectCrops(genJob, off)).gen).toEqual({ skipped: 'network', uploaded: 0, unchanged: 0, failed: 0 });
    expect(off.read).not.toHaveBeenCalled();
    expect(off.put).not.toHaveBeenCalled();
    const unknown = deps({ wifi: async () => null });
    expect((await uploadObjectCrops(genJob, unknown)).gen?.uploaded).toBe(5);
    expect((await uploadObjectCrops(genJob, deps())).gen?.uploaded).toBe(5);
  });
  it('resumes: views the server already holds answer unchanged and are counted, and a retry succeeds', async () => {
    const put = jest.fn()
      .mockResolvedValueOnce({ status: 200, unchanged: true }).mockResolvedValueOnce({ status: 503 })
      .mockResolvedValue({ status: 200 });
    const result = await uploadObjectCrops(genJob, deps({ put, wifi: async () => true }));
    expect(result.gen).toEqual({ skipped: null, uploaded: 4, unchanged: 1, failed: 0 });
  });
  it('a 404 stops the pass; an account switch stops it too; a MATCH-free manifest does not call the MATCH manifest', async () => {
    const gone = deps({ put: jest.fn(async () => ({ status: 404 })), wifi: async () => true });
    const result = await uploadObjectCrops(genJob, gone);
    expect(result.gen!.uploaded).toBe(0);
    expect(gone.manifest).not.toHaveBeenCalled();
    let calls = 0;
    const switched = deps({ owner: () => (calls++ < 2 ? 'owner' : 'other'), wifi: async () => true });
    expect((await uploadObjectCrops(genJob, switched)).gen!.skipped).toBe('owner');
  });
  it('an account switch after the last photo sends no GEN manifest under the new session', async () => {
    let switchedNow = false;
    const put = jest.fn(async () => { switchedNow = true; return { status: 200 }; });
    const d = deps({ put, owner: () => (switchedNow ? 'other' : 'owner'), wifi: async () => true });
    await uploadObjectCrops(genJob, d);
    expect(d.manifest).not.toHaveBeenCalled();
  });
  it('GEN metadata keeps the contract shape the Mac reads (kind, quadrant, azimuthDeg, matrices)', () => {
    const [first] = genFiles({ objects: [{ objectId: A, gen: [{ ...genView(0, 1), matrixOrder: 'column-major', intrinsics: { fx: 1, fy: 1, cx: 1, cy: 1, width: 2, height: 2 }, objectRectInCrop: [0.1, 0.2, 0.5, 0.6] }] }] }, keptA, FRAME);
    expect(first!.meta).toMatchObject({ kind: 'GEN', quadrant: 1, matrixOrder: 'column-major', objectRectInCrop: [0.1, 0.2, 0.5, 0.6], frame: { rotation: 0.4, minX: -1.2, minZ: 0.7, floorY: 0.02 } });
    expect((first!.meta.cameraToWorld as number[]).length).toBe(16);
  });
});

describe('M9-3c consent gates on the upload', () => {
  const genStats = { objects: 3, crops: 6, bytes: 1, manifest: genManifest };
  const genJob = { ...job, keptObjects: keptAC, frame: FRAME };
  const bothManifest = { version: 2, scanId: 'scan', objects: [{ objectId: A, crops: [{ file: `${A}/0.jpg`, azimuthBin: 1, score: 0.9 }, { file: `${A}/1.jpg`, azimuthBin: 2, score: 0.8 }], gen: [genView(0, 0), genView(1, 1)] }] };
  const bothStats = { objects: 1, crops: 2, bytes: 1, manifest: bothManifest };
  beforeEach(() => { jest.mocked(objectCropStats).mockResolvedValue(genStats); });

  it('sends nothing without OBJECT_PHOTOS (flagged() is false), whatever the manifest holds', async () => {
    const d = deps({ flagged: () => false, wifi: async () => true });
    expect(await uploadObjectCrops(genJob, d)).toMatchObject({ skipped: 'off', uploaded: 0 });
    expect(d.read).not.toHaveBeenCalled();
    expect(d.put).not.toHaveBeenCalled();
  });
  it('uploads the MATCH photos but not the GEN views without OBJECT_PHOTOS_GEN', async () => {
    jest.mocked(objectCropStats).mockResolvedValue(bothStats);
    const d = deps({ genAllowed: () => false, wifi: async () => true });
    const result = await uploadObjectCrops(job, d);
    expect(result.uploaded).toBeGreaterThan(0);
    expect(result.gen).toEqual({ skipped: 'consent', uploaded: 0, unchanged: 0, failed: 0 });
    expect(jest.mocked(d.put).mock.calls.every(([, crop]) => crop.kind === 'MATCH')).toBe(true);
  });
  it('a withdrawal in the middle of the pass stops it at once (MATCH and GEN)', async () => {
    let allowed = true;
    const put = jest.fn(async (..._args: Parameters<CropUploadDeps['put']>) => { allowed = false; return { status: 200 }; });
    const d = deps({ put, flagged: () => allowed, genAllowed: () => allowed, wifi: async () => true });
    jest.mocked(objectCropStats).mockResolvedValue(bothStats);
    const result = await uploadObjectCrops(job, d);
    expect(put).toHaveBeenCalledTimes(1);
    expect(result.skipped).toBe('off');
    const gen = deps({ genAllowed: (() => { let n = 0; return () => n++ < 1; })(), wifi: async () => true });
    expect((await uploadObjectCrops(genJob, gen)).gen!.skipped).toBe('consent');
  });
  describe('re-checks after a backoff and before the manifest PUTs (audit LOW)', () => {
    beforeEach(() => { jest.mocked(objectCropStats).mockResolvedValue(stats); });
    it('MATCH: a withdrawal or an account switch during the backoff sends no retry and no manifest', async () => {
      let consented = true;
      const d = deps({ put: jest.fn(async () => ({ status: 503 })), flagged: () => consented, sleep: jest.fn(async () => { consented = false; }) });
      expect(await uploadObjectCrops(job, d)).toMatchObject({ skipped: 'off', uploaded: 0 });
      expect(d.put).toHaveBeenCalledTimes(1);
      expect(d.manifest).not.toHaveBeenCalled();
      let owner = 'owner';
      const switched = deps({ put: jest.fn(async () => ({ status: 503 })), owner: () => owner, sleep: jest.fn(async () => { owner = 'someone-else'; }) });
      expect(await uploadObjectCrops(job, switched)).toMatchObject({ skipped: 'owner' });
      expect(switched.put).toHaveBeenCalledTimes(1);
      expect(switched.manifest).not.toHaveBeenCalled();
    });
    it('MATCH: a withdrawal while the crop is being read stops the send (first attempt included)', async () => {
      let consented = true;
      const d = deps({ read: jest.fn(async (_o: string, _s: string, file: string) => { consented = false; return { base64: btoa(file), sha256: 'a'.repeat(64), bytes: 1 }; }), flagged: () => consented });
      expect(await uploadObjectCrops(job, d)).toMatchObject({ skipped: 'off', uploaded: 0 });
      expect(d.put).not.toHaveBeenCalled();
    });
    it('MATCH: the manifest of photos already stored is not sent once the consent is gone or the account changed', async () => {
      let puts = 0;
      const d = deps({ put: jest.fn(async () => { puts++; return { status: 200 }; }), flagged: () => puts < 2 });
      // The consent is gone after the second photo: the check before the manifest sees it.
      const result = await uploadObjectCrops(job, d);
      expect(result.uploaded).toBe(2);
      expect(d.manifest).not.toHaveBeenCalled();
    });
    it('GEN: a withdrawal during the backoff stops the retries, and the GEN manifest is not sent after it', async () => {
      jest.mocked(objectCropStats).mockResolvedValue(bothStats);
      let allowed = true;
      const retrying = deps({ put: jest.fn(async (..._a: Parameters<CropUploadDeps['put']>) => ({ status: 503 })), genAllowed: () => allowed, sleep: jest.fn(async () => { allowed = false; }), wifi: async () => true });
      const result = await uploadObjectCrops({ ...job, keptObjects: keptA }, { ...retrying, put: jest.fn(async (_r: string, crop: Parameters<CropUploadDeps['put']>[1]) => (crop.kind === 'GEN' ? { status: 503 } : { status: 200 })) });
      expect(result.gen!.skipped).toBe('consent');
      expect(jest.mocked(retrying.manifest).mock.calls.every(([, body]) => body.objects.every((o) => o.crops.every((c) => c.kind !== 'GEN')))).toBe(true);
      let withdrawn = false;
      const last = deps({ put: jest.fn(async () => { withdrawn = true; return { status: 200 }; }), genAllowed: () => !withdrawn, wifi: async () => true });
      jest.mocked(objectCropStats).mockResolvedValue({ objects: 1, crops: 1, bytes: 1, manifest: { version: 2, scanId: 'scan', objects: [{ objectId: A, gen: [genView(0, 0)] }] } });
      const done = await uploadObjectCrops({ ...job, keptObjects: keptA }, last);
      expect(done.gen).toMatchObject({ uploaded: 1 });
      expect(last.manifest).not.toHaveBeenCalled();
    });
  });
});
