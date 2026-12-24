import { describe, expect, it } from 'vitest';
import { BoxGeometry, Group, Mesh, MeshStandardMaterial, Raycaster, Vector3 } from 'three';
import { onLampShadowRefresh } from './lampShadows';
import { applyItemFade, CURTAIN_KORNIS_GHOST, curtainFadeFloor, inspectedItemAlpha, inspectFade, itemFadeAlpha } from './shellFade';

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

  it('keeps a material that never writes depth (glass) that way once back at full alpha (CV3-02b review 4)', () => {
    const glass = new MeshStandardMaterial({ opacity: 0.3, transparent: true, depthWrite: false });
    const group = new Group();
    group.add(new Mesh(new BoxGeometry(1, 1, 1), glass));
    applyItemFade(group, 0.8);
    expect(glass.depthWrite).toBe(false);
    applyItemFade(group, 1);
    expect([glass.opacity, glass.transparent, glass.depthWrite]).toEqual([0.3, true, false]);
  });

  it('asks static shadow maps to redraw only when the item appears or disappears', () => {
    const group = new Group();
    group.add(new Mesh(new BoxGeometry(1, 1, 1), new MeshStandardMaterial()));
    let refreshes = 0;
    const off = onLampShadowRefresh(() => refreshes++);
    applyItemFade(group, 0.5);
    applyItemFade(group, 0.3);
    expect(refreshes).toBe(0);
    applyItemFade(group, 0.01);
    expect(refreshes).toBe(1);
    applyItemFade(group, 0.005);
    applyItemFade(group, 1);
    expect(refreshes).toBe(2);
    off();
  });

  it('recompiles a material only when it turns transparent or back, never per frame (CV3-03c phone test)', () => {
    // three bakes an opaque material's alpha to 1 (`OPAQUE`): without a new program the item stays solid while it fades.
    const material = new MeshStandardMaterial();
    const glass = new MeshStandardMaterial({ opacity: 0.3, transparent: true });
    const group = new Group();
    group.add(new Mesh(new BoxGeometry(1, 1, 1), material), new Mesh(new BoxGeometry(1, 1, 1), glass));
    const versions = () => [material.version, glass.version];
    const [v0, g0] = versions();
    applyItemFade(group, 0.9);
    expect(versions()).toEqual([v0! + 1, g0]);
    applyItemFade(group, 0.5);
    applyItemFade(group, 0.1);
    applyItemFade(group, 0);
    expect(versions()).toEqual([v0! + 1, g0]);
    applyItemFade(group, 1);
    expect(versions()).toEqual([v0! + 2, g0]);
    applyItemFade(group, 1);
    expect(versions()).toEqual([v0! + 2, g0]);
  });
});

describe('curtains on a ceiling korniş (ClickUp z8tj1jaqrq)', () => {
  const rail = { id: 'r', wallIndex: 1, offset: 0, length: 2, height: 2.6 };
  const korniş = [{ ...rail, mount: 'CEILING' as const }];

  it('floors the fade at 0.2 in the views from outside only, for a curtain on a CEILING rail only', () => {
    for (const mode of ['ORBIT', 'DOLLHOUSE', 'TOP_3D'] as const) expect(curtainFadeFloor(korniş, 1, 1, mode), mode).toBe(CURTAIN_KORNIS_GHOST);
    for (const mode of ['ELEVATION', 'WALKTHROUGH', 'TOP_DOWN', 'FLOOR_PLAN'] as const) expect(curtainFadeFloor(korniş, 1, 1, mode), mode).toBe(0);
    expect(curtainFadeFloor([{ ...rail, mount: 'WALL' }], 1, 1, 'ORBIT')).toBe(0);
    expect(curtainFadeFloor([rail], 1, 1, 'ORBIT')).toBe(0); // no mount = a wall rail
    expect(curtainFadeFloor(korniş, 0, 1, 'ORBIT')).toBe(0);
    expect(curtainFadeFloor(korniş, 1, 3, 'ORBIT')).toBe(0);
    expect(curtainFadeFloor(undefined, 1, 1, 'ORBIT')).toBe(0);
  });

  it('the ghost is seen but takes no clicks', () => {
    const material = new MeshStandardMaterial();
    const group = new Group();
    group.add(new Mesh(new BoxGeometry(1, 1, 1), material));
    group.updateMatrixWorld();
    applyItemFade(group, CURTAIN_KORNIS_GHOST);
    expect(group.visible).toBe(true);
    expect(material.opacity).toBeCloseTo(0.2);
    expect(new Raycaster(new Vector3(0, 0, 5), new Vector3(0, 0, -1)).intersectObject(group, true)).toHaveLength(0);
  });
});

describe('inspect treatment of items (INS-00 3.8)', () => {
  it('the inspected item is always fully shown, every other item keeps its own alpha', () => {
    const fade = { walls: [0.1], ceiling: 0 };
    const wallItem = { id: 'shelf', anchor: 'WALL', wallIndex: 0 };
    inspectFade.ids = new Set(['pendant']);
    try {
      expect(inspectedItemAlpha('pendant', itemFadeAlpha({ anchor: 'CEILING' }, fade))).toBe(1);
      expect(inspectedItemAlpha('shelf', itemFadeAlpha(wallItem, fade))).toBe(0.1);
      inspectFade.ids = new Set(['shelf']);
      expect(inspectedItemAlpha('shelf', itemFadeAlpha(wallItem, fade))).toBe(1);
    } finally {
      inspectFade.ids = new Set();
    }
  });

  it('after a fade and back every material has its original opacity, transparent and depthWrite, glass included; shadows are untouched', () => {
    const solid = new MeshStandardMaterial({ opacity: 1, transparent: false, depthWrite: true });
    const glass = new MeshStandardMaterial({ opacity: 0.3, transparent: true, depthWrite: false });
    const cutout = new MeshStandardMaterial({ opacity: 0.9, transparent: true, depthWrite: true });
    const group = new Group();
    const meshes = [solid, glass, cutout].map((material) => {
      const mesh = new Mesh(new BoxGeometry(1, 1, 1), material);
      mesh.castShadow = true;
      group.add(mesh);
      return mesh;
    });
    const before = [solid, glass, cutout].map((m) => [m.opacity, m.transparent, m.depthWrite]);
    for (const alpha of [0.8, 0.4, 0.1, 0.3, 0.7, 1]) applyItemFade(group, alpha);
    expect([solid, glass, cutout].map((m) => [m.opacity, m.transparent, m.depthWrite])).toEqual(before);
    expect(meshes.every((m) => m.castShadow)).toBe(true);
    expect(group.visible).toBe(true);
  });

  it('recompiles a material only when its transparent flag flips, never per frame at a steady alpha', () => {
    const material = new MeshStandardMaterial();
    const group = new Group();
    group.add(new Mesh(new BoxGeometry(1, 1, 1), material));
    applyItemFade(group, 0.5);
    const version = material.version;
    for (let i = 0; i < 100; i++) applyItemFade(group, 0.5);
    expect(material.version).toBe(version);
    applyItemFade(group, 1);
    expect(material.version).toBe(version + 1);
  });
});

describe('occluder fade and restore (INS-00 3.8, R1)', () => {
  it('an occluder fades to 0.15 and, once it leaves the set, every material is back exactly (glass included); needsUpdate only at the two flips', () => {
    const solid = new MeshStandardMaterial({ opacity: 1, transparent: false, depthWrite: true });
    const glass = new MeshStandardMaterial({ opacity: 0.3, transparent: true, depthWrite: false });
    const group = new Group();
    const meshes = [solid, glass].map((material) => {
      const mesh = new Mesh(new BoxGeometry(1, 1, 1), material);
      mesh.castShadow = true;
      group.add(mesh);
      return mesh;
    });
    const before = [solid, glass].map((m) => [m.opacity, m.transparent, m.depthWrite]);
    const versions = [solid.version, glass.version];
    // the item frame loop: alpha from the shell + occluder state, applied every frame
    const frame = () => applyItemFade(group, inspectedItemAlpha('chair', 1));
    inspectFade.occluders = new Set(['chair']);
    try {
      for (let i = 0; i < 100; i++) frame(); // a 100-frame orbit with the item staying an occluder
      expect(solid.opacity).toBeCloseTo(0.15);
      expect(glass.opacity).toBeCloseTo(0.045);
      expect(solid.version).toBe(versions[0]! + 1); // one recompile at the start, none per frame
      expect(glass.version).toBe(versions[1]); // already transparent
      inspectFade.occluders = new Set();
      frame();
    } finally {
      inspectFade.occluders = new Set();
    }
    expect([solid, glass].map((m) => [m.opacity, m.transparent, m.depthWrite])).toEqual(before);
    expect(solid.version).toBe(versions[0]! + 2); // and one at the end
    expect(meshes.every((m) => m.castShadow)).toBe(true);
    expect(group.visible).toBe(true);
  });
});
