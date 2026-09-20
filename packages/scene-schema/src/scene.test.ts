import { describe, expect, it } from 'vitest';
import { parseSceneDocument } from './index';

const legacy = {
  schemaVersion: 1,
  roomId: 'room-1',
  items: [],
  floor: { key: 'floor/oak-light' },
  defaultWall: { key: 'wall/paint-white' },
  walls: [],
  openings: [],
  lighting: { preset: 'DAYLIGHT', fixtureItemId: null },
};

describe('scene lighting fixtures', () => {
  it('round-trips a v1 scene without adding fixtures', () => {
    expect(parseSceneDocument(legacy)).toEqual(legacy);
  });

  it('defaults fixture fields and preserves fixture overrides', () => {
    const scene = parseSceneDocument({
      ...legacy,
      lighting: { ...legacy.lighting, fixtures: [{ itemId: 'lamp-1' }] },
    });
    expect(scene.lighting.fixtures).toEqual([{ itemId: 'lamp-1', on: true, intensity: 1 }]);
    expect(parseSceneDocument(scene)).toEqual(scene);
  });

  it('rejects out-of-range fixture values', () => {
    expect(() =>
      parseSceneDocument({
        ...legacy,
        lighting: { ...legacy.lighting, fixtures: [{ itemId: 'lamp-1', intensity: 3.01 }] },
      }),
    ).toThrow();
    expect(() =>
      parseSceneDocument({
        ...legacy,
        lighting: { ...legacy.lighting, fixtures: [{ itemId: 'lamp-1', colorTemp: 1500 }] },
      }),
    ).toThrow();
  });
});
