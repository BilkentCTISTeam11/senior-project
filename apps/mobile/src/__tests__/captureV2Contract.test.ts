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
