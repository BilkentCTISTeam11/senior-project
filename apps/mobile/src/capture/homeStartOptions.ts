import i18n from '../i18n';
import { detectorStartOptions, MARK_LABEL_KEYS, type DetectorStartNative } from './detectorStartOptions';
import type { ConsentMe } from './detectorConsent';
import type { DetectorReadiness } from './detectorState';
import { markKeysJSON } from './markDefaults';

/** The optional detector and mark keys of `startHomeCapture` (M9-2 §5.3); every key is a string and absent when the detector does not run. */
export type HomeDetectorOptions = DetectorStartNative & { markKeys?: string };

export interface HomeDetectorPlan {
  /** Detector mode of this scan; undefined = today's home scan (no tap, no marks). */
  mode?: DetectorStartNative['detector'];
  /** Native option keys to merge into the `startHomeCapture` options: empty without a mode. */
  options: HomeDetectorOptions;
  /** The mark-flow labels, merged into the home labels by `startHomeCapture`: empty without a mode. */
  markLabels: Record<string, string>;
}

/** Today's home scan: no detector, mark or label keys. */
export const NO_HOME_DETECTOR: HomeDetectorPlan = Object.freeze({ options: {}, markLabels: {} });

/**
 * M9-2 D4/D8/H2: what the home scan sends for the on-device detector and the "Eşya ekle" mark flow. Pure apart from reading the labels.
 *
 * The mode comes from the account flag, the DETECTOR + OBJECT_PHOTOS consents and the model readiness only (`detectorStartOptions`): the
 * single-room DEBUG detector switch is never passed in, so an unflagged developer account never gets a home detector (H2). `enabled` is the
 * development-only home toggle of the measurement round (D7): `false` omits every detector, mark and label key and touches no data.
 * Owner Q3 (b): there is no `__DEV__` gate here, the home detector runs in any build where the home capture itself is on.
 */
export function homeDetectorPlan(me: ConsentMe | undefined, readiness: DetectorReadiness, options: { language: 'tr' | 'en'; enabled?: boolean }): HomeDetectorPlan {
  if (options.enabled === false) return NO_HOME_DETECTOR;
  const { native, mode } = detectorStartOptions(me, readiness, { language: options.language });
  if (!mode) return NO_HOME_DETECTOR;
  return {
    mode,
    options: { ...native, markKeys: markKeysJSON(options.language) },
    // `cancel` is not listed: the home scan's own label of that name is sent already and the host keeps it.
    markLabels: Object.fromEntries(MARK_LABEL_KEYS.map((key) => [key, i18n.t(`capture.native.${key}`)])),
  };
}
