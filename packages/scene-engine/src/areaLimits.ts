/**
 * LV-8a: the caps on raised and dropped-ceiling areas, in one place for the API and the web.
 *
 * `RAISED_MAX` / `CEILING_MAX` are the SHIPPED values (1). The target is 32 / 64, but the API step flips them in the
 * same commit as its guards (precheck before any derive); lifting them here earlier would let a deployed API accept N
 * areas before those guards exist. The validators take the caps as an optional parameter so tests inject 32 / 64.
 */
export const RAISED_MAX = 1;
export const CEILING_MAX = 1;
/** The target caps the step-2 commit flips to; tests inject these. */
export const RAISED_TARGET_MAX = 32;
export const CEILING_TARGET_MAX = 64;

/** Vertices per room over every stored outline and hole (a rectangle counts 4, a derived region its stored polygon). */
export const RAISED_VERTEX_BUDGET = 1024;
export const CEILING_VERTEX_BUDGET = 2048;
/** Holes per raised area; vertices per hole (min, max); vertices per outline. */
export const RAISED_HOLES_LIMIT = 8;
export const HOLE_MIN_VERTICES = 3;
export const HOLE_MAX_VERTICES = 32;
export const OUTLINE_MAX_VERTICES = 64;
/** Minimum region area (m²) and shortest edge (m). */
/** Ceiling polygon / split / band minimum is 0.05 m² too (deliberate: the spec's 0.02 would loosen today's rule). */
export const RAISED_MIN_AREA = 0.05;
export const MIN_EDGE = 0.02;
/** `preset` caps: parameters and serialised size. */
export const PRESET_MAX_PARAMS = 16;
export const PRESET_MAX_BYTES = 1024;

export interface AreaCaps {
  raisedMax?: number;
  ceilingMax?: number;
  /**
   * A raised polygon without `split`/`bandSplit` (a free polygon or ring) validates only when the injected cap allows
   * several areas or this is set; at the shipped caps (1/1) it stays `RAISED_POLYGON_UNSUPPORTED`, so nothing new is live
   * before the API step.
   */
  allowFreePolygons?: boolean;
}
