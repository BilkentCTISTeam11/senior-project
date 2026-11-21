/**
 * CV2-16c2 §2.1: default ceiling spots for a room created from a template or the configurator. Pure and deterministic, so the
 * editor (placement, low-light warning, quota display) and the API (server-enforced quota exemption) agree by construction.
 */
import { type FixtureLight, type RoomDocument, type SceneDocument, type Vec2 } from '@keyif/scene-schema';
import { frameBands, frameOpenOf, frameProfileGeometry, hasFrameEffect, hasFrameProfile } from './frameProfile';
import { ceilingAreaRings } from './ceilingRings';
import { minCeilingOverFootprint } from './ceilingSurface';
import { footprintCorners } from './geometry';
import {
  DEFAULT_SPOT_PRODUCT_ID,
  fixtureOn,
  isDefaultSpot,
  SPOT_LUMEN_BY_PRODUCT_ID,
} from './defaultSpotProduct';
import { placementCount } from './customFurniture';
import { distancePointToSegment } from './geometry';
import {
  emittingCapturedLights,
  lightBudget,
  litIdsOf,
  resolveExterior,
  resolveFixtureLights,
  type FixtureDims,
} from './lighting';
import { ensureCounterClockwise, pointInPolygon, polygonArea, wallsOf } from './polygon';
import { structureCorners } from './structures';

export {
  DEFAULT_SPOT_PRODUCT_ID,
  fixtureOn,
  isDefaultSpot,
  LUMEN_SCALE_MAX,
  LUMEN_SCALE_MIN,
  lumenScale,
  RENDER_REFERENCE_LUMEN,
  SPOT_ASSET_BY_PRODUCT_ID,
  SPOT_LUMEN_BY_PRODUCT_ID,
} from './defaultSpotProduct';

/** The slim Ø100 surface spot (CV2-16c1 `spot-slim-100`): Ø 100 × H 35 mm. */
export const DEFAULT_SPOT_DIMS = Object.freeze({ width: 0.1, depth: 0.1, height: 0.035 });
/** Internal photometry of the default spot (CV2-16c1 `DEFAULT_SPOT_PHOTOMETRY`): the lux input only, never shown in listings. */
export const DEFAULT_SPOT_LUMEN = 1000;
export const DEFAULT_SPOT_COLOR_TEMP = 3000;
/** Target illuminance of the default layout (lx). */
export const LUX_TARGET = 200;
/** Utilisation and maintenance factors of the lumen method (`E = Φ·UF·MF / A`). */
export const UF = 0.5;
export const MF = 0.8;
/** Below this estimated artificial illuminance the Lighting sheet shows the non-blocking low-light warning (§2.6). */
export const LOW_LIGHT_LUX = 150;
/** Grid rules (§2.1 step 3): wall margin (fallback), pitch band, the wider pitch allowed only while no merge is needed. */
export const DEFAULT_SPOT_WALL_MARGIN = 0.6;
export const DEFAULT_SPOT_WALL_MARGIN_FALLBACK = 0.4;
export const DEFAULT_SPOT_PITCH_MIN = 1.2;
export const DEFAULT_SPOT_PITCH_MAX = 1.5;
export const DEFAULT_SPOT_PITCH_MAX_UNMERGED = 2.0;
/** Owner O1: rooms larger than ≈45 m² follow the lux count up to this many spots. */
export const DEFAULT_SPOT_HARD_MAX = 36;
/** Obstacle clearances (§2.1 step 4), metres, and the spot's own footprint radius. */
export const DEFAULT_SPOT_CLEARANCE = Object.freeze({
  footprintRadius: 0.05,
  ceilingEdge: 0.15,
  structure: 0.05,
  door: 0.1,
  shifts: [0.1, 0.2, 0.3] as readonly number[],
});

/**
 * Lumens per fixture type for the low-light estimate only: an internal, conservative estimate (no product carries a lumen column),
 * pinned by a test and never shown in a listing. The default spot uses its own `DEFAULT_SPOT_LUMEN`.
 */
export const FIXTURE_LUMEN_BY_TYPE: Readonly<Record<string, number>> = Object.freeze({
  CHANDELIER: 1500,
  PENDANT: 800,
  SPOT: 500,
  PANEL: 3000,
  LINEAR: 1500,
  LED_STRIP: 400,
  FLOOR_LAMP: 800,
  TABLE_LAMP: 400,
  SCONCE: 400,
});
/** An emitting fixture type missing from the table above (a future type) counts with this estimate. */
export const FIXTURE_LUMEN_FALLBACK = 500;

export interface DefaultSpotLayout {
  /** Spot centres on the floor plane (x, z), row-major in the room's own frame (rows along its longest wall). */
  points: Vec2[];
  /** The lux-derived count `N` before geometry: `clamp(⌈LUX_TARGET·A / (lumen·UF·MF)⌉, 1, HARD_MAX)` (0 for a degenerate room). */
  target: number;
  /** `count · lumen · UF · MF / A`, lx (0 for a degenerate room). */
  luxEstimate: number;
  /** Every spot gets a real light after the CV2-16a merge (desktop budget); false for rooms past ≈45 m² (the rest only glow). */
  allLit: boolean;
}

export interface DefaultSpotLayoutOptions {
  /** Owner O2: future beam footprints (floor-plane polygons). Empty until a beam type exists. */
  ceilingObstacles?: readonly (readonly Vec2[])[];
}

const EPS = 1e-9;
const round3 = (value: number) => Math.round(value * 1000) / 1000 || 0;

interface AxisOption {
  n: number;
  /** Spacing between neighbouring rows; 0 for a single centred row. */
  pitch: number;
  strict: boolean;
  relaxed: boolean;
}

/** Row counts along one axis of free extent `extent` (the inset bounding box). One centred row is always an option. */
/**
 * Bounded (review 2026-11-03, CPU): only pitches ≤ `maxPitch` and never more than `DEFAULT_SPOT_HARD_MAX` rows, so a 1 km room costs
 * no more than a small one.
 */
function axisOptions(extent: number, maxPitch: number): AxisOption[] {
  const options: AxisOption[] = [{ n: 1, pitch: 0, strict: true, relaxed: true }];
  if (extent <= EPS) return options;
  const first = Number.isFinite(maxPitch) ? Math.max(2, Math.ceil(extent / maxPitch - EPS) + 1) : 2;
  const last = Math.min(
    DEFAULT_SPOT_HARD_MAX,
    Math.floor(extent / DEFAULT_SPOT_PITCH_MIN + EPS) + 1,
  );
  for (let n = first; n <= last; n += 1) {
    const pitch = extent / (n - 1);
    if (pitch < DEFAULT_SPOT_PITCH_MIN - EPS) break;
    options.push({
      n,
      pitch,
      strict: pitch <= DEFAULT_SPOT_PITCH_MAX + EPS,
      relaxed: pitch <= DEFAULT_SPOT_PITCH_MAX_UNMERGED + EPS,
    });
  }
  return options;
}

interface Candidate {
  points: Vec2[];
  nx: number;
  nz: number;
  maxPitch: number;
  /** 0 for the 0.6 m wall margin, 1 for the 0.4 m fallback. */
  margin: number;
  /** Order of discovery (margin, then grid), the last deterministic tie-break. */
  order: number;
}

/** The room in its own frame: rotated so its longest wall (the first one, on ties) runs along +X. */
function roomFrame(polygon: readonly Vec2[]) {
  const walls = wallsOf(polygon);
  let longest = walls[0]!;
  for (const wall of walls) if (wall.length > longest.length + EPS) longest = wall;
  const angle = Math.atan2(longest.dir[1], longest.dir[0]);
  const c = Math.cos(angle);
  const s = Math.sin(angle);
  const toLocal = ([x, z]: Vec2): Vec2 => [x * c + z * s, -x * s + z * c];
  const toWorld = ([x, z]: Vec2): Vec2 => [x * c - z * s, x * s + z * c];
  return { local: polygon.map(toLocal), toWorld };
}

/** Segments a spot footprint must keep clear of, with the distance from the spot centre each needs. */
interface Obstacles {
  edges: { a: Vec2; b: Vec2; clearance: number }[];
  /** Solid floor-to-ceiling outlines (structures, future beams): the centre may not be inside them. */
  solids: (readonly Vec2[])[];
  /** LV-8d: the sloped bands of a frame PROFILE (no recessed spot sits on a slope): the centre may not lie in `outer` and outside `inner`. */
  slopes: { outer: readonly Vec2[]; inner: readonly Vec2[] }[];
  doors: { hinge: Vec2; closed: Vec2; inward: Vec2; radius: number }[];
}

function obstaclesOf(
  room: RoomDocument,
  polygon: readonly Vec2[],
  options: DefaultSpotLayoutOptions,
): Obstacles {
  const { footprintRadius, ceilingEdge, structure, door } = DEFAULT_SPOT_CLEARANCE;
  const edges: Obstacles['edges'] = [];
  const solids: Obstacles['solids'] = [];
  const slopes: Obstacles['slopes'] = [];
  const ring = (points: readonly Vec2[], clearance: number) =>
    points.forEach((a, i) => edges.push({ a, b: points[(i + 1) % points.length]!, clearance }));
  // A footprint may sit inside a dropped area, never across its edge.
  for (const area of room.ceilingAreas ?? []) {
    // LV-8a: the true outline (a split region, a band or a polygon), the rectangle corners otherwise.
    for (const edge of ceilingAreaRings(area)) ring(edge, footprintRadius + ceilingEdge); // LV-8b: and never across a ring's hole edge
  }
  if (room.ceilingFrame && hasFrameEffect(room.ceilingFrame)) {
    // LV-8d: a frame with a profile has an edge at every ring (a step or a slope foot), not only at the open centre.
    const geo = hasFrameProfile(room.ceilingFrame) ? frameProfileGeometry(room.floorPolygon, room.ceilingFrame) : null;
    if (geo?.ok) {
      for (const band of frameBands(geo)) {
        ring(band.inner, footprintRadius + ceilingEdge);
        if (!band.flat) {
          // A slope takes no spot: forbidden inside the band, and the same clearance from its outer edge as from its inner one.
          slopes.push({ outer: band.outer, inner: band.inner });
          ring(band.outer, footprintRadius + ceilingEdge);
        }
      }
    }
    else {
      const open = frameOpenOf(room.floorPolygon, room.ceilingFrame);
      if (open) ring(open, footprintRadius + ceilingEdge);
    }
  }
  for (const s of room.structures ?? []) {
    const corners = structureCorners(s);
    solids.push(corners);
    ring(corners, footprintRadius + structure);
  }
  for (const obstacle of options.ceilingObstacles ?? []) {
    if (obstacle.length < 3) continue;
    solids.push(obstacle);
    ring(obstacle, footprintRadius + structure);
  }
  // A door's swing sector, on the side its leaf opens (inward only: an outward leaf sweeps outside the room).
  // As `resolveFixtureLights` and the stored openings: the room's own polygon order.
  const walls = wallsOf(room.floorPolygon);
  const doors: Obstacles['doors'] = [];
  for (const opening of room.openings ?? []) {
    if (opening.type !== 'DOOR' || !opening.swing.startsWith('INWARD')) continue;
    const wall = walls[opening.wallIndex];
    if (!wall) continue;
    const atEnd = opening.swing.endsWith('RIGHT');
    const along = atEnd ? opening.offset + opening.width : opening.offset;
    doors.push({
      hinge: [wall.start[0] + wall.dir[0] * along, wall.start[1] + wall.dir[1] * along],
      closed: atEnd ? [-wall.dir[0], -wall.dir[1]] : wall.dir,
      inward: wall.inwardNormal,
      radius: opening.width + door + footprintRadius,
    });
  }
  return { edges, solids, slopes, doors };
}

function blocked(point: Vec2, obstacles: Obstacles): boolean {
  if (obstacles.solids.some((solid) => pointInPolygon(point, solid))) return true;
  if (obstacles.slopes.some((s) => pointInPolygon(point, s.outer) && !pointInPolygon(point, s.inner))) return true;
  if (
    obstacles.edges.some(
      (edge) => distancePointToSegment(point, edge.a, edge.b) < edge.clearance - EPS,
    )
  )
    return true;
  const pad = DEFAULT_SPOT_CLEARANCE.door + DEFAULT_SPOT_CLEARANCE.footprintRadius;
  return obstacles.doors.some((d) => {
    const dx = point[0] - d.hinge[0];
    const dz = point[1] - d.hinge[1];
    return (
      Math.hypot(dx, dz) <= d.radius + EPS &&
      dx * d.closed[0] + dz * d.closed[1] >= -pad &&
      dx * d.inward[0] + dz * d.inward[1] >= -pad
    );
  });
}

/** Inside the room and at least `margin` from every wall (the inset region, robust for L-shapes). */
function insideInset(point: Vec2, polygon: readonly Vec2[], margin: number): boolean {
  if (!pointInPolygon(point, polygon)) return false;
  for (let i = 0; i < polygon.length; i += 1) {
    if (
      distancePointToSegment(point, polygon[i]!, polygon[(i + 1) % polygon.length]!) <
      margin - 1e-6
    )
      return false;
  }
  return true;
}

function gridCandidates(
  frame: ReturnType<typeof roomFrame>,
  obstacles: Obstacles,
  margin: number,
  accept: (x: AxisOption, z: AxisOption) => boolean,
  maxPitch: number,
  marginIndex: number,
  orderBase: number,
): Candidate[] {
  const xs = frame.local.map((p) => p[0]);
  const zs = frame.local.map((p) => p[1]);
  const minX = Math.min(...xs);
  const maxX = Math.max(...xs);
  const minZ = Math.min(...zs);
  const maxZ = Math.max(...zs);
  const extentX = maxX - minX - 2 * margin;
  const extentZ = maxZ - minZ - 2 * margin;
  const rows = (min: number, max: number, option: AxisOption) =>
    option.n === 1
      ? [(min + max) / 2]
      : Array.from({ length: option.n }, (_, i) => min + margin + i * option.pitch);
  const result: Candidate[] = [];
  let order = orderBase;
  for (const ox of axisOptions(extentX, maxPitch)) {
    for (const oz of axisOptions(extentZ, maxPitch)) {
      // A grid of more than 36 points is never used: skipped before any point is built.
      if (ox.n * oz.n > DEFAULT_SPOT_HARD_MAX || !accept(ox, oz)) continue;
      const points: Vec2[] = [];
      for (const z of rows(minZ, maxZ, oz)) {
        for (const x of rows(minX, maxX, ox)) {
          const place = (lx: number): Vec2 | null => {
            if (!insideInset([lx, z], frame.local, margin)) return null;
            const world = frame.toWorld([lx, z]);
            return blocked(world, obstacles) ? null : world;
          };
          let spot = place(x);
          // Blocked: shift along its row, nearest first, else drop.
          for (const shift of DEFAULT_SPOT_CLEARANCE.shifts) {
            if (spot) break;
            spot = place(x + shift) ?? place(x - shift);
          }
          if (spot) points.push([round3(spot[0]), round3(spot[1])]);
        }
      }
      result.push({
        points,
        nx: ox.n,
        nz: oz.n,
        maxPitch: Math.max(ox.pitch, oz.pitch),
        margin: marginIndex,
        order: order++,
      });
    }
  }
  return result;
}

/**
 * The item id of the `index`-th default spot (row-major). Ids share one prefix and a zero-padded index, so their `localeCompare`
 * order (the CV2-16a merge's last tie-break) is the layout order: the placed spots merge exactly as `defaultSpotLayout` simulated.
 */
export function defaultSpotItemId(prefix: string, index: number): string {
  return `${prefix}-ds${String(index).padStart(2, '0')}`;
}

const spotDims: FixtureDims = {
  productId: DEFAULT_SPOT_PRODUCT_ID,
  fixtureType: 'SPOT',
  ...DEFAULT_SPOT_DIMS,
  anchorType: 'CEILING',
};

/** A default spot's `lighting.fixtures` entry without its item id. */
export type DefaultSpotStamp = Omit<FixtureLight, 'itemId'>;

/**
 * CV2-20 (14.15.4): the `lighting.fixtures` entry of every default spot of a NEW room (one per point, in order), the single source for
 * both the placement (`withDefaultSpots`) and the merge simulation (`allSpotsLit`), so the layout can never report "all lit" for a
 * look the placed scene does not have. 20a1 keeps today's entry (`on`, brightness 1, 3000 K, no `beam`, no `optic`): the stamped
 * beam and wash of P9 arrive with 20f2, which is why `room`, `product` and `look` are already part of the signature and unused here.
 */
export function defaultSpotStamps(
  _room: RoomDocument,
  points: readonly (readonly [number, number])[],
  _product: { productId: string },
  _look?: number,
): DefaultSpotStamp[] {
  return points.map(() => ({ on: true, intensity: 1, colorTemp: DEFAULT_SPOT_COLOR_TEMP }));
}

/** CV2-23 C0c: the height of a default spot at (x, z): it hangs from the lowest ceiling over its footprint. */
export function defaultSpotY(room: Parameters<typeof minCeilingOverFootprint>[0], x: number, z: number): number {
  return (
    minCeilingOverFootprint(
      room,
      footprintCorners({ cx: x, cz: z, width: DEFAULT_SPOT_DIMS.width, depth: DEFAULT_SPOT_DIMS.depth, rotationY: 0 }),
    ) - DEFAULT_SPOT_DIMS.height
  );
}

/** CV2-16a merge simulation: do all spots get a real light (desktop budget)? */
function allSpotsLit(room: RoomDocument, points: readonly Vec2[]): boolean {
  if (points.length === 0) return true;
  const stamps = defaultSpotStamps(room, points, { productId: DEFAULT_SPOT_PRODUCT_ID });
  const items = points.map(([x, z], i) => ({
    id: defaultSpotItemId('spot', i),
    productId: DEFAULT_SPOT_PRODUCT_ID,
    variantId: null,
    assetVersion: 1,
    position: { x, y: defaultSpotY(room, x, z), z },
    rotationY: 0,
    anchor: 'CEILING' as const,
    origin: 'MANUAL' as const,
  }));
  const scene = {
    items,
    lighting: {
      preset: 'DAYLIGHT',
      fixtureItemId: null,
      fixtures: items.map((item, i) => ({ itemId: item.id, ...stamps[i]! })),
      defaultSpotIds: items.map((item) => item.id),
      defaultSpotsOn: true,
    },
  } as unknown as SceneDocument;
  const lit = litIdsOf(
    resolveFixtureLights({
      room,
      scene,
      fixtures: new Map([[DEFAULT_SPOT_PRODUCT_ID, spotDims]]),
      budget: lightBudget('desktop'),
      capturedLights: false,
    }),
  );
  return lit.size === points.length;
}

/** At most this many candidate grids get the merge simulation per tier (review 2026-11-03, CPU bound). */
const MERGE_SIMULATIONS = 8;

const byPreference = (a: Candidate, b: Candidate) =>
  a.points.length - b.points.length ||
  a.margin - b.margin ||
  a.maxPitch - b.maxPitch ||
  a.nx - b.nx ||
  a.order - b.order;

/**
 * Smallest count first (ties: margin 0.6 before 0.4, smaller max pitch, fewer columns, discovery order); the first all-lit one,
 * else the first at the preferred margin (0.6 when any 0.6 grid reaches N).
 */
function select(
  room: RoomDocument,
  candidates: Candidate[],
): { candidate: Candidate; allLit: boolean } {
  const sorted = [...candidates].sort(byPreference);
  // The merge simulation is the costly step: only the most preferred few grids are simulated.
  for (const candidate of sorted.slice(0, MERGE_SIMULATIONS))
    if (allSpotsLit(room, candidate.points)) return { candidate, allLit: true };
  const margin = Math.min(...sorted.map((c) => c.margin));
  return { candidate: sorted.find((c) => c.margin === margin)!, allLit: false };
}

const EMPTY: DefaultSpotLayout = Object.freeze({
  points: [],
  target: 0,
  luxEstimate: 0,
  allLit: true,
}) as DefaultSpotLayout;

/** The lux-derived default spot count `N` for a floor area (m²). */
export function defaultSpotTarget(area: number): number {
  if (!(area > 0) || !Number.isFinite(area)) return 0;
  const n = Math.ceil((LUX_TARGET * area) / (DEFAULT_SPOT_LUMEN * UF * MF) - 1e-9);
  return Math.max(1, Math.min(DEFAULT_SPOT_HARD_MAX, n));
}

/**
 * The default spot layout of a room (§2.1): `N` from the lux target, a grid of 1.2–1.5 m (up to 2.0 m while ≤ 6 spots need no merge)
 * ≈0.6 m (else 0.4 m) from the walls in the room's own frame, clear of dropped-ceiling edges, structures, door swings and future
 * beams; the smallest count ≥ N whose spots are all lit after the CV2-16a merge, else the smallest count ≥ N (≤ 36), else the largest.
 *
 * When no grid inside the pitch band reaches N within 36 spots (rooms past ≈80 m²), the grid may widen past 1.5 m so that 36 spots
 * still cover the room evenly (owner O1: follow the lux count up to 36).
 */
export function defaultSpotLayout(
  room: RoomDocument,
  options: DefaultSpotLayoutOptions = {},
): DefaultSpotLayout {
  if (room.floorPolygon.length < 3) return EMPTY;
  const polygon = ensureCounterClockwise(room.floorPolygon);
  const area = polygonArea(polygon);
  const target = defaultSpotTarget(area);
  if (target === 0) return EMPTY;
  const frame = roomFrame(polygon);
  const obstacles = obstaclesOf(room, polygon, options);
  const margins = [DEFAULT_SPOT_WALL_MARGIN, DEFAULT_SPOT_WALL_MARGIN_FALLBACK];
  const all: Candidate[] = [];
  let order = 0;
  /** One tier at both margins: its grids reaching N within 36 spots, or null. A 0.4 grid is a candidate too, so an all-lit
   *  0.4 layout wins over a 0.6 one that is not all-lit; without any all-lit grid the 0.6 margin is kept when it reaches N. */
  const tier = (
    accept: (x: AxisOption, z: AxisOption) => boolean,
    keep: (c: Candidate) => boolean,
    maxPitch: number,
  ) => {
    const reaching: Candidate[] = [];
    margins.forEach((margin, index) => {
      const candidates = gridCandidates(
        frame,
        obstacles,
        margin,
        accept,
        maxPitch,
        index,
        order,
      ).filter(keep);
      order += 1000;
      all.push(...candidates);
      reaching.push(
        ...candidates.filter(
          (c) => c.points.length >= target && c.points.length <= DEFAULT_SPOT_HARD_MAX,
        ),
      );
    });
    return reaching.length ? finish(area, target, select(room, reaching)) : null;
  };
  // 1. The pitch band (the wider pitch only while ≤ 6 spots, i.e. without a merge).
  const band = tier(
    (x, z) => (x.strict && z.strict) || (x.relaxed && z.relaxed),
    (c) => c.maxPitch <= DEFAULT_SPOT_PITCH_MAX + EPS || c.points.length <= 6,
    DEFAULT_SPOT_PITCH_MAX_UNMERGED,
  );
  if (band) return band;
  // 2. Large rooms: no grid in the band reaches N within 36 spots, so the pitch widens (still ≥ 1.2 m).
  const wide = tier(
    () => true,
    (c) => c.points.length <= DEFAULT_SPOT_HARD_MAX,
    Infinity,
  );
  if (wide) return wide;
  // 3. The geometry cannot reach N (tiny or narrow rooms): the largest count (ties: smaller max pitch, fewer columns, margin 0.6).
  const usable = all.filter((c) => c.points.length > 0 && c.points.length <= DEFAULT_SPOT_HARD_MAX);
  if (!usable.length) return { ...EMPTY, target };
  const largest = Math.max(...usable.map((c) => c.points.length));
  const best = usable.filter((c) => c.points.length === largest).sort(byPreference)[0]!;
  return finish(area, target, { candidate: best, allLit: allSpotsLit(room, best.points) });
}

function finish(
  area: number,
  target: number,
  chosen: { candidate: Candidate; allLit: boolean },
): DefaultSpotLayout {
  const count = chosen.candidate.points.length;
  return {
    points: chosen.candidate.points,
    target,
    luxEstimate: (count * DEFAULT_SPOT_LUMEN * UF * MF) / area,
    allLit: chosen.allLit,
  };
}

/** Slack (spots) of the room-based cap over one spot per m² (review 2026-11-03). */
export const DEFAULT_SPOT_CAP_SLACK = 4;

/**
 * How many default spots a room may hold quota-free (§2.5, review 2026-11-03): a closed form of the floor area alone, O(polygon size),
 * `clamp(⌈A⌉ + 4, 1, 36)` (0 for a degenerate floor). It never calls the layout (the server runs it on every save and share copy). A
 * property test pins `defaultSpotLayout(room).points.length ≤ defaultSpotCap(room)` over rectangles, thin rooms, L-shapes, rotations,
 * doors, dropped ceilings and columns from 1 m to 120 m: the layout overshoots N = ⌈A/2⌉ by the pitch band, and a 0.8 m wide room
 * reaches ≈ 0.83 spots per m², so one per m² plus the slack bounds both. The slack also keeps small room edits from moving the cap
 * below the spots already placed.
 */
export function defaultSpotCap(room: Pick<RoomDocument, 'floorPolygon'>): number {
  const area = room.floorPolygon.length >= 3 ? polygonArea(room.floorPolygon) : 0;
  if (!(area > EPS) || !Number.isFinite(area)) return 0;
  return Math.max(
    1,
    Math.min(DEFAULT_SPOT_HARD_MAX, Math.ceil(area - 1e-9) + DEFAULT_SPOT_CAP_SLACK),
  );
}

/**
 * The default spots that are exempt from the placement quota: the first `defaultSpotCap(room)` items, in scene order, that are listed
 * in `defaultSpotIds` and still show the default product. `countedPlacements` and the PLACE-event skip use this one set.
 */
export function exemptDefaultSpotIds(
  scene: Pick<SceneDocument, 'items' | 'lighting'>,
  room: Pick<RoomDocument, 'floorPolygon'> | null | undefined,
): Set<string> {
  if (!room || !scene.lighting.defaultSpotIds?.length) return new Set();
  const cap = defaultSpotCap(room);
  const ids = new Set<string>();
  for (const item of scene.items) {
    if (ids.size >= cap) break;
    if (isDefaultSpot(scene, item)) ids.add(item.id);
  }
  return ids;
}

/** The most items one design may hold with origin `MATCH` (the abuse limit that replaces the plan quota for matcher placements). */
export const MATCH_PLACEMENT_CAP = 64;

/**
 * The most surface guests (anchor SURFACE, origin `MATCH`) one host item may hold (M9-4 P3 review S2): a flat bound, so one `surface[]` entry
 * ("2 cushions") cannot back dozens of identical free guests on one carrier. The server refuses more with `MATCH_ORIGIN_INVALID {reason: 'cap'}`
 * and the editor makes the guest past the bound a MANUAL (counted) placement.
 */
export const MATCH_GUESTS_PER_HOST = 8;

/**
 * The number of placements that count toward the per-design limit (§2.5): the CV3 §9 count (`placementCount`: a kitchen run
 * is one placement, its modules and slotted appliances are free) of every item except the exempt default spots and the items the
 * scan-to-editor matcher placed (origin `MATCH`, owner decision 2026-11-14: they do not use the plan's placement quota; the server only
 * accepts that origin for a real scan replacement of a room that has a matcher run, and at most `MATCH_PLACEMENT_CAP` per design).
 */
export function countedPlacements(
  scene: Pick<SceneDocument, 'items' | 'lighting' | 'kitchenRuns' | 'compositions'>,
  room: Pick<RoomDocument, 'floorPolygon'> | null | undefined,
): number {
  // Matcher items never take one of the default spots' exemption slots (the cap picks the first listed default-product items).
  const nonMatch = { ...scene, items: scene.items.filter((item) => item.origin !== 'MATCH') };
  const exempt = exemptDefaultSpotIds(nonMatch, room);
  const counted = scene.items.filter((item) => !exempt.has(item.id));
  // The count is judged on the whole scene (slots and compositions need every item); then the plain matcher items, which `placementCount`
  // counted one each, are taken off. A MATCH item that is a kitchen module, a slotted guest or a group member keeps its normal accounting.
  const matchFree = counted.filter(
    (item) => item.origin === 'MATCH' && item.slot === undefined && item.runId === undefined && item.compositionId === undefined && item.config === undefined,
  ).length;
  return placementCount({ ...scene, items: counted }) - matchFree;
}

/** A product's lumen for the estimate: the default spot's own, else the internal per-type table, else the fallback. */
export function defaultLumenOf(product: Pick<FixtureDims, 'productId' | 'fixtureType'>): number {
  // §11: a mapped spot size counts its own lumen (a Ø200 swap = 3000 lm); the default Ø100 is 1000 lm.
  const mapped = SPOT_LUMEN_BY_PRODUCT_ID[product.productId];
  if (mapped !== undefined) return mapped;
  if (product.productId === DEFAULT_SPOT_PRODUCT_ID) return DEFAULT_SPOT_LUMEN;
  if (product.fixtureType === 'NONE') return 0;
  return FIXTURE_LUMEN_BY_TYPE[product.fixtureType] ?? FIXTURE_LUMEN_FALLBACK;
}

/**
 * Estimated artificial illuminance (lx) of the design (§2.6): Σ over emitting fixtures that are on of
 * `lumen × intensity × UF × MF / A`. Daylight is never counted. A degenerate room gives 0 (never NaN).
 */
export function estimateIlluminance(
  room: Pick<RoomDocument, 'floorPolygon'> & Partial<Pick<RoomDocument, 'ceilingHeight' | 'capturedObjects'>>,
  scene: Pick<SceneDocument, 'items' | 'lighting'> & Partial<Pick<SceneDocument, 'capturedEdits'>>,
  fixtures: ReadonlyMap<string, Pick<FixtureDims, 'productId' | 'fixtureType'>>,
  lumenOf: (product: Pick<FixtureDims, 'productId' | 'fixtureType'>) => number = defaultLumenOf,
): number {
  const area = room.floorPolygon.length >= 3 ? polygonArea(room.floorPolygon) : 0;
  if (!(area > EPS) || !Number.isFinite(area)) return 0;
  const overrides = new Map(scene.lighting.fixtures?.map((f) => [f.itemId, f]));
  let lumen = 0;
  for (const item of scene.items) {
    const dims = fixtures.get(item.productId);
    if (!dims || !dims.fixtureType || dims.fixtureType === 'NONE' || !fixtureOn(scene, item))
      continue;
    const value = lumenOf(dims) * (overrides.get(item.id)?.intensity ?? 1);
    if (Number.isFinite(value) && value > 0) lumen += value;
  }
  // M9-1c2-c: the scanned lamps that are on count like placed ones (the low-light banner is off with a scanned chandelier lit).
  if (room.capturedObjects?.length && room.ceilingHeight !== undefined) {
    const captured = emittingCapturedLights(
      { room: { ...room, ceilingHeight: room.ceilingHeight, capturedObjects: room.capturedObjects }, scene },
      { respectSwitches: true },
    );
    for (const light of captured) {
      const value = lumenOf({ productId: light.id, fixtureType: light.fixtureType }) * (overrides.get(light.id)?.intensity ?? 1);
      if (Number.isFinite(value) && value > 0) lumen += value;
    }
  }
  return (lumen * UF * MF) / area;
}

/**
 * Owner O4 (2026-11-03): the low-light warning reads the room's CURRENT light, daylight through the windows included. External
 * horizontal illuminance (lx) the daylight estimate assumes per retired preset when the scene has no editable exterior light: a
 * bright overcast sky for the day presets, none for the evening/night ones. An internal estimate, pinned by a test.
 */
export const EXTERNAL_DAYLIGHT_LUX: Readonly<Record<SceneDocument['lighting']['preset'], number>> =
  Object.freeze({
    DAYLIGHT: 10000,
    COOL_WHITE: 7000,
    WARM_EVENING: 0,
    DIM: 0,
  });
/** Average daylight factor per unit of glazing-to-floor ratio: ratio 0.2 → DF 2 % (a common rule of thumb, glazing transmittance included). */
export const DAYLIGHT_FACTOR_PER_GLAZING_RATIO = 0.1;

/** The external illuminance now: the editable sun (none in night mode; its intensity and elevation scale it), else the preset's. */
export function externalIlluminance(lighting: SceneDocument['lighting']): number {
  if (!lighting.exterior) return EXTERNAL_DAYLIGHT_LUX[lighting.preset] ?? 0;
  const exterior = resolveExterior(lighting);
  if (exterior.mode === 'MOON') return 0;
  const elevation = Math.max(0.2, Math.sin((exterior.elevation * Math.PI) / 180));
  return EXTERNAL_DAYLIGHT_LUX.DAYLIGHT * exterior.intensity * elevation;
}

/**
 * Estimated average daylight (lx) on the floor: `E_ext × 0.1 × glazed area / floor area`, the glazed area being every window of the
 * room's outer walls (width × height). Orientation and direct sun are not modelled (a simple average). No windows, night or a
 * degenerate floor give 0 (never NaN).
 */
export function estimateDaylight(
  room: Pick<RoomDocument, 'floorPolygon' | 'openings'>,
  lighting: SceneDocument['lighting'],
): number {
  const area = room.floorPolygon.length >= 3 ? polygonArea(room.floorPolygon) : 0;
  if (!(area > EPS) || !Number.isFinite(area)) return 0;
  const glazed = (room.openings ?? [])
    .filter((o) => o.type === 'WINDOW')
    .reduce((sum, o) => sum + Math.max(0, o.width) * Math.max(0, o.height), 0);
  const lux = externalIlluminance(lighting) * DAYLIGHT_FACTOR_PER_GLAZING_RATIO * (glazed / area);
  return Number.isFinite(lux) && lux > 0 ? lux : 0;
}

/** The room's current light for the warning (§2.6 as amended by O4): lamps that are on plus daylight in the active preset. */
export function estimateRoomIlluminance(
  room: Pick<RoomDocument, 'floorPolygon' | 'openings'>,
  scene: Pick<SceneDocument, 'items' | 'lighting'>,
  fixtures: ReadonlyMap<string, Pick<FixtureDims, 'productId' | 'fixtureType'>>,
  lumenOf?: (product: Pick<FixtureDims, 'productId' | 'fixtureType'>) => number,
): { lux: number; artificial: number; daylight: number } {
  const artificial = estimateIlluminance(room, scene, fixtures, lumenOf);
  const daylight = estimateDaylight(room, scene.lighting);
  return { lux: artificial + daylight, artificial, daylight };
}
