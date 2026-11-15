import type { CaptureAttributes, CaptureResultV2 } from '../../capture/types';

const baseKeys = ['identifier', 'parentIdentifier', 'transform', 'dimensions'];
const surfaceKeys = [
  ...baseKeys,
  'confidence',
  'story',
  'completedEdges',
  'polygonCorners',
  'curve',
];
export const attributeValues: { [K in keyof Required<CaptureAttributes>]: string[] } = {
  chairType: ['dining', 'stool', 'swivel', 'unidentified'],
  chairLegType: ['four', 'star', 'unidentified'],
  chairArmType: ['existing', 'missing'],
  chairBackType: ['existing', 'missing'],
  sofaType: ['rectangular', 'lShaped', 'lShapedExtension', 'singleSeat', 'unidentified'],
  tableType: ['coffee', 'dining', 'unidentified'],
  tableShapeType: ['rectangular', 'circularElliptic', 'lShaped', 'unidentified'],
  storageType: ['cabinet', 'shelf'],
};
export function exactKeys(value: object, keys: string[]) {
  expect(Object.keys(value).sort()).toEqual([...keys].sort());
}
export function allowedKeys(value: object, keys: string[]) {
  expect(Object.keys(value).filter((key) => !keys.includes(key))).toEqual([]);
}
export function vector(value: object) {
  exactKeys(value, ['x', 'y', 'z']);
  expect(Object.values(value).every(Number.isFinite)).toBe(true);
}
/**
 * LV-1 `probe.level` summary: no per-cell grid and none of its sparse LV-1c sections ever reach JS; the only LV-1c
 * values are the two counts `mixedCells` and `slopeCells` (non-negative integers) and the boolean `gridSectionsDropped`.
 */
export function levelSummary(level: Record<string, unknown>) {
  for (const key of ['grid', 'mixedUp', 'mixedDown', 'slope']) expect(level).not.toHaveProperty(key);
  for (const key of ['mixedCells', 'slopeCells']) {
    if (key in level) {
      expect(Number.isInteger(level[key])).toBe(true);
      expect(level[key] as number).toBeGreaterThanOrEqual(0);
    }
  }
  if ('gridSectionsDropped' in level) expect(typeof level.gridSectionsDropped).toBe('boolean');
}
export function whitelist(raw: CaptureResultV2) {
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
    ...(raw.probe ? ['probe'] : []),
    ...(raw.marks ? ['marks'] : []),
  ]);
  raw.marks?.forEach((mark) => {
    exactKeys(mark, ['key', 'anchor', 'surface', 'position', 'method', 'reseated', ...(mark.surfaceId ? ['surfaceId'] : []), ...(mark.arDeltaCm !== undefined ? ['arDeltaCm'] : [])]);
    expect(mark.position.every(Number.isFinite)).toBe(true);
  });
  if (raw.probe) {
    const probe = raw.probe;
    // LV-0a-era files carry none of the LV-0b keys; a new file has all of them (exact keys).
    const legacy = probe.depth === undefined && probe.mesh === undefined;
    exactKeys(probe, ['setup', 'durationSeconds', 'configurations', 'rerun', 'seconds', 'pixelBuffer', 'walls', 'outcome', ...(legacy ? [] : ['depth', 'mesh']), ...(probe.floors ? ['floors'] : []), ...(probe.level ? ['level'] : [])]);
    // LV-1: the per-cell grid stays in the raw scan on the phone; the bridge copy never carries it.
    if (probe.level) levelSummary(probe.level);
    probe.floors?.forEach((floor) => exactKeys(floor, ['y', 'area']));
    probe.configurations.forEach((configuration) => exactKeys(configuration, [
      'seconds', 'available', 'worldTracking', 'frameSemantics', 'planeDetection', 'sceneReconstruction',
      'videoWidth', 'videoHeight', 'videoFps',
    ]));
    exactKeys(probe.rerun, ['status', 'sceneDepthSupported', 'smoothedSceneDepthSupported',
      ...(legacy ? [] : ['delaySeconds', 'sceneReconstructionBefore', 'sceneReconstructionApplied'])]);
    if (probe.depth && probe.mesh) {
    exactKeys(probe.depth, ['available', 'framesUsed', 'pointsUsed', 'skippedFormat', 'normalAngleP50Deg', 'copyMs', 'processMs',
      'upHeights', 'downHeights', 'floorDeltaCm', 'upLevelsCm', 'downLevelsCm']);
    exactKeys(probe.depth.copyMs, ['p50', 'p95', 'max']);
    exactKeys(probe.depth.processMs, ['p50', 'p95', 'max']);
    [...probe.depth.upHeights, ...probe.depth.downHeights].forEach((bin) => exactKeys(bin, ['y', 'count']));
    [...probe.depth.upLevelsCm, ...probe.depth.downLevelsCm].forEach((bin) => exactKeys(bin, ['cm', 'count']));
    exactKeys(probe.mesh, ['available', 'timedOut', 'anchors', 'faces', 'vertices', 'bytes', 'copyMs', 'processMs',
      'footprintBeforeMb', 'footprintPeakMb', 'footprintAfterMb', 'classificationAvailable', 'classes', 'upFaces',
      'downFaces', 'verticalFaces', 'upHeights', 'downHeights', 'floorDeltaCm', 'upLevelsCm']);
    expect(probe.mesh.classes).toHaveLength(8);
    [...probe.mesh.upHeights, ...probe.mesh.downHeights].forEach((bin) => exactKeys(bin, ['y', 'areaM2']));
    probe.mesh.upLevelsCm.forEach((bin) => exactKeys(bin, ['cm', 'areaM2']));
    }
    probe.seconds.forEach((second) => {
      exactKeys(second, ['second', 'durationSeconds', 'rateHz', 'thermal', 'sampled', 'dropped',
        'nilFrames', 'duplicates', 'sceneDepth', 'smoothedSceneDepth', 'tracking',
        'slowSamples', 'maxProcessingMs', 'maxFrameGapMs',
        ...(legacy ? [] : ['meshAnchors', 'meshFaces', 'planeAnchors', 'planeFloor', 'planeCeiling', 'planeOther', 'anchorReadMs'])]);
      exactKeys(second.tracking, ['normal', 'unavailable', 'initializing', 'excessiveMotion',
        'insufficientFeatures', 'relocalizing', 'unknown']);
    });
    exactKeys(probe.pixelBuffer, ['available', 'format', 'width', 'height']);
    exactKeys(probe.walls, ['liveCount', 'processedCount', 'matchedByIdentifier', 'unmatchedLive',
      'unmatchedProcessed', 'pairs', 'medianCentroidCm', 'maxCentroidCm', 'medianYawDegrees', 'maxYawDegrees', 'fit']);
    probe.walls.pairs.forEach((pair) => exactKeys(pair, ['byIdentifier', 'centroidCm', 'yawDegrees']));
    exactKeys(probe.walls.fit, ['available', 'yawDegrees', 'translationXCm', 'translationYCm', 'translationZCm', 'rmsCm']);
    exactKeys(probe.outcome, ['started', 'processingSucceeded', 'instructionTransitions', 'deviceTooHot', 'errors']);
    probe.outcome.errors.forEach((error) => exactKeys(error, ['seconds', 'code', 'roomPlanCode']));
    const numericOnly = (value: unknown) => {
      if (Array.isArray(value)) value.forEach(numericOnly);
      else if (value !== null && typeof value === 'object') Object.values(value).forEach(numericOnly);
      else {
        expect(['number', 'boolean']).toContain(typeof value);
        if (typeof value === 'number') expect(Number.isFinite(value)).toBe(true);
      }
    };
    numericOnly(probe);
  }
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
