import { describe, expect, it } from 'vitest';
import { loadScene, product, sceneOf, state } from './recessTestKit';
import type { PlacedItem } from '@keyif/scene-schema';

const lampProduct = (id: string, fixtureType: string) =>
  product(id, { anchorType: 'FLOOR', fixtureType, width: 0.3, depth: 0.3, height: 0.4 });
const at = (id: string, productId: string, x: number): PlacedItem => ({
  id,
  productId,
  variantId: null,
  assetVersion: 1,
  position: { x, y: 0, z: 2 },
  rotationY: 0,
  anchor: 'FLOOR',
  origin: 'MANUAL',
});

// CV2-14d: the master lamp switch is one undo step and ignores non-fixtures.
describe('setAllFixturesOn', () => {
  const setup = (fixtures?: { itemId: string; on: boolean; intensity: number; colorTemp?: number }[]) => {
    const scene = sceneOf([at('a', 'lamp', 1), at('b', 'lamp', 2), at('c', 'lamp', 3), at('chair', 'chair', 4)]);
    if (fixtures) scene.lighting = { ...scene.lighting, fixtures };
    loadScene(scene, [lampProduct('lamp', 'TABLE_LAMP'), lampProduct('chair', 'NONE')]);
  };
  const entries = () => state().scene?.lighting.fixtures ?? [];

  it('switches every lamp off in one undo step and back on in another, keeping brightness and colour', () => {
    setup([{ itemId: 'b', on: true, intensity: 0.5, colorTemp: 2700 }]);
    const before = state().past.length;
    state().setAllFixturesOn(false);
    expect(state().past.length).toBe(before + 1);
    expect(entries().map((e) => [e.itemId, e.on]).sort()).toEqual([['a', false], ['b', false], ['c', false]]);
    expect(entries().find((e) => e.itemId === 'b')).toMatchObject({ intensity: 0.5, colorTemp: 2700 });
    expect(entries().some((e) => e.itemId === 'chair')).toBe(false);

    state().setAllFixturesOn(true);
    expect(state().past.length).toBe(before + 2);
    expect(entries().every((e) => e.on)).toBe(true);
    expect(entries().find((e) => e.itemId === 'b')).toMatchObject({ intensity: 0.5, colorTemp: 2700 });

    state().undo();
    expect(entries().every((e) => !e.on)).toBe(true);
    state().undo();
    expect(entries().find((e) => e.itemId === 'a')).toBeUndefined();
    expect(state().past.length).toBe(before);
  });

  it('is not an edit when every lamp already has the requested state', () => {
    setup();
    const before = state().past.length;
    const scene = state().scene;
    state().setAllFixturesOn(true);
    expect(state().past.length).toBe(before);
    expect(state().scene).toBe(scene);
  });
});
