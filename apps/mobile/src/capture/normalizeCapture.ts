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
  type Vec2,
  type Vec3,
} from '@keyif/scene-schema';
import {
  CaptureNormalizationError,
  type CaptureWarning,
  type CaptureElement,
  type CaptureResult,
  type CaptureRoomInput,
  type CaptureTransform,
  type CaptureMeta,
  type CaptureAttributes,
} from './types';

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

const finite = (n: number) => Number.isFinite(n);
const clamp = (n: number, min: number, max: number) => Math.min(max, Math.max(min, n));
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
  const floors = raw.floors.map((f) => f.polygonCorners.map((p) => world(f.transform, p)));
  const corners = floors.reduce((largest, f) =>
    polygonArea(f.map((p) => [p.x, p.z])) > polygonArea(largest.map((p) => [p.x, p.z]))
      ? f
      : largest,
  );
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
  const openingPairs: { opening: CaptureRoomInput['openings'][number]; meta: CaptureMeta['openings'][number] }[] = [];
  for (const [type, entries] of [
    ['DOOR', raw.doors],
    ['WINDOW', raw.windows],
    ['OPENING', raw.openings],
  ] as const) {
    for (const entry of entries) {
      const width = entry.dimensions.x,
        height = entry.dimensions.y;
      if (![width, height].every((n) => finite(n) && n >= 0.3 && n <= 6)) {
        openingsDropped++;
        continue;
      }
      const point = centre(entry),
        [x, z] = project(point);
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
        openingsDropped++;
        continue;
      }
      const sillHeight = type === 'WINDOW' ? clamp(point.y - height / 2 - floorY, 0, 3) : 0;
      if (type === 'WINDOW' && sillHeight !== point.y - height / 2 - floorY) sillsClamped++;
      openingPairs.push({ opening: {
        type,
        width,
        height,
        sillHeight,
        offset: clamp(match.along - width / 2, 0, match.wall.length - width),
        wallIndex: match.wall.index,
        swing: 'NONE',
      }, meta: raw.version === 2 && 'confidence' in entry
        ? { confidence: entry.confidence as CaptureMeta['openings'][number]['confidence'] } : {} });
    }
  }
  openingsDropped += Math.max(0, openingPairs.length - 20);
  const keptOpenings = openingPairs.sort((a, b) => b.opening.width * b.opening.height - a.opening.width * a.opening.height).slice(0, 20);
  const capturedObjects: CaptureRoomInput['capturedObjects'] = [];
  const meta: CaptureMeta = { objects: [], openings: keptOpenings.map((pair) => pair.meta) };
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
  objectsDropped += Math.max(0, capturedObjects.length - 150);
  if (openingsDropped)
    warnings.push({ code: 'OPENINGS_DROPPED', params: { count: openingsDropped } });
  if (objectsDropped) warnings.push({ code: 'OBJECTS_DROPPED', params: { count: objectsDropped } });
  if (sillsClamped) warnings.push({ code: 'SILLS_CLAMPED', params: { count: sillsClamped } });
  const input = {
    ceilingHeight,
    floorPolygon,
    openings: keptOpenings.map((pair) => pair.opening),
    capturedObjects: capturedObjects.slice(0, 150),
  };
  const classifications = classifyCapturedObjects(input.capturedObjects.map((object, index) => ({
    ...object, attributes: meta.objects[index]?.attributes,
  })), {
    floorPolygon, ceilingHeight,
    sections: raw.version === 2 ? raw.sections
      .filter((section) => section.story === raw.story && section.label !== 'unidentified')
      .map((section) => ({ label: section.label as Exclude<typeof section.label, 'unidentified'>, center: project(section.center) })) : [],
    entrance: input.openings.find((opening) => opening.type === 'DOOR'),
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
  return { input, warnings, meta: { objects: meta.objects.slice(0, 150), openings: meta.openings } };
}
