import { DESIGN_STANDARDS } from '../designStandards';

export const PROVENANCE = {
  standards: { kind: 'provisional', locator: 'layout/designStandards.ts#DESIGN_STANDARDS' },
  operations: { kind: 'internal', locator: 'layout/designStandards.ts#DESIGN_STANDARDS' },
  templates: { kind: 'internal', locator: 'layout/graph/templates.ts#RELATION_TEMPLATES' },
  templateCalibration: { kind: 'provisional', locator: 'layout/graph/templates.ts#RELATION_TEMPLATES' },
  definitions: { kind: 'definitional', locator: 'layout/graph/templates.ts#RELATION_TEMPLATES' },
  roles: { kind: 'internal', locator: 'layout/graph/types.ts#Role' },
  roleRegistry: { kind: 'internal', locator: 'layout/graph/registry.ts#ROLE_REGISTRY' },
  objective: { kind: 'provisional', locator: 'layout/graph/objective.config.ts#OBJECTIVE_CONFIG' },
  physicalValidation: { kind: 'definitional', locator: 'validation.ts#validateScene' },
  layoutSafety: { kind: 'definitional', locator: 'layout/solve.ts#isUnsafeLayoutIssue' },
} as const;

export type DesignProvenanceId = keyof typeof PROVENANCE;
export interface DesignKnowledgeSource {
  readonly id: DesignProvenanceId;
  readonly kind: 'internal' | 'provisional' | 'definitional';
  readonly locator: string;
}

export type StandardUnit = 'm' | 'deg' | 'screenDiagonal' | 'ratio' | 'scorePerScreenDiagonal';

/**
 * Explicit inventory. Array paths assign a unit to each member. Operational values
 * configure legacy search, measurement or request handling and carry their own provenance.
 */
const DESIGN_PATHS = {
  m: [
    'tvViewing.distanceClampM.floorMin', 'tvViewing.distanceClampM.floorMax',
    'tvViewing.nonTvDistanceM.preferred', 'tvViewing.nonTvDistanceM.soft',
    'tvViewing.tableToUnitM.hardMin', 'tvViewing.tableToUnitM.preferredMin', 'tvViewing.seatToUnitMinM',
    'tvViewing.sightLineBlockerMinHeightM', 'tvViewing.screenCentreHeightM', 'tvViewing.unitMinSlackM',
    'coffeeTable.gapM.hard', 'coffeeTable.gapM.floor', 'coffeeTable.gapM.preferred', 'coffeeTable.gapM.target',
    'coffeeTable.gapM.metric', 'coffeeTable.existingHardMinM', 'coffeeTable.comfortMinM', 'coffeeTable.comfortTargetM',
    'coffeeTable.compactTargetM', 'coffeeTable.lateralFreeM', 'coffeeTable.armchairMetric.reachM',
    'rug.pastGroupPerSideM', 'rug.onSeatMaxM', 'rug.advisedMarginM', 'rug.diningMarginM',
    'dining.chairFrontOffsetM.tuckedTarget', 'dining.chairFrontOffsetM.pulledOutTarget',
    'dining.chairFrontOffsetM.preferredMax', 'dining.chairFrontOffsetM.floorMax', 'dining.tuck.minTableHeightM',
    'dining.tuck.seatCentreMarginM', 'dining.tuck.legInsetM', 'dining.pulloutM.hard', 'dining.pulloutM.preferred',
    'dining.pulloutM.target', 'dining.laneM', 'dining.seatPitchM', 'dining.chairSpacingExtraM',
    'zones.separationM.floor', 'zones.separationM.preferred', 'zones.placeMinGapM',
    'zones.kitchenRun.diningFaceGapM', 'zones.kitchenRun.livingFaceGapM', 'zones.kitchenRun.diningCentreFromFaceM',
    'zones.loneSofaFrontMinM', 'circulation.walkwayM.hard', 'circulation.walkwayM.comfort', 'circulation.walkwayM.generous',
    'wall.contactM', 'wall.sofaAgainstMaxM', 'wall.sofaFloatMinM', 'wall.loneBackMaxM', 'wall.loneWallAirM',
    'wall.seatEndClearM', 'wall.windowFrontM', 'bed.sideAccessM.width', 'bed.sideAccessM.length',
    'bed.nightstandGapM.target', 'bed.nightstandGapM.preferredMax', 'bed.nightstandGapM.metric',
    'bed.nightstandHeadMetricM', 'bed.wardrobeFrontMinM', 'reading.lampReachM', 'targeted.nextToMaxGapM',
    'targeted.comparativeStepM.slight', 'targeted.comparativeStepM.little', 'targeted.comparativeStepM.default',
    'targeted.comparativeStepM.significant',
  ],
  deg: [
    'tvViewing.angleDeg.floor', 'tvViewing.angleDeg.conversationFloor', 'tvViewing.angleDeg.facesAwayDeg',
    'tvViewing.angleDeg.armchairFree', 'coffeeTable.armchairMetric.angleDeg', 'dining.chairFacing.floorDeg',
    'wall.angleDeg', 'alignment.orientationDeg',
  ],
  ratio: [
    'tvViewing.unitWidthRatio', 'rug.coverage.metric.coffeeShare', 'rug.coverage.metric.sofaShare',
    'dining.tuck.maxDepthFraction', 'dining.chairFacing.preferredMinCos',
  ],
  screenDiagonal: [
    'tvViewing.distanceInDiagonals.floor', 'tvViewing.distanceInDiagonals.preferred', 'tvViewing.distanceInDiagonals.target',
  ],
} as const;

const OPERATIONAL_PATHS = {
  m: [
    'tvViewing.distanceInDiagonals.defaultDiagonalM', 'tvViewing.solverBandM.floor', 'tvViewing.solverBandM.target',
    'tvViewing.solverBandM.toleranceM', 'coffeeTable.wideGapM', 'rug.frontLegInsetM', 'rug.solverMarginM',
    'dining.tuck.overTuckToleranceM', 'dining.seatToleranceM', 'circulation.walkwayLadderM', 'wall.flushM',
    'bed.sideAccessM.toleranceM', 'bed.sideAccessM.stripWidthM',
  ],
  deg: ['tvViewing.angleDeg.turnedAway', 'alignment.axisSnapDeg'],
  ratio: [
    'tvViewing.distanceInDiagonals.widthPerDiagonal', 'tvViewing.distanceInDiagonals.unitWidthPerScreen',
    'rug.frontLegLateral', 'targeted.reducedBelowShare',
  ],
  scorePerScreenDiagonal: ['tvViewing.distanceInDiagonals.targetSlope'],
} as const;

export interface StandardValue {
  readonly path: string;
  readonly value: number;
  readonly unit: StandardUnit;
  readonly provenanceId: 'standards' | 'operations';
}

export function standardInventory(): StandardValue[] {
  const values = new Map<string, number>();
  function collect(branch: object, prefix = '') {
    for (const [key, value] of Object.entries(branch)) {
      const path = prefix ? `${prefix}.${key}` : key;
      if (typeof value === 'number') values.set(path, value);
      else if (value && typeof value === 'object') collect(value, path);
      else throw new Error(`Invalid design standard leaf ${path}`);
    }
  }
  collect(DESIGN_STANDARDS);

  const inventory = new Map<string, StandardValue>();
  const add = (entries: Partial<Record<StandardUnit, readonly string[]>>, provenanceId: StandardValue['provenanceId']) => {
    for (const [unit, paths] of Object.entries(entries) as [StandardUnit, readonly string[]][]) {
      for (const path of paths) {
        const leaves = [...values.keys()].filter((key) => key === path || key.startsWith(`${path}.`));
        if (!leaves.length) throw new Error(`Unknown design standard provenance path ${path}`);
        for (const leaf of leaves) {
          if (inventory.has(leaf)) throw new Error(`Duplicate design standard provenance for ${leaf}`);
          const value = values.get(leaf)!;
          if (!Number.isFinite(value) && !(leaf === 'coffeeTable.gapM.hard.1' && value === Infinity)) {
            throw new Error(`Invalid design standard value at ${leaf}`);
          }
          inventory.set(leaf, { path: leaf, value, unit, provenanceId });
        }
      }
    }
  };
  add(DESIGN_PATHS, 'standards');
  add(OPERATIONAL_PATHS, 'operations');
  const missing = [...values.keys()].filter((path) => !inventory.has(path));
  if (missing.length) throw new Error(`Missing design standard provenance for ${missing.join(', ')}`);
  return [...values.keys()].sort().map((path) => inventory.get(path)!);
}
