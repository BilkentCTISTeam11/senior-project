import { normalizeCapture } from '../capture/normalizeCapture';
import { ApiError } from '@keyif/api-client';
import { CAPTURE_QUALITY_CAPABILITY, SEND_CAPTURE_QUALITY, forServerCaptureQuality, isCaptureQualityRejection, postWithCaptureQuality, withoutCaptureQuality } from '../capture/captureQuality';
import { sampleScanV2 } from '../capture/sample';
import { CAPTURE_BLOCKS_CAPABILITY, fetchServerCapabilities, resetServerCapabilities } from '../api/serverCapabilities';
import type { CaptureMark, CaptureResultV2 } from '../capture/types';

const mockFetch = jest.fn();
jest.mock('../api/nativeFetch', () => ({ fetchWithoutNativeCacheBuster: (...args: unknown[]) => mockFetch(...args) }));

const detected = (key: string, anchor: CaptureMark['anchor'], position: CaptureMark['position'], size: [number, number], extra: Partial<CaptureMark> = {}): CaptureMark => ({
  key, anchor, surface: anchor.toLowerCase() as CaptureMark['surface'], position, method: 'detector', reseated: true, origin: 'detected', size, score: 0.9, n: 7, ...extra,
});
/** sampleScanV2 is a 5 x 4 m room with a 2.7 m ceiling. */
const scan = (marks: CaptureMark[]): CaptureResultV2 => { const raw = sampleScanV2(); raw.marks = marks; return raw; };
const objectOf = (marks: CaptureMark[]) => normalizeCapture(scan(marks)).input.capturedObjects.find((o) => o.source === 'DETECTOR')!;

describe('normalizer: captureQuality of a detected box (M9-7b S2)', () => {
  it('score, observations and the per-axis size status: an upright key measures w and h and defaults d; a flat key measures w and d and defaults h', () => {
    expect(objectOf([detected('decor.plant', 'FLOOR', [2.5, 0, 2], [0.5, 0.8])]).captureQuality).toMatchObject({ v: 1, score: 0.9, n: 7, size: { w: 'MEASURED', h: 'MEASURED', d: 'DEFAULT' } });
    expect(objectOf([detected('textiles.rug', 'FLOOR', [2.5, 0, 2], [1.8, 1.0])]).captureQuality).toMatchObject({ size: { w: 'MEASURED', h: 'DEFAULT', d: 'MEASURED' } });
  });
  it('a side the normaliser moved to a bound is CLAMPED (the detector\'s value was not kept)', () => {
    const q = objectOf([detected('climate.air_conditioner', 'WALL', [2, 2, 0], [0.2, 3])]).captureQuality!; // far under the 0.5 m minimum width, far over the maximum height
    expect(q.size).toEqual({ w: 'CLAMPED', h: 'CLAMPED', d: 'DEFAULT' });
  });
  it('facing: WALL for a wall item and for a floor item snapped to a wall, NONE for a free-standing floor box, a ceiling box and a rug away from a wall', () => {
    expect(objectOf([detected('climate.radiator', 'WALL', [2, 0.5, 0], [1.2, 0.5])]).captureQuality!.facing).toBe('WALL');
    expect(objectOf([detected('decor.plant', 'FLOOR', [2.5, 0, 3.95], [0.5, 0.8])]).captureQuality!.facing).toBe('WALL'); // 5 cm from the wall z = 4
    expect(objectOf([detected('decor.plant', 'FLOOR', [2.5, 0, 2], [0.5, 0.8], { view: [0, 1] })]).captureQuality!.facing).toBe('NONE');
    expect(objectOf([detected('lighting.chandelier', 'CEILING', [2.5, 2.7, 2], [0.6, 0.5])]).captureQuality!.facing).toBe('NONE');
    expect(objectOf([detected('textiles.rug', 'FLOOR', [2.5, 0, 2], [1.8, 1.0])]).captureQuality!.facing).toBe('NONE');
  });
  it('a wall item carries the raw bottom before the clamp; the native low tier is carried', () => {
    expect(objectOf([detected('decor.wall_art', 'WALL', [2, 1.5, 0], [0.5, 0.4])]).captureQuality).toMatchObject({ preSnap: { baseYM: expect.any(Number) } });
    expect(objectOf([detected('decor.plant', 'FLOOR', [2.5, 0, 2], [0.5, 0.8], { tier: 'low' })]).captureQuality!.tier).toBe('LOW');
  });
  it('a mark without a usable score or observation count has none (an older native build): no field is better than a made-up one', () => {
    for (const extra of [{ score: undefined }, { n: undefined }, { score: 1.4 }, { n: 0 }, { n: 2.5 }]) {
      expect(objectOf([detected('decor.plant', 'FLOOR', [2.5, 0, 2], [0.5, 0.8], extra as Partial<CaptureMark>)])).not.toHaveProperty('captureQuality');
    }
  });
  it('manual and RoomPlan objects never have it', () => {
    const { input } = normalizeCapture(scan([detected('decor.plant', 'FLOOR', [2.5, 0, 2], [0.5, 0.8])]));
    for (const o of input.capturedObjects) if (o.source !== 'DETECTOR') expect(o).not.toHaveProperty('captureQuality');
  });
});

describe('the wire: captureQuality only goes to an API that lists capture-quality@1', () => {
  const quality = { v: 1, score: 0.9, n: 7, size: { w: 'MEASURED', h: 'MEASURED', d: 'DEFAULT' }, facing: 'NONE' };
  const body = () => ({ name: 'x', capturedObjects: [{ source: 'DETECTOR', userCorrected: false, captureQuality: quality }, { source: 'DETECTOR', userCorrected: true, captureQuality: quality }, { source: 'ROOMPLAN', userCorrected: false }] });
  const health = (capabilities?: string[]) => mockFetch.mockResolvedValue({ ok: true, status: 200, json: async () => (capabilities ? { capabilities } : {}) });
  beforeEach(() => { jest.clearAllMocks(); resetServerCapabilities(); });

  it('is on by default and the capability key is the one the API lists', () => {
    expect(SEND_CAPTURE_QUALITY).toBe(true);
    expect(CAPTURE_QUALITY_CAPABILITY).toBe('capture-quality@1');
  });
  it('an API that lists it gets the field on the uncorrected DETECTOR box only', async () => {
    health(['structure-drop@1', 'capture-quality@1']);
    const out = await forServerCaptureQuality(body());
    expect(out.capturedObjects.map((o) => 'captureQuality' in o)).toEqual([true, false, false]);
  });
  it('an API that does not list it, a body of an older API (no capabilities), and a failed or hung health request all strip the field', async () => {
    for (const arrange of [() => health(['structure-drop@1']), () => health(), () => mockFetch.mockRejectedValue(new Error('offline')), () => mockFetch.mockResolvedValue({ ok: false, status: 500, json: async () => ({}) })]) {
      resetServerCapabilities();
      arrange();
      const out = await forServerCaptureQuality(body());
      expect(out.capturedObjects.some((o) => 'captureQuality' in o)).toBe(false);
    }
  });
  it('a body with no captureQuality is returned as is and asks nothing', async () => {
    const plain = { name: 'x', capturedObjects: [{ source: 'ROOMPLAN' }] };
    expect(await forServerCaptureQuality(plain)).toBe(plain);
    expect(mockFetch).not.toHaveBeenCalled();
  });
  it('withoutCaptureQuality does not mutate', () => {
    const original = body();
    withoutCaptureQuality(original);
    expect(original.capturedObjects[0]).toHaveProperty('captureQuality');
  });
});

describe('a 400 about captureQuality after the capability was remembered (review M1)', () => {
  const quality = { v: 1, score: 0.9, n: 7, size: { w: 'MEASURED', h: 'MEASURED', d: 'DEFAULT' } };
  const body = () => ({ name: 'x', capturedObjects: [{ source: 'DETECTOR', userCorrected: false, captureQuality: quality }] });
  const refusal = new ApiError(400, 'VALIDATION_FAILED', 'Bad Request', ['capturedObjects.0.property captureQuality should not exist']);
  const health = (list: string[]) => mockFetch.mockResolvedValue({ ok: true, status: 200, json: async () => ({ capabilities: list }) });
  beforeEach(() => { jest.clearAllMocks(); resetServerCapabilities(); });

  it('recognises the pipe\'s 400 that names the field, and nothing else', () => {
    expect(isCaptureQualityRejection(refusal)).toBe(true);
    expect(isCaptureQualityRejection(new ApiError(400, 'X', 'captureQuality is not allowed'))).toBe(true);
    expect(isCaptureQualityRejection(new ApiError(400, 'X', 'Bad', [{ path: ['capturedObjects', 0, 'captureQuality'] }]))).toBe(true);
    expect(isCaptureQualityRejection(new ApiError(400, 'X', 'Bad', ['name must be a string']))).toBe(false);
    expect(isCaptureQualityRejection(new ApiError(500, 'X', 'captureQuality'))).toBe(false);
    expect(isCaptureQualityRejection(new Error('captureQuality'))).toBe(false);
  });
  it('forgets the capability and repeats the post ONCE without the field; the second answer is returned', async () => {
    health([CAPTURE_QUALITY_CAPABILITY]);
    const bodies: unknown[] = [];
    const post = jest.fn(async (b: ReturnType<typeof body>) => { bodies.push(b); if (bodies.length === 1) throw refusal; return 'saved'; });
    expect(await postWithCaptureQuality(body(), post)).toBe('saved');
    expect(post).toHaveBeenCalledTimes(2);
    expect(JSON.stringify(bodies[0])).toContain('captureQuality');
    expect(JSON.stringify(bodies[1])).not.toContain('captureQuality');
    // The capability list is asked again by the next save (the cache was reset).
    health([]);
    await postWithCaptureQuality(body(), async () => 'ok');
    expect(mockFetch).toHaveBeenCalledTimes(2);
  });
  it('the cache reset inside the wrapper does not break the home layout POST: capture-blocks@1 is read again from /health', async () => {
    health([CAPTURE_QUALITY_CAPABILITY, CAPTURE_BLOCKS_CAPABILITY]);
    expect(await fetchServerCapabilities()).toContain(CAPTURE_BLOCKS_CAPABILITY);
    expect(mockFetch).toHaveBeenCalledTimes(1);
    const post = jest.fn(async () => { throw refusal; });
    post.mockImplementationOnce(async () => { throw refusal; }).mockResolvedValueOnce('saved' as never);
    expect(await postWithCaptureQuality(body(), post)).toBe('saved');
    // The next reader (the uploader's layout step) fetches again and still sees capture-blocks@1: the reset forgets, it never poisons.
    expect(await fetchServerCapabilities()).toEqual(expect.arrayContaining([CAPTURE_BLOCKS_CAPABILITY, CAPTURE_QUALITY_CAPABILITY]));
    expect(mockFetch.mock.calls.length).toBeGreaterThanOrEqual(2);
  });
  it('does not retry for another error, for a body that sent no field, or twice', async () => {
    health([CAPTURE_QUALITY_CAPABILITY]);
    const other = new ApiError(400, 'X', 'name must be a string');
    await expect(postWithCaptureQuality(body(), async () => { throw other; })).rejects.toBe(other);
    health([]);
    resetServerCapabilities();
    const post = jest.fn(async () => { throw refusal; });
    await expect(postWithCaptureQuality(body(), post)).rejects.toBe(refusal);
    expect(post).toHaveBeenCalledTimes(1); // nothing was sent with the field, so there is nothing to take out
    health([CAPTURE_QUALITY_CAPABILITY]);
    resetServerCapabilities();
    const again = jest.fn(async () => { throw refusal; });
    await expect(postWithCaptureQuality(body(), again)).rejects.toBe(refusal);
    expect(again).toHaveBeenCalledTimes(2);
  });
});
