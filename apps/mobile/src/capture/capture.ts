import { requireOptionalNativeModule } from 'expo';
import { Platform } from 'react-native';
import { capabilityClass } from '../capabilities';
import i18n from '../i18n';
import type { CaptureResult } from './types';

type RoomCaptureModule = {
  startCapture(labels: Record<string, string>): Promise<CaptureResult>;
};

/** Android, web and older dev clients retain the unsupported fallback. */
export async function startCapture(): Promise<CaptureResult> {
  const native =
    Platform.OS === 'ios' && capabilityClass === 'A'
      ? requireOptionalNativeModule<RoomCaptureModule>('KeyifCapabilities')
      : null;
  if (!native?.startCapture) {
    throw Object.assign(new Error('UNSUPPORTED'), { code: 'UNSUPPORTED' });
  }
  return native.startCapture({
    cancel: i18n.t('capture.native.cancel'),
    done: i18n.t('capture.native.done'),
    confirm: i18n.t('capture.native.confirm'),
    scanning: i18n.t('capture.native.scanning'),
    processing: i18n.t('capture.native.processing'),
    preview: i18n.t('capture.native.preview'),
  });
}

export function captureNativeErrorCode(error: unknown): string | undefined {
  return typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    typeof error.code === 'string'
    ? error.code
    : undefined;
}
