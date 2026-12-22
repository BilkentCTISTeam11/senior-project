import AsyncStorage from '@react-native-async-storage/async-storage';
import {
  captureProductCorruptKey, captureProductKey, getCaptureProduct, isPendingCaptureProduct, isStartedCaptureProduct, listCaptureProducts, markCaptureSetUploaded,
  markCaptureStarted, removeCaptureProduct, setCaptureProduct,
} from '../objectCapture/captureProduct';

// OC-15 P2 §2.4 / §14 B2: the capture → product binding store.

jest.mock('../config', () => ({ API_URL: 'https://api.test/api/v1/' }));

const owner = 'owner-hash';
const product = { productId: 'p-1', productName: 'Koltuk' };
const T0 = new Date('2026-12-13T09:30:00Z');
const fresh = { ...product, boundAt: '2026-12-13T09:30:00.000Z', setUploadedAt: null, setId: null, startedAt: null, runId: null };
const good = { productId: 'p', productName: 'A', boundAt: '2026-12-13T09:30:00.000Z', setUploadedAt: null, setId: null, startedAt: null };

beforeEach(async () => { await AsyncStorage.clear(); jest.restoreAllMocks(); });

describe('captureProduct', () => {
  it('keys by API (no trailing slash) and owner', () => {
    expect(captureProductKey(owner)).toBe('oc15.captureProduct.v1:https://api.test/api/v1:owner-hash');
    expect(captureProductCorruptKey(owner)).toBe('oc15.captureProduct.v1:https://api.test/api/v1:owner-hash.corrupt');
  });

  it('binds, reads, marks and removes', async () => {
    await setCaptureProduct(owner, 'c1', product, T0);
    expect(await getCaptureProduct(owner, 'c1')).toEqual(fresh);
    expect(isPendingCaptureProduct(await getCaptureProduct(owner, 'c1'))).toBe(true);
    await markCaptureSetUploaded(owner, 'c1', 'set-1', new Date('2026-12-13T10:00:00Z'));
    await markCaptureStarted(owner, 'c1', 'run-1', new Date('2026-12-13T10:01:00Z'));
    expect(await getCaptureProduct(owner, 'c1')).toEqual({ ...fresh, setUploadedAt: '2026-12-13T10:00:00.000Z', setId: 'set-1', startedAt: '2026-12-13T10:01:00.000Z', runId: 'run-1' });
    expect(isPendingCaptureProduct(await getCaptureProduct(owner, 'c1'))).toBe(false);
    expect(isStartedCaptureProduct(await getCaptureProduct(owner, 'c1'))).toBe(true);
    await removeCaptureProduct(owner, 'c1');
    expect(await getCaptureProduct(owner, 'c1')).toBeNull();
    expect(await AsyncStorage.getItem(captureProductKey(owner))).toBeNull();
  });

  it('keeps the binding when the same product is bound again (resume), starts anew for another product', async () => {
    await setCaptureProduct(owner, 'c1', product, T0);
    await markCaptureSetUploaded(owner, 'c1', 'set-1', new Date('2026-12-13T10:00:00Z'));
    await setCaptureProduct(owner, 'c1', product, new Date('2026-12-13T11:00:00Z'));
    expect(await getCaptureProduct(owner, 'c1')).toMatchObject({ boundAt: fresh.boundAt, setUploadedAt: '2026-12-13T10:00:00.000Z', setId: 'set-1' });
    await setCaptureProduct(owner, 'c1', { productId: 'p-2', productName: 'Masa' }, new Date('2026-12-13T11:00:00Z'));
    expect(await getCaptureProduct(owner, 'c1')).toEqual({ productId: 'p-2', productName: 'Masa', boundAt: '2026-12-13T11:00:00.000Z', setUploadedAt: null, setId: null, startedAt: null, runId: null });
  });

  it('OC-17 B3: the grid\'s engine is kept with the set\'s mark and survives the start; a new upload replaces or drops it', async () => {
    await setCaptureProduct(owner, 'c1', product, T0);
    await markCaptureSetUploaded(owner, 'c1', 'set-1', new Date('2026-12-13T10:00:00Z'), 'FAST');
    expect(await getCaptureProduct(owner, 'c1')).toMatchObject({ setId: 'set-1', engine: 'FAST' });
    await markCaptureStarted(owner, 'c1', 'run-1', new Date('2026-12-13T10:01:00Z'));
    expect(await getCaptureProduct(owner, 'c1')).toMatchObject({ runId: 'run-1', engine: 'FAST' });
    await markCaptureSetUploaded(owner, 'c1', 'set-2', new Date('2026-12-13T11:00:00Z'), 'DETAILED');
    expect(await getCaptureProduct(owner, 'c1')).toMatchObject({ setId: 'set-2', engine: 'DETAILED' });
    await markCaptureSetUploaded(owner, 'c1', 'set-3', new Date('2026-12-13T12:00:00Z'));
    expect(await getCaptureProduct(owner, 'c1')).not.toHaveProperty('engine');
    // A stored engine this build does not know reads as absent and never drops the binding.
    await AsyncStorage.setItem(captureProductKey(owner), JSON.stringify({ c2: { ...good, engine: 'TURBO' } }));
    const read = await getCaptureProduct(owner, 'c2');
    expect(read).toMatchObject({ productId: 'p' });
    expect(read).not.toHaveProperty('engine');
  });

  it('does not bind on a mark of an unknown capture', async () => {
    await markCaptureStarted(owner, 'nope', 'run-1');
    await markCaptureSetUploaded(owner, 'nope', 'set');
    expect(await listCaptureProducts(owner)).toEqual({});
  });

  it('loses none of several quick marks (writes are serialised)', async () => {
    await setCaptureProduct(owner, 'c1', product, T0);
    await setCaptureProduct(owner, 'c2', product, T0);
    await Promise.all([
      markCaptureSetUploaded(owner, 'c1', 's1', new Date('2026-12-13T10:00:00Z')),
      markCaptureStarted(owner, 'c1', 'run-1', new Date('2026-12-13T10:01:00Z')),
      markCaptureSetUploaded(owner, 'c2', 's2', new Date('2026-12-13T10:02:00Z')),
    ]);
    const all = await listCaptureProducts(owner);
    expect(all.c1).toMatchObject({ setUploadedAt: '2026-12-13T10:00:00.000Z', setId: 's1', startedAt: '2026-12-13T10:01:00.000Z' });
    expect(all.c2).toMatchObject({ setUploadedAt: '2026-12-13T10:02:00.000Z', setId: 's2', startedAt: null });
  });

  it('reads corrupt JSON and corrupt entries as missing', async () => {
    await AsyncStorage.setItem(captureProductKey(owner), '{not json');
    expect(await listCaptureProducts(owner)).toEqual({});
    await AsyncStorage.setItem(captureProductKey(owner), JSON.stringify([1, 2]));
    expect(await listCaptureProducts(owner)).toEqual({});
    await AsyncStorage.setItem(captureProductKey(owner), JSON.stringify({
      good,
      noId: { ...good, productId: undefined },
      noBoundAt: { ...good, boundAt: undefined },
      badDate: { ...good, setUploadedAt: 'yesterday' },
      badSetId: { ...good, setId: 3 },
      notObject: 'x',
    }));
    expect(Object.keys(await listCaptureProducts(owner))).toEqual(['good']);
  });

  it('moves an unreadable value aside once, then starts empty', async () => {
    await AsyncStorage.setItem(captureProductKey(owner), '{not json');
    await setCaptureProduct(owner, 'c1', product, T0);
    expect(await AsyncStorage.getItem(captureProductCorruptKey(owner))).toBe('{not json');
    expect(Object.keys(await listCaptureProducts(owner))).toEqual(['c1']);
    // A second corrupt value does not overwrite the first one kept aside.
    await AsyncStorage.setItem(captureProductKey(owner), '[broken');
    await setCaptureProduct(owner, 'c2', product, T0);
    expect(await AsyncStorage.getItem(captureProductCorruptKey(owner))).toBe('{not json');
    expect(Object.keys(await listCaptureProducts(owner))).toEqual(['c2']);
  });

  it('keeps the readable entries and moves the raw value aside when one entry is corrupt', async () => {
    const raw = JSON.stringify({ good, bad: { productId: 'x' } });
    await AsyncStorage.setItem(captureProductKey(owner), raw);
    await setCaptureProduct(owner, 'c1', product, T0);
    expect(await AsyncStorage.getItem(captureProductCorruptKey(owner))).toBe(raw);
    expect(Object.keys(await listCaptureProducts(owner)).sort()).toEqual(['c1', 'good']);
  });

  it('a failed storage read aborts the write and rejects; the queue goes on', async () => {
    await setCaptureProduct(owner, 'c1', product, T0);
    const set = jest.spyOn(AsyncStorage, 'setItem');
    jest.spyOn(AsyncStorage, 'getItem').mockRejectedValueOnce(new Error('disk'));
    await expect(markCaptureStarted(owner, 'c1', 'run-1')).rejects.toThrow('disk');
    expect(set).not.toHaveBeenCalled();
    expect(await getCaptureProduct(owner, 'c1')).toEqual(fresh);
    await markCaptureStarted(owner, 'c1', 'run-1', new Date('2026-12-13T10:01:00Z'));
    expect((await getCaptureProduct(owner, 'c1'))?.startedAt).toBe('2026-12-13T10:01:00.000Z');
  });

  it('a failed write rejects; a failed read in list is empty', async () => {
    jest.spyOn(AsyncStorage, 'setItem').mockRejectedValueOnce(new Error('full'));
    await expect(setCaptureProduct(owner, 'c1', product, T0)).rejects.toThrow('full');
    jest.spyOn(AsyncStorage, 'getItem').mockRejectedValueOnce(new Error('disk'));
    expect(await listCaptureProducts(owner)).toEqual({});
  });

  it('OC-16b: a new upload starts the binding over (startedAt and runId cleared); a null run id is stored as null', async () => {
    await setCaptureProduct(owner, 'c1', product, T0);
    await markCaptureSetUploaded(owner, 'c1', 'set-1', new Date('2026-12-13T10:00:00Z'));
    await markCaptureStarted(owner, 'c1', 'run-1', new Date('2026-12-13T10:01:00Z'));
    await markCaptureSetUploaded(owner, 'c1', 'set-2', new Date('2026-12-13T11:00:00Z'));
    expect(await getCaptureProduct(owner, 'c1')).toEqual({ ...fresh, setUploadedAt: '2026-12-13T11:00:00.000Z', setId: 'set-2', startedAt: null, runId: null });
    expect(isPendingCaptureProduct(await getCaptureProduct(owner, 'c1'))).toBe(true);
    await markCaptureStarted(owner, 'c1', null, new Date('2026-12-13T11:01:00Z'));
    expect(await getCaptureProduct(owner, 'c1')).toMatchObject({ startedAt: '2026-12-13T11:01:00.000Z', runId: null });
    // The new-binding literal and the upload mark write runId explicitly.
    expect(JSON.parse((await AsyncStorage.getItem(captureProductKey(owner)))!).c1).toHaveProperty('runId', null);
  });

  it('OC-16b: an entry without runId (before OC-16b) or with a malformed one reads as runId null; the binding is kept, nothing moved aside', async () => {
    const started = { ...good, setUploadedAt: '2026-12-13T10:00:00.000Z', setId: 's', startedAt: '2026-12-13T10:01:00.000Z' };
    await AsyncStorage.setItem(captureProductKey(owner), JSON.stringify({
      old: started, num: { ...started, runId: 7 }, empty: { ...started, runId: '' }, obj: { ...started, runId: { id: 'r' } }, ok: { ...started, runId: 'run-9' },
    }));
    const all = await listCaptureProducts(owner);
    expect(Object.keys(all).sort()).toEqual(['empty', 'num', 'obj', 'ok', 'old']);
    for (const key of ['old', 'num', 'empty', 'obj']) expect(all[key]).toEqual({ ...started, runId: null });
    expect(all.ok?.runId).toBe('run-9');
    await setCaptureProduct(owner, 'c1', product, T0);
    expect(await AsyncStorage.getItem(captureProductCorruptKey(owner))).toBeNull();
  });

  it('OC-28 §8.2: a library-only binding keeps `source: library` through its marks; old and unknown values read as a capture', async () => {
    await setCaptureProduct(owner, 'l1', { ...product, source: 'library' }, T0);
    expect(await getCaptureProduct(owner, 'l1')).toEqual({ ...fresh, source: 'library' });
    await markCaptureSetUploaded(owner, 'l1', 'set-1', new Date('2026-12-13T10:00:00Z'));
    await markCaptureStarted(owner, 'l1', 'run-1', new Date('2026-12-13T10:01:00Z'));
    expect(await getCaptureProduct(owner, 'l1')).toMatchObject({ source: 'library', setId: 'set-1', runId: 'run-1' });
    await AsyncStorage.setItem(captureProductKey(owner), JSON.stringify({ c1: good, c2: { ...good, source: 'camera' } }));
    const all = await listCaptureProducts(owner);
    expect(all.c1).not.toHaveProperty('source');
    expect(all.c2).not.toHaveProperty('source');
    expect(await AsyncStorage.getItem(captureProductCorruptKey(owner))).toBeNull();
  });

  it('keeps owners apart', async () => {
    await setCaptureProduct(owner, 'c1', product, T0);
    expect(await getCaptureProduct('other', 'c1')).toBeNull();
  });
});
