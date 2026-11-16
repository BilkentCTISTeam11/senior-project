import {
  classifyCapturedObjects,
  ensureCounterClockwise,
  polygonArea,
  pointInPolygon,
  validatePolygon,
  wallsOf,
} from '@keyif/scene-engine';
import {
  ROOM_CEILING_MIN,
  ROOM_CEILING_MAX,
  RoomDocumentSchema,
  roomPlanBaseKey,
  getCaptureKeyDef,
  OpeningCaptureConfidenceSchema,
  isEntranceOpening,
  type Vec2,
  type Vec3,
} from '@keyif/scene-schema';
import {
  CaptureNormalizationError,
  MAX_DROPPED_ITEMS,
  type CaptureWarning,
  type DroppedOpening,
  type CaptureElement,
  type CaptureResult,
  type CaptureRoomInput,
  type CaptureTransform,
  type CaptureMeta,
  type CaptureAttributes,
  type CaptureMark,
} from './types';
import { normalizedColor, wallEdgeColors } from './colors';
import { FLAT_DETECTED_KEYS, detectedMarkSize, markSize, pickableCaptureKey } from './markDefaults';
import { normalizeSurfaceSuggestions } from './surfaceLane';
import { isHarmlessCover, resolveOpeningOverlaps } from './openingOverlaps';
import { placeInteriorWalls, type InteriorCandidate, type InteriorParent } from './interiorWalls';

const attributeValues: Record<keyof CaptureAttributes, readonly string[]> = {
  chairType: ['dining', 'stool', 'swivel', 'unidentified'],
  chairLegType: ['four', 'star', 'unidentified'],
  chairArmType: ['existing', 'missing'],
  chairBackType: ['existing', 'missing'],
  sofaType: ['rectangular', 'lShaped', 'lShapedExtension', 'singleSeat', 'unidentified'],
  tableType: ['coffee', 'dining', 'unidentified'],
  tableShapeType: ['rectangular', 'circularElliptic', 'lShaped', 'unidentified'],
  storageType: ['cabinet', 'shelf'],
};
function sanitizeAttributes(value: CaptureAttributes | undefined): CaptureAttributes | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const entries = Object.entries(value).filter(
    ([key, candidate]) =>
      Object.hasOwn(attributeValues, key) &&
      typeof candidate === 'string' &&
      attributeValues[key as keyof CaptureAttributes].includes(candidate),
  );
  return entries.length ? Object.fromEntries(entries) : undefined;
}

const CLUSTER_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const finite = (n: number) => Number.isFinite(n);
const clamp = (n: number, min: number, max: number) => Math.min(max, Math.max(min, n));
/** A detected floor or ceiling box farther than this outside the floor polygon is dropped, not clamped (fixes C4). */
export const DETECTED_OUTSIDE_MAX = 0.5;
function checkMatrix(m: CaptureTransform) {
  if (m.length !== 16 || !m.every(finite)) throw new CaptureNormalizationError('INVALID_SCAN');
}
function world(m: CaptureTransform, p: Vec3): Vec3 {
  checkMatrix(m);
  const point = {
    x: m[0] * p.x + m[4] * p.y + m[8] * p.z + m[12],
    y: m[1] * p.x + m[5] * p.y + m[9] * p.z + m[13],
    z: m[2] * p.x + m[6] * p.y + m[10] * p.z + m[14],
  };
  if (!Object.values(point).every(finite)) throw new CaptureNormalizationError('INVALID_SCAN');
  return point;
}
const centre = (e: CaptureElement) => world(e.transform, { x: 0, y: 0, z: 0 });
function segmentDistance(point: Vec2, start: Vec2, end: Vec2): number {
  const dx = end[0] - start[0],
    dz = end[1] - start[1];
  const lengthSquared = dx * dx + dz * dz;
  const along = lengthSquared
    ? clamp(((point[0] - start[0]) * dx + (point[1] - start[1]) * dz) / lengthSquared, 0, 1)
    : 0;
  return Math.hypot(point[0] - start[0] - along * dx, point[1] - start[1] - along * dz);
}

interface OpeningSpan {
  centre: Vec2;
  dir: Vec2;
  width: number;
}
/** Douglas–Peucker on each arc of the closed polygon, with deterministic endpoints. */
function simplify(input: Vec2[], openingSpans: OpeningSpan[]): Vec2[] {
  const points: Vec2[] = [];
  for (const point of input) {
    const previous = points.at(-1);
    if (!previous || Math.hypot(point[0] - previous[0], point[1] - previous[1]) >= 0.02)
      points.push(point);
  }
  if (
    points.length > 1 &&
    Math.hypot(points[0]![0] - points.at(-1)![0], points[0]![1] - points.at(-1)![1]) < 0.02
  )
    points.pop();
  if (points.length < 3) return points;

  const lexicographic = (a: Vec2, b: Vec2) => a[0] - b[0] || a[1] - b[1];
  const start = points.reduce(
    (best, point, index) => (lexicographic(point, points[best]!) < 0 ? index : best),
    0,
  );
  const ring = [...points.slice(start), ...points.slice(0, start)];
  const opposite = ring.reduce((best, point, index) => {
    const distance = Math.hypot(point[0] - ring[0]![0], point[1] - ring[0]![1]);
    const previous = Math.hypot(ring[best]![0] - ring[0]![0], ring[best]![1] - ring[0]![1]);
    return distance > previous || (distance === previous && lexicographic(point, ring[best]!) < 0)
      ? index
      : best;
  }, 1);
  function simplifyArc(arc: Vec2[]): Vec2[] {
    const keep = new Set([0, arc.length - 1]);
    const pending: [number, number][] = [[0, arc.length - 1]];
    while (pending.length) {
      const [first, last] = pending.pop()!;
      let furthest = -1,
        maxDistance = 0.03;
      for (let i = first + 1; i < last; i++) {
        const distance = segmentDistance(arc[i]!, arc[first]!, arc[last]!);
        if (distance > maxDistance) {
          maxDistance = distance;
          furthest = i;
        }
      }
      if (furthest >= 0) {
        keep.add(furthest);
        pending.push([first, furthest], [furthest, last]);
      }
    }
    return arc.filter((_, i) => keep.has(i));
  }
  const basic = [
    ...simplifyArc(ring.slice(0, opposite + 1)).slice(0, -1),
    ...simplifyArc([...ring.slice(opposite), ring[0]!]).slice(0, -1),
  ];
  const anchors = new Set([0, opposite]);
  for (const opening of openingSpans) {
    if (!Math.hypot(...opening.dir)) continue;
    if (
      wallsOf(basic).some(
        (wall) =>
          wall.length >= opening.width &&
          segmentDistance(opening.centre, wall.start, wall.end) <= 0.3 &&
          Math.abs(wall.dir[0] * opening.dir[0] + wall.dir[1] * opening.dir[1]) >=
            Math.cos(Math.PI / 18),
      )
    )
      continue;
    // Keep jamb-adjacent scan vertices when they can form one valid chord. Otherwise a
    // curved wall can be split into segments shorter than even the minimum opening width.
    const jamb = (side: -1 | 1) => {
      const target: Vec2 = [
        opening.centre[0] + (side * opening.dir[0] * opening.width) / 2,
        opening.centre[1] + (side * opening.dir[1] * opening.width) / 2,
      ];
      return ring
        .map((point, index) => ({
          point,
          index,
          along:
            (point[0] - opening.centre[0]) * opening.dir[0] +
            (point[1] - opening.centre[1]) * opening.dir[1],
          distance: Math.hypot(point[0] - target[0], point[1] - target[1]),
        }))
        .filter((candidate) => side * candidate.along >= opening.width / 2)
        .sort((a, b) => a.distance - b.distance)[0];
    };
    const left = jamb(-1),
      right = jamb(1);
    if (!left || !right || left.index === right.index) continue;
    const dx = right.point[0] - left.point[0],
      dz = right.point[1] - left.point[1];
    const length = Math.hypot(dx, dz);
    if (
      segmentDistance(opening.centre, left.point, right.point) > 0.3 ||
      Math.abs(dx * opening.dir[0] + dz * opening.dir[1]) / length < Math.cos(Math.PI / 18)
    )
      continue;
    anchors.add(left.index);
    anchors.add(right.index);
  }
  const ordered = [...anchors].sort((a, b) => a - b);
  return ordered.flatMap((first, index) => {
    const last = ordered[(index + 1) % ordered.length]!;
    const arc =
      last > first
        ? ring.slice(first, last + 1)
        : [...ring.slice(first), ...ring.slice(0, last + 1)];
    return simplifyArc(arc).slice(0, -1);
  });
}

/** A rigid Y rotation, never a reflection; the same frame is used for every scan element. */
/**
 * M9-7b S2: the `captureQuality` v1 of one detected box, from the mark's own fields (score, n, the measured size), the size the normaliser kept and where the yaw
 * came from. Numbers only. `undefined` when the mark has no usable score or observation count (an older native build): no field is better than a made-up one.
 * Per axis: MEASURED (the detector's value was kept), CLAMPED (`detectedMarkSize` moved it to a bound) or DEFAULT (a per-class constant: the depth of an upright key,
 * the height of a flat one).
 */
export function detectedCaptureQuality(input: {
  mark: Pick<CaptureMark, 'score' | 'n' | 'tier'>;
  size: { width: number; depth: number; height: number };
  measured: readonly [number, number] | undefined;
  flat: boolean;
  wallAttached: boolean;
  snappedToWall: boolean;
  rawBottom?: number;
}): NonNullable<CaptureRoomInput['capturedObjects'][number]['captureQuality']> | undefined {
  const { mark, size, measured, flat } = input;
  if (!measured || !Number.isFinite(mark.score) || mark.score! < 0 || mark.score! > 1 || !Number.isInteger(mark.n) || mark.n! < 1 || mark.n! > 10000) return undefined;
  const status = (kept: number, raw: number) => (Math.abs(kept - raw) <= 1e-9 ? 'MEASURED' : 'CLAMPED');
  const second = flat ? status(size.depth, measured[1]) : status(size.height, measured[1]);
  return {
    v: 1,
    score: Math.round(mark.score! * 1000) / 1000,
    n: mark.n!,
    size: { w: status(size.width, measured[0]), h: flat ? 'DEFAULT' : second, d: flat ? second : 'DEFAULT' },
    // Where `rotationY` came from: a wall's normal (a wall item, or a floor or flat item the normaliser snapped to a wall), else nothing (a floor box far from a
    // wall keeps yaw 0, a ceiling box has none): the editor must not read that 0 as a front.
    facing: input.snappedToWall ? 'WALL' : 'NONE',
    ...(input.rawBottom !== undefined && Number.isFinite(input.rawBottom) && input.rawBottom >= -5 && input.rawBottom <= 10 ? { preSnap: { baseYM: Math.round(input.rawBottom * 1000) / 1000 } } : {}),
    ...(mark.tier === 'low' ? { tier: 'LOW' as const } : {}),
  };
}

export function normalizeCapture(raw: CaptureResult): {
  input: CaptureRoomInput;
  warnings: CaptureWarning[];
  meta: CaptureMeta;
} {
  if (raw.version !== 1 && raw.version !== 2)
    throw new CaptureNormalizationError('UNSUPPORTED_VERSION');
  if (!raw.floors.length) throw new CaptureNormalizationError('NO_FLOOR');
  const warnings: CaptureWarning[] = [];
  let openingsDropped = 0,
    objectsDropped = 0,
    sillsClamped = 0;
  // P3-2f7d: what each counted opening drop was and why (the count stays the source of truth). P3-2g: an interior-wall
  // candidate holds a `null` slot here until §4 decides; a kept one leaves no item.
  const droppedOpenings: (DroppedOpening | null)[] = [];
  const dropOpening = (type: DroppedOpening['type'], width: number, reason: DroppedOpening['reason'], diagnostics: Partial<DroppedOpening> = {}) => {
    openingsDropped++;
    droppedOpenings.push({ type, width: finite(width) ? width : null, reason, ...diagnostics });
  };
  const interiorCandidates: InteriorCandidate[] = [];
  const floors = raw.floors.map((f) => f.polygonCorners.map((p) => world(f.transform, p)));
  const corners = floors.reduce((largest, f) =>
    polygonArea(f.map((p) => [p.x, p.z])) > polygonArea(largest.map((p) => [p.x, p.z]))
      ? f
      : largest,
  );
  // P3-2g §4.1: with v2, only the kept floor's story has interior-wall candidates.
  const keptStory = raw.version === 2 ? raw.floors[floors.indexOf(corners)]?.story : undefined;
  if (floors.length > 1)
    warnings.push({ code: 'MULTIPLE_FLOORS', params: { count: floors.length } });
  if (corners.length < 3) throw new CaptureNormalizationError('INVALID_POLYGON');
  const floorY = corners.reduce((sum, p) => sum + p.y, 0) / corners.length;
  const floorDifference =
    Math.max(...corners.map((p) => p.y)) - Math.min(...corners.map((p) => p.y));
  if (floorDifference > 0.02)
    warnings.push({
      code: 'UNEVEN_FLOOR',
      params: { differenceCm: Math.round(floorDifference * 10000) / 100 },
    });
  // Pick an undirected longest edge: opposite winding must not change the chosen room frame.
  const edges = corners
    .map((p, i) => {
      const q = corners[(i + 1) % corners.length]!;
      let dx = q.x - p.x,
        dz = q.z - p.z;
      if (dx < 0 || (Math.abs(dx) < 1e-12 && dz < 0)) {
        dx = -dx;
        dz = -dz;
      }
      return { dx, dz, length: Math.hypot(dx, dz), angle: Math.atan2(dz, dx) };
    })
    .sort((a, b) => b.length - a.length || a.angle - b.angle);
  const rotation = edges[0]!.angle;
  const cos = Math.cos(rotation),
    sin = Math.sin(rotation);
  const rotate = (p: Vec3): Vec2 => [p.x * cos + p.z * sin, -p.x * sin + p.z * cos];
  const rotated = corners.map(rotate);
  const minX = Math.min(...rotated.map((p) => p[0])),
    minZ = Math.min(...rotated.map((p) => p[1]));
  const project = (p: Vec3): Vec2 => {
    const [x, z] = rotate(p);
    return [x - minX, z - minZ];
  };
  // The API rounds polygon coordinates to millimetres. Match that before assigning openings,
  // so a full-width opening cannot exceed its server-rounded wall.
  const round = (n: number) => Math.round(n * 1000) / 1000;
  const openingSpans = [...raw.doors, ...raw.windows, ...raw.openings]
    .filter(
      (entry) => finite(entry.dimensions.x) && entry.dimensions.x >= 0.3 && entry.dimensions.x <= 6,
    )
    .map((entry): OpeningSpan => {
      const point = project(centre(entry));
      const direction = rotate({ x: entry.transform[0], y: 0, z: entry.transform[2] });
      const magnitude = Math.hypot(...direction);
      return {
        centre: point,
        width: entry.dimensions.x,
        dir: magnitude ? [direction[0] / magnitude, direction[1] / magnitude] : [0, 0],
      };
    });
  const floorPolygon = ensureCounterClockwise(
    simplify(
      rotated.map(([x, z]) => [x - minX, z - minZ]),
      openingSpans,
    ).map(([x, z]) => [round(x), round(z)]),
  );
  if (floorPolygon.length > 40) throw new CaptureNormalizationError('TOO_COMPLEX');
  if (validatePolygon(floorPolygon).length) throw new CaptureNormalizationError('INVALID_POLYGON');
  const rawArea = polygonArea(rotated);
  if (!finite(rawArea) || rawArea <= 0) throw new CaptureNormalizationError('INVALID_POLYGON');
  const areaDifference = Math.abs(polygonArea(floorPolygon) - rawArea) / rawArea;
  if (areaDifference > 0.02)
    warnings.push({
      code: 'AREA_CHANGED',
      params: { percent: Math.round(areaDifference * 1000) / 10 },
    });
  const heights = raw.walls
    .map((w) => w.dimensions.y)
    .filter((h) => finite(h) && h > 0)
    .sort((a, b) => a - b);
  if (!heights.length) throw new CaptureNormalizationError('NO_WALLS');
  const mid = Math.floor(heights.length / 2);
  const median = heights.length % 2 ? heights[mid]! : (heights[mid - 1]! + heights[mid]!) / 2;
  const ceilingHeight = clamp(median, ROOM_CEILING_MIN, ROOM_CEILING_MAX);
  if (ceilingHeight !== median)
    warnings.push({
      code: 'CEILING_CLAMPED',
      params: { min: ROOM_CEILING_MIN, max: ROOM_CEILING_MAX },
    });
  const walls = wallsOf(floorPolygon);
  // P3-2f7d: why a scanned opening found no wall, for the next scan's diagnosis (stored, not shown).
  const nearestEdge = (point: Vec2) => walls.filter((wall) => wall.length)
    .reduce<{ wall: (typeof walls)[number]; distance: number } | null>((best, wall) => {
      const distance = segmentDistance(point, wall.start, wall.end);
      return !best || distance < best.distance ? { wall, distance } : best;
    }, null);
  const angleTo = (wall: (typeof walls)[number], direction: Vec2) => {
    const magnitude = Math.hypot(direction[0], direction[1]);
    if (!(magnitude > 0)) return undefined;
    const cos = Math.min(1, Math.abs(wall.dir[0] * direction[0] + wall.dir[1] * direction[1]) / magnitude);
    return Math.round(Math.acos(cos) * 180 / Math.PI);
  };
  const dropDiagnostics = (point: Vec2, direction: Vec2, parent: CaptureElement | undefined): Partial<DroppedOpening> => {
    const edge = nearestEdge(point);
    if (!edge) return {};
    const angle = angleTo(edge.wall, direction);
    let onBoundary: boolean | null = null;
    if (parent) {
      const parentPoint = project(centre(parent));
      const parentEdge = nearestEdge(parentPoint);
      const parentAngle = parentEdge ? angleTo(parentEdge.wall, rotate({ x: parent.transform[0], y: 0, z: parent.transform[2] })) : undefined;
      onBoundary = !!parentEdge && parentEdge.distance <= 0.3 + 1e-6 && parentAngle !== undefined && parentAngle <= 10;
    }
    return { edgeDistance: Math.round(edge.distance * 100) / 100, ...(angle !== undefined ? { angle } : {}), onBoundary };
  };
  const story = (element: object) => 'story' in element ? element.story : undefined;
  /** P3-2g §4.1: a raw wall in the room frame (centre, direction, length, top above the floor), if it has a size. */
  const interiorParent = (parent: CaptureElement): InteriorParent | undefined => {
    const parentDir = rotate({ x: parent.transform[0], y: 0, z: parent.transform[2] });
    const parentMagnitude = Math.hypot(...parentDir);
    const parentLength = parent.dimensions.x;
    if (!(parentMagnitude > 0) || !finite(parentLength) || !(parentLength > 0)) return undefined;
    const parentCentre = centre(parent);
    const surface = parent as CaptureElement & { polygonCorners?: Vec3[]; curve?: unknown };
    // §4.1: a stepped top (polygonCorners) counts at its lowest point above the wall's mid-height.
    const tops = (surface.polygonCorners ?? []).map((corner) => corner?.y).filter((y): y is number => typeof y === 'number' && finite(y) && y > 0);
    const top = tops.length ? Math.min(...tops) + parentCentre.y - floorY : parent.dimensions.y;
    return {
      key: parent.identifier, order: (raw.walls as CaptureElement[]).indexOf(parent), centre: project(parentCentre),
      dir: [parentDir[0] / parentMagnitude, parentDir[1] / parentMagnitude], length: parentLength,
      top: finite(top) ? top : 0, curved: !!surface.curve,
    };
  };
  // P3-2g-g R1: every raw wall of the kept story that is not curved and reaches 0.8 × the ceiling may be a plain interior
  // wall (the outline's own walls are clipped away in `placeInteriorWalls`); railings and half walls never are.
  const interiorWalls = (raw.walls as CaptureElement[]).flatMap((wall) => {
    if ((keptStory !== undefined && story(wall) !== keptStory) || wall.transform.length !== 16 || !wall.transform.every(finite)) return [];
    const parent = interiorParent(wall);
    return parent && !parent.curved && parent.top >= 0.8 * ceilingHeight - 1e-9 ? [parent] : [];
  });
  const openingPairs: { opening: CaptureRoomInput['openings'][number]; meta: CaptureMeta['openings'][number] }[] = [];
  let openingSourceIndex = 0;
  for (const [type, entries] of [
    ['DOOR', raw.doors],
    ['WINDOW', raw.windows],
    ['OPENING', raw.openings],
  ] as const) {
    for (const entry of entries) {
      const sourceIndex = openingSourceIndex++;
      const width = entry.dimensions.x,
        height = entry.dimensions.y;
      if (![width, height].every((n) => finite(n) && n >= 0.3 && n <= 6)) {
        dropOpening(type, width, ![width, height].every(finite) ? 'INVALID_SIZE'
          : Math.min(width, height) < 0.3 ? 'TOO_SMALL' : 'TOO_LARGE');
        continue;
      }
      const point = centre(entry),
        [x, z] = project(point);
      const observedBase = point.y - height / 2 - floorY;
      // E22g: the measured bottom is kept. Only sub-centimetre floor noise snaps to zero; a bottom further below the floor
      // keeps its observed top (the opening is shortened, never enlarged) and is counted as SILLS_CLAMPED; a top above the
      // ceiling is cut at the ceiling. Under the 0.30 m minimum nothing representable is left: dropped with a diagnostic.
      const belowFloor = observedBase < -0.01;
      const base = belowFloor || Math.abs(observedBase) <= 0.01 ? 0 : observedBase;
      const top = Math.min(ceilingHeight, observedBase + height);
      const openingHeight = Math.min(height, top - base);
      if (!finite(base) || !finite(openingHeight) || openingHeight < 0.3 - 1e-9) {
        dropOpening(type, width, 'INVALID_SIZE');
        continue;
      }
      const sillClamped = belowFloor;
      const direction = rotate({ x: entry.transform[0], y: 0, z: entry.transform[2] });
      const magnitude = Math.hypot(...direction);
      const parent = raw.walls.find((w) => w.identifier === entry.parentIdentifier);
      const parentPoint = parent ? project(centre(parent)) : undefined;
      const candidates = walls
        .filter(
          (wall) =>
            magnitude > 0 &&
            Math.abs(wall.dir[0] * direction[0] + wall.dir[1] * direction[1]) / magnitude >=
              Math.cos(Math.PI / 18),
        )
        .map((wall) => {
          const along = (x - wall.start[0]) * wall.dir[0] + (z - wall.start[1]) * wall.dir[1];
          const nearest = clamp(along, 0, wall.length);
          const distance = Math.hypot(
            x - wall.start[0] - nearest * wall.dir[0],
            z - wall.start[1] - nearest * wall.dir[1],
          );
          const parentDistance = parentPoint
            ? Math.abs(
                (parentPoint[0] - wall.start[0]) * wall.inwardNormal[0] +
                  (parentPoint[1] - wall.start[1]) * wall.inwardNormal[1],
              )
            : 0;
          return { wall, along, distance, parentDistance };
        })
        .filter((candidate) => candidate.distance <= 0.3 + 1e-6)
        .sort((a, b) =>
          Math.abs(a.distance - b.distance) > 1e-6
            ? a.distance - b.distance
            : a.parentDistance - b.parentDistance,
        );
      const match = candidates[0];
      if (
        !match ||
        width > match.wall.length ||
        match.along + width / 2 < 0 ||
        match.along - width / 2 > match.wall.length
      ) {
        const diagnostics = dropDiagnostics([x, z], direction, parent);
        if (match) {
          dropOpening(type, width, 'OFF_WALL', diagnostics);
          continue;
        }
        // P3-2g §4: a NO_WALL opening is an interior-wall candidate, decided after the outer cut.
        const sameStory = keptStory === undefined || (story(entry) === keptStory && !!parent && story(parent) === keptStory);
        const parentInfo = parent && sameStory ? interiorParent(parent) : undefined;
        interiorCandidates.push({
          slot: droppedOpenings.length, sourceIndex, type, width, height: openingHeight, centre: [x, z], centreY: base + openingHeight / 2, sillClamped,
          ...(raw.version === 2 && 'confidence' in entry ? { confidence: entry.confidence as InteriorCandidate['confidence'] } : {}),
          noWall: { type, width, reason: 'NO_WALL', ...diagnostics },
          ...(parentInfo ? { parent: parentInfo } : {}),
        });
        droppedOpenings.push(null);
        continue;
      }
      const sillHeight = base;
      if (sillClamped) sillsClamped++;
      openingPairs.push({ opening: {
        type,
        width,
        height: openingHeight,
        sillHeight,
        offset: clamp(match.along - width / 2, 0, match.wall.length - width),
        wallIndex: match.wall.index,
        swing: 'NONE',
      }, meta: raw.version === 2 && 'confidence' in entry
        ? { sourceIndices: [sourceIndex], confidence: entry.confidence as CaptureMeta['openings'][number]['confidence'] } : { sourceIndices: [sourceIndex] } });
    }
  }
  const capturedObjects: CaptureRoomInput['capturedObjects'] = [];
  const objectMeta: CaptureMeta['objects'] = [];
  // Detected boxes follow the RoomPlan objects, so the 150 cap drops suggestions first.
  const detectedObjects: CaptureRoomInput['capturedObjects'] = [];
  const detectedMeta: CaptureMeta['objects'] = [];
  let marksDropped = 0,
    detectedDropped = 0;
  const nearestWall = (point: Vec2) => walls.map((wall) => {
    const along = clamp((point[0] - wall.start[0]) * wall.dir[0] + (point[1] - wall.start[1]) * wall.dir[1], 0, wall.length);
    return { wall, along, distance: segmentDistance(point, wall.start, wall.end) };
  }).sort((a, b) => a.distance - b.distance)[0]!;
  const clampPoint = (point: Vec2): Vec2 | null => {
    if (pointInPolygon(point, floorPolygon)) return point;
    // Try each boundary projection, nudged inward; corners of concave rooms may need another edge.
    const candidates = walls.map((wall) => {
      const along = clamp((point[0] - wall.start[0]) * wall.dir[0] + (point[1] - wall.start[1]) * wall.dir[1], 0.001, wall.length - 0.001);
      const p: Vec2 = [wall.start[0] + wall.dir[0] * along + wall.inwardNormal[0] * 0.001,
        wall.start[1] + wall.dir[1] * along + wall.inwardNormal[1] * 0.001];
      return { p, distance: Math.hypot(p[0] - point[0], p[1] - point[1]) };
    }).filter(({ p }) => pointInPolygon(p, floorPolygon)).sort((a, b) => a.distance - b.distance);
    return candidates[0]?.p ?? null;
  };
  for (const mark of raw.version === 2 ? raw.marks ?? [] : []) {
    // Payloads without `origin` are M8-19 manual marks. Detected boxes never count as dropped marks.
    const detected = mark.origin === 'detected';
    const drop = () => { if (detected) detectedDropped++; else marksDropped++; };
    const def = getCaptureKeyDef(mark.key);
    if (!pickableCaptureKey(mark.key) || !def?.allowedAnchors.includes(mark.anchor)
      || ({ WALL: 'wall', FLOOR: 'floor', CEILING: 'ceiling', SURFACE: '' })[mark.anchor] !== mark.surface
      || !Array.isArray(mark.position) || mark.position.length !== 3 || !mark.position.every(finite)
      || (detected && (mark.key === 'openings.glass_door' || !Array.isArray(mark.size) || mark.size.length !== 2 || !mark.size.every(finite)))) {
      drop(); continue;
    }
    const [wx, wy, wz] = mark.position;
    const point = project({ x: wx, y: wy, z: wz });
    const nearest = nearestWall(point);
    const manualMeta = { manual: true as const, method: mark.method, reseated: mark.reseated };
    if (mark.anchor === 'WALL' && nearest.distance > 0.3 + 1e-6) { drop(); continue; }
    if (mark.key === 'openings.glass_door') {
      const wall = nearest.wall;
      const existing = openingPairs.find(({ opening }) => opening.wallIndex === wall.index
        && (opening.type === 'DOOR' || opening.type === 'OPENING')
        && nearest.along >= opening.offset && nearest.along <= opening.offset + opening.width);
      if (existing) { existing.opening.type = 'DOOR'; existing.meta = { ...existing.meta, ...manualMeta }; }
      else {
        const width = Math.min(0.9, wall.length);
        if (width < 0.3) { marksDropped++; continue; }
        const preferred = clamp(nearest.along - width / 2, 0, wall.length - width);
        const windows = openingPairs.filter(({ opening }) => opening.wallIndex === wall.index && opening.type === 'WINDOW')
          .map(({ opening }) => ({ start: opening.offset, end: opening.offset + opening.width }))
          .sort((a, b) => a.start - b.start);
        let offset = preferred;
        if (windows.some((span) => offset < span.end - 1e-6 && offset + width > span.start + 1e-6)) {
          // A free span must also avoid other doors/openings when moving away from the window.
          const blocked = openingPairs.filter(({ opening }) => opening.wallIndex === wall.index)
            .map(({ opening }) => ({ start: opening.offset, end: opening.offset + opening.width }))
            .sort((a, b) => a.start - b.start);
          const offsets: number[] = [];
          let end = 0;
          for (const span of [...blocked, { start: wall.length, end: wall.length }]) {
            if (span.start - end >= width - 1e-6) offsets.push(clamp(preferred, end, span.start - width));
            end = Math.max(end, span.end);
          }
          offsets.sort((a, b) => Math.abs(Math.abs(a - preferred) - Math.abs(b - preferred)) <= 1e-6
            ? a - b : Math.abs(a - preferred) - Math.abs(b - preferred));
          if (!offsets.length) { marksDropped++; continue; }
          offset = offsets[0]!;
        }
        openingPairs.push({ opening: { type: 'DOOR', wallIndex: wall.index, width,
          height: Math.min(2.1, ceilingHeight), sillHeight: 0, swing: 'NONE', offset }, meta: manualMeta });
      }
      continue;
    }
    const size = detected && mark.size
      ? detectedMarkSize(mark.key, mark.anchor, ceilingHeight, mark.size)
      : markSize(mark.key, mark.anchor, ceilingHeight);
    let xz = point, rotationY = 0;
    const wallAttached = mark.anchor === 'WALL' || (mark.anchor === 'CEILING'
      && def.allowedAnchors.includes('WALL') && nearest.distance <= 0.3 + 1e-6);
    if (wallAttached) {
      const { wall, along } = nearest;
      xz = [wall.start[0] + wall.dir[0] * along + wall.inwardNormal[0] * size.depth / 2,
        wall.start[1] + wall.dir[1] * along + wall.inwardNormal[1] * size.depth / 2];
      rotationY = Math.atan2(wall.inwardNormal[0], wall.inwardNormal[1]);
    } else if (detected && mark.anchor === 'FLOOR' && FLAT_DETECTED_KEYS.includes(mark.key)) {
      // A flat item (rug) is fused at its centre: it keeps its point and takes a near wall's yaw.
      if (nearest.distance <= 0.3 + 1e-6) rotationY = Math.atan2(nearest.wall.inwardNormal[0], nearest.wall.inwardNormal[1]);
    } else if (detected && mark.anchor === 'FLOOR') {
      // An upright floor item is fused at its front-bottom edge (the box's bottom centre), so its centre lies half a
      // depth further on: against a near wall, facing into the room, or else along the viewing direction.
      const { wall, along, distance } = nearest;
      const view = Array.isArray(mark.view) && mark.view.length === 2 && mark.view.every(finite)
        ? rotate({ x: mark.view[0], y: 0, z: mark.view[1] }) : null;
      const length = view ? Math.hypot(view[0], view[1]) : 0;
      if (distance <= 0.3 + size.depth / 2 + 1e-6) {
        xz = [wall.start[0] + wall.dir[0] * along + wall.inwardNormal[0] * size.depth / 2,
          wall.start[1] + wall.dir[1] * along + wall.inwardNormal[1] * size.depth / 2];
        rotationY = Math.atan2(wall.inwardNormal[0], wall.inwardNormal[1]);
      } else if (view && length > 1e-6) {
        xz = [point[0] + view[0] / length * size.depth / 2, point[1] + view[1] / length * size.depth / 2];
      }
    }
    // A detected floor or ceiling box well beyond the floor (a lamp seen through the door) is not this room's: the clamp
    // would pull it onto the boundary (fixes C4). Manual marks and wall boxes keep the clamp.
    if (detected && (mark.anchor === 'FLOOR' || mark.anchor === 'CEILING') && !pointInPolygon(xz, floorPolygon)
      && Math.min(...floorPolygon.map((p, i) => segmentDistance(xz, p, floorPolygon[(i + 1) % floorPolygon.length]!))) > DETECTED_OUTSIDE_MAX + 1e-6) {
      drop(); continue;
    }
    const inside = clampPoint(xz);
    if (!inside) { drop(); continue; }
    const position = { x: inside[0], z: inside[1], y: mark.anchor === 'FLOOR' ? 0 : mark.anchor === 'CEILING'
      ? ceilingHeight - size.height : clamp(wy - floorY - size.height / 2, 0, ceilingHeight - size.height) };
    if (detected) {
      // M9-7b S2: what the capture knew about this box, from fields the mark already carries (numbers only). Sent only to an API that lists `capture-quality@1`.
      const quality = detectedCaptureQuality({ mark, size, measured: mark.size, flat: FLAT_DETECTED_KEYS.includes(mark.key), wallAttached,
        snappedToWall: wallAttached || (mark.anchor === 'FLOOR' && (FLAT_DETECTED_KEYS.includes(mark.key) ? nearest.distance <= 0.3 + 1e-6 : nearest.distance <= 0.3 + size.depth / 2 + 1e-6)),
        rawBottom: mark.anchor === 'WALL' || wallAttached ? wy - floorY - size.height / 2 : undefined });
      // No id (the server mints it) and no rawCategory (the classifier skips it).
      detectedObjects.push({ ...(normalizedColor(mark.colorHex) ? { colorHex: normalizedColor(mark.colorHex) } : {}),
        category: mark.key, source: 'DETECTOR', anchor: mark.anchor, ...size, position, rotationY, visible: true, userCorrected: false, ...(quality ? { captureQuality: quality } : {}) });
      // `det:<clusterId>` ties the saved object to the GEN photos the phone took of that cluster (M9-1c2).
      const clusterId = typeof mark.clusterId === 'string' && CLUSTER_ID.test(mark.clusterId) ? mark.clusterId.toLowerCase() : undefined;
      // Native A1c (M9-1d): the mark's point lies inside, or within 0.15 m of, a live RoomPlan box; kept, but low tier.
      const lowTier = mark.tier === 'low';
      detectedMeta.push({ detected: true, suggested: true, method: mark.method, reseated: mark.reseated, ...(clusterId ? { sourceId: `det:${clusterId}` } : {}),
        ...(lowTier ? { tier: 'low' as const, ...(mark.overlap === 'roomPlan' || mark.overlap === 'roomPlanEdge' ? { overlap: mark.overlap } : {}) } : {}) });
      continue;
    }
    capturedObjects.push({ ...(normalizedColor(mark.colorHex) ? { colorHex: normalizedColor(mark.colorHex) } : {}), category: mark.key, source: 'MANUAL', anchor: mark.anchor, ...size,
      position, rotationY, visible: true, userCorrected: false });
    objectMeta.push(manualMeta);
  }
  // P3-2f0: after the marks (which can add glass doors) and before the cut, so no overlap reaches the API.
  const resolved = resolveOpeningOverlaps(openingPairs, walls);
  marksDropped += resolved.dropped.filter(({ pair }) => pair.meta.manual).length;
  // P3-2f7d: only a door or passage under a window is a loss; other covered openings count as merged (in `resolved`).
  for (const { pair, byType } of resolved.dropped) {
    if (!pair.meta.manual && !isHarmlessCover(pair.opening.type, byType)) dropOpening(pair.opening.type, pair.opening.width, 'COVERED');
  }
  const orderedOpenings = resolved.pairs.sort((a, b) => Number(!!b.meta.manual) - Number(!!a.meta.manual)
    || b.opening.width * b.opening.height - a.opening.width * a.opening.height);
  marksDropped += orderedOpenings.slice(20).filter((pair) => pair.meta.manual).length;
  for (const pair of orderedOpenings.slice(20)) if (!pair.meta.manual) dropOpening(pair.opening.type, pair.opening.width, 'LIMIT');
  const keptOpenings = orderedOpenings.slice(0, 20);
  // P3-2g §4.0: interior walls after the outer resolve and cut; the kept outer openings decide what a wall blocks.
  const interior = placeInteriorWalls({
    floorPolygon, ceilingHeight, openings: keptOpenings.map(({ opening }) => opening), candidates: interiorCandidates, walls: interiorWalls,
  });
  for (const candidate of interiorCandidates) {
    const drop = interior.drops.get(candidate.slot);
    if (drop) {
      openingsDropped++;
      droppedOpenings[candidate.slot] = drop;
    }
  }
  sillsClamped += interior.sillsClamped;
  const meta: CaptureMeta = { objects: objectMeta, openings: keptOpenings.map((pair) => pair.meta), structureOpeningSources: interior.structureOpeningSources };
  for (const [index, object] of raw.objects.entries()) {
    const { x: width, y: height, z: depth } = object.dimensions;
    if (
      ![width, height, depth].every((n) => finite(n) && n >= 0.05 && n <= 10) ||
      !object.category.trim() ||
      object.category.length > 40
    ) {
      objectsDropped++;
      continue;
    }
    const point = centre(object),
      [x, z] = project(point);
    if (
      !pointInPolygon([x, z], floorPolygon) &&
      !walls.some((wall) => segmentDistance([x, z], wall.start, wall.end) <= 0.2 + 1e-6)
    ) {
      objectsDropped++;
      continue;
    }
    const source = raw.version === 2 ? raw.objects[index]! : undefined;
    const attributes = sanitizeAttributes(source?.attributes);
    const rawCategory = object.category.trim().toLowerCase();
    capturedObjects.push({
      ...(normalizedColor(object.colorHex) ? { colorHex: normalizedColor(object.colorHex) } : {}),
      category: roomPlanBaseKey(rawCategory, attributes),
      rawCategory,
      source: 'ROOMPLAN',
      width,
      height,
      depth,
      position: { x, y: point.y - height / 2 - floorY, z },
      rotationY: Math.atan2(-object.transform[2], object.transform[0]) + rotation,
      visible: true,
      userCorrected: false,
    });
    meta.objects.push({
      sourceId: object.identifier,
      ...(source
        ? {
            confidence: source.confidence,
            story: source.story,
            ...(attributes ? { attributes } : {}),
          }
        : {}),
    });
  }
  // Safety net (M9-1d A1c): a detector floor item whose footprint centre lies inside a RoomPlan box is low tier, never dropped.
  // Flat keys (rugs) lie under furniture legitimately; walls and ceilings are not furniture footprints.
  for (const [index, object] of detectedObjects.entries()) {
    const entry = detectedMeta[index];
    if (!entry || entry.tier || object.anchor !== 'FLOOR' || FLAT_DETECTED_KEYS.includes(object.category)) continue;
    const inside = capturedObjects.some((other) => {
      if (other.source !== 'ROOMPLAN') return false;
      const dx = object.position.x - other.position.x, dz = object.position.z - other.position.z;
      const cos = Math.cos(other.rotationY), sin = Math.sin(other.rotationY);
      return Math.abs(dx * cos - dz * sin) <= other.width / 2 && Math.abs(dx * sin + dz * cos) <= other.depth / 2;
    });
    if (inside) { entry.tier = 'low'; entry.overlap = 'roomPlan'; }
  }
  capturedObjects.push(...detectedObjects);
  meta.objects.push(...detectedMeta);
  marksDropped += meta.objects.slice(150).filter((entry) => entry.manual).length;
  detectedDropped += meta.objects.slice(150).filter((entry) => entry.detected).length;
  objectsDropped += meta.objects.slice(150).filter((entry) => !entry.manual && !entry.detected).length;
  if (marksDropped) warnings.push({ code: 'MARKS_DROPPED', params: { count: marksDropped } });
  if (detectedDropped) warnings.push({ code: 'DETECTED_DROPPED', params: { count: detectedDropped } });
  if (openingsDropped)
    warnings.push({ code: 'OPENINGS_DROPPED', params: { count: openingsDropped, items: droppedOpenings.filter((item) => item !== null).slice(0, MAX_DROPPED_ITEMS) } });
  if (resolved.merged + interior.merged)
    warnings.push({ code: 'OPENINGS_MERGED', params: { count: resolved.merged + interior.merged } });
  if (interior.structureOpenings.length)
    warnings.push({ code: 'INTERIOR_OPENINGS', params: { count: interior.structureOpenings.length } });
  // P3-2g-g A5: the interior walls kept, with or without openings.
  if (interior.structures.length)
    warnings.push({ code: 'INTERIOR_WALLS_FOUND', params: { count: interior.structures.length } });
  if (objectsDropped) warnings.push({ code: 'OBJECTS_DROPPED', params: { count: objectsDropped } });
  if (sillsClamped) warnings.push({ code: 'SILLS_CLAMPED', params: { count: sillsClamped } });
  const surfaceColors = {
    ...(raw.version === 2 && normalizedColor(raw.surfaceColors?.floor) ? { floor: normalizedColor(raw.surfaceColors?.floor) } : {}),
    ...(raw.version === 2 && normalizedColor(raw.surfaceColors?.ceiling) ? { ceiling: normalizedColor(raw.surfaceColors?.ceiling) } : {}),
    ...wallEdgeColors(raw.walls, floorPolygon, project, rotate),
  };
  const input = {
    ...(Object.keys(surfaceColors).length ? { surfaceColors } : {}),
    ceilingHeight,
    floorPolygon,
    // P3-2f §3.2: RoomPlan's confidence also travels on the opening, since a home-capture room is saved before review.
    openings: keptOpenings.map(({ opening, meta: openingMeta }) => openingMeta.confidence
      && OpeningCaptureConfidenceSchema.safeParse(openingMeta.confidence).success
      ? { ...opening, captureConfidence: openingMeta.confidence } : opening),
    capturedObjects: capturedObjects.slice(0, 150),
    // P3-2g: scanned interior walls (hosts, then plain walls; ids `w-k`) and their openings (`so-i`); the server replaces both ids.
    ...(interior.structures.length ? { structures: interior.structures, structureOpenings: interior.structureOpenings } : {}),
  };
  const classifications = classifyCapturedObjects(input.capturedObjects.map((object, index) => ({
    ...object, attributes: meta.objects[index]?.attributes,
  })), {
    floorPolygon, ceilingHeight,
    sections: raw.version === 2 ? raw.sections
      .filter((section) => section.story === raw.story && section.label !== 'unidentified')
      .map((section) => ({ label: section.label as Exclude<typeof section.label, 'unidentified'>, center: project(section.center) })) : [],
    // "First DOOR = entrance", without folding glazing (P3-2f4); a fresh scan has no kinds yet.
    entrance: input.openings.find(isEntranceOpening),
  });
  classifications.forEach((classification, index) => {
    input.capturedObjects[index]!.category = classification.key;
    meta.objects[index]!.classification = classification;
  });
  // Check the contract with temporary local ids, which are never sent to the server.
  const validated = RoomDocumentSchema.safeParse({
    schemaVersion: 1,
    source: 'CAPTURE',
    originClass: 'A',
    ...input,
    openings: input.openings.map((o, i) => ({ ...o, id: String(i) })),
    capturedObjects: input.capturedObjects.map((o, i) => ({ ...o, id: String(i) })),
  });
  if (!validated.success) throw new CaptureNormalizationError('INVALID_SCAN');
  // P3-2 §4.2: the frame, so a gauged room placement can be expressed against the submitted polygon.
  // M9-1f: the surface lane's rows ride in memory only; they are never marks, objects or part of the room document.
  const surfaceSuggestions = normalizeSurfaceSuggestions(raw.version === 2 ? raw.surfaceSuggestions : undefined);
  return { input, warnings, meta: { objects: meta.objects.slice(0, 150), openings: meta.openings, structureOpeningSources: meta.structureOpeningSources, frame: { rotation, minX, minZ, floorY },
    ...(surfaceSuggestions.length ? { surfaceSuggestions } : {}) } };
}
