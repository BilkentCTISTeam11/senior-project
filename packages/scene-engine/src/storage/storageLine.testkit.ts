/**
 * Test-only (CV3-09b1): a storage template revision, its declared interior bounds and the carcass defaults, shared by the
 * interior, config and (later) generator tests. Not the seeded Renoda storage line (09f).
 */
import { ConfigRevisionPayloadV2Schema, type ConfigModuleType, type ConfigRevisionPayloadV2, type ConfigStorageInteriorDeclaration, type StorageInterior } from '@keyif/scene-schema';
import { CARCASS_DEFAULTS } from '../carcass/constants';
import type { ResolvableRevision } from '../config';
import { carcassLayout, type CarcassInput, type CarcassLayout, type Part } from '../carcass/parts';
import { PART_LENGTH_AXIS, PART_WIDTH_AXIS } from '../carcass/partFormat';
import { resolveStorageInteriorOf } from './resolve';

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

// ───────────────────────────── generator test kit (CV3-09b2) ─────────────────────────────

type Zone = StorageInterior['bays'][number]['zones'][number];
const zone = (z: Zone): Zone => z;

/** The four default presets of §8 as test data (not the seeded line, 09f): size and default interior. */
export const STORAGE_PRESETS = {
  wardrobe: {
    size: { width: 1.2, height: 2.4, depth: 0.6 },
    interior: {
      bays: [
        { zones: [zone({ kind: 'DRAWERS', n: 2, h: 300, front: 'DOOR' }), zone({ kind: 'HANG', front: 'DOOR' })] },
        { zones: [zone({ kind: 'SHELVES', n: 5, front: 'DOOR' })] },
      ],
    },
  },
  bookcase: {
    size: { width: 0.9, height: 2.0, depth: 0.35 },
    interior: {
      bays: [
        { zones: [zone({ kind: 'SHELVES', n: 1, h: 400, front: 'DOOR' }), zone({ kind: 'SHELVES', n: 4, front: 'OPEN' })] },
        { zones: [zone({ kind: 'SHELVES', n: 1, h: 400, front: 'DOOR' }), zone({ kind: 'SHELVES', n: 4, front: 'OPEN' })] },
      ],
    },
  },
  tv: {
    size: { width: 1.6, height: 0.5, depth: 0.4 },
    interior: { bays: [{ zones: [zone({ kind: 'SHELVES', n: 0, front: 'OPEN' })] }, { zones: [zone({ kind: 'DRAWERS', n: 2, front: 'OPEN' })] }] },
  },
  vestiyer: {
    size: { width: 0.9, height: 2.2, depth: 0.35 },
    interior: { bays: [{ zones: [zone({ kind: 'DRAWERS', n: 2, h: 300, front: 'OPEN' }), zone({ kind: 'HANG', front: 'OPEN' }), zone({ kind: 'SHELVES', n: 1, h: 400, front: 'DOOR' })] }] },
  },
} as const satisfies Record<string, { size: { width: number; height: number; depth: number }; interior: StorageInterior }>;

/** The generator input of a storage module at `size` with `interior` resolved against the test declaration; throws when the interior does not resolve. */
export function storageInput(
  moduleType: ConfigModuleType,
  interior: StorageInterior | undefined,
  over: Partial<CarcassInput> & { size?: { width: number; height: number; depth: number } } = {},
): CarcassInput {
  const { size = STORAGE_PRESETS.wardrobe.size, ...rest } = over;
  const options = { frontStyle: 'flat', ...(rest.options ?? {}) };
  const resolved = resolveStorageInteriorOf(storagePayload(), moduleType, STORAGE_LINE, { ...size, options, ...(interior ? { interior } : {}) });
  if (!resolved.ok) throw new Error(`interior does not resolve: ${JSON.stringify(resolved.issues)}`);
  return { moduleType, ...size, line: STORAGE_LINE, handle: 'bar', inRun: false, ...rest, options, interior: resolved.interior };
}

export const storageLayout = (...args: Parameters<typeof storageInput>): CarcassLayout => carcassLayout(storageInput(...args));

/** Axis-aligned extent of a Part in units: [min, max] per module axis. */
export function extent(p: Part): [number, number][] {
  const ext: Record<'x' | 'y' | 'z', number> = { x: 0, y: 0, z: 0 };
  ext[PART_LENGTH_AXIS[p.thicknessAxis]] = p.sizeMm[0];
  ext[PART_WIDTH_AXIS[p.thicknessAxis]] = p.sizeMm[1];
  ext[p.thicknessAxis] = p.sizeMm[2];
  return (['x', 'y', 'z'] as const).map((a, i) => [p.positionMm[i]! - ext[a] / 2, p.positionMm[i]! + ext[a] / 2]);
}

/** True when two Parts share volume (touching faces do not count). */
export const overlaps = (a: Part, b: Part) => {
  const ea = extent(a);
  const eb = extent(b);
  return ea.every(([lo, hi], i) => Math.min(hi, eb[i]![1]) - Math.max(lo, eb[i]![0]) > 0);
};

/** mulberry32 (fast-check is not a dependency): a failure reproduces from the seed. */
export const rng = (seed: number) => {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
};

/** The default sliding preset as test data (3 panels, three bays, every front OPEN; not the seeded line, 09f). */
export const SLIDING_PRESET = {
  size: { width: 3.0, height: 2.4, depth: 0.65 },
  interior: {
    bays: [
      { zones: [zone({ kind: 'SHELVES', n: 1, h: 400, front: 'OPEN' }), zone({ kind: 'HANG', front: 'OPEN' })] },
      { zones: [zone({ kind: 'DRAWERS', n: 2, h: 300, front: 'OPEN' }), zone({ kind: 'SHELVES', n: 4, front: 'OPEN' })] },
      { zones: [zone({ kind: 'HANG', front: 'OPEN' })] },
    ],
  },
} as const satisfies { size: { width: number; height: number; depth: number }; interior: StorageInterior };

/** The default corner presets: leg depth 580 mm, 1.0 x 1.0 m envelope; hinged (bi-fold) and open. */
export const CORNER_PRESET = {
  size: { width: 1.0, height: 2.4, depth: 1.0 },
  options: { legDepth: 580 },
  door: { bays: [{ zones: [zone({ kind: 'HANG', front: 'DOOR' })] }, { zones: [zone({ kind: 'SHELVES', n: 5, front: 'DOOR' })] }] },
  open: { bays: [{ zones: [zone({ kind: 'HANG', front: 'OPEN' })] }, { zones: [zone({ kind: 'SHELVES', n: 2, h: 900, front: 'OPEN' }), zone({ kind: 'SHELVES', n: 3, front: 'OPEN' })] }] },
} as const satisfies { size: { width: number; height: number; depth: number }; options: { legDepth: number }; door: StorageInterior; open: StorageInterior };
