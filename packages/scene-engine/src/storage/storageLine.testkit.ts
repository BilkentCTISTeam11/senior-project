/**
 * Test-only (CV3-09b1): a storage template revision, its declared interior bounds and the carcass defaults, shared by the
 * interior, config and (later) generator tests. Not the seeded Renoda storage line (09f).
 */
import { ConfigRevisionPayloadV2Schema, type ConfigModuleType, type ConfigRevisionPayloadV2, type ConfigStorageInteriorDeclaration } from '@keyif/scene-schema';
import { CARCASS_DEFAULTS } from '../carcass/constants';
import type { ResolvableRevision } from '../config';

export const STORAGE_LINE = CARCASS_DEFAULTS;

export const STORAGE_DECLARED: ConfigStorageInteriorDeclaration = {
  bays: { min: 1, max: 4 },
  bayWidth: { min: 300, max: 1500 },
  zonesMax: 4,
  zoneKinds: ['SHELVES', 'HANG', 'DRAWERS'],
  fronts: ['OPEN', 'DOOR', 'GLASS'],
  default: { bays: [{ zones: [{ kind: 'HANG', front: 'DOOR' }] }] },
};

/** A wardrobe-like version 2 payload: 0.8–2.4 m wide, 2.0–2.6 m high, an optional top box. */
export const storagePayload = (declared: ConfigStorageInteriorDeclaration = STORAGE_DECLARED): ConfigRevisionPayloadV2 =>
  ConfigRevisionPayloadV2Schema.parse({
    params: { width: { min: 0.8, max: 2.4 }, height: { min: 2.0, max: 2.6 }, depth: { min: 0.5, max: 0.65 } },
    options: { topBox: { values: [0, 300, 400], default: 0 } },
    finishKinds: ['frontFinish'],
    interior: declared,
  });

export const storageRevision = (moduleType: ConfigModuleType = 'STORAGE', payload: ConfigRevisionPayloadV2 = storagePayload()): ResolvableRevision => ({
  productId: 'wardrobe',
  rev: 1,
  payload,
  finishes: { frontFinish: ['white-matt'] },
  carcass: { moduleType, line: STORAGE_LINE },
});
