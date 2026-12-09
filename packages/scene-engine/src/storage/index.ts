export * from './constants';
export { type CornerLegs, cornerGenerator, cornerLegsOf } from './corner';
export * from './front';
export * from './interior';
export * from './motion';
export { type FittedOpeningSize, type HingeLimit, OPENING_CLEARANCE, WALL_HINGE_MAX_ANGLE, hingeLimits, limitHinges, openingObstacles, wallBlockedHinges } from './wallHinge';
// The drawing helpers of `parts` (Draw, clamp, cuts, shell and front steps) stay internal to `storage/`.
export { type FrontSet, closedStorageFilter, frontSetsOf, storageEndPanelGenerator, storageFillerGenerator, storageGenerator } from './parts';
export * from './resolve';
export { isShellPart, shellParts } from './shell';
export { type PanelPlace, panelPlaces, slidingGenerator } from './sliding';
export * from './plan';
export * from './fill';
// CV3-09s: the shelf cells shared by the fill and shelf hosting (the frame helpers stay internal to `storage/`).
export {
  SHELF_HEADROOM,
  SHELF_SIDE_GAP,
  type ShelfCell,
  type ShelfCellWorld,
  type ShelfFitReason,
  type ShelfHost,
  type ShelfHostPose,
  type ShelfSupport,
  type ShelfSupportReason,
  shelfCellKey,
  shelfCells,
  shelfCellsWorld,
  shelfFit,
  shelfHostLocal,
  shelfHostOf,
  shelfSupport,
} from './cells';
export * from './shelfHost';
export * from './fillMesh';
