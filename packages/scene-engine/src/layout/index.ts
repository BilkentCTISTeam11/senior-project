export * from './types';
export * from './relations';
export { solveLayout } from './coffeeFront';
export {
  layoutUnreachableOpenings,
  layoutFloorObstacles,
  keepWithImportance,
  essentialTradeOk,
} from './solve';
export { hasImportance, importanceOf, counts, better, type RequestImportance } from './importance';
export * from './kinds';
export * from './rules';
export * from './quality';
export * from './groups';
export * from './density';
export {
  groupCohesion,
  convexIntersectionArea,
  COHESION_LIMITS,
  type CohesionTrace,
  type GroupCohesion,
} from './cohesion';
export {
  COMFORT_OPTIONS,
  USE_ZONE_LIMITS,
  USE_ZONE_OPTIONS,
  useZoneBlockedArea,
  useZoneExemptions,
  useZoneOverlap,
  useZoneShape,
  type ComfortOptions,
  type UseZoneOptions,
  type UseZoneShape,
} from './useZones';
export { pointRelationDistance } from './scoring';
export { AXIS_SNAP_RAD, axisSnapped, preferredFacingAngle, VIEWING_ANGLE_RAD, VIEWING_BAND } from './effective';
export {
  floatingSeatRetarget,
  livingPairRetarget,
  viewingOf,
  wallFacing,
  type LivingPairChange,
  type LivingPairOption,
  type LivingPairOptions,
} from './livingPair';
export {
  INTENT_WEIGHTS,
  LONE_ZONE_CLEAR_M,
  RUG_PAST_GROUP_M,
  evaluateSeatingLayout,
  seatingArchetypesWithReasons,
  type SeatingCandidate,
  type SeatingGeneration,
  type SeatingLayoutEvaluation,
  type SeatingOptions,
  type SeatingReason,
} from './seatingArchetypes';
export {
  BEDROOM_BED,
  BEDROOM_NIGHTSTAND,
  BEDROOM_WARDROBE,
  evaluateBedroomLayout,
  hasBedroomBed,
  type BedroomEvaluation,
} from './bedroomScoring';
export {
  DINING_CHAIR,
  DINING_RUG,
  DINING_TABLE,
  MAX_DINING_CHAIRS,
  MIN_DINING_CHAIRS,
  diningArchetypesWithReasons,
  evaluateDiningLayout,
  type DiningCandidate,
  type DiningGeneration,
  type DiningLayoutEvaluation,
  type DiningOptions,
  type DiningReason,
} from './diningArchetypes';
export {
  CORNER_GAP,
  FLOOR_LAMP_SLUG,
  INPUT_MARGIN,
  SPOT_SLUG,
  lampCost,
  placeAccents,
  type AccentArgs,
  type AccentTrace,
  type LampCost,
  type LampDecision,
} from './accentPlacement';
export { orphanRoomTypeOk, placeOrphanCoffee, ORPHAN_NO_SPOT, ORPHAN_NOT_APPLICABLE, type OrphanCoffeeInput, type OrphanCoffeeResult } from './orphanCoffee';
export { kitchenRunsFromScene } from './rules/servingSources';
