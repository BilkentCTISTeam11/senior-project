import { sampleScan, sampleScanV2 } from '../capture/sample';
import type { CaptureAttributes, CaptureResultV2 } from '../capture/types';

const baseKeys = ['identifier', 'parentIdentifier', 'transform', 'dimensions'];
const surfaceKeys = [
  ...baseKeys,
  'confidence',
  'story',
  'completedEdges',
  'polygonCorners',
  'curve',
];
const attributeValues: { [K in keyof Required<CaptureAttributes>]: string[] } = {
  chairType: ['dining', 'stool', 'swivel', 'unidentified'],
  chairLegType: ['four', 'star', 'unidentified'],
  chairArmType: ['existing', 'missing'],
  chairBackType: ['existing', 'missing'],
  sofaType: ['rectangular', 'lShaped', 'lShapedExtension', 'singleSeat', 'unidentified'],
  tableType: ['coffee', 'dining', 'unidentified'],
  tableShapeType: ['rectangular', 'circularElliptic', 'lShaped', 'unidentified'],
  storageType: ['cabinet', 'shelf'],
};
function exactKeys(value: object, keys: string[]) {
  expect(Object.keys(value).sort()).toEqual([...keys].sort());
}
function allowedKeys(value: object, keys: string[]) {
  expect(Object.keys(value).filter((key) => !keys.includes(key))).toEqual([]);
}
function vector(value: object) {
  exactKeys(value, ['x', 'y', 'z']);
  expect(Object.values(value).every(Number.isFinite)).toBe(true);
}
function whitelist(raw: CaptureResultV2) {
  exactKeys(raw, [
    'version',
    'story',
    'sections',
    'session',
    'walls',
    'doors',
    'windows',
    'openings',
    'objects',
    'floors',
  ]);
  expect(raw.version).toBe(2);
  expect(Number.isInteger(raw.story)).toBe(true);
  raw.sections.forEach((section) => {
    exactKeys(section, ['label', 'center', 'story']);
    expect([
      'livingRoom',
      'bedroom',
      'bathroom',
      'kitchen',
      'diningRoom',
      'unidentified',
    ]).toContain(section.label);
    vector(section.center);
    expect(Number.isInteger(section.story)).toBe(true);
  });
  exactKeys(raw.session, ['durationSeconds', 'instructions']);
  expect(Number.isFinite(raw.session.durationSeconds)).toBe(true);
  expect(raw.session.durationSeconds).toBeGreaterThanOrEqual(0);
  expect(raw.session.durationSeconds * 10).toBeCloseTo(
    Math.round(raw.session.durationSeconds * 10),
  );
  allowedKeys(raw.session.instructions, [
    'moveCloseToWall',
    'moveAwayFromWall',
    'slowDown',
    'turnOnLight',
    'lowTexture',
  ]);
  Object.values(raw.session.instructions).forEach((stats) => {
    exactKeys(stats, ['transitions', 'seconds']);
    expect(Number.isInteger(stats.transitions)).toBe(true);
    expect(stats.transitions).toBeGreaterThan(0);
    expect(Number.isFinite(stats.seconds)).toBe(true);
    expect(stats.seconds).toBeGreaterThanOrEqual(0);
    expect(stats.seconds * 10).toBeCloseTo(Math.round(stats.seconds * 10));
  });
  const groups = [
    { elements: [...raw.walls, ...raw.windows, ...raw.openings], keys: surfaceKeys },
    { elements: raw.doors, keys: [...surfaceKeys, 'isOpen'] },
    { elements: raw.objects, keys: [...baseKeys, 'category', 'confidence', 'story', 'attributes'] },
  ];
  for (const { elements, keys } of groups) {
    for (const element of elements) {
      allowedKeys(element, keys);
      expect(element.identifier).toEqual(expect.any(String));
      expect(element.transform).toHaveLength(16);
      expect(element.transform.every(Number.isFinite)).toBe(true);
      vector(element.dimensions);
      expect(['low', 'medium', 'high']).toContain(element.confidence);
      expect(Number.isInteger(element.story)).toBe(true);
    }
  }
  for (const surface of [...raw.walls, ...raw.doors, ...raw.windows, ...raw.openings]) {
    expect(Array.isArray(surface.completedEdges)).toBe(true);
    expect(surface.completedEdges).toEqual([...surface.completedEdges].sort());
    expect(new Set(surface.completedEdges).size).toBe(surface.completedEdges.length);
    surface.completedEdges.forEach((edge) =>
      expect(['top', 'right', 'bottom', 'left']).toContain(edge),
    );
    if (surface.polygonCorners) {
      expect(surface.polygonCorners.length).toBeGreaterThan(0);
      surface.polygonCorners.forEach(vector);
    }
    if (surface.curve) {
      exactKeys(surface.curve, ['centerX', 'centerY', 'radius', 'startAngle', 'endAngle']);
      expect(Object.values(surface.curve).every(Number.isFinite)).toBe(true);
    }
  }
  raw.doors.forEach((door) => {
    if ('isOpen' in door) expect(typeof door.isOpen).toBe('boolean');
  });
  raw.objects.forEach((object) => {
    expect(typeof object.category).toBe('string');
    if (object.attributes) {
      expect(Object.keys(object.attributes).length).toBeGreaterThan(0);
      allowedKeys(object.attributes, Object.keys(attributeValues));
      for (const key of Object.keys(object.attributes) as (keyof CaptureAttributes)[]) {
        expect(attributeValues[key]).toContain(object.attributes[key]);
      }
    }
  });
  raw.floors.forEach((floor) => {
    exactKeys(floor, ['transform', 'polygonCorners', 'confidence', 'story']);
    expect(floor.transform).toHaveLength(16);
    expect(floor.transform.every(Number.isFinite)).toBe(true);
    floor.polygonCorners.forEach(vector);
    expect(['low', 'medium', 'high']).toContain(floor.confidence);
    expect(Number.isInteger(floor.story)).toBe(true);
  });
  // Optional values are omitted, rather than encoded as null/undefined.
  const checkValues = (value: unknown) => {
    expect(value).not.toBeNull();
    expect(value).not.toBeUndefined();
    if (typeof value === 'object') Object.values(value as object).forEach(checkValues);
  };
  checkValues(raw);
}

it('whitelists the synthetic v2 contract, with local corners, sorted edges and radians', () => {
  const raw = sampleScanV2();
  whitelist(raw);
  expect(sampleScan().version).toBe(1);
  expect(raw.walls[0]!.curve).toEqual({
    centerX: 0,
    centerY: 0,
    radius: 2.5,
    startAngle: 0,
    endAngle: Math.PI,
  });
  expect(raw.walls[0]!.polygonCorners![0]).toEqual({ x: -2.5, y: -1.35, z: 0 });
  expect(raw.objects.map((object) => object.attributes)).toEqual([
    { sofaType: 'rectangular' },
    { tableType: 'coffee', tableShapeType: 'rectangular' },
  ]);
  expect(raw.session.instructions).not.toHaveProperty('normal');
  expect(raw.session.instructions).not.toHaveProperty('lowTexture');
  expect(raw.walls[1]).not.toHaveProperty('polygonCorners');
  expect(raw.walls[1]).not.toHaveProperty('curve');
});
it('accepts empty arrays and omitted optionals while keeping the closed attribute keys', () => {
  const raw = sampleScanV2();
  raw.sections = [];
  raw.session = { durationSeconds: 0, instructions: {} };
  raw.walls[1]!.completedEdges = [];
  raw.openings = [{ ...raw.walls[1]!, identifier: 'opening', confidence: 'low' }];
  raw.objects.push(
    {
      ...raw.objects[0]!,
      category: 'chair',
      identifier: 'chair',
      attributes: {
        chairType: 'dining',
        chairLegType: 'four',
        chairArmType: 'missing',
        chairBackType: 'existing',
      },
    },
    {
      ...raw.objects[0]!,
      category: 'storage',
      identifier: 'storage',
      attributes: { storageType: 'shelf' },
    },
  );
  delete raw.objects[0]!.attributes;
  whitelist(raw);
});
