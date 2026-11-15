import type { CapturedObject } from './index';
import { effectiveAnchor, getCaptureKeyDef, toCaptureKey } from './taxonomy';

export class RetypeCapturedObjectError extends Error {
  constructor(readonly code: 'RETYPE_KEY_INVALID' | 'RETYPE_ANCHOR') {
    super(
      code === 'RETYPE_ANCHOR'
        ? 'The placed object anchor is incompatible with this type.'
        : 'Choose a live canonical captured type.',
    );
  }
}

/**
 * Preserve a compatible effective anchor; only scans may fall back to a new default. MANUAL and DETECTOR objects were
 * placed on a surface the user (or the on-device detector) hit, so their anchor is kept or the retype is refused.
 * Objects without a `source` are legacy RoomPlan scans and keep the scan rule.
 */
export function retypeCapturedObject(object: CapturedObject, key: string): CapturedObject {
  const definition = getCaptureKeyDef(key);
  const sourceRole = getCaptureKeyDef(
    toCaptureKey(object.category, undefined, object.rawCategory),
  )?.role;
  if (
    sourceRole === 'opening' ||
    sourceRole === 'surface' ||
    key === 'unknown' ||
    definition?.key !== key ||
    definition.role === 'opening' ||
    definition.role === 'surface'
  ) {
    throw new RetypeCapturedObjectError('RETYPE_KEY_INVALID');
  }
  if (object.category === key) return object;
  const next = { ...object, category: key, userCorrected: true };
  // M9-1c: a generated GLB of one kind is wrong for another.
  delete next.generatedModel;
  // M9-7b S2: the capture quality describes the box as the detector saw it, as the old type; it no longer describes the retyped object.
  delete next.captureQuality;
  const anchor = effectiveAnchor(object);
  if (definition.allowedAnchors.includes(anchor)) {
    next.anchor = anchor;
  } else {
    if (object.source === 'MANUAL' || object.source === 'DETECTOR')
      throw new RetypeCapturedObjectError('RETYPE_ANCHOR');
    delete next.anchor;
  }
  return next;
}
