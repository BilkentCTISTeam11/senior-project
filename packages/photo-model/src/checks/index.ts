/**
 * OC-10a part 6 (spec D5, plan rule 19) — the checks of a photo model in code. Each measures what was built, the
 * photos or the scan; none reads a claim of the model that wrote the draft.
 */
export * from './colour.js';
export * from './flags.js';
export * from './intersect.js';
export * from './pattern.js';
export { BAR_RADIUS_MAX, SURFACE_STEP, bodiesOf, pieceDistance, solidDistance, solidsOf, surfacePoints, type Distance, type Piece, type Solid, type SurfacePoint, type V3 } from './solids.js';
export * from './support.js';
export * from './table.js';
export * from './version.js';
