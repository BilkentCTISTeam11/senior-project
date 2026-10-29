import { captureProbe } from '../test-utils/captureProbe';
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
it.each(['image', 'depthMap', 'pixelBufferBytes'])('rejects extra probe data: %s', (key) => {
  const raw = { ...sampleScanV2(), probe: { ...captureProbe(), [key]: 123 } };
  expect(() => whitelist(raw)).toThrow();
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
