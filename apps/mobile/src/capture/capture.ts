import { requireOptionalNativeModule } from 'expo';
import type { Me } from '@keyif/api-client';
import { Platform } from 'react-native';
import { queryClient } from '../api/queryClient';
import { capabilityClass } from '../capabilities';
import { useSession } from '../auth/session';
import i18n from '../i18n';
import type { CaptureProbeSetup, CaptureResult } from './types';
import { detectorClassesJSON, detectorKeyLimitsJSON, type DetectorMode } from './detectorClasses';
import { detectorReadiness } from './detectorState';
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
  const devMode = __DEV__ && options.detector && options.detector !== 'off' ? options.detector : undefined;
  const mode = devMode ?? (readiness.state !== 'off' ? 'ane' : undefined);
  const detectorOptions: { detector?: DetectorMode; detectorClasses?: string; detectorKeyLimits?: string; detectorVersion?: string } = mode
    ? {
        detector: mode,
        detectorClasses: detectorClassesJSON(i18n.language.startsWith('tr') ? 'tr' : 'en'),
        detectorKeyLimits: detectorKeyLimitsJSON(),
        ...(readiness.state !== 'off' && readiness.version ? { detectorVersion: readiness.version } : {}),
      }
    : {};
  // M9-1f: lane thumbnails only with the detector on and OBJECT_PHOTOS current; absent means native records none.
  const surfaceOptions: { surfaceCrops?: '1' } = mode && objectPhotosGranted(queryClient.getQueryData<Me>(['me'])) ? { surfaceCrops: '1' } : {};
  const nativeOptions = { ownerKey, ...detectorOptions, ...surfaceOptions, markKeys: markKeysJSON(i18n.language.startsWith('tr') ? 'tr' : 'en'), ...(__DEV__ && options.probe ? { probe: options.probe } : {}) };
  const result = native.listRoomScans
    ? await native.startCapture(labels, nativeOptions)
    : await native.startCapture(labels);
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
