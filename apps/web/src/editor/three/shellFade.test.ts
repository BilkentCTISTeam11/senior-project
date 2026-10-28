import { describe, expect, it } from 'vitest';
import { BoxGeometry, Group, Mesh, MeshStandardMaterial, Raycaster, Vector3 } from 'three';
import { applyItemFade, itemFadeAlpha } from './shellFade';

describe('items fade with their surface (54-E)', () => {
  const fade = { walls: [1, 0.2, 1], ceiling: 0 };

  it('follows the ceiling for ceiling items, its own wall for wall items, nothing for furniture', () => {
    // A ceiling item fades only to a ghost, so it stays editable from the default view above.
    expect(itemFadeAlpha({ anchor: 'CEILING' }, fade)).toBe(0.3);
    expect(itemFadeAlpha({ anchor: 'WALL', wallIndex: 1 }, fade)).toBe(0.2);
    expect(itemFadeAlpha({ anchor: 'WALL', wallIndex: 0 }, fade)).toBe(1);
    expect(itemFadeAlpha({ anchor: 'FLOOR' }, fade)).toBe(1);
    expect(itemFadeAlpha({ anchor: 'SURFACE' }, fade)).toBe(1);
  });

  it('fades the materials, stops clicks when nearly gone, and restores both exactly', () => {
    const material = new MeshStandardMaterial({ opacity: 0.8, transparent: false });
    const mesh = new Mesh(new BoxGeometry(1, 1, 1), material);
    const group = new Group();
    group.add(mesh);
    group.updateMatrixWorld();
    const ray = new Raycaster(new Vector3(0, 0, 5), new Vector3(0, 0, -1));

    applyItemFade(group, 0.3);
    expect(material.opacity).toBeCloseTo(0.24);
    expect(material.transparent).toBe(true);
    // A ceiling ghost can still be grabbed.
    expect(ray.intersectObject(group, true).length).toBeGreaterThan(0);
    applyItemFade(group, 0.1);
    expect(ray.intersectObject(group, true)).toHaveLength(0);

    applyItemFade(group, 1);
    expect(material.opacity).toBe(0.8);
    expect(material.transparent).toBe(false);
    expect(group.visible).toBe(true);
    expect(ray.intersectObject(group, true).length).toBeGreaterThan(0);

    applyItemFade(group, 0);
    expect(group.visible).toBe(false);
  });
});
