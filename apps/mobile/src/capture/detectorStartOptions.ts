import { detectorClassesJSON, detectorKeyLimitsJSON, type DetectorMode } from './detectorClasses';
import { consentCurrent, detectorAccountFlagged, type ConsentMe } from './detectorConsent';
import type { DetectorReadiness } from './detectorState';

/**
 * The `capture.native.*` labels of the native mark flow ("Eşya ekle", picker, centre, undo, surfaces), shared by the single-room scan and the home
 * scan. The home scan's checked-in list of the keys its native mark flow reads is `modules/capabilities/tests/home-mark-labels.txt`.
 */
export const MARK_LABEL_KEYS = ['addItem', 'searchItems', 'markPrompt', 'markCentre', 'markAdded', 'markMiss', 'markSteady', 'markLimit', 'markAnchor', 'undo', 'surfaceWall', 'surfaceFloor', 'surfaceCeiling', 'surfaceSurface'] as const;

/** The detector keys of a native scan start (`[String: String]` on the native side: a key is omitted, never `undefined`). */
export interface DetectorStartNative {
  detector?: DetectorMode;
  detectorClasses?: string;
  detectorKeyLimits?: string;
  detectorVersion?: string;
}

/**
 * The one place that decides whether the on-device detector runs and with which model, classes and limits (M9-2 §6.1). Pure.
 * The single-room scan (`capture.ts`) and the home scan share it.
 *
 * M9-3c: the detector runs only with a current DETECTOR **and** OBJECT_PHOTOS consent (`consentCurrent` implies the flagged account and the
 * prerequisite chain) and a model that is not `off`. `me` is the `/me` cache, readiness is process memory.
 *
 * `devMode` is the DEBUG detector switch of the single-room screen. It only counts in a development build, and only for an account that
 * either holds the consents or is not flagged at all (an unflagged developer account has no consent flow); the switch can never bypass the
 * consents of a flagged account. The home scan never passes it (M9-2 H2): its mode comes from flag, consents and readiness only.
 */
export function detectorStartOptions(
  me: ConsentMe | undefined,
  readiness: DetectorReadiness,
  options: { devMode?: DetectorMode; language: 'tr' | 'en' },
): { native: DetectorStartNative; mode?: DetectorMode } {
  const consented = consentCurrent(me, 'OBJECT_PHOTOS');
  const devMode = __DEV__ && options.devMode && options.devMode !== 'off' && (consented || !detectorAccountFlagged(me)) ? options.devMode : undefined;
  const mode: DetectorMode | undefined = devMode ?? (readiness.state !== 'off' && consented ? 'ane' : undefined);
  if (!mode) return { native: {} };
  return {
    mode,
    native: {
      detector: mode,
      detectorClasses: detectorClassesJSON(options.language),
      detectorKeyLimits: detectorKeyLimitsJSON(),
      ...(readiness.state !== 'off' && readiness.version ? { detectorVersion: readiness.version } : {}),
    },
  };
}
