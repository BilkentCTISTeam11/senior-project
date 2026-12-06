/**
 * S4.5 verification policy constants (Renoda provisional unless a source is named). Every value is a product decision that the
 * report discloses; none of them is derived from a raster cell size.
 */
export const S45 = Object.freeze({
  /** Geometry tolerance: the engine's own pose tolerance (`POSE_TOLERANCE.positionM`), 1 mm. A clearance within +-eps of the required width is uncertain. */
  epsM: 1e-3,
  /** Protected-region sliver: a contact deeper than eps whose overlap area is at most this (1 cm2) is uncertain, not an intrusion. */
  sliverAreaM2: 1e-4,
  /** Flat floor coverings (carpet, rug, mat) up to this height are walked over: never an intrusion into a door or circulation region. Provisional product value. */
  flatCoveringHeightM: 0.02,
  /** Rigid carry: a deviation up to 1 mm passes, more than 5 mm (the engine's carried tolerance) fails, in between is uncertain. */
  carryPassM: 1e-3,
  carryFailM: 5e-3,
  carryPassRad: 1e-3,
  carryFailRad: 5e-3,
  /** The door strip: door width x this depth inside the room. Documentation of the stated depth (protocol 2.1); a route STARTS at the mouth (the door line) and crosses the strip. */
  doorStripDepthM: 0.9,
  /** A standing position is "at" an item when it lies within r + this of the item footprint. */
  accessSlackM: 0.05,
  /** Coarse raster cell (m) and number of 4-way refinement levels (finest cell = coarse / 2^levels, about 0.16 mm). The raster never decides near the threshold. */
  coarseCellM: 0.04,
  /** Large rooms use a coarser root grid so that the root leaf count stays near this (a 20 x 20 m room: 0.14 m cells). Refinement is path-guided, so this only changes where the search starts. */
  targetRootLeaves: 20_000,
  /**
   * Finest cell (m). A leaf this small has half-diagonal 0.21 mm <= eps / 4, so its clearance bound is already finer than the +-eps decision band: refining
   * further cannot change a verdict (the band is below eps), the leaf is left "stuck" and the route stays uncertain.
   */
  finestCellM: 0.0003,
  /** Global cap of leaf subdivisions per verification (all routes together, not per iteration). Exhausted: the remaining ambiguous routes are uncertain, never a pass. */
  maxRefinesPerVerification: 6000,
  /** Hard cap on leaf cells of one analysis; exceeding it leaves the remaining ambiguous routes uncertain (fail closed). */
  maxLeaves: 400_000,
  /** Advisory no-regression tolerances per unit: a measured severity that grows by more than this has worsened. */
  advisoryTolerance: Object.freeze({ m: 1e-3, 'm²': 1e-4, deg: 0.1, count: 0, bool: 0 } as Readonly<Record<string, number>>),
});
