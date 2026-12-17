import { BoxGeometry, DataTexture, Group, Mesh, MeshStandardMaterial, Object3D, PerspectiveCamera, Scene, Vector3, type WebGLRenderer } from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { describe, expect, it } from 'vitest';
import { isEmissiveGlowMesh } from '../bake/bakeReceivers';
import type { RenderLight } from '@keyif/scene-engine';
import { glbBulbPoints, resolveBulbPositions } from '../render/renderBulbs';
import { luminairePart, recordLuminairePart } from './fixtureParts';
import { applyFixtureEmission, prepareFixturePart } from './fixtureEmission';
import { chandelierShadow } from './lampShadows';
import { inferChandelierCups, splitFixtureSlots } from './fixtureSlots';

const cups = () => Array.from({ length: 5 }, (_, i) =>
  new BoxGeometry(0.07, 0.09, 0.08).translate(0.3 * Math.cos(2 * Math.PI * i / 5), -0.2, 0.3 * Math.sin(2 * Math.PI * i / 5)));

describe('model-derived lamp positions and visibility', () => {
  it.each([['bulb', 'Bulb'], ['bulb_00', 'bulb.001']])('ignores wrapper %s and offset child %s for each of five anchors', (wrapper, child) => {
    const root = new Group();
    root.name = wrapper;
    root.position.set(2, 2.7, 1.5);
    root.rotation.y = Math.PI / 2;
    for (let i = 0; i < 5; i++) {
      const anchor = new Object3D();
      anchor.name = 'bulb_0' + (i + 1);
      anchor.position.set(0.08 * (i + 1), -0.2, 0);
      const inner = new Object3D();
      inner.name = child;
      inner.position.y = -0.1;
      anchor.add(inner);
      root.add(anchor);
    }
    const positions = glbBulbPoints(root)!;
    expect(positions).toHaveLength(5);
    expect(positions[0]![1]).toBeCloseTo(2.5);
    expect(positions[0]![2]).toBeCloseTo(1.42);
    expect(positions[4]![2]).toBeCloseTo(1.10);
  });

  it('finds all five disconnected cups in a single unindexed primitive and reuses local centres after a move', () => {
    const geo = mergeGeometries(cups().map((g) => g.toNonIndexed()));
    const lamp = new Mesh(geo, new MeshStandardMaterial({ name: 'OpalGlass' }));
    lamp.scale.set(2, 1, 2);
    expect(glbBulbPoints(lamp)).toHaveLength(5);
    lamp.position.x = 2.1;
    for (const [x, y, z] of glbBulbPoints(lamp)!) {
      expect(Math.hypot(x - 2.1, z)).toBeCloseTo(0.6);
      expect(y).toBeCloseTo(-0.2);
    }
  });

  it('keeps the metal hardware separate, without changing the shared loader scene or its buffers', () => {
    const g = mergeGeometries([new BoxGeometry(0.8, 0.02, 0.02), mergeGeometries(cups())], true);
    const arm = new MeshStandardMaterial({ metalness: 0.95 });
    const glass = new MeshStandardMaterial({ name: 'BeyazCam' });
    const original = new Mesh(g, [arm, glass]);
    const instance = original.clone() as Mesh;
    instance.position.set(2, 2.3, 1);
    const before = glbBulbPoints(instance);
    expect(before).toHaveLength(5);
    const owned = splitFixtureSlots(instance);
    expect(owned).toHaveLength(2);
    expect(luminairePart(instance.name, instance.material)).toBe('housing');
    const child = instance.children[0] as Mesh;
    expect(luminairePart(child.name, child.material)).toBe('emitter');
    expect(glbBulbPoints(instance)).toEqual(before);
    expect(child.getWorldPosition(new Vector3())).toEqual(instance.position);
    expect(instance.geometry.index!.count + child.geometry.index!.count).toBe(g.index!.count);
    expect(original.geometry).toBe(g);
    expect(original.children).toHaveLength(0);
    expect(arm.userData).toEqual({});
    expect(glass.userData).toEqual({});
    expect(splitFixtureSlots(instance)).toHaveLength(0);
    owned.forEach((geometry) => geometry.dispose());
  });

  it('recovers five white cups from a single textured primitive with no material labels and a black frame', () => {
    const bodies = [new BoxGeometry(0.65, 0.02, 0.02), ...cups()];
    bodies.forEach((g, i) => {
      const uv = g.getAttribute('uv');
      for (let j = 0; j < uv.count; j++) uv.setXY(j, i ? 0.75 : 0.25, 0.5);
    });
    const texture = new DataTexture(new Uint8Array([8, 9, 8, 255, 235, 230, 219, 255]), 2, 1);
    const source = new Mesh(mergeGeometries(bodies), new MeshStandardMaterial({ map: texture, name: 'Lamp' }));
    const model = source.clone();
    expect(glbBulbPoints(model)).toBeNull();
    const owned = inferChandelierCups(model);
    expect(owned).toHaveLength(2);
    expect(glbBulbPoints(model)).toHaveLength(5);
    const light: RenderLight = {
      id: 'fixture', fixtureType: 'CHANDELIER', bulbs: [], bulbSource: 'RING', kind: 'POINT', housing: 'SHADE',
      captured: false, defaultSpot: false, estimated: true, position: [0, 2, 0], direction: [0, -1, 0], axis: [1, 0, 0],
      lumens: 2000, cctK: 2700, size: { width: 0.6, height: 0.6 },
    };
    expect(resolveBulbPositions([light], () => model)[0]?.bulbSource).toBe('SURFACE');
    expect(model.children[0]?.userData.inferredOpal).toBe(true);
    expect(model.geometry.index!.count).toBe(36);
    expect(source.geometry.index!.count).toBe(216);
    expect(source.material.userData).toEqual({});
    expect(source.children).toHaveLength(0);
    owned.forEach((geo) => geo.dispose());

    // An all-white fitting, polished metal and a linear decorative row are ambiguous.
    const shiny = source.clone();
    shiny.material = new MeshStandardMaterial({ map: texture, metalness: 0.85 });
    expect(inferChandelierCups(shiny)).toEqual([]);
    const row = source.clone();
    row.geometry = mergeGeometries(bodies.map((g, i) => {
      if (!i) return g;
      return g.clone().center().translate(i * 0.2, -0.2, 0);
    }));
    expect(inferChandelierCups(row)).toEqual([]);
    texture.image.data!.fill(255);
    expect(inferChandelierCups(source)).toEqual([]);
    expect(source.children).toHaveLength(0);
  });

  it('pairs five double-skinned cups with their mapped cores and preserves the shared amber atlas', () => {
    const body = new BoxGeometry(0.65, 0.02, 0.02);
    const shells = [...cups(), ...cups().map((g) => g.translate(0, -0.027, 0))];
    const inner = cups().map((g) => g.translate(0, 0.011, 0));
    // A bright reflection on the housing must not turn the central fitting into a sixth bulb.
    const centre = new BoxGeometry(0.02, 0.01, 0.02);
    const pieces = [body, ...shells, ...inner, centre];
    pieces.forEach((g, i) => {
      const uv = g.getAttribute('uv');
      const x = !i ? 1 / 6 : i <= shells.length ? 0.5 : 5 / 6;
      for (let j = 0; j < uv.count; j++) uv.setXY(j, x, 0.5);
    });
    const map = new DataTexture(new Uint8Array([12, 8, 9, 255, 255, 252, 244, 255, 194, 147, 105, 255]), 3, 1);
    const metalnessMap = new DataTexture(new Uint8Array([0, 0, 242, 255, 0, 0, 0, 255, 0, 0, 0, 255]), 3, 1);
    const glow = new DataTexture(new Uint8Array([0, 0, 0, 255, 0, 0, 0, 255, 240, 146, 36, 255]), 3, 1);
    const original = new Mesh(mergeGeometries(pieces), new MeshStandardMaterial({
      map, metalness: 1, metalnessMap, emissiveMap: glow, emissive: 0xffffff, transparent: true, depthWrite: false,
    }));
    const model = original.clone();
    const owned = inferChandelierCups(model);
    expect(owned).toHaveLength(2);
    expect(model.geometry.index!.count).toBe(72);
    const opal = model.children[0] as Mesh<BoxGeometry, MeshStandardMaterial>;
    expect(opal.geometry.index!.count + model.geometry.index!.count).toBe(original.geometry.index!.count);
    model.material = original.material.clone();
    opal.material = original.material.clone();
    recordLuminairePart(model.material, 'housing', true);
    recordLuminairePart(opal.material, 'emitter', true);
    expect(opal.material.depthWrite).toBe(true);
    expect(opal.material.transparent).toBe(true);
    expect(model.material.depthWrite).toBe(true);
    expect(original.material.depthWrite).toBe(false);
    const part = prepareFixturePart(opal, opal.material, { isGlow: true, modelHasGlow: false });
    for (const color of ['#ff8844', '#fcfdff']) {
      applyFixtureEmission([part], { on: true, color, strength: 1, brightness: 0.5 }, true);
      expect(opal.material.emissive.getHexString()).toBe(color.slice(1));
      expect(opal.material.emissiveMap).toBeNull();
      expect(model.material.emissive.getHex()).toBe(0);
      expect(model.material.emissiveMap).toBeNull();
    }
    const clone = model.clone(true);
    clone.position.set(2, 2.4, -1);
    clone.rotation.y = Math.PI / 2;
    clone.scale.setScalar(0.8);
    const coordinates = glbBulbPoints(clone)!;
    expect(coordinates).toHaveLength(5);
    for (const [x, y, z] of coordinates) {
      expect(Math.hypot(x - 2, z + 1)).toBeCloseTo(0.24);
      expect(y).toBeCloseTo(2.4 - 0.189 * 0.8, 5);
    }
    expect(original.material.emissiveMap).toBe(glow);
    expect(original.material.emissive.getHex()).toBe(0xffffff);
    expect(original.children).toHaveLength(0);
    owned.forEach((g) => g.dispose());
  });

  it('ignores the housing only in its own live cube map and keeps every other caster intact', () => {
    const group = new Group();
    group.name = 'placed-item-fixture-a';
    const arm = new Mesh(new BoxGeometry(), new MeshStandardMaterial());
    arm.castShadow = true;
    group.add(arm);
    const distance = chandelierShadow(arm)!;
    const other = new MeshStandardMaterial();
    expect(chandelierShadow(arm)).toBeUndefined();
    const camera = new PerspectiveCamera();
    const scene = new Scene();
    const pass = (id: string, material: typeof distance | typeof other = distance) => {
      camera.userData.previewFixture = id;
      arm.onBeforeShadow({} as WebGLRenderer, scene, camera, camera, arm.geometry, material, null!);
      return [material.depthWrite, material.colorWrite];
    };
    expect(pass('fixture-a')).toEqual([false, false]);
    expect(pass('fixture-a', other)).toEqual([true, true]);
    expect(pass('fixture-b')).toEqual([true, true]);
    expect(pass('fixture-a')).toEqual([false, false]);
    expect(pass('')).toEqual([true, true]);
    expect(arm.castShadow).toBe(true);
  });

  it('leaves malformed topology to the fallback ring and keeps hardware names out of glow', () => {
    const geo = new BoxGeometry();
    geo.setIndex([0, 1, 65000]);
    const lamp = new Mesh(geo, new MeshStandardMaterial({ name: 'opal' }));
    expect(glbBulbPoints(lamp)).toBeNull();
    expect(luminairePart('ChromeArm', lamp.material)).toBe('housing');
    expect(luminairePart('GlassFrame', lamp.material)).toBe('housing');
    expect(luminairePart('Glass', { metalness: 0, userData: { renderOriginal: { metalness: 0.9 } } })).toBe('housing');
  });

  it('keeps a dimmed labelled emitter out of the atlas even behind a closed display gate', () => {
    const glass = new MeshStandardMaterial();
    recordLuminairePart(glass, 'emitter');
    const lamp = new Mesh(new BoxGeometry(), glass);
    const parts = [prepareFixturePart(lamp, glass, { isGlow: true, modelHasGlow: false })];
    const setting = { on: true, color: '#ffffff', strength: 0.001, brightness: 0.001 };
    applyFixtureEmission(parts, setting, false);
    expect(isEmissiveGlowMesh(lamp)).toBe(true);
    applyFixtureEmission(parts, { ...setting, on: false, strength: 0, brightness: 0 }, false);
    expect(isEmissiveGlowMesh(lamp)).toBe(false);
  });
});
