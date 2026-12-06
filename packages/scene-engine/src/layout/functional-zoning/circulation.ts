import { effectiveOpeningKind, type RoomDocument, type SceneDocument, type Vec2 } from '@keyif/scene-schema';
import { aabbOf, convexPolygonsOverlap, distanceToBoundary, doorSwingPolygon, footprintCorners, footprintInsidePolygon } from '../../geometry';
import { pointInPolygon, polygonArea } from '../../polygon';
import { polygonIntersectionArea } from '../../stairOverlap';
import { slidingDoorIds, type ProductDims } from '../../validation';
import { createWalkwayGrid } from '../../walkway';
import { occupiesBand, openingStrip, wallOfOpening, type SpatialGeometry, type SpatialSolid } from './geometry';
import { SPATIAL_KNOWLEDGE_V1 as K, spatialFinding, type SpatialFinding, type SpatialReason } from './knowledge';

const RESOLUTION_M = K.defaults.rasterCellM / 2;
const MAX_GRID_CELLS = 160_000;
const MAX_CONNECTIONS = 256;
const MAX_WIDTHS = 12;
const EPS = 1e-6;
const positive = (number: number) => Number.isFinite(number) && number > 0;
const order = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0;

export interface OpeningApproachQuery {
  readonly widthM?: number;
  readonly depthM?: number;
  readonly sillDepthM?: number;
}
export interface RouteAnchor {
  readonly kind: 'opening' | 'activity' | 'useRegion' | 'point';
  readonly id: string;
  readonly point?: Vec2;
}
export interface RouteProbe {
  readonly id: string;
  readonly from: RouteAnchor;
  readonly to: RouteAnchor;
  readonly widthM?: number;
}
export interface CirculationOptions {
  readonly widthM?: number;
  /** Optional vertical prism above the room base floor. Horizontal routes make no headroom claim. */
  readonly headroomM?: number;
  readonly openingApproaches?: Readonly<Record<string, OpeningApproachQuery>>;
  readonly probes?: readonly RouteProbe[];
  /** With false, only explicit probes are compared. */
  readonly automatic?: boolean;
}
export interface RoutePort {
  readonly kind: Exclude<RouteAnchor['kind'], 'point'>;
  readonly id: string;
  readonly regions: readonly (readonly Vec2[])[];
  readonly zoneIds?: readonly string[];
  readonly itemIds?: readonly string[];
  readonly openingWidthM?: number;
  readonly openingHeightM?: number;
  readonly throat?: (widthM: number) => readonly Vec2[];
  readonly unresolved?: true;
}
export interface OpeningAccess {
  readonly openingId: string;
  readonly function: RoomDocument['openings'][number]['type'];
  readonly approach?: readonly Vec2[];
  readonly approachWidthM: number;
  readonly approachDepthM: number;
  readonly checks: readonly SpatialFinding[];
  readonly blockerIds: readonly string[];
}
type RouteAttempt =
  | { readonly widthM: number; readonly connected: true; readonly componentCellCount: number; readonly from: Vec2; readonly to: Vec2 }
  | { readonly widthM: number; readonly connected: false; readonly reason: 'endpoints_blocked' | 'disconnected' | 'aperture' | 'ceiling' }
  | { readonly widthM: number; readonly connected: null; readonly reason: 'missing_geometry' };
export interface SpatialConnection {
  readonly id: string;
  readonly from: RouteAnchor;
  readonly to: RouteAnchor;
  readonly requiredWidthM: number;
  readonly attempts: readonly RouteAttempt[];
  /** Widest tested connected and next wider failed width. These are raster bounds, not an exact clearance. */
  readonly bottleneckM: { readonly connectedAtM?: number; readonly failedAtM?: number };
  readonly finding: SpatialFinding;
}
export interface CirculationReport {
  readonly cellSizeM: number;
  readonly profile: { readonly kind: 'floor-plan' } | { readonly kind: 'height-band'; readonly headroomM: number };
  readonly openings: readonly OpeningAccess[];
  readonly connections: readonly SpatialConnection[];
  readonly components: readonly { readonly widthM: number; readonly cellCounts: readonly number[] }[];
  readonly occupancyEvidence: 'measured' | 'partial_occupancy' | 'unmeasurable';
  readonly omittedConnections: number;
}

interface OpeningEvidence {
  access: OpeningAccess;
  port: RoutePort;
}

function localOpenings(room: RoomDocument, scene: SceneDocument, products: ReadonlyMap<string, ProductDims>, geometry: SpatialGeometry,
  options: CirculationOptions, profileSolids: readonly SpatialSolid[], profileMissing: boolean): OpeningEvidence[] {
  const sliding = slidingDoorIds(room, scene, products);
  return [...room.openings].sort((a, b) => order(a.id, b.id)).map((opening) => {
    const wall = wallOfOpening(room.floorPolygon, opening);
    const query = options.openingApproaches?.[opening.id];
    const widthM = query?.widthM ?? Math.min(options.widthM ?? K.defaults.widthM, opening.width);
    const depthM = query?.depthM ?? K.defaults.approachDepthM;
    const sillDepthM = query?.sillDepthM ?? depthM;
    const checks: SpatialFinding[] = [];
    const blockedBy = new Set<string>();
    const measure = (ruleId: 'opening:approach' | 'opening:swing' | 'window:sill-band', polygon: readonly Vec2[] | undefined,
      solids: readonly SpatialSolid[], unavailable: boolean, outside = false) => {
      const base = { ruleId, openingIds: [opening.id] };
      if (!polygon || unavailable) return spatialFinding({ ...base, status: 'unmeasurable', evidence: 'missing', reason: 'missing_geometry' });
      const blockers = solids.filter((solid) => convexPolygonsOverlap(polygon, solid.polygon));
      for (const solid of blockers) blockedBy.add(solid.id);
      return spatialFinding({ ...base, evidence: query ? 'caller_context' : 'geometry',
        status: blockers.length || outside ? 'violated' : 'satisfied',
        itemIds: blockers.filter((solid) => solid.item).map((solid) => solid.id),
        measurement: { unit: 'count', value: blockers.length + Number(outside) }, limit: { kind: 'max', value: 0 } });
    };
    const vertical = Number.isFinite(opening.height) && opening.height > 0 && Number.isFinite(opening.sillHeight) && opening.sillHeight >= 0;
    const approach = wall && positive(depthM) && positive(widthM) ? openingStrip(wall, opening, Math.min(widthM, opening.width), depthM) : undefined;
    const outside = approach !== undefined && (widthM > opening.width + EPS ||
      (options.headroomM !== undefined && room.ceilingHeight + EPS < options.headroomM) ||
      polygonArea(approach) - polygonIntersectionArea(approach, room.floorPolygon) > EPS);
    checks.push(measure('opening:approach', approach, profileSolids, profileMissing, outside));

    if (opening.type === 'DOOR') {
      const applicable = opening.swing.startsWith('INWARD') && !sliding.has(opening.id);
      checks.push(applicable
        ? measure('opening:swing', wall ? doorSwingPolygon(room.floorPolygon, opening) ?? undefined : undefined,
          geometry.solids.filter((solid) => occupiesBand(solid, opening.sillHeight, opening.sillHeight + opening.height)),
          !vertical || geometry.missingVolumeIds.length > 0)
        : spatialFinding({ ruleId: 'opening:swing', openingIds: [opening.id], status: 'not_applicable', evidence: 'geometry', reason: 'not_applicable' }));
    } else if (opening.type === 'WINDOW') {
      const band = wall && positive(sillDepthM) ? openingStrip(wall, opening, opening.width, sillDepthM) : undefined;
      checks.push(measure('window:sill-band', band,
        geometry.solids.filter((solid) => occupiesBand(solid, opening.sillHeight, opening.sillHeight + opening.height)),
        !vertical || geometry.missingVolumeIds.length > 0));
      const fixed = effectiveOpeningKind(opening) === 'FIXED_GLAZING';
      checks.push(spatialFinding({ ruleId: 'window:operation', openingIds: [opening.id],
        status: fixed ? 'not_applicable' : 'unmeasurable', evidence: fixed ? 'geometry' : 'missing',
        reason: fixed ? 'not_applicable' : 'unverified_operation' }));
    }

    // Use enough plan depth to host a raster cell even at the widest normal sample.
    const routeDepth = Math.max(K.defaults.approachDepthM, positive(depthM) ? depthM : 0);
    return {
      access: { openingId: opening.id, function: opening.type, approachWidthM: widthM, approachDepthM: depthM,
        ...(approach ? { approach } : {}), checks, blockerIds: [...blockedBy].sort() },
      port: { id: opening.id, kind: 'opening', openingWidthM: opening.type === 'WINDOW' ? undefined : opening.width,
        ...(opening.type !== 'WINDOW' && vertical && opening.sillHeight <= EPS ? { openingHeightM: opening.height } : {}),
        ...(wall ? { throat: (sample: number) => openingStrip(wall, opening,
          opening.type === 'WINDOW' ? opening.width : Math.max(RESOLUTION_M, opening.width - sample),
          sample / 2 + RESOLUTION_M) } : {}),
        regions: wall ? [openingStrip(wall, opening, opening.width, routeDepth)] : [], ...(wall ? {} : { unresolved: true }) },
    };
  });
}

const portKey = ({ kind, id }: RouteAnchor) => `${kind}:${id}`;
function* automaticPairs(openings: readonly RoutePort[], activities: readonly RoutePort[], useRegions: readonly RoutePort[]): Generator<RouteProbe> {
  const pair = (a: RoutePort, b: RoutePort): RouteProbe => {
    const from = { id: a.id, kind: a.kind }, to = { id: b.id, kind: b.kind };
    return { id: `auto:${portKey(from)}→${portKey(to)}`, from, to };
  };
  for (const [i, opening] of openings.entries()) {
    for (let j = i + 1; j < openings.length; j++) yield pair(opening, openings[j]!);
    for (const activity of activities) yield pair(opening, activity);
    for (const region of useRegions) yield pair(opening, region);
  }
  for (const [i, activity] of activities.entries()) {
    for (let j = i + 1; j < activities.length; j++) yield pair(activity, activities[j]!);
  }
}

/** All checks describe this one materialized scene. Existing validation and proposal policies do not call this. */
export function measureCirculation(room: RoomDocument, scene: SceneDocument, products: ReadonlyMap<string, ProductDims>,
  geometry: SpatialGeometry, activities: readonly RoutePort[], useRegions: readonly RoutePort[], options: CirculationOptions = {}): CirculationReport {
  const widthM = options.widthM ?? K.defaults.widthM;
  const heightM = options.headroomM;
  if (!positive(widthM) || (heightM !== undefined && !positive(heightM))) throw new RangeError('Circulation dimensions must be finite and positive');
  const profile = heightM === undefined ? { kind: 'floor-plan' as const } : { kind: 'height-band' as const, headroomM: heightM };
  const unevenProfile = heightM !== undefined && (room.raisedAreas.length > 0 || room.ceilingAreas.length > 0 || room.ceilingFrame !== undefined);
  const missing = (heightM === undefined ? geometry.missingFloorIds : geometry.missingVolumeIds).length > 0;
  const solids = geometry.solids.filter((solid) => heightM === undefined ? solid.floorObstacle : occupiesBand(solid, 0, heightM));
  const openings = localOpenings(room, scene, products, geometry, options, solids, missing || unevenProfile);
  const openingPorts = openings.map(({ port }) => port);
  const byKey = new Map([...openingPorts, ...activities, ...useRegions].map((port) => [portKey(port), port]));
  const probes = (options.probes ?? []).slice(0, MAX_CONNECTIONS);
  const pairsOf = (count: number) => count * (count - 1) / 2;
  const auto = options.automatic !== false;
  const requested = (options.probes?.length ?? 0) + (auto
    ? pairsOf(openingPorts.length) + pairsOf(activities.length) + openingPorts.length * (activities.length + useRegions.length) : 0);
  if (auto) for (const probe of automaticPairs(openingPorts, activities, useRegions)) {
    if (probes.length >= MAX_CONNECTIONS) break;
    probes.push(probe);
  }
  const sampleWidths = [...new Set([widthM, ...probes.map((probe) => probe.widthM ?? widthM), ...K.defaults.widthSamplesM])]
    .filter(positive).slice(0, MAX_WIDTHS).sort((a, b) => a - b);
  const bb = aabbOf(room.floorPolygon);
  const cellCount = Math.ceil((bb.maxX - bb.minX) / RESOLUTION_M) * Math.ceil((bb.maxZ - bb.minZ) / RESOLUTION_M);
  const rasterUnavailable = !Number.isFinite(cellCount) || cellCount <= 0 || cellCount > MAX_GRID_CELLS;
  const components: CirculationReport['components'][number][] = [];
  const attempts = probes.map((): RouteAttempt[] => []);
  const precheck = (anchor: RouteAnchor): SpatialReason | undefined => {
    const port = byKey.get(portKey(anchor));
    if (anchor.kind !== 'point' && !port) return 'not_applicable';
    if (port?.unresolved || (!anchor.point && !port?.regions.length)) return 'no_region';
    if (heightM !== undefined && port?.openingWidthM !== undefined && port.openingHeightM === undefined) return 'missing_geometry';
    if (anchor.point && (!anchor.point.every(Number.isFinite) || !pointInPolygon(anchor.point, room.floorPolygon)
      || (port && !port.regions.some((polygon) => pointInPolygon(anchor.point!, polygon))))) return 'no_region';
    return undefined;
  };
  const unavailable = probes.map((probe) => precheck(probe.from) ?? precheck(probe.to)
    ?? (unevenProfile ? 'profile_unknown' : rasterUnavailable || !sampleWidths.includes(probe.widthM ?? widthM) ? 'budget' : undefined));

  if (!unevenProfile && !rasterUnavailable) {
    const widths = unavailable.some((reason) => reason === undefined) ? sampleWidths : [widthM];
    for (const sample of widths) {
      const grid = createWalkwayGrid(room.floorPolygon, [], sample, RESOLUTION_M);
      const mask = grid.freeMask();
      for (const solid of solids) for (const index of grid.obstacleCells(solid.polygon)) mask[index] = 0;
      const ceilingBlocked = heightM !== undefined && room.ceilingHeight + EPS < heightM;
      if (ceilingBlocked) mask.fill(0);
      const { labels, sizes } = grid.components(mask);
      components.push({ widthM: sample, cellCounts: sizes.slice(1) });
      const cache = new Map<string, ReadonlyMap<number, number>>();
      const cellsOf = (anchor: RouteAnchor) => {
        const key = anchor.point ? `${portKey(anchor)}@${anchor.point.join(',')}` : portKey(anchor);
        const known = cache.get(key);
        if (known) return known;
        const port = byKey.get(portKey(anchor));
        const throat = port?.throat ? grid.centreCells(port.throat(sample)) : undefined;
        let cell = anchor.point ? grid.cellAt(anchor.point) : null;
        if (cell !== null && anchor.point) {
          const centre = grid.cellCentre(cell);
          const bridge = footprintCorners({
            cx: (anchor.point[0] + centre[0]) / 2, cz: (anchor.point[1] + centre[1]) / 2,
            width: sample + Math.abs(anchor.point[0] - centre[0]), depth: sample + Math.abs(anchor.point[1] - centre[1]), rotationY: 0,
          });
          if (distanceToBoundary(anchor.point, room.floorPolygon) < sample / 2 - EPS ||
            !footprintInsidePolygon(bridge, room.floorPolygon) || solids.some((solid) => convexPolygonsOverlap(bridge, solid.polygon))) cell = null;
        }
        const indexes = anchor.point ? (cell === null ? [] : [cell]) : throat
          ?? port?.regions.flatMap((polygon) => Array.from(grid.centreCells(polygon))) ?? [];
        const throatLabels = anchor.point && throat ? new Set(Array.from(throat, (index) => labels[index]!)) : undefined;
        const cells = new Map<number, number>();
        for (const index of indexes) {
          const label = labels[index]!;
          if (label && (!throatLabels || throatLabels.has(label)) && !cells.has(label)) cells.set(label, index);
        }
        cache.set(key, cells);
        return cells;
      };
      probes.forEach((probe, index) => {
        if (unavailable[index]) return;
        const from = cellsOf(probe.from), to = cellsOf(probe.to);
        const aperture = [probe.from, probe.to].some((anchor) => {
          const port = byKey.get(portKey(anchor));
          return (port?.openingWidthM ?? Infinity) < sample - EPS || (port?.openingHeightM ?? Infinity) < (heightM ?? 0) - EPS;
        });
        const component = !aperture && [...from.keys()].find((label) => to.has(label));
        if (component && missing) attempts[index]!.push({ widthM: sample, connected: null, reason: 'missing_geometry' });
        else if (component) attempts[index]!.push({ widthM: sample, connected: true, componentCellCount: sizes[component]!,
          from: grid.cellCentre(from.get(component)!), to: grid.cellCentre(to.get(component)!) });
        else attempts[index]!.push({ widthM: sample, connected: false,
          reason: ceilingBlocked ? 'ceiling' : aperture ? 'aperture' : from.size && to.size ? 'disconnected' : 'endpoints_blocked' });
      });
    }
  }

  const connections = probes.map((probe, index): SpatialConnection => {
    const requiredWidthM = probe.widthM ?? widthM;
    const tried = attempts[index]!;
    const tested = tried.find((attempt) => attempt.widthM === requiredWidthM);
    const connectedAtM = tried.findLast((attempt) => attempt.connected === true)?.widthM;
    const failedAtM = tried.find((attempt) => attempt.connected === false && (connectedAtM === undefined || attempt.widthM > connectedAtM))?.widthM;
    const ports = [probe.from, probe.to].map((anchor) => byKey.get(portKey(anchor)));
    const reason = unavailable[index] ?? (tested?.connected === null ? 'missing_geometry' : undefined);
    const measured = tested?.connected === true || tested?.connected === false;
    const finding = spatialFinding({
      ruleId: 'route:connection', openingIds: [probe.from, probe.to].filter((anchor) => anchor.kind === 'opening').map((anchor) => anchor.id),
      zoneIds: [...new Set(ports.flatMap((port) => port?.zoneIds ?? []))], itemIds: [...new Set(ports.flatMap((port) => port?.itemIds ?? []))],
      status: measured ? (tested.connected ? 'satisfied' : 'violated') : reason === 'not_applicable' ? 'not_applicable' : 'unmeasurable',
      evidence: measured ? 'geometry' : 'missing',
      ...(measured ? { measurement: { value: requiredWidthM, unit: 'm' } } : reason ? { reason } : {}),
    });
    return { id: probe.id, from: probe.from, to: probe.to, requiredWidthM, attempts: tried,
      bottleneckM: { ...(connectedAtM !== undefined ? { connectedAtM } : {}), ...(failedAtM !== undefined ? { failedAtM } : {}) }, finding };
  });
  return { cellSizeM: RESOLUTION_M, profile, openings: openings.map(({ access }) => access), connections, components,
    occupancyEvidence: unevenProfile || rasterUnavailable ? 'unmeasurable' : missing ? 'partial_occupancy' : 'measured',
    omittedConnections: requested - probes.length };
}
