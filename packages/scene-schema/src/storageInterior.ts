/**
 * CV3-09a — the storage interior grid carried by `PlacedItem.config.interior`: bays left to right, zones bottom to top
 * (shelves, hanging rail, drawers), each with a front (open, door, glass). Shapes and the size bound only; the
 * rules that need a template revision (bay and zone counts against the declared bounds, zone heights summing to the
 * clear height, the sliding and corner front rules) belong to the engine's `resolveInterior` (09b1) and are
 * `CONFIG_INVALID` rejections there, never clamps. Units are integer millimetres so two clients never disagree on rounding.
 *
 * Spec: docs/tasks/catalog/CV3-09-storage-systems.md §3.2 (rev 2, review R5 and R13).
 */
import { z } from 'zod';
import { jsonByteLength } from './configPrimitives';

export const STORAGE_BAYS_MAX = 6;
export const STORAGE_ZONES_MAX = 8;
/** R5: zones in one module (6 bays × 4 zones, or 3 × 8), the bound that keeps 60 members inside the design body limit. */
export const STORAGE_ZONES_TOTAL_MAX = 24;
/** R5: the serialised (compact JSON, UTF-8) interior of one module. */
export const STORAGE_INTERIOR_MAX_BYTES = 1536;

/** Whole-millimetre bounds of a fixed bay width and a fixed zone height (the schema's own; the engine's `fitInterior` reads them). */
export const STORAGE_BAY_W_MM = { min: 200, max: 1500 } as const;
export const STORAGE_ZONE_H_MM = { min: 100, max: 3000 } as const;

export const StorageZoneKindSchema = z.enum(['SHELVES', 'HANG', 'DRAWERS']);
export type StorageZoneKind = z.infer<typeof StorageZoneKindSchema>;
export const StorageZoneFrontSchema = z.enum(['OPEN', 'DOOR', 'GLASS']);
export type StorageZoneFront = z.infer<typeof StorageZoneFrontSchema>;

export const StorageZoneSchema = z
  .object({
    kind: StorageZoneKindSchema,
    /** Clear height in whole millimetres. Absent on exactly one zone of a bay: that zone takes the rest. */
    h: z.number().int().min(STORAGE_ZONE_H_MM.min).max(STORAGE_ZONE_H_MM.max).optional(),
    /** SHELVES: shelves inside the zone, 0..8 (0 = an empty compartment). DRAWERS: drawers, 1..5. HANG: absent. */
    n: z.number().int().min(0).max(8).optional(),
    /** Review R13: required (spec rev 2 had a `DOOR` default), so a parsed value equals the stored JSON. */
    front: StorageZoneFrontSchema,
    /** `false`: this zone's LED strip is left out while the interior's `led` is on. Absent = lit; editors write `false` or drop the key. */
    led: z.boolean().optional(),
    /**
     * SHELVES: single cells switched off, a bit mask counted from the top (bit 0 = the cell under the zone top, bit i = under the
     * i-th shelf from the top). Absent = every cell lit. Bits past the zone's shelf count are ignored; `led: false` turns all off.
     */
    ledOff: z.number().int().min(1).max(511).optional(),
  })
  .strict();
export type StorageZone = z.infer<typeof StorageZoneSchema>;

export const StorageBaySchema = z
  .object({
    /** Clear width in whole millimetres. Absent = an equal share of what the fixed bays leave. */
    w: z.number().int().min(STORAGE_BAY_W_MM.min).max(STORAGE_BAY_W_MM.max).optional(),
    /** Bottom to top. */
    zones: z.array(StorageZoneSchema).min(1).max(STORAGE_ZONES_MAX),
    /** Hinge side of a single-leaf door of this bay. */
    hinge: z.enum(['L', 'R']).optional(),
  })
  .strict();
export type StorageBay = z.infer<typeof StorageBaySchema>;

/** What the size bound refuses: `too-many-zones` (more than `STORAGE_ZONES_TOTAL_MAX`) or `too-large` (bytes). */
export type StorageInteriorSizeIssue = 'too-many-zones' | 'too-large';

/** The R5 size findings of an interior (pure; the engine maps them to `interior-shape`). */
export function storageInteriorSizeIssues(interior: { bays: readonly { zones: readonly unknown[] }[] }): StorageInteriorSizeIssue[] {
  const issues: StorageInteriorSizeIssue[] = [];
  if (interior.bays.reduce((sum, bay) => sum + bay.zones.length, 0) > STORAGE_ZONES_TOTAL_MAX) issues.push('too-many-zones');
  if (jsonByteLength(interior) > STORAGE_INTERIOR_MAX_BYTES) issues.push('too-large');
  return issues;
}

/**
 * Left to right. At most `STORAGE_BAYS_MAX` bays, `STORAGE_ZONES_TOTAL_MAX` zones and `STORAGE_INTERIOR_MAX_BYTES` bytes.
 * `led` (CV3-09r-6): the priced LED strip option, a thin strip at the top of every hanging zone and of every cell of a shelf zone (a zone's `led: false` leaves its strips out, `ledOff` single cells). Absent = off
 * (saved scenes without it parse unchanged); editors write `true` or drop the key, never `false`.
 */
export const StorageInteriorSchema = z
  .object({ bays: z.array(StorageBaySchema).min(1).max(STORAGE_BAYS_MAX), led: z.boolean().optional() })
  .strict()
  .superRefine((interior, ctx) => {
    for (const code of storageInteriorSizeIssues(interior)) ctx.addIssue({ code: 'custom', path: ['bays'], message: code });
  });
export type StorageInterior = z.infer<typeof StorageInteriorSchema>;
