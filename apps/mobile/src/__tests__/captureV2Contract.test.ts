import { captureProbe, legacyCaptureProbe, levelCaptureProbe } from '../test-utils/captureProbe';
import { sampleScan, sampleScanV2 } from '../capture/sample';
import { whitelist } from './helpers/captureV2Whitelist';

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

it('allows only the exact numeric DEBUG probe keys', () => {
  const raw = { ...sampleScanV2(), probe: captureProbe() };
  whitelist(raw);
  expect(JSON.parse(JSON.stringify(raw)).probe).toEqual(raw.probe);
});
it('allows the numeric LV-1 level summary but never its grid', () => {
  whitelist({ ...sampleScanV2(), probe: levelCaptureProbe() });
  const probe = levelCaptureProbe();
  const withGrid = { ...sampleScanV2(), probe: { ...probe, level: { ...probe.level!, grid: { ix: [0] } } } };
  expect(() => whitelist(withGrid)).toThrow();
});
it('allows the LV-1c level counts as non-negative integers and nothing else new', () => {
  const probe = levelCaptureProbe();
  expect(probe.level).toMatchObject({ mixedCells: 12, slopeCells: 340 });
  whitelist({ ...sampleScanV2(), probe });
  const { mixedCells: _m, slopeCells: _s, gridSectionsDropped: _d, ...older } = probe.level!;
  whitelist({ ...sampleScanV2(), probe: { ...probe, level: older } });
  whitelist({ ...sampleScanV2(), probe: { ...probe, level: { ...probe.level!, mixedCells: 0, slopeCells: 0 } } });
  const rejected = (level: Record<string, unknown>) => () =>
    whitelist({ ...sampleScanV2(), probe: { ...probe, level: { ...probe.level!, ...level } } });
  expect(rejected({ mixedCells: [1, 2] })).toThrow();
  expect(rejected({ slopeCells: '340' })).toThrow();
  expect(rejected({ mixedCells: 1.5 })).toThrow();
  expect(rejected({ slopeCells: -1 })).toThrow();
  expect(rejected({ mixedCells: Number.NaN })).toThrow();
  whitelist({ ...sampleScanV2(), probe: { ...probe, level: { ...probe.level!, mixedCells: 0, gridSectionsDropped: true } } });
  expect(rejected({ gridSectionsDropped: 1 })).toThrow();
  expect(rejected({ gridSectionsDropped: 'true' })).toThrow();
  expect(rejected({ gridSectionsDropped: [true] })).toThrow();
  // The sparse sections are part of the grid and never travel on their own.
  const sections = { row: [0], lowMm: [0], lowMadMm: [0], lowN: [4], highMm: [300], highMadMm: [0], highN: [4] };
  expect(rejected({ mixedUp: sections })).toThrow();
  expect(rejected({ mixedDown: sections })).toThrow();
  expect(rejected({ slope: { row: [0], count: [3], medianMm: [2400], madMm: [0], tiltDeciDeg: [300], azimuthDeg: [0] } })).toThrow();
  expect(rejected({ grid: { mixedUp: sections } })).toThrow();
});
it.each(['image', 'depthMap', 'pixelBufferBytes'])('rejects extra probe data: %s', (key) => {
  const raw = { ...sampleScanV2(), probe: { ...captureProbe(), [key]: 123 } };
  expect(() => whitelist(raw)).toThrow();
});
it('accepts an LV-0a-era probe without the LV-0b keys but rejects a half-new one', () => {
  const legacy = { ...sampleScanV2(), probe: legacyCaptureProbe() };
  whitelist(legacy);
  expect(legacy.probe.depth).toBeUndefined();
  const half = { ...sampleScanV2(), probe: legacyCaptureProbe() };
  Object.assign(half.probe.seconds[0]!, { meshAnchors: 1 });
  expect(() => whitelist(half)).toThrow();
  const partial = { ...sampleScanV2(), probe: legacyCaptureProbe() };
  Object.assign(partial.probe.rerun, { delaySeconds: 1 });
  expect(() => whitelist(partial)).toThrow();
});
it('rejects extra keys and nonfinite numbers inside the LV-0b depth and mesh objects', () => {
  const extra = { ...sampleScanV2(), probe: captureProbe() };
  Object.assign(extra.probe.depth!.upHeights[0]!, { x: 1 });
  expect(() => whitelist(extra)).toThrow();
  const vertex = { ...sampleScanV2(), probe: captureProbe() };
  Object.assign(vertex.probe.mesh!, { vertices3d: [1, 2, 3] });
  expect(() => whitelist(vertex)).toThrow();
  const nan = { ...sampleScanV2(), probe: captureProbe() };
  nan.probe.depth!.upLevelsCm[1]!.cm = NaN;
  expect(() => whitelist(nan)).toThrow();
  const infinite = { ...sampleScanV2(), probe: captureProbe() };
  infinite.probe.mesh!.upHeights[0]!.areaM2 = Infinity;
  expect(() => whitelist(infinite)).toThrow();
  const duration = { ...sampleScanV2(), probe: captureProbe() };
  duration.probe.depth!.copyMs.p95 = -Infinity;
  expect(() => whitelist(duration)).toThrow();
  const short = { ...sampleScanV2(), probe: captureProbe() };
  short.probe.mesh!.classes = [0, 0, 0];
  expect(() => whitelist(short)).toThrow();
});
it('rejects extra nested probe keys and nonfinite numbers', () => {
  const raw = { ...sampleScanV2(), probe: captureProbe() };
  Object.assign(raw.probe.pixelBuffer, { bytes: 1 });
  expect(() => whitelist(raw)).toThrow();
  raw.probe = captureProbe();
  raw.probe.walls.fit.rmsCm = Infinity;
  expect(() => whitelist(raw)).toThrow();
});

it('whitelists only the additive numeric manual mark contract', () => {
  const raw = sampleScanV2();
  raw.marks = [{ key: 'lighting.chandelier', anchor: 'CEILING', surface: 'ceiling', position: [2, 2.7, 2], method: 'capturedRoom', reseated: true, arDeltaCm: 3 }];
  whitelist(raw);
});
