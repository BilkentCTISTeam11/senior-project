import { requireOptionalNativeModule } from 'expo';
import { Platform } from 'react-native';
import { capabilityClass } from '../capabilities';
import { useSession } from '../auth/session';
import i18n from '../i18n';
import type { CaptureProbeSetup, CaptureResult } from './types';
import type { RawScanRecord } from './rawScans';

export interface CaptureScan {
  scan: CaptureResult;
  rawScan: RawScanRecord | null;
}

export interface CaptureOptions { probe?: CaptureProbeSetup }

type RoomCaptureModule = {
  startCapture(
    labels: Record<string, string>,
    options?: { ownerKey: string; probe?: CaptureProbeSetup },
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
    cancel: i18n.t('capture.native.cancel'),
    done: i18n.t('capture.native.done'),
    confirm: i18n.t('capture.native.confirm'),
    scanning: i18n.t('capture.native.scanning'),
    processing: i18n.t('capture.native.processing'),
    preview: i18n.t('capture.native.preview'),
  };
  // Expo rejects extra arguments on old clients, so feature-detect before calling.
  const nativeOptions = { ownerKey, ...(__DEV__ && options.probe ? { probe: options.probe } : {}) };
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
