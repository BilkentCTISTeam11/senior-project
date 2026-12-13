/**
 * CV3-09 §4.2 — the interior constants shared by `resolveInterior`, `fitInterior` and (09b2) the storage generators.
 * Heights are 0.1 mm integer units (10 000 per metre), like the Part list.
 */
import { SHELF_PITCH_MIN } from '../carcass/constants';

/** Whole millimetres → 0.1 mm units (the engine's integer grid). Exact: 1 mm = 10 units. */
export const UNITS_PER_MM = 10;

/** `HANG`: the minimum clear height of a hanging zone (a short garment). */
export const HANG_MIN_H = 0.8;
/** `DRAWERS`: every drawer is between this tall ... */
export const DRAWER_MIN_H = 0.12;
/** ... and this tall (the zone is `n` drawers, so `n × DRAWER_MIN_H ≤ h ≤ n × DRAWER_MAX_H`). */
export const DRAWER_MAX_H = 0.32;
/** `SHELVES` pitch (CV3-02): the clear gap between two shelves, or a shelf and the zone edge. */
export const STORAGE_SHELF_PITCH_MIN = SHELF_PITCH_MIN;

/** Allowed shelf count per zone, and drawer count per zone (§3.2). */
export const SHELVES_N_RANGE = { min: 0, max: 8 } as const;
export const DRAWERS_N_RANGE = { min: 1, max: 5 } as const;

const U = 10_000;

/**
 * Minimum clear height of a zone of this kind and count, in 0.1 mm units, with divider panels `panelT` (units) thick:
 * `SHELVES` `(n + 1) × 0.12 m + n × panelT`, `HANG` 0.80 m, `DRAWERS` `n × 0.12 m`.
 */
export function zoneMinUnits(kind: 'SHELVES' | 'HANG' | 'DRAWERS', n: number, panelT: number): number {
  if (kind === 'SHELVES') return (n + 1) * Math.round(STORAGE_SHELF_PITCH_MIN * U) + n * panelT;
  if (kind === 'HANG') return Math.round(HANG_MIN_H * U);
  return n * Math.round(DRAWER_MIN_H * U);
}

/** Maximum clear height of a zone in units, or null when unbounded (only drawers are bounded: `n × 0.32 m`). */
export const zoneMaxUnits = (kind: 'SHELVES' | 'HANG' | 'DRAWERS', n: number): number | null =>
  kind === 'DRAWERS' ? n * Math.round(DRAWER_MAX_H * U) : null;

// ───────────────────────────── generator constants (CV3-09 §4.5, metres) ─────────────────────────────

/** A hinged door set taller than this is `front-height`; the fix is a top box or an `OPEN`/split zone. */
export const STORAGE_DOOR_MAX_H = 2.4;
/** Hard engine bound of a clear bay width, under the template's declared `bayWidth`. */
export const STORAGE_BAY_W = { min: 0.2, max: 1.5 } as const;
/** `topBox` is 0 (none) or 0.30–0.60 m, and leaves at least this much clear height below it (`top-box`). */
export const TOP_BOX = { min: 0.3, max: 0.6 } as const;
export const TOP_BOX_BELOW_MIN = 1.2;

/** A door taller than this has its handle at `DOOR_HANDLE_HEIGHT` above the floor; shorter ones centre it. */
export const DOOR_HANDLE_TALL_MIN = 1.4;
export const DOOR_HANDLE_HEIGHT = 1.05;

/** `HANG`: the rail is a 25 mm × 15 mm bar whose top is 80 mm under the zone top. */
export const HANGING_RAIL = { width: 0.025, height: 0.015, drop: 0.08 } as const;

/**
 * CV3-09r-6: the LED strip of a shelf or hanging zone (option `interior.led`): an aluminium profile `height` × `depth` under the
 * zone's ceiling, `setback` behind the shelf front edge, `inset` short of each side.
 */
export const LED_STRIP = { height: 0.008, depth: 0.016, setback: 0.03, inset: 0.01 } as const;

/** Shaker and cane: frame members 70 mm wide (narrower on a small front) proud of a 6 mm recessed panel. */
export const SHAKER_FRAME_W = 0.07;
export const SHAKER_PANEL_T = 0.006;
/** A frame member is at most this share of the shorter side of its front (leaves room for the panel). */
export const SHAKER_FRAME_MAX_SHARE = 0.3;
/** Frame width of a glass door (metal slot). */
export const GLASS_DOOR_FRAME_W = 0.02;

/** Internal drawers (behind a door): the finger gap above each front. */
export const INTERNAL_DRAWER_FINGER_GAP = 0.012;
/** Drawer box: side, back and bottom thickness; clearance to the bay on each side; setback from the carcass back; depth cap; lift above and room under the front's top. */
export const DRAWER_BOX = { t: 0.012, sideClearance: 0.013, backSetback: 0.02, depthMax: 0.5, lift: 0.02, topRoom: 0.03, minH: 0.05, minDepth: 0.2 } as const;

// ───────────────────────────── sliding (CV3-09 §4.5, 09c) ─────────────────────────────

/** `storage-sliding`: the interior stops this far behind the carcass front; the two tracks live in that zone. */
export const SLIDING_TRACK_ZONE = 0.085;
/** Neighbouring panels (on the two tracks) overlap by this much. */
export const SLIDING_OVERLAP = 0.025;
/** Panel faces `[front, back]`, measured back from the carcass front: the front track's panel and the rear track's panel, each 20 mm thick (also the frame of a mirror or glass panel), clear of each other by 10 mm. */
export const SLIDING_FACE = { front: [0.01, 0.03], rear: [0.04, 0.06] } as const;
/** The top and bottom track rails: height; they span both tracks in depth (`SLIDING_TRACK_Z`, back from the carcass front). */
export const SLIDING_TRACK_H = 0.015;
export const SLIDING_TRACK_Z = [0.005, 0.07] as const;
/** The edge grip of a panel: a metal bar (width x length) standing proud of the panel face. */
export const SLIDING_GRIP = { width: 0.012, length: 0.3, projection: 0.012, inset: 0.04 } as const;
/** Panel width (the panel itself, overlap included) and height bounds. */
export const SLIDING_PANEL_W = { min: 0.55, max: 1.25 } as const;
export const SLIDING_PANEL_MAX_H = 2.7;

// ───────────────────────────── corner (CV3-09 §4.5, 09c) ─────────────────────────────

/**
 * `legDepth` (envelope depth of each leg of a `storage-corner`), whole millimetres. 09c corrects the provisional 300-1200:
 * below 300 mm a leg holds nothing (a shelf needs about 0.20 m behind the door plane, plus the back); above 800 mm the leg
 * is deeper than anything a person reaches into and, with `door-width` 0.25-0.60 m, no corner of at most 1.2 m has a bi-fold
 * leaf left (W - legDepth). The bound is on what a template may declare; the generator also needs both legs to keep
 * `STORAGE_BAY_W` clear.
 */
export const LEG_DEPTH_MM = { min: 300, max: 800 } as const;
