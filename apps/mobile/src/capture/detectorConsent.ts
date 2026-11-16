import { getCurrentLegalDocument } from '@keyif/legal';
import type { Me } from '@keyif/api-client';

/**
 * M9-3c: the detector consents the phone asks for (single room). TRAINING is 3t and is not asked here. Import-light on purpose
 * (no API client, no store): the model sync, the scan start, the crop upload and the screens all share these helpers.
 */
export const DETECTOR_CONSENT_TYPES = ['DETECTOR', 'OBJECT_PHOTOS', 'OBJECT_PHOTOS_GEN'] as const;
export type DetectorConsentType = (typeof DETECTOR_CONSENT_TYPES)[number];

/** The consent a type needs first (the server's chain: DETECTOR -> OBJECT_PHOTOS -> OBJECT_PHOTOS_GEN). */
/** Withdrawing a type withdraws these too (the server cascade). */
export const CONSENT_CASCADE: Readonly<Record<DetectorConsentType, readonly DetectorConsentType[]>> = {
  DETECTOR: ['DETECTOR', 'OBJECT_PHOTOS', 'OBJECT_PHOTOS_GEN'],
  OBJECT_PHOTOS: ['OBJECT_PHOTOS', 'OBJECT_PHOTOS_GEN'],
  OBJECT_PHOTOS_GEN: ['OBJECT_PHOTOS_GEN'],
};

export const PREREQUISITE: Readonly<Partial<Record<DetectorConsentType, DetectorConsentType>>> = {
  OBJECT_PHOTOS: 'DETECTOR',
  OBJECT_PHOTOS_GEN: 'OBJECT_PHOTOS',
};

export type ConsentMe = Partial<Pick<Me, 'consents' | 'consentRequirements' | 'entitlements'>> & { features?: readonly string[] };

/** The test-account condition of the server's gate: the `ROOM_DETECTOR` flag and the plan's capture entitlement. */
export function detectorAccountFlagged(me: ConsentMe | undefined): boolean {
  return !!me?.features?.includes('ROOM_DETECTOR') && !!me.entitlements?.captureEnabled;
}

/** The text version `/me` says an active row needs; undefined (an older API) means nothing counts. */
export function requiredVersion(me: ConsentMe | undefined, type: DetectorConsentType): number | undefined {
  const required = me?.consentRequirements?.[type];
  return typeof required === 'number' ? required : undefined;
}

/** One row of this type is active and its text version reaches the requirement (the server rule: `>=`, no legacy "null = v2"). */
function rowCurrent(me: ConsentMe | undefined, type: DetectorConsentType): boolean {
  const required = requiredVersion(me, type);
  return required !== undefined && (me?.consents ?? []).some((c) => c.type === type && !c.withdrawnAt && c.textVersion !== null && c.textVersion >= required);
}

/**
 * `type` is current for the account: flagged, and the whole prerequisite chain has an active row at the required text version
 * (a stale OBJECT_PHOTOS_GEN row under a withdrawn DETECTOR opens nothing, as on the server).
 */
export function consentCurrent(me: ConsentMe | undefined, type: DetectorConsentType): boolean {
  if (!detectorAccountFlagged(me)) return false;
  for (let link: DetectorConsentType | undefined = type; link; link = PREREQUISITE[link]) {
    if (!rowCurrent(me, link)) return false;
  }
  return true;
}

/** An active row (not withdrawn) of one of the three detector consent types exists, whatever the flag, plan or text version. */
export function hasActiveDetectorConsent(me: ConsentMe | undefined): boolean {
  return (me?.consents ?? []).some((c) => !c.withdrawnAt && (DETECTOR_CONSENT_TYPES as readonly string[]).includes(c.type));
}

export interface ConsentText {
  type: DetectorConsentType;
  version: number;
  /** sha256 (hex) of the Markdown bytes, from the package index; the server compares it with its own table. */
  sha256: string;
  markdown: string;
  /** True while the package still marks the text as a lawyer draft. */
  draft: boolean;
}
/** The Turkish text (the only one the package has) of a consent; null when the package lacks it. */
export function consentText(type: DetectorConsentType): ConsentText | null {
  const doc = getCurrentLegalDocument(type, 'tr');
  return doc ? { type, version: doc.version, sha256: doc.sha256, markdown: doc.markdown, draft: doc.draft } : null;
}
/** The server needs a newer text than this build ships: the person has to update the app before granting. */
export function consentUpdateRequired(me: ConsentMe | undefined, type: DetectorConsentType): boolean {
  const required = requiredVersion(me, type);
  const text = consentText(type);
  return !text || (required !== undefined && required > text.version);
}

/**
 * The one card to show on the capture screen: DETECTOR (T2), then OBJECT_PHOTOS (T3) once DETECTOR is current, then OBJECT_PHOTOS_GEN
 * (T3b) once T3 is current. Null when the account is not flagged, everything is granted, or the next card was declined.
 */
export function nextConsentCard(me: ConsentMe | undefined, declined: Readonly<Record<string, true>>, owner: string | undefined): DetectorConsentType | null {
  if (!detectorAccountFlagged(me)) return null;
  const next = DETECTOR_CONSENT_TYPES.find((type) => !consentCurrent(me, type));
  if (!next) return null;
  const version = consentText(next)?.version ?? 0;
  return declined[declineKey(owner, next, version)] ? null : next;
}

export const declineKey = (owner: string | undefined, type: DetectorConsentType, version: number) => `${owner ?? ''}:${type}:${version}`;

const WITHDRAWAL_MARGIN_MS = 5 * 60 * 1000; // the CAPTURE purge's skew margin (server time vs the phone's clock)

/**
 * The cutoff of one DETECTOR withdrawal: scans made before it carry detector data. `withdrawnAt` is a server time and scan ids carry the
 * phone's clock, so a 5-minute margin is added; a later re-grant caps it, so a scan made under the new consent is never removed.
 */
export function withdrawalCutoff(me: ConsentMe | undefined, withdrawnAt: number): number {
  const regrants = (me?.consents ?? []).filter((c) => c.type === 'DETECTOR' && !c.withdrawnAt && Date.parse(c.grantedAt) > withdrawnAt).map((c) => Date.parse(c.grantedAt));
  return Math.min(withdrawnAt + WITHDRAWAL_MARGIN_MS, ...regrants);
}
/** The latest DETECTOR `withdrawnAt` (ms) of `/me`, or undefined when there is none. */
export function latestDetectorWithdrawal(me: ConsentMe | undefined): number | undefined {
  const times = (me?.consents ?? []).filter((c) => c.type === 'DETECTOR' && c.withdrawnAt).map((c) => Date.parse(c.withdrawnAt!)).filter(Number.isFinite);
  return times.length ? Math.max(...times) : undefined;
}

/** AsyncStorage key of the last DETECTOR withdrawal whose raw-scan purge ran on this phone (per owner; wiped with the account). */
export const sweepMarkerKey = (ownerKey: string) => `keyif.detectorSweep.${ownerKey}`;
