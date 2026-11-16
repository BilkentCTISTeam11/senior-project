import { ApiError, unwrap, type ApiPaths, type Me } from '@keyif/api-client';
import { client } from '../api/client';
import { useSession } from '../auth/session';
import { consentCurrent } from './detectorConsent';
import {
  clearDetectorModel, detectorGeneration, detectorModelNative, detectorReadiness, setDetectorReadiness,
  type DetectorModelModule, type DetectorModelStatus, type DetectorReadiness,
} from './detectorState';

type DetectorModelAnswer =
  ApiPaths['/api/v1/capture/detector-model']['get']['responses'][200]['content']['application/json'];
/** `features` is optional here on purpose: an older API without it means the detector is off. */
export type DetectorMe = Pick<Me, 'entitlements'> & Partial<Pick<Me, 'consents' | 'consentRequirements'>> & { features?: readonly string[] };

/** An endpoint answer may stand in for a new call this long; a download always asks for a fresh link. */
export const DETECTOR_ANSWER_REUSE_MS = 10 * 60 * 1000;
/**
 * Capability marker (M9-1g): this build applies the registry's `computeUnits`. The server answers DETECTOR_NONE to a build without
 * it when the active model needs a specific setting; that is the "none" path below (the cache is cleared), same as no model.
 */
export const DETECTOR_CAPS = 'computeUnits';
const OFF: DetectorReadiness = { state: 'off' };

// Both are valid only for the generation they were made in; clearDetectorModel() bumps it.
let answer: { owner: string; generation: number; value: DetectorModelAnswer; fetchedAt: number } | null = null;
let flight: { owner: string; generation: number; promise: Promise<DetectorReadiness> } | null = null;

async function fetchAnswer(): Promise<DetectorModelAnswer | 'disabled' | 'unavailable'> {
  try {
    return await unwrap<DetectorModelAnswer>(client.GET('/api/v1/capture/detector-model', { params: { query: { caps: DETECTOR_CAPS } } }));
  } catch (error) {
    if (error instanceof ApiError && ((error.statusCode === 404 && (error.code === 'DETECTOR_DISABLED' || error.code === 'DETECTOR_NONE')) ||
      // M9-3c: the server refuses the download without a current DETECTOR consent; the cached model goes too.
      (error.statusCode === 403 && error.code === 'DETECTOR_CONSENT_REQUIRED'))) return 'disabled';
    // Network errors, 429 and anything else keep the cache: the answer is unknown, not negative.
    return 'unavailable';
  }
}

async function prepare(module: DetectorModelModule, owner: string, run: number): Promise<DetectorReadiness> {
  // A sign-out, account switch or clear while awaiting makes every later step a no-op.
  const current = () => run === detectorGeneration() && useSession.getState().principal?.id === owner;
  const settle = (next: DetectorReadiness) => {
    if (!current()) return OFF;
    setDetectorReadiness(next);
    return next;
  };
  const disable = async () => {
    if (current()) await clearDetectorModel();
    return OFF;
  };
  let known = answer?.owner === owner && answer.generation === run ? answer : null;
  let fresh: DetectorModelAnswer | null = null;
  const refetch = async () => {
    const result = await fetchAnswer();
    if (typeof result === 'string') return result;
    if (!current()) return 'unavailable';
    known = answer = { owner, generation: run, value: result, fetchedAt: Date.now() };
    fresh = result;
    // A capture started during the download pins this version, so an older cached model is not used meanwhile.
    const before = detectorReadiness();
    if (before.state !== 'ready' || before.version !== result.version) setDetectorReadiness({ state: 'pending', version: result.version });
    return null;
  };
  if (detectorReadiness().state === 'off') setDetectorReadiness({ state: 'pending', ...(known ? { version: known.value.version } : {}) });
  // One endpoint call per sync: a stale answer whose refresh failed is not asked for again below.
  let refetchFailed = false;
  if (!known || Date.now() - known.fetchedAt >= DETECTOR_ANSWER_REUSE_MS) {
    const failure = await refetch();
    if (failure === 'disabled') return disable();
    refetchFailed = failure !== null;
  }
  if (!fresh) {
    // Reused answer or no answer: native status decides; a ready cache needs no endpoint call.
    const status = await module.detectorModelStatus().catch(() => null);
    if (!current()) return OFF;
    const version = known?.value.version;
    if (status?.state === 'ready' && (version === undefined || status.version === version)) {
      return settle({ state: 'ready', ...(status.version ? { version: status.version } : {}) });
    }
    if (!known) return settle({ state: 'pending' });
    if (refetchFailed) return settle({ state: 'pending', version: known.value.version });
    // A reused answer only names the current version; a download always uses a link fetched for it.
    const failure = await refetch();
    if (failure === 'disabled') return disable();
    if (failure || !fresh) return settle({ state: 'pending', version: known.value.version });
  }
  // With a fresh answer, ensure always runs: on a cache hit native re-checks the pin and pre-warms once per launch.
  const { version: target, sha256, bytes, classOrderSha256, computeUnits, url }: DetectorModelAnswer = fresh;
  const ensured = await module.ensureDetectorModel({ version: target, sha256, bytes, classOrderSha256, ...(computeUnits ? { computeUnits } : {}), url })
    .catch((): DetectorModelStatus => ({ state: 'error' }));
  return settle({ state: ensured.state === 'ready' && ensured.version === target ? 'ready' : 'pending', version: target });
}

/**
 * Runs when the capture start screen opens (and when `/me` refreshes, unless a capture is running). `/me.features` and the
 * DETECTOR + OBJECT_PHOTOS consents (M9-3c) are checked every time; the endpoint answer is reused for 10 minutes. Never throws and never blocks a capture.
 */
export async function syncDetectorModel(me: DetectorMe | undefined): Promise<DetectorReadiness> {
  const module = detectorModelNative();
  const owner = useSession.getState().principal?.id;
  if (!module || !owner) return OFF;
  // M9-3c: the detector runs only with DETECTOR **and** OBJECT_PHOTOS current (owner decision 2026-11-14), so the weights are downloaded
  // only once both are (`consentCurrent` walks the chain) and removed when either is withdrawn or outdated.
  if (!me?.features?.includes('ROOM_DETECTOR') || !me.entitlements.captureEnabled || !consentCurrent(me, 'OBJECT_PHOTOS')) {
    await clearDetectorModel();
    return OFF;
  }
  const run = detectorGeneration();
  if (flight?.owner === owner && flight.generation === run) return flight.promise;
  const promise = prepare(module, owner, run).catch(() => detectorReadiness());
  const entry = { owner, generation: run, promise };
  flight = entry;
  void promise.finally(() => {
    if (flight === entry) flight = null;
  });
  return promise;
}
