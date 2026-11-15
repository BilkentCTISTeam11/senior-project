import { captureProbe, levelCaptureProbe } from '../test-utils/captureProbe';
import { apertureRectanglesOverlap, footprintCorners, openingsOverlap, polygonArea, validatePolygon, wallsOf } from '@keyif/scene-engine';
import { RoomDocumentSchema, effectiveAnchor, type Vec3 } from '@keyif/scene-schema';
import { normalizeCapture } from '../capture/normalizeCapture';
import { validateCapturedOpenings } from '../rooms/configurator';
import * as openingOverlaps from '../capture/openingOverlaps';
import { captureTransform, sampleScan, sampleScanV2 } from '../capture/sample';
import { spreadWindows } from '../test-utils/spreadWindows';
import {
  CaptureNormalizationError,
  type CaptureResult,
  type CaptureResultV1,
  type CaptureRoomInput,
} from '../capture/types';

function validate(input: CaptureRoomInput) {
  expect(validatePolygon(input.floorPolygon)).toEqual([]);
  expect(input.floorPolygon.length).toBeLessThanOrEqual(40);
  expect(input.ceilingHeight).toBeGreaterThanOrEqual(2);
  expect(input.ceilingHeight).toBeLessThanOrEqual(6);
  expect(input.openings.length).toBeLessThanOrEqual(20);
  expect(input.capturedObjects.length).toBeLessThanOrEqual(150);
  for (const o of input.openings) {
    expect(o.width).toBeGreaterThanOrEqual(0.3);
    expect(o.width).toBeLessThanOrEqual(6);
    expect(o.height).toBeGreaterThanOrEqual(0.3);
    expect(o.height).toBeLessThanOrEqual(6);
    expect(o.sillHeight).toBeGreaterThanOrEqual(0);
    // E22g: a measured bottom is kept (up to the ceiling), never clamped to 3 m.
    expect(o.sillHeight + o.height).toBeLessThanOrEqual(input.ceilingHeight + 1e-6);
    expect(o.offset + o.width).toBeLessThanOrEqual(
      wallsOf(input.floorPolygon)[o.wallIndex]!.length + 1e-6,
    );
  }
  for (const o of input.capturedObjects) {
    for (const d of [o.width, o.depth, o.height]) {
      expect(d).toBeGreaterThanOrEqual(0.05);
      expect(d).toBeLessThanOrEqual(10);
    }
    expect(o.category.length).toBeLessThanOrEqual(40);
    expect(Object.values(o.position).every(Number.isFinite)).toBe(true);
    expect(Number.isFinite(o.rotationY)).toBe(true);
  }
  expect(
    RoomDocumentSchema.safeParse({
      schemaVersion: 1,
      source: 'CAPTURE',
      originClass: 'A',
      ...input,
      openings: input.openings.map((o, i) => ({ ...o, id: String(i) })),
      capturedObjects: input.capturedObjects.map((o, i) => ({ ...o, id: String(i) })),
    }).success,
  ).toBe(true);
}
function rotate(raw: CaptureResult, yaw: number, floorY = 0): CaptureResult {
  const c = Math.cos(yaw),
    s = Math.sin(yaw);
  const point = (p: Vec3): Vec3 => ({
    x: c * p.x + s * p.z + 11,
    y: p.y + floorY,
    z: -s * p.x + c * p.z - 7,
  });
  raw.floors[0]!.transform = captureTransform(11, floorY, -7, yaw);
  for (const element of [
    ...raw.walls,
    ...raw.doors,
    ...raw.windows,
    ...raw.openings,
    ...raw.objects,
  ]) {
    const p = point({
      x: element.transform[12],
      y: element.transform[13],
      z: element.transform[14],
    });
    const angle = Math.atan2(-element.transform[2], element.transform[0]);
    element.transform = captureTransform(p.x, p.y, p.z, angle + yaw);
  }
  return raw;
}
it('normalizes a rectangle, door and two windows to the correct edges', () => {
  const { input, warnings } = normalizeCapture(sampleScan());
  validate(input);
  expect(warnings).toEqual([]);
  expect(input.floorPolygon).toEqual([
    [0, 0],
    [5, 0],
    [5, 4],
    [0, 4],
  ]);
  expect(input.openings.find((o) => o.type === 'DOOR')).toMatchObject({
    wallIndex: 0,
    sillHeight: 0,
    offset: 0.55,
  });
  expect(
    input.openings
      .filter((o) => o.type === 'WINDOW')
      .map((o) => o.wallIndex)
      .sort(),
  ).toEqual([1, 2]);
});
it('supports an L-shaped floor', () => {
  const raw = sampleScan();
  raw.floors[0]!.polygonCorners = [
    [0, 0],
    [5, 0],
    [5, 2],
    [2, 2],
    [2, 4],
    [0, 4],
  ].map(([x, z]) => ({ x: x!, y: 0, z: z! }));
  const { input } = normalizeCapture(raw);
  validate(input);
  expect(input.floorPolygon).toHaveLength(6);
});
it('rotates every centre, opening direction and object yaw in the same frame', () => {
  const { input } = normalizeCapture(rotate(sampleScan(), 0.63));
  validate(input);
  const expected = normalizeCapture(sampleScan()).input;
  input.floorPolygon.forEach((p, i) =>
    p.forEach((n, axis) => expect(n).toBeCloseTo(expected.floorPolygon[i]![axis]!)),
  );
  expect(input.capturedObjects[0]!.rotationY).toBeCloseTo(0);
  expect(input.capturedObjects[0]!.position.x).toBeCloseTo(2.5);
  const corners = footprintCorners({
    cx: input.capturedObjects[0]!.position.x,
    cz: input.capturedObjects[0]!.position.z,
    width: 2,
    depth: 0.8,
    rotationY: input.capturedObjects[0]!.rotationY,
  });
  expect(corners[0]![1]).toBeCloseTo(corners[1]![1]);
  expect(input.openings.find((o) => o.type === 'DOOR')!.wallIndex).toBe(0);
});
it('opposite raw winding leaves openings on the same physical walls', () => {
  const raw = rotate(sampleScan(), -0.78),
    forward = normalizeCapture(raw).input;
  raw.floors[0]!.polygonCorners.reverse();
  const reverse = normalizeCapture(raw).input;
  validate(reverse);
  for (const o of reverse.openings) {
    const other = forward.openings.find((p) => p.type === o.type && p.width === o.width)!;
    const wall = wallsOf(reverse.floorPolygon)[o.wallIndex]!,
      previous = wallsOf(forward.floorPolygon)[other.wallIndex]!;
    expect(wall.start[0] + wall.dir[0] * o.offset).toBeCloseTo(
      previous.start[0] + previous.dir[0] * other.offset,
    );
    expect(wall.start[1] + wall.dir[1] * o.offset).toBeCloseTo(
      previous.start[1] + previous.dir[1] * other.offset,
    );
  }
});
it('uses a negative floor elevation for sills and furniture bottoms', () => {
  const { input } = normalizeCapture(rotate(sampleScan(), 0, -1.3));
  validate(input);
  expect(input.openings.find((o) => o.type === 'WINDOW')!.sillHeight).toBeCloseTo(1);
  expect(input.capturedObjects[0]!.position.y).toBeCloseTo(0);
});
it('drops openings that do not fit, invalid object sizes, and caps the largest openings', () => {
  const raw = sampleScan();
  raw.doors[0]!.dimensions.x = 6;
  raw.windows = spreadWindows(raw.windows[0]!, Array.from({ length: 25 }, (_, i) => 0.3 + i * 0.005));
  raw.objects = Array.from({ length: 160 }, () => ({ ...raw.objects[0]! }));
  raw.objects.push({ ...raw.objects[0]!, dimensions: { x: 0.01, y: 1, z: 1 } });
  const { input, warnings } = normalizeCapture(raw);
  validate(input);
  expect(warnings).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ code: 'OPENINGS_DROPPED' }),
      expect.objectContaining({ code: 'OBJECTS_DROPPED' }),
    ]),
  );
  expect(input.openings).toHaveLength(20);
  expect(input.openings[0]!.width).toBeCloseTo(0.42);
  expect(input.capturedObjects).toHaveLength(150);
});
it('fails without floors and selects the largest of multiple floors with a warning', () => {
  expect(() => normalizeCapture({ ...sampleScan(), floors: [] })).toThrow(
    new CaptureNormalizationError('NO_FLOOR'),
  );
  const raw = sampleScan();
  raw.floors.unshift({
    transform: captureTransform(),
    polygonCorners: [
      { x: 0, y: 0, z: 0 },
      { x: 1, y: 0, z: 0 },
      { x: 1, y: 0, z: 1 },
      { x: 0, y: 0, z: 1 },
    ],
  });
  const { input, warnings } = normalizeCapture(raw);
  expect(warnings).toContainEqual({ code: 'MULTIPLE_FLOORS', params: { count: 2 } });
  expect(input.floorPolygon).toContainEqual([5, 4]);
});
it('simplifies short and collinear edges, warns on uneven floor and clamps median heights', () => {
  const raw = sampleScan();
  raw.floors[0]!.polygonCorners.splice(1, 0, { x: 0.01, y: 0, z: 0 }, { x: 2, y: 0, z: 0 });
  raw.floors[0]!.polygonCorners[0]!.y = 0.04;
  raw.walls.forEach((w) => {
    w.dimensions.y = 7;
  });
  const { input, warnings } = normalizeCapture(raw);
  validate(input);
  expect(input.floorPolygon).toHaveLength(4);
  expect(input.ceilingHeight).toBe(6);
  expect(warnings).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ code: 'UNEVEN_FLOOR' }),
      expect.objectContaining({ code: 'CEILING_CLAMPED' }),
    ]),
  );
});
it('rejects more than forty corners after simplification and nonfinite geometry', () => {
  const raw = sampleScan();
  raw.floors[0]!.polygonCorners = Array.from({ length: 80 }, (_, i) => ({
    x: (i % 2 ? 4.4 : 4) * Math.cos((i * 2 * Math.PI) / 80),
    y: 0,
    z: (i % 2 ? 4.4 : 4) * Math.sin((i * 2 * Math.PI) / 80),
  }));
  expect(() => normalizeCapture(raw)).toThrow(new CaptureNormalizationError('TOO_COMPLEX'));
  raw.floors[0]!.transform[12] = NaN;
  expect(() => normalizeCapture(raw)).toThrow(new CaptureNormalizationError('INVALID_SCAN'));
});
it('seeded random normalized output always satisfies API bounds and room schema', () => {
  let seed = 70701;
  const random = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 0x100000000;
  };
  for (let i = 0; i < 100; i++) {
    const raw = sampleScan();
    const width = 3 + random() * 3,
      depth = 2 + random();
    raw.floors[0]!.polygonCorners = [
      { x: 0, y: 0, z: 0 },
      { x: width, y: 0, z: 0 },
      { x: width, y: 0, z: depth },
      { x: 0, y: 0, z: depth },
    ];
    raw.walls.forEach((w) => {
      w.dimensions.y = 1 + random() * 7;
    });
    raw.windows.forEach((w) => {
      w.dimensions.x = random() * 8;
      w.transform[13] = random() * 7;
    });
    if (random() > 0.5) raw.floors[0]!.polygonCorners.reverse();
    validate(normalizeCapture(rotate(raw, random() * Math.PI * 2, -random() * 4)).input);
  }
});

function bayScan(spacing: number): CaptureResult {
  const raw = sampleScan();
  const steps = Math.ceil((Math.PI * 0.5) / spacing);
  raw.floors[0]!.polygonCorners = [
    { x: 0, y: 0, z: 0 },
    { x: 4, y: 0, z: 0 },
    { x: 4, y: 0, z: 2 },
    ...Array.from({ length: steps + 1 }, (_, i) => ({
      x: 2 + 0.5 * Math.cos((i * Math.PI) / steps),
      y: 0,
      z: 2 + 0.5 * Math.sin((i * Math.PI) / steps),
    })),
    { x: 0, y: 0, z: 2 },
  ];
  raw.doors = [];
  raw.windows = [];
  raw.objects = [];
  return raw;
}
it.each([0.015, 0.025])(
  'keeps the semicircular bay as chords at %s m sampling, with at most 2%% area loss',
  (spacing) => {
    const raw = bayScan(spacing);
    const rawArea = polygonArea(raw.floors[0]!.polygonCorners.map((p) => [p.x, p.z]));
    const { input, warnings } = normalizeCapture(raw);
    validate(input);
    expect(input.floorPolygon.some((p) => p[1] > 2.4)).toBe(true);
    expect(input.floorPolygon.length).toBeGreaterThan(4);
    expect(Math.abs(polygonArea(input.floorPolygon) - rawArea) / rawArea).toBeLessThanOrEqual(0.02);
    expect(warnings.map((w) => w.code)).not.toContain('AREA_CHANGED');
  },
);
it.each([0.015, 0.025])('keeps a window on a bay chord at %s m sampling', (spacing) => {
  const raw = bayScan(spacing);
  raw.windows = [
    {
      identifier: 'bay-window',
      dimensions: { x: 0.3, y: 1.2, z: 0.1 },
      transform: captureTransform(2, 1.6, 2.5),
    },
  ];
  const { input } = normalizeCapture(raw);
  expect(input.openings).toHaveLength(1);
  const wall = wallsOf(input.floorPolygon)[input.openings[0]!.wallIndex]!;
  expect(Math.min(wall.start[1], wall.end[1])).toBeGreaterThan(2);
  validate(input);
});
it('warns with an area-change percentage when simplification changes more than 2%', () => {
  const raw = sampleScan();
  raw.floors[0]!.polygonCorners = [
    { x: 0, y: 0, z: 0 },
    { x: 4, y: 0, z: 0 },
    ...Array.from({ length: 41 }, (_, i) => ({ x: 4 - i * 0.1, y: 0, z: i % 2 ? 0.18 : 0.2 })),
  ];
  const { input, warnings } = normalizeCapture(raw);
  validate(input);
  const warning = warnings.find((w) => w.code === 'AREA_CHANGED')!;
  expect(warning.code).toBe('AREA_CHANGED');
  if (warning.code === 'AREA_CHANGED') expect(warning.params.percent).toBeGreaterThan(2);
});
it('filters hallway openings and other-room objects in a two-floor scan, retaining near-boundary geometry', () => {
  const raw = sampleScan();
  raw.floors.push({
    transform: captureTransform(8, 0, 0),
    polygonCorners: [
      { x: 0, y: 0, z: 0 },
      { x: 2, y: 0, z: 0 },
      { x: 2, y: 0, z: 3 },
      { x: 0, y: 0, z: 3 },
    ],
  });
  const door = raw.doors[0]!;
  raw.doors.push({
    ...door,
    identifier: 'hallway',
    transform: captureTransform(5.6, 1.05, 2, Math.PI / 2),
  });
  raw.doors.push({
    ...door,
    identifier: 'near-wall',
    transform: captureTransform(5.3, 1.05, 1, Math.PI / 2),
  });
  raw.objects.push({
    ...raw.objects[0]!,
    identifier: 'other-room',
    transform: captureTransform(9, 0.45, 1.5),
  });
  raw.objects.push({
    ...raw.objects[0]!,
    category: 'near-boundary',
    transform: captureTransform(5.2, 0.45, 1.5),
  });
  const { input, warnings } = normalizeCapture(raw);
  validate(input);
  expect(input.openings.filter((o) => o.type === 'DOOR')).toHaveLength(2);
  expect(input.capturedObjects).toHaveLength(3);
  expect(input.capturedObjects.some((o) => o.position.x > 5.2)).toBe(false);
  expect(warnings).toEqual(
    expect.arrayContaining([
      { code: 'MULTIPLE_FLOORS', params: { count: 2 } },
      { code: 'OPENINGS_DROPPED', params: { count: 1, items: [expect.objectContaining({ type: 'DOOR', width: 0.9, reason: 'NO_WALL' })] } },
      { code: 'OBJECTS_DROPPED', params: { count: 1 } },
    ]),
  );
});
it('keeps a 45° object correctly oriented when a nonzero room alignment does not cancel its yaw', () => {
  const raw = sampleScan();
  raw.objects[0]!.transform = captureTransform(2.5, 0.45, 3, Math.PI / 4);
  const { input } = normalizeCapture(rotate(raw, 0.31));
  const object = input.capturedObjects[0]!;
  expect(object.rotationY).toBeCloseTo(Math.PI / 4);
  const q = Math.SQRT1_2;
  const expected = [
    [2.5 - 1.4 * q, 3 + 0.6 * q],
    [2.5 + 0.6 * q, 3 - 1.4 * q],
    [2.5 + 1.4 * q, 3 - 0.6 * q],
    [2.5 - 0.6 * q, 3 + 1.4 * q],
  ];
  const corners = footprintCorners({
    cx: object.position.x,
    cz: object.position.z,
    width: object.width,
    depth: object.depth,
    rotationY: object.rotationY,
  });
  corners.forEach((point, i) =>
    point.forEach((n, axis) => expect(n).toBeCloseTo(expected[i]![axis]!)),
  );
});
it('returns typed polygon errors without English messages', () => {
  const raw = sampleScan();
  raw.floors[0]!.polygonCorners = [
    { x: 0, y: 0, z: 0 },
    { x: 2, y: 0, z: 2 },
    { x: 2, y: 0, z: 0 },
    { x: 0, y: 0, z: 2 },
  ];
  expect(() => normalizeCapture(raw)).toThrow(new CaptureNormalizationError('INVALID_POLYGON'));
});

it('produces identical geometry and warnings for v2 and the same scan stripped to v1', () => {
  const raw = sampleScanV2();
  // Exercise warnings as well as the ordinary geometry path.
  raw.walls.forEach((wall) => {
    wall.dimensions.y = 7;
  });
  raw.objects.unshift({
    ...raw.objects[0]!,
    identifier: 'dropped',
    dimensions: { x: 0.01, y: 1, z: 1 },
  });
  const element = ({
    identifier,
    parentIdentifier,
    transform,
    dimensions,
  }: CaptureResultV1['walls'][number]) => ({
    identifier,
    ...(parentIdentifier ? { parentIdentifier } : {}),
    transform,
    dimensions,
  });
  const v1: CaptureResultV1 = {
    version: 1,
    walls: raw.walls.map(element),
    doors: raw.doors.map((door) => ({ ...element(door), isOpen: door.isOpen })),
    windows: raw.windows.map(element),
    openings: raw.openings.map(element),
    objects: raw.objects.map((object) => ({ ...element(object), category: object.category })),
    floors: raw.floors.map(({ transform, polygonCorners }) => ({ transform, polygonCorners })),
  };
  const actual = normalizeCapture(raw);
  const expected = normalizeCapture(v1);
  // v1 has no confidence; v2 also keeps it on each opening (P3-2f), which is not geometry.
  const geometry = (input: CaptureRoomInput) => ({ ...input,
    openings: input.openings.map(({ captureConfidence: _confidence, ...opening }) => opening),
    capturedObjects: input.capturedObjects.map((object) => ({ ...object, category: undefined })) });
  expect(geometry(actual.input)).toEqual(geometry(expected.input));
  expect(actual.input.openings.map((opening) => opening.captureConfidence)).toEqual(actual.meta.openings.map((meta) => meta.confidence));
  expect(expected.input.openings.every((opening) => opening.captureConfidence === undefined)).toBe(true);
  expect(actual.input.capturedObjects.map((o) => o.category)).toEqual(['seating.sofa', 'tables.coffee']);
  expect(expected.input.capturedObjects.map((o) => o.category)).toEqual(['seating.sofa', 'tables.dining']);
  expect(actual.warnings).toEqual(expected.warnings);
  expect(expected.meta.objects).toEqual([
    { sourceId: 'sofa', classification: { key: 'seating.sofa', ruleId: null, confidence: 'high' } },
    { sourceId: 'table', classification: { key: 'tables.dining', ruleId: 'R-table-dining', confidence: 'high' } },
  ]);
});
it('keeps metadata parallel after dropping invalid and other-room objects and applying the 150 cap', () => {
  const raw = sampleScanV2();
  const sofa = raw.objects[0]!;
  raw.objects = Array.from({ length: 160 }, (_, i) => ({
    ...sofa,
    identifier: `source-${i}`,
    confidence: i % 2 ? 'low' : 'high',
    story: i,
    dimensions: { ...sofa.dimensions, x: 1 + i / 100 },
    attributes: { sofaType: i % 2 ? 'lShaped' : 'rectangular' },
  }));
  raw.objects.splice(1, 0, { ...sofa, identifier: 'invalid', dimensions: { x: 0.01, y: 1, z: 1 } });
  raw.objects.splice(3, 0, {
    ...sofa,
    identifier: 'outside',
    transform: captureTransform(50, 0.45, 50),
  });
  const { input, meta, warnings } = normalizeCapture(raw);
  expect(input.capturedObjects).toHaveLength(150);
  expect(meta.objects).toHaveLength(150);
  meta.objects.forEach((object, i) => {
    expect(object).toEqual({
      sourceId: `source-${i}`,
      confidence: i % 2 ? 'low' : 'high',
      story: i,
      attributes: { sofaType: i % 2 ? 'lShaped' : 'rectangular' },
      classification: { key: i % 2 ? 'seating.corner_sofa' : 'seating.sofa', ruleId: null, confidence: 'high' },
    });
    expect(input.capturedObjects[i]!.width).toBe(1 + i / 100);
  });
  expect(warnings).toContainEqual({ code: 'OBJECTS_DROPPED', params: { count: 12 } });
});
it('omits absent optional object attributes from v2 metadata', () => {
  const raw = sampleScanV2();
  delete raw.objects[0]!.attributes;
  expect(normalizeCapture(raw).meta.objects[0]).toEqual({
    sourceId: 'sofa',
    confidence: 'medium',
    story: 0,
    classification: { key: 'seating.sofa', ruleId: null, confidence: 'high' },
  });
});
it('rejects version 3 with UNSUPPORTED_VERSION', () => {
  const raw = { ...sampleScanV2(), version: 3 } as unknown as CaptureResult;
  expect(() => normalizeCapture(raw)).toThrow(new CaptureNormalizationError('UNSUPPORTED_VERSION'));
});
it('drops an unknown sofa attribute value without losing the object or adding attributes to meta', () => {
  const raw = sampleScanV2();
  raw.objects[0]!.attributes = { sofaType: 'sectional' } as unknown as NonNullable<
    (typeof raw.objects)[0]
  >['attributes'];
  const { input, warnings, meta } = normalizeCapture(raw);
  expect(input.capturedObjects[0]).toEqual(normalizeCapture(sampleScan()).input.capturedObjects[0]);
  expect(warnings).toEqual([]);
  expect(meta.objects[0]).toEqual({ sourceId: 'sofa', confidence: 'medium', story: 0,
    classification: { key: 'seating.sofa', ruleId: null, confidence: 'high' } });
  // Sanitizing metadata must not change the raw scan used for explicit sharing.
  expect(raw.objects[0]!.attributes).toEqual({ sofaType: 'sectional' });
});
it('keeps valid attributes while dropping unknown keys, invalid values and non-string values', () => {
  const raw = sampleScanV2();
  raw.objects[0]!.attributes = {
    sofaType: 'sectional',
    chairType: 'dining',
    storageType: 'shelf',
    tableType: 42,
    chairBackType: null,
    toString: 'future',
    material: 'wood',
  } as unknown as NonNullable<(typeof raw.objects)[0]>['attributes'];
  expect(normalizeCapture(raw).meta.objects[0]!.attributes).toEqual({
    chairType: 'dining',
    storageType: 'shelf',
  });
});
it('preserves recognized values for all eight attribute keys', () => {
  const raw = sampleScanV2();
  const attributes = {
    chairType: 'swivel',
    chairLegType: 'star',
    chairArmType: 'existing',
    chairBackType: 'missing',
    sofaType: 'lShapedExtension',
    tableType: 'unidentified',
    tableShapeType: 'circularElliptic',
    storageType: 'cabinet',
  } as const;
  raw.objects[0]!.attributes = attributes;
  expect(normalizeCapture(raw).meta.objects[0]!.attributes).toEqual(attributes);
});

it('ignores the DEBUG probe throughout normalization and upload input', () => {
  const scan = sampleScanV2();
  const baseline = normalizeCapture(scan);
  scan.probe = captureProbe();
  expect(normalizeCapture(scan)).toEqual(baseline);
  expect(baseline.input).not.toHaveProperty('probe');
});

it('ignores the LV-1 level probe, even a stray grid, throughout normalization and upload input', () => {
  const scan = sampleScanV2();
  const baseline = normalizeCapture(scan);
  const probe = levelCaptureProbe();
  const sections = { row: [0], lowMm: [0], lowMadMm: [0], lowN: [4], highMm: [300], highMadMm: [0], highN: [4] };
  scan.probe = {
    ...probe,
    level: {
      ...probe.level!,
      grid: { ix: [0, 1], iz: [0, 0], upMedianMm: [0, 300], mixedUp: sections, mixedDown: sections, slope: { row: [0], count: [3] } },
    },
  };
  const result = normalizeCapture(scan);
  expect(result).toEqual(baseline);
  const text = JSON.stringify(result.input);
  for (const key of ['"probe"', '"level"', '"grid"', '"upMedianMm"', '"mixedUp"', '"mixedDown"', '"slope"', '"mixedCells"', '"slopeCells"']) {
    expect(text).not.toContain(key);
  }
});

it('keeps opening confidence aligned through drops, area sorting and the 20 cap', () => {
  const raw = sampleScanV2();
  raw.doors = [];
  raw.windows = spreadWindows(raw.windows[0]!, Array.from({ length: 25 }, (_, index) => 0.3 + index * 0.005))
    .map((window, index) => ({ ...window, confidence: (index % 2 ? 'low' : 'high') as 'low' | 'high' }));
  raw.windows.unshift({ ...raw.windows[0]!, identifier: 'dropped', confidence: 'medium', dimensions: { x: 9, y: 1, z: 0.1 } });
  const { input, meta } = normalizeCapture(raw);
  expect(input.openings).toHaveLength(20);
  expect(meta.openings).toHaveLength(20);
  input.openings.forEach((opening, index) => {
    const rawIndex = 24 - index;
    expect(opening.width).toBeCloseTo(0.3 + rawIndex * 0.005);
    // `sourceIndices` (local, never uploaded) trace the scan entry; the 'dropped' window came first.
    expect(meta.openings[index]).toEqual({ confidence: rawIndex % 2 ? 'low' : 'high', sourceIndices: [rawIndex + 1] });
  });
  expect(normalizeCapture(sampleScan()).meta.openings).toEqual(normalizeCapture(sampleScan()).input.openings.map(() => ({ sourceIndices: [expect.any(Number)] })));
});
it('normalizes a floor-level passage to no sill and unknown swing', () => {
  const raw = sampleScanV2();
  raw.openings = [{ ...raw.windows[0]!, identifier: 'passage', transform: captureTransform(1, 1.05, 4), dimensions: { x: 1, y: 2.1, z: 0.1 } }];
  expect(normalizeCapture(raw).input.openings.find((opening) => opening.type === 'OPENING')).toMatchObject({ sillHeight: 0, swing: 'NONE' });
  // Sub-centimetre floor noise snaps to zero.
  raw.openings = [{ ...raw.openings[0]!, transform: captureTransform(1, 1.055, 4) }];
  expect(normalizeCapture(raw).input.openings.find((opening) => opening.type === 'OPENING')!.sillHeight).toBe(0);
});
it('E22g: an elevated passage keeps its measured bottom and height; a bottom below the floor is lifted and counted', () => {
  const raw = sampleScanV2();
  raw.openings = [{ ...raw.windows[0]!, identifier: 'high', transform: captureTransform(1, 1.6, 4), dimensions: { x: 1, y: 1.2, z: 0.1 } }];
  const high = normalizeCapture(raw).input.openings.find((opening) => opening.type === 'OPENING')!;
  expect(high.sillHeight).toBeCloseTo(1);
  expect(high.height).toBeCloseTo(1.2);
  const ceiling = normalizeCapture(raw).input.ceilingHeight;
  raw.openings = [{ ...raw.openings[0]!, identifier: 'tall', transform: captureTransform(1, 2.2, 4), dimensions: { x: 1, y: 2.4, z: 0.1 } }];
  const tall = normalizeCapture(raw).input.openings.find((opening) => opening.type === 'OPENING')!;
  expect(tall.sillHeight).toBeCloseTo(1);
  expect(tall.sillHeight + tall.height).toBeLessThanOrEqual(ceiling + 1e-9);
  raw.openings = [{ ...raw.openings[0]!, identifier: 'sunk', transform: captureTransform(1, 0.95, 4), dimensions: { x: 1, y: 2.1, z: 0.1 } }];
  const sunk = normalizeCapture(raw);
  const lifted = sunk.input.openings.find((opening) => opening.type === 'OPENING')!;
  expect(lifted.sillHeight).toBe(0);
  expect(lifted.height).toBeCloseTo(2);
  expect(sunk.warnings).toContainEqual({ code: 'SILLS_CLAMPED', params: { count: 1 } });
});

it('maps a sanitized swivel chair to office.chair without storing its attributes or derived anchor', () => {
  const raw = sampleScanV2();
  raw.objects[0]!.category = ' CHAIR ';
  raw.objects[0]!.attributes = { chairType: 'swivel', material: 'wood' } as NonNullable<(typeof raw.objects)[0]['attributes']>;
  const { input, meta } = normalizeCapture(raw);
  expect(input.capturedObjects[0]).toMatchObject({ category: 'office.chair', rawCategory: 'chair', source: 'ROOMPLAN' });
  expect(input.capturedObjects[0]).not.toHaveProperty('anchor');
  expect(input.capturedObjects[0]).not.toHaveProperty('attributes');
  expect(effectiveAnchor(input.capturedObjects[0]!)).toBe('FLOOR');
  expect(meta.objects[0]!.attributes).toEqual({ chairType: 'swivel' });
});
describe('P3-2f0: same-wall overlaps are resolved before the sort and cut', () => {
  const noOverlaps = (input: CaptureRoomInput) => input.openings.forEach((a, i) => input.openings.slice(i + 1).forEach((b) => {
    if (a.wallIndex === b.wallIndex) expect(openingsOverlap(a, b)).toBe(false);
  }));
  const southWindow = (x: number, width = 1.2) => ({ ...sampleScan().windows[1]!, identifier: `south-${x}`,
    transform: captureTransform(x, 1.6, 0), dimensions: { x: width, y: 1.2, z: 0.1 } });
  it('two overlapping RoomPlan doors on one wall become one door with OPENINGS_MERGED', () => {
    const raw = sampleScan();
    raw.doors.push({ ...raw.doors[0]!, identifier: 'door-part', transform: captureTransform(1.4, 1.05, 0) });
    const { input, warnings, meta } = normalizeCapture(raw);
    validate(input);
    noOverlaps(input);
    const doors = input.openings.filter((opening) => opening.type === 'DOOR');
    expect(doors).toHaveLength(1);
    expect(doors[0]!.width).toBeCloseTo(1.3);
    expect(meta.openings).toHaveLength(input.openings.length);
    expect(warnings).toEqual([{ code: 'OPENINGS_MERGED', params: { count: 1 } }]);
  });
  it('a door and a window of different types that overlap stay whole as a blocking conflict, never trimmed or dropped', () => {
    const raw = sampleScan();
    raw.doors[0]!.transform = captureTransform(1.6, 1.05, 0); // 1.15–2.05 m
    raw.windows.push(southWindow(2.5)); // 1.9–3.1 m
    const kept = normalizeCapture(raw);
    validate(kept.input);
    const door = kept.input.openings.find((opening) => opening.type === 'DOOR')!;
    const window = kept.input.openings.find((opening) => opening.type === 'WINDOW' && opening.wallIndex === door.wallIndex)!;
    expect(door.width).toBeCloseTo(0.9);
    expect(window.width).toBeCloseTo(1.2);
    expect(apertureRectanglesOverlap(door, window)).toBe(true);
    expect(validateCapturedOpenings(kept.input.floorPolygon, kept.input.openings, kept.input.ceilingHeight)
      .filter((issue) => issue.reason === 'OVERLAP' && issue.blocking)).toHaveLength(2);
    expect(kept.warnings.some((warning) => warning.code === 'OPENINGS_DROPPED' || warning.code === 'OPENINGS_MERGED')).toBe(false);
    expect(kept.meta.openings).toHaveLength(kept.input.openings.length);
    // A sliver of the door outside the window is also kept: the original measurements are never reduced silently.
    raw.doors[0]!.transform = captureTransform(2.2, 1.05, 0); // 1.75–2.65 m
    const sliver = normalizeCapture(raw);
    expect(sliver.input.openings.filter((opening) => opening.type === 'DOOR')).toHaveLength(1);
    expect(sliver.warnings.some((warning) => warning.code === 'OPENINGS_DROPPED')).toBe(false);
  });
  it('a door above a same-offset window is vertically stacked, not an overlap', () => {
    const raw = sampleScan();
    raw.doors[0]!.transform = captureTransform(2.5, 1.05, 0);
    raw.doors[0]!.dimensions = { x: 0.9, y: 0.6, z: 0.1 }; // 0.75–1.35 m high
    raw.windows.push({ ...southWindow(2.5), dimensions: { x: 1.2, y: 0.6, z: 0.1 }, transform: captureTransform(2.5, 1.9, 0) }); // 1.6–2.2 m high
    const { input } = normalizeCapture(raw);
    validate(input);
    expect(validateCapturedOpenings(input.floorPolygon, input.openings, input.ceilingHeight).filter((issue) => issue.blocking)).toEqual([]);
  });
  const glassMark = (x: number) => [{ key: 'openings.glass_door', anchor: 'WALL' as const, surface: 'wall' as const,
    position: [x, 1, 0] as [number, number, number], method: 'capturedRoom' as const, reseated: true }];
  it('a glass-door mark over a scanned passage of another type stays a conflict with both complete rectangles', () => {
    const raw = sampleScanV2();
    // The passage spans 0.55–1.45 m; a mark at 1.7 m is outside it, so the marks loop adds a 0.9 m door at 1.25–2.15 m.
    raw.openings = [{ ...raw.doors[0]!, identifier: 'passage' }];
    raw.doors = [];
    raw.marks = glassMark(1.7);
    const { input, meta } = normalizeCapture(raw);
    validate(input);
    const manual = input.openings.find((_, i) => meta.openings[i]!.manual)!;
    const passage = input.openings.find((opening) => opening.type === 'OPENING')!;
    expect(manual).toMatchObject({ type: 'DOOR' });
    expect(manual.width).toBeCloseTo(0.9);
    expect(passage.width).toBeCloseTo(0.9);
    expect(apertureRectanglesOverlap(manual, passage)).toBe(true);
  });
  it('a glass-door mark on one part of a split sliding door keeps the mark and the scanned parts for review', () => {
    const raw = sampleScanV2();
    // RoomPlan parts 0.55–1.45 m and 0.95–2.35 m; the mark at 1 m converts the first part.
    raw.doors.push({ ...raw.doors[0]!, identifier: 'door-part', transform: captureTransform(1.65, 1.05, 0), dimensions: { x: 1.4, y: 2.1, z: 0.1 } });
    raw.marks = glassMark(1);
    const { input, meta } = normalizeCapture(raw);
    validate(input);
    const doors = input.openings.flatMap((opening, i) => opening.type === 'DOOR' ? [{ opening, meta: meta.openings[i]! }] : []);
    expect(doors).toHaveLength(2);
    expect(doors.find((door) => door.meta.manual)!.meta).toMatchObject({ manual: true, method: 'capturedRoom', reseated: true });
    expect(doors.map((door) => door.opening.width).sort()).toEqual([expect.closeTo(0.9, 6), expect.closeTo(1.4, 6)]);
    expect(validateCapturedOpenings(input.floorPolygon, input.openings, input.ceilingHeight).some((issue) => issue.reason === 'OVERLAP' && issue.blocking)).toBe(true);
  });
  it('the cut to 20 happens after the merge, so a merged pair frees a place', () => {
    const raw = sampleScanV2();
    raw.doors = [];
    // 21 windows; the first two (0.5 m wide in 0.45 m slots) overlap and merge, leaving 20.
    raw.windows = spreadWindows(raw.windows[0]!, Array.from({ length: 21 }, (_, i) => (i < 2 ? 0.5 : 0.4)));
    const { input, meta, warnings } = normalizeCapture(raw);
    validate(input);
    noOverlaps(input);
    expect(input.openings).toHaveLength(20);
    expect(meta.openings).toHaveLength(20);
    // The first is clamped onto the wall at 0–0.5 m, the second spans 0.425–0.925 m.
    expect(input.openings[0]!.width).toBeCloseTo(0.925);
    expect(warnings).toContainEqual({ code: 'OPENINGS_MERGED', params: { count: 1 } });
    expect(warnings.some((warning) => warning.code === 'OPENINGS_DROPPED')).toBe(false);
  });
});

describe('P3-2f7d: what was not imported', () => {
  const dims = (x: number, y = 2.1) => ({ x, y, z: 0.1 });
  const droppedOf = (raw: CaptureResult) => {
    const warning = normalizeCapture(raw).warnings.find((entry) => entry.code === 'OPENINGS_DROPPED');
    return warning?.code === 'OPENINGS_DROPPED' ? warning.params : undefined;
  };
  const south = (x: number, width: number, height = 1.2) => ({ ...sampleScan().windows[1]!, identifier: `south-${x}-${width}`,
    transform: captureTransform(x, 1.6, 0), dimensions: dims(width, height) });
  it.each([
    ['TOO_SMALL', 0.2, 2.1, 0.2],
    ['TOO_SMALL', 0.9, 0.2, 0.9],
    ['TOO_LARGE', 6.5, 2.1, 6.5],
    ['OFF_WALL', 5.5, 2.1, 5.5],
    ['INVALID_SIZE', Number.NaN, 2.1, null],
    ['INVALID_SIZE', 0.9, Number.NaN, 0.9],
  ] as const)('a door of %s (%s × %s m) is listed with its type and width', (reason, width, height, shown) => {
    const raw = sampleScan();
    raw.doors[0]!.dimensions = dims(width, height);
    expect(droppedOf(raw)).toEqual({ count: 1, items: [reason === 'OFF_WALL' ? expect.objectContaining({ type: 'DOOR', width: shown, reason })
      : { type: 'DOOR', width: shown, reason }] });
  });
  it('NO_WALL / OFF_WALL items carry the edge distance, the angle and whether the parent wall is on the polygon', () => {
    const wide = sampleScan();
    wide.doors[0]!.dimensions = dims(5.5);
    // On the south wall itself, parallel, and its parent wall is that edge.
    expect(droppedOf(wide)!.items).toEqual([{ type: 'DOOR', width: 5.5, reason: 'OFF_WALL', edgeDistance: 0, angle: 0, onBoundary: true }]);
    const turned = sampleScanV2();
    // 1 m inside the room, turned 30°, on a wall that is not part of the polygon. P3-2g: on the scan's story it would
    // become an interior wall (§4.1); on another story it stays NO_WALL with these diagnostics.
    turned.walls.push({ ...turned.walls[1]!, identifier: 'interior', story: 1, transform: captureTransform(2.5, 1.35, 1, Math.PI / 6) });
    turned.doors[0] = { ...turned.doors[0]!, parentIdentifier: 'interior', transform: captureTransform(2.5, 1.05, 1, Math.PI / 6) };
    const [item] = droppedOf(turned)!.items!;
    expect(item).toMatchObject({ type: 'DOOR', reason: 'NO_WALL', edgeDistance: 1, angle: 30, onBoundary: false });
  });
  it('a window in the middle of the room matches no wall', () => {
    const raw = sampleScan();
    raw.windows.push({ ...raw.windows[1]!, identifier: 'middle', transform: captureTransform(2.5, 1.6, 2) });
    expect(droppedOf(raw)).toEqual({ count: 1, items: [{ type: 'WINDOW', width: 1.4, reason: 'NO_WALL', edgeDistance: 2, angle: 0, onBoundary: null }] });
  });
  it('a door under a wider window is no covered drop any more: both stay for review', () => {
    const raw = sampleScan();
    raw.doors[0]!.transform = captureTransform(2.2, 1.05, 0);
    raw.windows.push(south(2.5, 1.2));
    expect(droppedOf(raw)).toBeUndefined();
    const { input } = normalizeCapture(raw);
    expect(input.openings.filter((opening) => opening.wallIndex === input.openings.find((o) => o.type === 'DOOR')!.wallIndex)).toHaveLength(2);
  });
  it.each([
    ['a window under a door', (raw: CaptureResultV1) => {
      raw.doors[0]!.transform = captureTransform(2.5, 1.05, 0);
      raw.doors[0]!.dimensions = dims(2);
      raw.windows.push(south(2.5, 0.9));
    }],
    ['a door under a passage', (raw: CaptureResultV1) => {
      raw.openings = [{ ...raw.doors[0]!, identifier: 'passage', transform: captureTransform(2.5, 1.05, 0), dimensions: dims(2) }];
      raw.doors[0]!.transform = captureTransform(2.5, 1.05, 0);
    }],
  ] as const)('%s is neither dropped nor merged: both stay as a blocking conflict', (_name, arrange) => {
    const raw = sampleScan();
    arrange(raw);
    const { warnings, input } = normalizeCapture(raw);
    validate(input);
    expect(warnings.some((warning) => warning.code === 'OPENINGS_DROPPED' || warning.code === 'OPENINGS_MERGED')).toBe(false);
    expect(validateCapturedOpenings(input.floorPolygon, input.openings, input.ceilingHeight).some((issue) => issue.reason === 'OVERLAP' && issue.blocking)).toBe(true);
  });
  it('25 scanned windows: 5 LIMIT items', () => {
    const raw = sampleScan();
    raw.doors = [];
    raw.windows = spreadWindows(raw.windows[0]!, Array.from({ length: 25 }, (_, i) => 0.3 + i * 0.005));
    const params = droppedOf(raw)!;
    expect(params.count).toBe(5);
    expect(params.items).toHaveLength(5);
    params.items!.forEach((item) => expect(item).toMatchObject({ type: 'WINDOW', reason: 'LIMIT' }));
  });
  it('25 drops: the count is 25, the items are capped at 20', () => {
    const raw = sampleScan();
    raw.doors = Array.from({ length: 25 }, (_, i) => ({ ...raw.doors[0]!, identifier: `sliver-${i}`, dimensions: dims(0.1) }));
    const params = droppedOf(raw)!;
    expect(params.count).toBe(25);
    expect(params.items).toHaveLength(20);
  });
  it('a manual mark dropped by the sweep or the cut stays in MARKS_DROPPED with no item', () => {
    const manualMeta = { manual: true as const, method: 'capturedRoom' as const, reseated: true };
    const manualDoor = (offset: number) => ({ opening: { type: 'DOOR' as const, wallIndex: 0, offset, width: 0.3, height: 2.1, sillHeight: 0, swing: 'NONE' as const }, meta: manualMeta });
    const spy = jest.spyOn(openingOverlaps, 'resolveOpeningOverlaps').mockImplementation(() => ({
      // 21 manual openings (one over the cut of 20) and one manual dropped by the sweep.
      pairs: Array.from({ length: 21 }, (_, i) => manualDoor(i * 0.2)), merged: 0,
      dropped: [{ pair: manualDoor(4), byType: 'WINDOW' }],
    }));
    try {
      const { warnings } = normalizeCapture(sampleScan());
      expect(warnings).toContainEqual({ code: 'MARKS_DROPPED', params: { count: 2 } });
      expect(warnings.some((warning) => warning.code === 'OPENINGS_DROPPED')).toBe(false);
    } finally {
      spy.mockRestore();
    }
  });
});

it('preserves a captured elevated door in the local floor frame after rotation and floor translation', () => {
  const raw = sampleScan();
  for (const wall of raw.walls) {
    wall.dimensions.y = 5;
    wall.transform[13] = 2.5;
  }
  raw.doors[0]!.transform[13] = 3.65;
  const { input } = normalizeCapture(rotate(raw, 0.37, -1.3));
  expect(input.openings.find((opening) => opening.type === 'DOOR')).toMatchObject({
    sillHeight: expect.closeTo(2.6, 6), height: expect.closeTo(2.1, 6),
  });
});
