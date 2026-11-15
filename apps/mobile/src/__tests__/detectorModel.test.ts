import { requireOptionalNativeModule } from 'expo';
import { Platform } from 'react-native';
import { client } from '../api/client';
import { queryClient } from '../api/queryClient';
import { useSession } from '../auth/session';
import { startCapture } from '../capture/capture';
import { DETECTOR_ANSWER_REUSE_MS, syncDetectorModel, type DetectorMe } from '../capture/detectorModel';
import { clearDetectorModel, detectorReadiness, installDetectorModelSessionClear, type DetectorModelStatus } from '../capture/detectorState';

jest.mock('expo', () => ({ requireOptionalNativeModule: jest.fn() }));
jest.mock('../capabilities', () => ({ capabilityClass: 'A' }));
jest.mock('../api/client', () => ({ client: { GET: jest.fn() } }));

const GET = client.GET as unknown as jest.Mock;
const requirements = { CAPTURE: 2, DETECTOR: 1, OBJECT_PHOTOS: 1, OBJECT_PHOTOS_GEN: 1, TRAINING: 1 };
const granted = (type: string, extra: Record<string, unknown> = {}) => ({ type, grantedAt: '2026-11-14T10:00:00Z', withdrawnAt: null, textVersion: 1, ...extra });
// M9-3c: the model sync and the scan start need a current DETECTOR consent.
const flagged: DetectorMe = {
  entitlements: { captureEnabled: true } as DetectorMe['entitlements'], features: ['ROOM_DETECTOR'],
  consentRequirements: requirements, consents: [granted('DETECTOR'), granted('OBJECT_PHOTOS')],
};
const answer = (version = 'm42', url = `https://r2.example.test/renoda-private/models/detector/${version}.aar?X-Amz-Signature=1`) => ({
  version, sha256: 'a'.repeat(64), bytes: 16_598_384, classOrderSha256: 'c'.repeat(64), url,
  expiresAt: '2026-10-30T12:05:00.000Z',
});
const ok = (data: unknown) => Promise.resolve({ data, response: { ok: true, status: 200 } });
const apiError = (status: number, code: string) =>
  Promise.resolve({ error: { statusCode: status, code, message: code }, response: { ok: false, status } });

let status: DetectorModelStatus;
let native: {
  ensureDetectorModel: jest.Mock; detectorModelStatus: jest.Mock; clearDetectorModel: jest.Mock;
  startCapture: jest.Mock; listRoomScans: jest.Mock;
};
let now = 1_000_000;
const principal = (id: string) => ({ id, email: `${id}@test.local`, role: 'END_USER' as const });

beforeEach(async () => {
  jest.replaceProperty(Platform, 'OS', 'ios');
  jest.spyOn(Date, 'now').mockImplementation(() => now);
  status = { state: 'missing' };
  native = {
    ensureDetectorModel: jest.fn(async (request: { version: string }) => {
      status = { state: 'ready', version: request.version };
      return status;
    }),
    detectorModelStatus: jest.fn(async () => status),
    clearDetectorModel: jest.fn(async () => { status = { state: 'missing' }; }),
    startCapture: jest.fn().mockResolvedValue({ version: 2 }),
    listRoomScans: jest.fn(),
  };
  (requireOptionalNativeModule as jest.Mock).mockReturnValue(native);
  useSession.setState({ status: 'authenticated', principal: principal('customer-1') });
  await clearDetectorModel();
  GET.mockReset();
  native.clearDetectorModel.mockClear();
  queryClient.setQueryData(['me'], flagged);
});
afterEach(() => jest.restoreAllMocks());

it.each([
  ['no ROOM_DETECTOR flag', { ...flagged, features: [] }],
  ['an older API without features', { entitlements: flagged.entitlements }],
  ['no capture entitlement', { ...flagged, entitlements: { captureEnabled: false } as DetectorMe['entitlements'] }],
  ['no /me yet', undefined],
])('stays off and clears the cache with %s', async (_label, me) => {
  status = { state: 'ready', version: 'm42' };
  await expect(syncDetectorModel(me as DetectorMe | undefined)).resolves.toEqual({ state: 'off' });
  expect(native.clearDetectorModel).toHaveBeenCalledTimes(1);
  expect(GET).not.toHaveBeenCalled();
  expect(native.ensureDetectorModel).not.toHaveBeenCalled();
  expect(detectorReadiness()).toEqual({ state: 'off' });
});

it('downloads with the endpoint answer (no expiresAt) and becomes ready', async () => {
  GET.mockReturnValue(ok(answer()));
  await expect(syncDetectorModel(flagged)).resolves.toEqual({ state: 'ready', version: 'm42' });
  expect(GET).toHaveBeenCalledTimes(1);
  expect(GET).toHaveBeenCalledWith('/api/v1/capture/detector-model', { params: { query: { caps: 'computeUnits' } } });
  const { expiresAt: _expiresAt, ...request } = answer();
  expect(native.ensureDetectorModel).toHaveBeenCalledWith(request);
  expect(native.clearDetectorModel).not.toHaveBeenCalled();
  expect(detectorReadiness()).toEqual({ state: 'ready', version: 'm42' });
});

it('M9-1g: passes the registry computeUnits to native only when the answer carries it', async () => {
  GET.mockReturnValue(ok({ ...answer('m9-final'), computeUnits: 'cpuAndGPU' }));
  await expect(syncDetectorModel(flagged)).resolves.toEqual({ state: 'ready', version: 'm9-final' });
  const { expiresAt: _expiresAt, ...request } = answer('m9-final');
  expect(native.ensureDetectorModel).toHaveBeenCalledWith({ ...request, computeUnits: 'cpuAndGPU' });
});

it('M9-1g: an answer without computeUnits (older API, older model) sends no key at all', async () => {
  await clearDetectorModel();
  GET.mockReturnValue(ok({ ...answer(), computeUnits: undefined }));
  await syncDetectorModel(flagged);
  expect(Object.keys(native.ensureDetectorModel.mock.calls[0][0]).sort()).toEqual(['bytes', 'classOrderSha256', 'sha256', 'url', 'version']);
});

it('with a fresh answer and a ready cache, still calls ensure once (native re-checks the pin and pre-warms)', async () => {
  status = { state: 'ready', version: 'm42' }; // app launch: the model is already on disk
  GET.mockReturnValue(ok(answer()));
  await expect(syncDetectorModel(flagged)).resolves.toEqual({ state: 'ready', version: 'm42' });
  expect(native.ensureDetectorModel).toHaveBeenCalledTimes(1);
  // Within the reuse window the ready cache is enough: no endpoint call, no ensure.
  now += 60_000;
  await expect(syncDetectorModel(flagged)).resolves.toEqual({ state: 'ready', version: 'm42' });
  expect(GET).toHaveBeenCalledTimes(1);
  expect(native.ensureDetectorModel).toHaveBeenCalledTimes(1);
});

it('reuses the answer for 10 minutes, then asks again; /me is still checked every time', async () => {
  GET.mockReturnValue(ok(answer()));
  await syncDetectorModel(flagged);
  now += DETECTOR_ANSWER_REUSE_MS - 1;
  await expect(syncDetectorModel(flagged)).resolves.toEqual({ state: 'ready', version: 'm42' });
  expect(GET).toHaveBeenCalledTimes(1);
  expect(native.ensureDetectorModel).toHaveBeenCalledTimes(1);
  now += 1;
  GET.mockReturnValue(ok(answer('m43')));
  await expect(syncDetectorModel(flagged)).resolves.toEqual({ state: 'ready', version: 'm43' });
  expect(GET).toHaveBeenCalledTimes(2);
  expect(native.ensureDetectorModel).toHaveBeenLastCalledWith(expect.objectContaining({ version: 'm43' }));
  // The flag disappearing within the reuse window still clears at once.
  await expect(syncDetectorModel({ ...flagged, features: [] })).resolves.toEqual({ state: 'off' });
  expect(native.clearDetectorModel).toHaveBeenCalledTimes(1);
});

it('fetches a fresh link before downloading even when a reused answer names the version', async () => {
  GET.mockReturnValue(ok(answer()));
  await syncDetectorModel(flagged);
  status = { state: 'missing' }; // e.g. the OS purged the cache
  now += 60_000;
  GET.mockReturnValue(ok(answer('m42', 'https://r2.example.test/fresh-link')));
  await expect(syncDetectorModel(flagged)).resolves.toEqual({ state: 'ready', version: 'm42' });
  expect(GET).toHaveBeenCalledTimes(2);
  expect(native.ensureDetectorModel).toHaveBeenLastCalledWith(expect.objectContaining({ url: 'https://r2.example.test/fresh-link' }));
});

it('pins a new version while it downloads, so capture does not fall back to the older cached model', async () => {
  GET.mockReturnValue(ok(answer('m41')));
  await syncDetectorModel(flagged);
  now += DETECTOR_ANSWER_REUSE_MS;
  GET.mockReturnValue(ok(answer('m42')));
  native.ensureDetectorModel.mockReturnValueOnce(new Promise(() => {}));
  void syncDetectorModel(flagged);
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(detectorReadiness()).toEqual({ state: 'pending', version: 'm42' });
});

it.each(['DETECTOR_DISABLED', 'DETECTOR_NONE'])('clears the cache on %s', async (code) => {
  status = { state: 'ready', version: 'm42' };
  GET.mockReturnValue(apiError(404, code));
  await expect(syncDetectorModel(flagged)).resolves.toEqual({ state: 'off' });
  expect(native.clearDetectorModel).toHaveBeenCalledTimes(1);
  expect(native.ensureDetectorModel).not.toHaveBeenCalled();
  expect(detectorReadiness()).toEqual({ state: 'off' });
});

it('clears on DISABLED when the fresh-link request is the one refused', async () => {
  GET.mockReturnValue(ok(answer()));
  await syncDetectorModel(flagged);
  status = { state: 'missing' };
  GET.mockReturnValue(apiError(404, 'DETECTOR_DISABLED'));
  await expect(syncDetectorModel(flagged)).resolves.toEqual({ state: 'off' });
  expect(native.clearDetectorModel).toHaveBeenCalledTimes(1);
  expect(native.ensureDetectorModel).toHaveBeenCalledTimes(1);
});

it.each([
  ['a network error', () => Promise.reject(new TypeError('Network request failed'))],
  ['429', () => apiError(429, 'TOO_MANY_REQUESTS')],
  ['a 5xx', () => apiError(503, 'HTTP_503')],
])('keeps the cache on %s and uses the cached model', async (_label, failure) => {
  status = { state: 'ready', version: 'm42' };
  GET.mockImplementation(failure);
  await expect(syncDetectorModel(flagged)).resolves.toEqual({ state: 'ready', version: 'm42' });
  expect(native.clearDetectorModel).not.toHaveBeenCalled();
  expect(native.ensureDetectorModel).not.toHaveBeenCalled();
  status = { state: 'missing' };
  await expect(syncDetectorModel(flagged)).resolves.toEqual({ state: 'pending' });
  expect(native.clearDetectorModel).not.toHaveBeenCalled();
});

it('keeps the known version pending when the fresh link is rate-limited', async () => {
  GET.mockReturnValue(ok(answer()));
  await syncDetectorModel(flagged);
  status = { state: 'missing' };
  GET.mockReturnValue(apiError(429, 'TOO_MANY_REQUESTS'));
  await expect(syncDetectorModel(flagged)).resolves.toEqual({ state: 'pending', version: 'm42' });
  expect(native.clearDetectorModel).not.toHaveBeenCalled();
  expect(native.ensureDetectorModel).toHaveBeenCalledTimes(1);
});

it('reports a failed download as pending and never throws', async () => {
  GET.mockReturnValue(ok(answer()));
  native.ensureDetectorModel.mockResolvedValueOnce({ state: 'error', version: 'm42', code: 'MODEL_CONTRACT' });
  await expect(syncDetectorModel(flagged)).resolves.toEqual({ state: 'pending', version: 'm42' });
  now += DETECTOR_ANSWER_REUSE_MS;
  native.ensureDetectorModel.mockRejectedValueOnce(new Error('bridge'));
  await expect(syncDetectorModel(flagged)).resolves.toEqual({ state: 'pending', version: 'm42' });
  native.detectorModelStatus.mockRejectedValueOnce(new Error('bridge'));
  await expect(syncDetectorModel(flagged)).resolves.toMatchObject({ state: 'ready' });
});

it('is single-flight: concurrent opens share one endpoint call and one download', async () => {
  GET.mockReturnValue(ok(answer()));
  const [a, b] = await Promise.all([syncDetectorModel(flagged), syncDetectorModel(flagged)]);
  expect(a).toEqual(b);
  expect(GET).toHaveBeenCalledTimes(1);
  expect(native.ensureDetectorModel).toHaveBeenCalledTimes(1);
});

it('clears on sign-out and account switch once the root layout installed the hook, not on app start or refresh', async () => {
  useSession.setState({ principal: principal('customer-2') });
  expect(native.clearDetectorModel).not.toHaveBeenCalled(); // Not installed yet: nothing listens.
  useSession.setState({ principal: principal('customer-1') });
  const unsubscribe = installDetectorModelSessionClear();
  expect(installDetectorModelSessionClear()).toBe(unsubscribe); // Idempotent.
  useSession.setState({ principal: null, status: 'booting' });
  await Promise.resolve();
  native.clearDetectorModel.mockClear();
  useSession.setState({ principal: principal('customer-1'), status: 'authenticated' });
  useSession.setState({ accessToken: 'refreshed' });
  expect(native.clearDetectorModel).not.toHaveBeenCalled();
  GET.mockReturnValue(ok(answer()));
  await syncDetectorModel(flagged);
  useSession.setState({ principal: principal('customer-2') });
  expect(native.clearDetectorModel).toHaveBeenCalledTimes(1);
  expect(detectorReadiness()).toEqual({ state: 'off' });
  useSession.setState({ principal: null, status: 'guest' });
  expect(native.clearDetectorModel).toHaveBeenCalledTimes(2);
  await expect(syncDetectorModel(flagged)).resolves.toEqual({ state: 'off' });
});

it('discards a flight that finishes after an account switch', async () => {
  let release!: () => void;
  GET.mockReturnValue(new Promise((resolve) => { release = () => resolve({ data: answer(), response: { ok: true, status: 200 } }); }));
  const pending = syncDetectorModel(flagged);
  useSession.setState({ principal: principal('customer-2') });
  release();
  await expect(pending).resolves.toEqual({ state: 'off' });
  expect(native.ensureDetectorModel).not.toHaveBeenCalled();
  expect(detectorReadiness()).toEqual({ state: 'off' });
});

it('does nothing without the native store (older dev client, Android, no LiDAR)', async () => {
  (requireOptionalNativeModule as jest.Mock).mockReturnValue({ startCapture: jest.fn() });
  await expect(syncDetectorModel(flagged)).resolves.toEqual({ state: 'off' });
  jest.replaceProperty(Platform, 'OS', 'android');
  await expect(syncDetectorModel(flagged)).resolves.toEqual({ state: 'off' });
  expect(GET).not.toHaveBeenCalled();
});

it.each([true, false])('never blocks capture while the model downloads (__DEV__=%s)', async (dev) => {
  const original = __DEV__;
  Object.defineProperty(globalThis, '__DEV__', { value: dev, configurable: true, writable: true });
  try {
    GET.mockReturnValue(ok(answer()));
    native.ensureDetectorModel.mockReturnValue(new Promise(() => {})); // never finishes
    const sync = syncDetectorModel(flagged);
    await new Promise((resolve) => setTimeout(resolve, 0));
    await expect(startCapture()).resolves.toEqual({ scan: { version: 2 }, rawScan: null });
    const options = native.startCapture.mock.calls[0]![1];
    expect(options).toMatchObject({ detector: 'ane', detectorVersion: 'm42' });
    expect(JSON.parse(options.detectorClasses)).toHaveLength(65);
    void sync;
  } finally {
    Object.defineProperty(globalThis, '__DEV__', { value: original, configurable: true, writable: true });
  }
});

it('passes no detector to capture when the flag is off', async () => {
  await syncDetectorModel({ ...flagged, features: [] });
  await startCapture();
  const options = native.startCapture.mock.calls[0]![1];
  expect(options).not.toHaveProperty('detector');
  expect(options).not.toHaveProperty('detectorClasses');
});

it('asks the endpoint once when the refresh of a stale answer fails', async () => {
  GET.mockReturnValue(ok(answer()));
  await syncDetectorModel(flagged);
  now += DETECTOR_ANSWER_REUSE_MS;
  status = { state: 'missing' };
  GET.mockClear();
  GET.mockReturnValue(apiError(429, 'TOO_MANY_REQUESTS'));
  await expect(syncDetectorModel(flagged)).resolves.toEqual({ state: 'pending', version: 'm42' });
  expect(GET).toHaveBeenCalledTimes(1);
  expect(native.clearDetectorModel).not.toHaveBeenCalled();
});

it('unsubscribing the session hook resets it, so a later install listens again', async () => {
  const first = installDetectorModelSessionClear();
  first();
  useSession.setState({ principal: principal('customer-2') });
  expect(native.clearDetectorModel).not.toHaveBeenCalled();
  const second = installDetectorModelSessionClear();
  expect(second).not.toBe(first);
  expect(installDetectorModelSessionClear()).toBe(second);
  first(); // A stale unsubscribe does not remove the new hook.
  useSession.setState({ principal: principal('customer-1') });
  expect(native.clearDetectorModel).toHaveBeenCalledTimes(1);
});

describe('M9-3c consent gates', () => {
  const withConsents = (consents: ReturnType<typeof granted>[], requirementOverride = {}) =>
    ({ ...flagged, consents, consentRequirements: { ...requirements, ...requirementOverride } }) as DetectorMe;
  it.each([
    ['no DETECTOR row', withConsents([])],
    ['a withdrawn DETECTOR row', withConsents([granted('DETECTOR', { withdrawnAt: '2026-11-14T11:00:00Z' })])],
    ['an outdated DETECTOR text', withConsents([granted('DETECTOR')], { DETECTOR: 2 })],
    ['a DETECTOR row without a version', withConsents([granted('DETECTOR', { textVersion: null })])],
    ['an API without consent requirements', { ...flagged, consentRequirements: undefined } as DetectorMe],
  ])('never downloads the model with %s and clears the cache', async (_label, me) => {
    status = { state: 'ready', version: 'm42' };
    await expect(syncDetectorModel(me)).resolves.toEqual({ state: 'off' });
    expect(GET).not.toHaveBeenCalled();
    expect(native.ensureDetectorModel).not.toHaveBeenCalled();
    expect(native.clearDetectorModel).toHaveBeenCalled();
  });
  it('downloads once the DETECTOR consent is current', async () => {
    GET.mockReturnValue(ok(answer()));
    await expect(syncDetectorModel(flagged)).resolves.toEqual({ state: 'ready', version: 'm42' });
  });
  it('clears the cached model when the server answers 403 DETECTOR_CONSENT_REQUIRED', async () => {
    status = { state: 'ready', version: 'm42' };
    GET.mockReturnValue(apiError(403, 'DETECTOR_CONSENT_REQUIRED'));
    await expect(syncDetectorModel(flagged)).resolves.toEqual({ state: 'off' });
    expect(native.clearDetectorModel).toHaveBeenCalled();
  });
  it('detector-only consent: no download, no endpoint call, the model is cleared, and the detector is not handed to native', async () => {
    const detectorOnly = withConsents([granted('DETECTOR')]);
    GET.mockReturnValue(ok(answer()));
    await expect(syncDetectorModel(detectorOnly)).resolves.toEqual({ state: 'off' });
    expect(GET).not.toHaveBeenCalled();
    expect(native.ensureDetectorModel).not.toHaveBeenCalled();
    expect(native.clearDetectorModel).toHaveBeenCalled();
    queryClient.setQueryData(['me'], detectorOnly);
    await startCapture();
    expect(native.startCapture.mock.calls[0]![1]).not.toHaveProperty('detector');
    expect(native.startCapture.mock.calls[0]![1]).not.toHaveProperty('surfaceCrops');
  });
  it('the download starts once OBJECT_PHOTOS joins DETECTOR, and stops again when the photos consent is withdrawn', async () => {
    GET.mockReturnValue(ok(answer()));
    await expect(syncDetectorModel(withConsents([granted('DETECTOR'), granted('OBJECT_PHOTOS')]))).resolves.toEqual({ state: 'ready', version: 'm42' });
    native.clearDetectorModel.mockClear();
    await expect(syncDetectorModel(withConsents([granted('DETECTOR'), granted('OBJECT_PHOTOS', { withdrawnAt: '2026-11-14T11:00:00Z' })]))).resolves.toEqual({ state: 'off' });
    expect(native.clearDetectorModel).toHaveBeenCalled();
  });
  it.each([true, false])('startCapture passes the detector only with a current consent read at call time (__DEV__=%s)', async (dev) => {
    const original = __DEV__;
    Object.defineProperty(globalThis, '__DEV__', { value: dev, configurable: true, writable: true });
    try {
      GET.mockReturnValue(ok(answer()));
      await syncDetectorModel(flagged); // readiness is now `ready` (process memory)
      expect(detectorReadiness().state).toBe('ready');
      // The cache says the consent was withdrawn since: readiness is stale, the detector must not run.
      queryClient.setQueryData(['me'], withConsents([granted('DETECTOR', { withdrawnAt: '2026-11-14T11:00:00Z' }), granted('OBJECT_PHOTOS')]));
      await startCapture(dev ? { detector: 'ane' } : undefined);
      expect(native.startCapture.mock.calls[0]![1]).not.toHaveProperty('detector');
      native.startCapture.mockClear();
      queryClient.setQueryData(['me'], withConsents([granted('DETECTOR'), granted('OBJECT_PHOTOS')], { DETECTOR: 2 }));
      await startCapture(dev ? { detector: 'ane' } : undefined);
      expect(native.startCapture.mock.calls[0]![1]).not.toHaveProperty('detector');
      native.startCapture.mockClear();
      queryClient.setQueryData(['me'], flagged);
      await startCapture();
      expect(native.startCapture.mock.calls[0]![1]).toMatchObject({ detector: 'ane' });
    } finally {
      Object.defineProperty(globalThis, '__DEV__', { value: original, configurable: true, writable: true });
    }
  });
  it('asks for lane thumbnails whenever the detector runs (it needs OBJECT_PHOTOS to run)', async () => {
    GET.mockReturnValue(ok(answer()));
    await syncDetectorModel(flagged);
    await startCapture();
    expect(native.startCapture.mock.calls[0]![1]).toMatchObject({ detector: 'ane', surfaceCrops: '1' });
  });
});
