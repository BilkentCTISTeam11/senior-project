import AsyncStorage from '@react-native-async-storage/async-storage';
import { queryClient } from '../api/queryClient';
import { useSession } from '../auth/session';
import { clearDetectorModel } from '../capture/detectorState';
import { purgeCropsWithoutConsent, purgeLocalForWithdrawal, schedulePurgeCropsWithoutConsent, sweepDetectorData, withdrawalCutoff } from '../capture/detectorConsentPurge';
import * as homeCaptureControl from '../capture/homeCaptureControl';
import { deleteObjectCrops } from '../capture/objectCrops';
import { stripRoomScansDetector } from '../capture/rawScans';
import { markTakenBack } from '../capture/withdrawalMarks';

jest.mock('../capture/objectCrops', () => ({ deleteObjectCrops: jest.fn() }));
jest.mock('../capture/rawScans', () => ({ stripRoomScansDetector: jest.fn() }));
jest.mock('../capture/homeCaptureControl', () => ({ purgeHomeCaptures: jest.fn(), stripHomeDetector: jest.fn() }));
jest.mock('../capture/detectorState', () => ({ clearDetectorModel: jest.fn(), isScanRunning: jest.fn(), isWithdrawalInFlight: jest.fn() }));

const requirements = { CAPTURE: 4, DETECTOR: 1, OBJECT_PHOTOS: 1, OBJECT_PHOTOS_GEN: 1, TRAINING: 1 };
const row = (type: string, extra: Record<string, unknown> = {}) => ({ type, grantedAt: '2026-11-10T10:00:00Z', withdrawnAt: null, textVersion: 1, ...extra });
const me = (consents: unknown[], features = ['ROOM_DETECTOR']) => ({ features, entitlements: { captureEnabled: true }, consents, consentRequirements: requirements }) as never;
const WITHDRAWN = '2026-11-12T10:00:00Z';
const withdrawnMs = Date.parse(WITHDRAWN);
const detectorWithdrawn = [row('DETECTOR', { withdrawnAt: WITHDRAWN }), row('OBJECT_PHOTOS', { withdrawnAt: WITHDRAWN })];

const principal = (id: string) => ({ id, email: `${id}@test.local`, role: 'END_USER' as const });
beforeEach(async () => {
  jest.clearAllMocks();
  await AsyncStorage.clear();
  const { isScanRunning } = jest.requireMock('../capture/detectorState') as { isScanRunning: jest.Mock };
  isScanRunning.mockReturnValue(false);
  (jest.requireMock('../capture/detectorState') as { isWithdrawalInFlight: jest.Mock }).isWithdrawalInFlight.mockReturnValue(false);
  [deleteObjectCrops, stripRoomScansDetector, clearDetectorModel, homeCaptureControl.stripHomeDetector].forEach((fn) => (fn as jest.Mock).mockResolvedValue(undefined));
  // A sign-in resets the in-memory sweep marks, as at a real launch.
  useSession.setState({ status: 'authenticated', principal: principal('x') });
  useSession.setState({ status: 'authenticated', principal: principal('owner') });
});

describe('in-app withdrawal purge (phone column of the spec table)', () => {
  it('GEN removes nothing locally', async () => {
    expect(await purgeLocalForWithdrawal('owner', 'OBJECT_PHOTOS_GEN')).toBe(true);
    expect(deleteObjectCrops).not.toHaveBeenCalled();
  });
  it('OBJECT_PHOTOS removes the crop folders and the model (the detector runs only with the photos consent), never the raw scans', async () => {
    await purgeLocalForWithdrawal('owner', 'OBJECT_PHOTOS');
    expect(deleteObjectCrops).toHaveBeenCalledWith('owner');
    expect(clearDetectorModel).toHaveBeenCalled();
    expect(stripRoomScansDetector).not.toHaveBeenCalled();
  });
  it('DETECTOR also clears the model and strips the detector data from the raw scans (never deleting them) and from the pending home scans (their detected items; the scans stay)', async () => {
    await purgeLocalForWithdrawal('owner', 'DETECTOR');
    expect(deleteObjectCrops).toHaveBeenCalledWith('owner');
    expect(clearDetectorModel).toHaveBeenCalled();
    expect(stripRoomScansDetector).toHaveBeenCalledWith('owner', expect.any(Number));
    expect(homeCaptureControl.stripHomeDetector).toHaveBeenCalledWith('owner', (stripRoomScansDetector as jest.Mock).mock.calls[0]![1]);
    expect(homeCaptureControl.purgeHomeCaptures).not.toHaveBeenCalled();
  });
  it('OBJECT_PHOTOS and GEN never touch the home scans', async () => {
    await purgeLocalForWithdrawal('owner', 'OBJECT_PHOTOS');
    await purgeLocalForWithdrawal('owner', 'OBJECT_PHOTOS_GEN');
    expect(homeCaptureControl.stripHomeDetector).not.toHaveBeenCalled();
  });
  it('a failed home strip reports false (the caller retries) without throwing', async () => {
    (homeCaptureControl.stripHomeDetector as jest.Mock).mockRejectedValue(new Error('STORAGE_FAILED'));
    expect(await purgeLocalForWithdrawal('owner', 'DETECTOR')).toBe(false);
  });
  it('reports a failed job as false without throwing', async () => {
    (stripRoomScansDetector as jest.Mock).mockRejectedValue(new Error('disk'));
    expect(await purgeLocalForWithdrawal('owner', 'DETECTOR')).toBe(false);
  });
});

describe('crops without OBJECT_PHOTOS', () => {
  it('deletes the sidecars of a flagged account without a current OBJECT_PHOTOS', async () => {
    queryClient.setQueryData(['me'], me([row('DETECTOR')]));
    await purgeCropsWithoutConsent('owner');
    expect(deleteObjectCrops).toHaveBeenCalledWith('owner');
  });
  it('keeps them with the consent, for an unflagged account, another owner, or while a scan runs', async () => {
    queryClient.setQueryData(['me'], me([row('DETECTOR'), row('OBJECT_PHOTOS')]));
    await purgeCropsWithoutConsent('owner');
    queryClient.setQueryData(['me'], me([], []));
    await purgeCropsWithoutConsent('owner');
    queryClient.setQueryData(['me'], me([row('DETECTOR')]));
    await purgeCropsWithoutConsent('someone-else');
    (jest.requireMock('../capture/detectorState') as { isScanRunning: jest.Mock }).isScanRunning.mockReturnValue(true);
    await purgeCropsWithoutConsent('owner');
    expect(deleteObjectCrops).not.toHaveBeenCalled();
  });
  it('after a scan it retries at 5, 20 and 60 s (the sidecar commits late; never at 0 s)', () => {
    jest.useFakeTimers();
    queryClient.setQueryData(['me'], me([row('DETECTOR')]));
    schedulePurgeCropsWithoutConsent('owner');
    expect(deleteObjectCrops).not.toHaveBeenCalled();
    jest.advanceTimersByTime(5_000);
    expect(deleteObjectCrops).toHaveBeenCalledTimes(1);
    jest.advanceTimersByTime(55_000);
    expect(deleteObjectCrops).toHaveBeenCalledTimes(3);
    jest.useRealTimers();
  });
});

describe('/me-driven sweep', () => {
  it('does nothing for an account that never held a DETECTOR row, or when everything is granted', async () => {
    await sweepDetectorData(me([], []), 'owner');
    await sweepDetectorData(me([row('DETECTOR'), row('OBJECT_PHOTOS')]), 'owner');
    expect(clearDetectorModel).not.toHaveBeenCalled();
    expect(deleteObjectCrops).not.toHaveBeenCalled();
    expect(stripRoomScansDetector).not.toHaveBeenCalled();
  });
  it('a DETECTOR withdrawn elsewhere clears the model and crops and removes the scans made before it (with the skew margin), once', async () => {
    await sweepDetectorData(me(detectorWithdrawn), 'owner');
    expect(clearDetectorModel).toHaveBeenCalledTimes(1);
    expect(deleteObjectCrops).toHaveBeenCalledWith('owner');
    expect(stripRoomScansDetector).toHaveBeenCalledWith('owner', withdrawnMs + 5 * 60 * 1000);
    expect(homeCaptureControl.purgeHomeCaptures).not.toHaveBeenCalled();
    await sweepDetectorData(me(detectorWithdrawn), 'owner');
    expect(stripRoomScansDetector).toHaveBeenCalledTimes(1);
  });
  it('M9-2: the same cutoff strips the pending home scans once per withdrawal, with the raw scans', async () => {
    await sweepDetectorData(me(detectorWithdrawn), 'owner');
    expect(homeCaptureControl.stripHomeDetector).toHaveBeenCalledTimes(1);
    expect(homeCaptureControl.stripHomeDetector).toHaveBeenCalledWith('owner', withdrawnMs + 5 * 60 * 1000);
    await sweepDetectorData(me(detectorWithdrawn), 'owner');
    expect(homeCaptureControl.stripHomeDetector).toHaveBeenCalledTimes(1);
  });
  it('M9-2: never strips home scans for a person who never withdrew', async () => {
    await sweepDetectorData(me([]), 'owner');
    await sweepDetectorData(me([row('DETECTOR'), row('OBJECT_PHOTOS')]), 'owner');
    expect(homeCaptureControl.stripHomeDetector).not.toHaveBeenCalled();
  });
  it('M9-2: is skipped while a home scan runs and runs again when it ends (the marker is not written meanwhile)', async () => {
    const { isScanRunning } = jest.requireMock('../capture/detectorState') as { isScanRunning: jest.Mock };
    isScanRunning.mockReturnValue(true);
    await sweepDetectorData(me(detectorWithdrawn), 'owner');
    expect(homeCaptureControl.stripHomeDetector).not.toHaveBeenCalled();
    expect(await AsyncStorage.getItem('keyif.detectorSweep.owner')).toBeNull();
    isScanRunning.mockReturnValue(false);
    await sweepDetectorData(me(detectorWithdrawn), 'owner');
    expect(homeCaptureControl.stripHomeDetector).toHaveBeenCalledTimes(1);
    expect(await AsyncStorage.getItem('keyif.detectorSweep.owner')).toBe(String(withdrawnMs));
  });
  it('M9-2: a failed home strip is retried at the next sweep and leaves no marker', async () => {
    (homeCaptureControl.stripHomeDetector as jest.Mock).mockRejectedValueOnce(new Error('STORAGE_FAILED'));
    await sweepDetectorData(me(detectorWithdrawn), 'owner');
    expect(await AsyncStorage.getItem('keyif.detectorSweep.owner')).toBeNull();
    await sweepDetectorData(me(detectorWithdrawn), 'owner');
    expect(homeCaptureControl.stripHomeDetector).toHaveBeenCalledTimes(2);
    expect(await AsyncStorage.getItem('keyif.detectorSweep.owner')).toBe(String(withdrawnMs));
  });
  it('remembers a purged withdrawal across launches (persisted marker), but purges a newer one', async () => {
    await sweepDetectorData(me(detectorWithdrawn), 'owner');
    useSession.setState({ principal: principal('x') });
    useSession.setState({ principal: principal('owner') }); // a new launch: the in-memory marks are gone
    await sweepDetectorData(me(detectorWithdrawn), 'owner');
    expect(stripRoomScansDetector).toHaveBeenCalledTimes(1);
    await sweepDetectorData(me([row('DETECTOR', { withdrawnAt: '2026-11-13T10:00:00Z' })]), 'owner');
    expect(stripRoomScansDetector).toHaveBeenCalledTimes(2);
  });
  it('still purges after a re-grant on another device, but never scans made under the new consent', async () => {
    const regrant = '2026-11-12T10:00:30Z';
    const rows = [...detectorWithdrawn, row('DETECTOR', { grantedAt: regrant }), row('OBJECT_PHOTOS', { grantedAt: regrant })];
    await sweepDetectorData(me(rows), 'owner');
    expect(stripRoomScansDetector).toHaveBeenCalledWith('owner', Date.parse(regrant));
    expect(clearDetectorModel).not.toHaveBeenCalled(); // DETECTOR and OBJECT_PHOTOS are current again
    expect(withdrawalCutoff(me(rows), withdrawnMs)).toBe(Date.parse(regrant));
  });
  it('never deletes scans for a person who never withdrew; it only clears the model and the crops', async () => {
    await sweepDetectorData(me([]), 'owner');
    expect(clearDetectorModel).toHaveBeenCalled();
    expect(deleteObjectCrops).toHaveBeenCalled();
    expect(stripRoomScansDetector).not.toHaveBeenCalled();
  });
  it('a person who withdrew and then lost the flag still gets the purge T5 promised', async () => {
    await sweepDetectorData(me(detectorWithdrawn, []), 'owner');
    expect(clearDetectorModel).toHaveBeenCalled();
    expect(deleteObjectCrops).toHaveBeenCalledWith('owner');
    expect(stripRoomScansDetector).toHaveBeenCalledTimes(1);
  });
  it('waits while a withdrawal is between its cache mark and the API answer (the mark is provisional)', async () => {
    const { isWithdrawalInFlight } = jest.requireMock('../capture/detectorState') as { isWithdrawalInFlight: jest.Mock };
    isWithdrawalInFlight.mockReturnValue(true);
    await sweepDetectorData(me(detectorWithdrawn), 'owner');
    expect(stripRoomScansDetector).not.toHaveBeenCalled();
    expect(clearDetectorModel).not.toHaveBeenCalled();
  });
  it('purges again when the same state shape returns after an all-granted state', async () => {
    const photosWithdrawn = me([row('DETECTOR'), row('OBJECT_PHOTOS', { withdrawnAt: WITHDRAWN })]);
    await sweepDetectorData(photosWithdrawn, 'owner');
    await sweepDetectorData(me([row('DETECTOR'), row('OBJECT_PHOTOS')]), 'owner');
    await sweepDetectorData(photosWithdrawn, 'owner');
    expect(deleteObjectCrops).toHaveBeenCalledTimes(2);
  });
  it('is skipped while a scan runs and retried after a failure', async () => {
    const { isScanRunning } = jest.requireMock('../capture/detectorState') as { isScanRunning: jest.Mock };
    isScanRunning.mockReturnValue(true);
    await sweepDetectorData(me(detectorWithdrawn), 'owner');
    expect(stripRoomScansDetector).not.toHaveBeenCalled();
    isScanRunning.mockReturnValue(false);
    (stripRoomScansDetector as jest.Mock).mockRejectedValueOnce(new Error('disk'));
    await sweepDetectorData(me(detectorWithdrawn), 'owner');
    await sweepDetectorData(me(detectorWithdrawn), 'owner');
    expect(stripRoomScansDetector).toHaveBeenCalledTimes(2);
    expect(await AsyncStorage.getItem('keyif.detectorSweep.owner')).toBe(String(withdrawnMs));
  });
});

describe('the detector needs DETECTOR and OBJECT_PHOTOS (owner decision 2026-11-14)', () => {
  it('a DETECTOR-only account keeps no model (it would never run); the crops go too', async () => {
    await sweepDetectorData(me([row('DETECTOR')]), 'owner');
    expect(clearDetectorModel).toHaveBeenCalled();
    expect(deleteObjectCrops).toHaveBeenCalledWith('owner');
    expect(stripRoomScansDetector).not.toHaveBeenCalled();
  });
  it('both current: nothing is removed', async () => {
    await sweepDetectorData(me([row('DETECTOR'), row('OBJECT_PHOTOS')]), 'owner');
    expect(clearDetectorModel).not.toHaveBeenCalled();
    expect(deleteObjectCrops).not.toHaveBeenCalled();
  });
});

describe('a failed withdrawal never purges (privacy review of the C3 fix)', () => {
  const inFlight = () => (jest.requireMock('../capture/detectorState') as { isWithdrawalInFlight: jest.Mock }).isWithdrawalInFlight;
  it('the post-scan crop clean-up waits while a withdrawal is in flight (its provisional mark reads as "no consent")', async () => {
    queryClient.setQueryData(['me'], me([row('DETECTOR'), row('OBJECT_PHOTOS', { withdrawnAt: '2026-11-15T10:00:00Z' })]));
    inFlight().mockReturnValue(true);
    await purgeCropsWithoutConsent('owner');
    expect(deleteObjectCrops).not.toHaveBeenCalled();
    inFlight().mockReturnValue(false);
    await purgeCropsWithoutConsent('owner');
    expect(deleteObjectCrops).toHaveBeenCalledWith('owner');
    queryClient.clear();
  });
  it('a `/me` captured with a provisional mark that was taken back since reads as active: the sweep removes nothing', async () => {
    const at = '2026-11-15T10:05:00.000Z';
    await sweepDetectorData(me([row('DETECTOR', { withdrawnAt: at }), row('OBJECT_PHOTOS', { withdrawnAt: at })]), 'owner'); // still provisional: a real withdrawal
    jest.clearAllMocks();
    useSession.setState({ status: 'authenticated', principal: principal('x') });
    useSession.setState({ status: 'authenticated', principal: principal('owner') });
    markTakenBack(at);
    await sweepDetectorData(me([row('DETECTOR', { withdrawnAt: at }), row('OBJECT_PHOTOS', { withdrawnAt: at })]), 'owner');
    expect(deleteObjectCrops).not.toHaveBeenCalled();
    expect(stripRoomScansDetector).not.toHaveBeenCalled();
    expect(clearDetectorModel).not.toHaveBeenCalled();
  });
});
