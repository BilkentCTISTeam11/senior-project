import { requireOptionalNativeModule } from 'expo';
import type { Me } from '@keyif/api-client';
import { Platform } from 'react-native';
import { queryClient } from '../api/queryClient';
import { capabilityClass } from '../capabilities';
import { useSession } from '../auth/session';
import i18n from '../i18n';
import type { CaptureProbeSetup, CaptureResult } from './types';
import { detectorClassesJSON, detectorKeyLimitsJSON, type DetectorMode } from './detectorClasses';
import { consentCurrent, detectorAccountFlagged } from './detectorConsent';
import { detectorReadiness, scanEnded, scanStarted } from './detectorState';
import { markKeysJSON } from './markDefaults';
import type { RawScanRecord } from './rawScans';
import { objectPhotosGranted } from './surfaceLane';

export interface CaptureScan {
  scan: CaptureResult;
  rawScan: RawScanRecord | null;
}

export interface CaptureOptions { probe?: CaptureProbeSetup; detector?: DetectorMode }

type RoomCaptureModule = {
  startCapture(
    labels: Record<string, string>,
    options?: { ownerKey: string; probe?: CaptureProbeSetup; detector?: DetectorMode; detectorClasses?: string; detectorKeyLimits?: string; detectorVersion?: string; surfaceCrops?: '1'; markKeys: string },
  ): Promise<CaptureResult | { result: CaptureResult; rawScan: RawScanRecord | null }>;
  listRoomScans?: unknown;
};

/** Android, web and older dev clients retain the unsupported fallback. */
export async function startCapture(options: CaptureOptions = {}): Promise<CaptureScan> {
  const ownerKey = useSession.getState().principal?.id;
  if (!ownerKey) throw Object.assign(new Error('UNSUPPORTED'), { code: 'UNSUPPORTED' });
  const native =
    Platform.OS === 'ios' && capabilityClass === 'A'
      ? requireOptionalNativeModule<RoomCaptureModule>('KeyifCapabilities')
      : null;
  if (!native?.startCapture) {
    throw Object.assign(new Error('UNSUPPORTED'), { code: 'UNSUPPORTED' });
  }
  const labels = {
    ...(__DEV__ && options.detector && options.detector !== 'off' ? { detectorStatus: i18n.t('capture.detector.status') } : {}),
    cancel: i18n.t('capture.native.cancel'),
    done: i18n.t('capture.native.done'),
    confirm: i18n.t('capture.native.confirm'),
    scanning: i18n.t('capture.native.scanning'),
    processing: i18n.t('capture.native.processing'),
    preview: i18n.t('capture.native.preview'),
    ...Object.fromEntries(['addItem', 'searchItems', 'markPrompt', 'markCentre', 'markAdded', 'markMiss', 'markSteady', 'markLimit', 'markAnchor', 'undo', 'surfaceWall', 'surfaceFloor', 'surfaceCeiling', 'surfaceSurface'].map((key) => [key, i18n.t(`capture.native.${key}`)])),
  };
  // Expo rejects extra arguments on old clients, so feature-detect before calling.
  // The flagged-account detector (Release too) runs on the Neural Engine with the downloaded model; the DEBUG
  // switch can still force a mode. A missing model never blocks the scan: native logs MODEL_MISSING instead.
  const readiness = detectorReadiness();
  // M9-3c: the detector runs only with a current DETECTOR **and** OBJECT_PHOTOS consent (owner decision 2026-11-14: native records crops
  // whenever the detector runs and cannot be told not to yet, so a detector-only consent means no detector run until a native
  // `crops:false` option separates them). Read from the `/me` cache now (readiness is process memory and can be a stale `ready`).
  // The debug switch cannot bypass it for a flagged account; an unflagged developer account has no consent flow.
  const cachedMe = queryClient.getQueryData<Me>(['me']);
  const consented = consentCurrent(cachedMe, 'OBJECT_PHOTOS');
  const devMode = __DEV__ && options.detector && options.detector !== 'off' && (consented || !detectorAccountFlagged(cachedMe)) ? options.detector : undefined;
  const mode = devMode ?? (readiness.state !== 'off' && consented ? 'ane' : undefined);
  const detectorOptions: { detector?: DetectorMode; detectorClasses?: string; detectorKeyLimits?: string; detectorVersion?: string } = mode
    ? {
        detector: mode,
        detectorClasses: detectorClassesJSON(i18n.language.startsWith('tr') ? 'tr' : 'en'),
        detectorKeyLimits: detectorKeyLimitsJSON(),
        ...(readiness.state !== 'off' && readiness.version ? { detectorVersion: readiness.version } : {}),
      }
    : {};
  // M9-1f: lane thumbnails only with the detector on and OBJECT_PHOTOS current; absent means native records none.
  const surfaceOptions: { surfaceCrops?: '1' } = mode && objectPhotosGranted(cachedMe) ? { surfaceCrops: '1' } : {};
  const nativeOptions = { ownerKey, ...detectorOptions, ...surfaceOptions, markKeys: markKeysJSON(i18n.language.startsWith('tr') ? 'tr' : 'en'), ...(__DEV__ && options.probe ? { probe: options.probe } : {}) };
  scanStarted();
  let result: Awaited<ReturnType<RoomCaptureModule['startCapture']>>;
  try {
    result = native.listRoomScans
      ? await native.startCapture(labels, nativeOptions)
      : await native.startCapture(labels);
  } finally {
    scanEnded();
    // M9-3c: native records object crops whenever the detector runs; without OBJECT_PHOTOS they are removed again (twice: the sidecar
    // commits behind the encoder queues, after the scan result). A cancelled scan can leave some too.
    // Loaded lazily: the purge pulls in the raw-scan and home-capture modules, which a scan start does not otherwise need.
    if (mode) void import('./detectorConsentPurge').then((purge) => purge.schedulePurgeCropsWithoutConsent(ownerKey)).catch(() => {});
  }
  return 'version' in result
    ? { scan: result, rawScan: null }
    : { scan: result.result, rawScan: result.rawScan };
}

export function captureNativeErrorCode(error: unknown): string | undefined {
  return typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    typeof error.code === 'string'
    ? error.code
    : undefined;
}
