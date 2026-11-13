import { z } from 'zod';

/**
 * LV-6 stair evidence (docs/tasks/mobile/LV-6-stair-evidence.md section 4): raw horizontal patches of the up-facing depth cells
 * in the area of a scanned `stairs` box. Numbers and polygons only (CON-12): no cell grid, no depth, no image. The phone reports
 * them unclassified; every judgement (treads, landings, outliers, counts) is the engine's (`stairEvidenceSummary`).
 * Processed RoomPlan frame, metres; heights relative to the room's floor.
 */

/** At most this many patches per evidence (when the phone cuts, the floor-level patches beyond the largest two go first, then the smallest). */
export const STAIR_EVIDENCE_MAX_PATCHES = 60;
/** At most this many evidences per room (one per stair area). */
export const STAIR_EVIDENCE_MAX_PER_ROOM = 2;

const num = z.number().finite();
const nonNegative = z.number().finite().min(0);
const count = z.number().int().min(0);
const point = z.tuple([num, num]);

/** One horizontal patch: the connected up-facing cells at one height. */
export const StairEvidencePatchSchema = z.strictObject({
  /** Count-weighted median height of the cells, m above the room's floor. */
  elevation: num,
  /** MAD of the cell medians, m. */
  mad: nonNegative,
  /** Cells x 0.0025, m2. */
  area: nonNegative,
  /** Sum of upCount of the patch's cells (depth samples behind it). */
  samples: count,
  /** Convex hull of the cell centres, simplified to at most 8 vertices, counter-clockwise. */
  hull: z.array(point).min(3).max(8),
  /** Count-weighted centre. */
  centre: point,
});
export type StairEvidencePatch = z.infer<typeof StairEvidencePatchSchema>;

/** The patches found in the area of one stair, with the area searched and how well the scan was registered. */
export const StairEvidenceSchema = z.strictObject({
  version: z.literal(1),
  /** The area searched: the convex hull of the stairs boxes grown by 0.30 m, at most 16 vertices. */
  roi: z.array(point).min(3).max(16),
  /** By elevation. */
  patches: z.array(StairEvidencePatchSchema).max(STAIR_EVIDENCE_MAX_PATCHES),
  /** floorYProcessed the elevations are relative to, m (processed frame): the normalizer checks it, it is not stored. */
  floorY: num.optional(),
  /** Cells in the area with enough up-facing samples. */
  cells: count,
  /** Cells the area holds (area / 0.0025). */
  roiCells: count,
  /** Cells of the area that held both up-facing and other heights (mixed). Optional; moves to a block-level alignment later. */
  mixedCells: count.optional(),
  /**
   * LV-1 G-R per-wall worst peak and MAD, and the vertical check's floor delta, m. Optional (moves to a block-level alignment
   * later); a missing fit is read as a good one. `degenerate`: the registration could not be trusted at all.
   */
  fit: z.strictObject({ wallPeak: num, wallMad: num, floorDelta: num, degenerate: z.boolean().optional() }).optional(),
  /** The extractor that made it, e.g. "lv6-1". */
  extractor: z.string().min(1).max(32),
});
export type StairEvidence = z.infer<typeof StairEvidenceSchema>;
