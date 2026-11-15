/**
 * LV-8a: the caps on raised and dropped-ceiling areas, in one place for the API and the web.
 *
 * Step 2 (API): flipped from the shipped 1 / 1 to 32 / 64 in the same commit as the API guards (precheck before any
 * derive, the `shapes` stale-client marker and its table in `rooms.service.ts`). The validators still take the caps as an
 * optional parameter, so tests can inject other values.
 */
export const RAISED_MAX = 32;
export const CEILING_MAX = 64;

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
   * several areas or this is set (the default caps 32/64 allow it; a cap of 1 keeps `RAISED_POLYGON_UNSUPPORTED`).
   */
  allowFreePolygons?: boolean;
  /**
   * LV-8b: a ceiling area with `holes` (a ring) validates only when the injected cap allows several areas or this is set (the
   * default cap 64 allows it; a cap of 1 keeps `CEILING_HOLES_UNSUPPORTED`).
   */
  allowCeilingHoles?: boolean;
}
