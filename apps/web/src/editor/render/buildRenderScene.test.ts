import { describe, expect, it } from 'vitest';
import { cabinetLookOf, mirrorLook } from '../materials';
import { createCabinetMaterial } from '../three/cabinetMaterials';
import {
  Bone,
  BoxGeometry,
  BufferGeometry,
  DataTexture,
  DirectionalLight,
  DoubleSide,
  Float32BufferAttribute,
  Group,
  Line,
  LineBasicMaterial,
  Mesh,
  MeshBasicMaterial,
  MeshPhysicalMaterial,
  MeshStandardMaterial,
  type Object3D,
  OrthographicCamera,
  PerspectiveCamera,
  PlaneGeometry,
  PointLight,
  RectAreaLight,
  Scene,
  ShaderMaterial,
  SpotLight,
  Vector3,
} from 'three';
import {
  emptyScene,
  rectangularRoomPolygon,
  type RoomDocument,
} from '@keyif/scene-schema';
import {
  openingEmission,
  pointCandela,
  renderLighting,
  softSpotCandela,
  areaLuminanceNits,
  type RenderLight,
  type RenderLighting,
} from '@keyif/scene-engine';
import { applyFixtureEmission, prepareFixturePart, setFixtureGlowGain } from '../three/fixtureEmission';
import { recordLuminairePart } from '../three/fixtureParts';
import { RECESS_PROGRAM_KEY } from '../three/recessMaterials';
import { applyAlpha } from '../three/RoomShell';
import { buildRenderScene, COPLANAR_LIFT_PER_STEP_M, RENDER_REFUSALS } from './buildRenderScene';
import { boxOfPoints, worldCornerPoints } from './renderBounds';
import { curtainReach, DEFAULT_RENDER_BEAM_DEG, MAX_CURTAIN_PUSH_M, orientRect } from './renderLightRig';
import { GLOW_NITS, GLOW_NITS_RANGE, SHADE_MIN_ROUGHNESS, SHADE_TRANSMISSION } from './renderMaterials';
import { renderSceneLint } from './renderSceneLint';
import { GATED_GLOW_TAG, renderExclude, renderKeep } from './renderTags';
import { LED_LOOK, createLedMaterial, createLedWashMaterial, setLedOn } from '../three/ledLook';
import { wallTreatmentGeometry } from '../three/wallTreatmentMeshes';
import { lightLineGeometry } from '../three/lightLineMeshes';
import { ZONES, lit as litLines } from '../three/lightLineTestKit';

/** A 4 x 3 room with one window on wall 0 (z = 0, facing +z), daytime. */
const room: RoomDocument = {
  schemaVersion: 1, source: 'CONFIGURATOR_RECT', originClass: 'C', floorPolygon: rectangularRoomPolygon(4, 3), ceilingHeight: 2.6,
  openings: [{ id: 'win', wallIndex: 0, type: 'WINDOW', width: 1.2, height: 1.2, sillHeight: 0.9, offset: 1.4, swing: 'NONE' }],
  capturedObjects: [], raisedAreas: [], ceilingAreas: [], structures: [], structureOpenings: [],
} as unknown as RoomDocument;

const camera = () => {
  const c = new PerspectiveCamera(60, 1.5, 0.05, 50);
  c.position.set(2, 1.5, 2);
  c.lookAt(0, 1, 0);
  c.updateMatrixWorld(true);
  return c;
};
const NO_LIGHTING: RenderLighting = renderLighting({ room: { ...room, openings: [] }, scene: emptyScene('r'), fixtures: new Map() });
const build = (live: Object3D, lighting: RenderLighting = NO_LIGHTING, extra: Partial<Parameters<typeof buildRenderScene>[1]> = {}) => {
  const result = buildRenderScene(live, { camera: camera(), cameraMode: 'ORBIT', room, lighting, ...extra });
  if (!result.ok) throw new Error(result.reason);
  return result;
};
const meshes = (root: Object3D) => {
  const out: Mesh[] = [];
  // the generated ground plane is not part of the hand-over under test
  root.traverse((o) => (o as Mesh).isMesh && o.userData.renderGenerated !== 'ground' && out.push(o as Mesh));
  return out;
};
const named = (root: Object3D, name: string) => meshes(root).find((m) => m.name === name)!;
const material = (m: Mesh) => m.material as MeshStandardMaterial & { isMeshPhysicalMaterial?: boolean };

/** A shell stand-in the way RoomShell leaves it: wall group + material with base, ceiling mesh with renderRest, floor mesh. */
function shell(faded: boolean): Scene {
  const scene = new Scene();
  const wallGroup = new Group();
  wallGroup.userData = { render: 'keep' };
  wallGroup.visible = !faded;
  const wall = new Mesh(new BoxGeometry(1, 1, 0.1), new MeshStandardMaterial({ color: '#e6dfd3', transparent: true, opacity: faded ? 0.15 : 1, userData: { base: 1 } }));
  wall.name = 'wall';
  wallGroup.add(wall);
  const ceiling = new Mesh(new PlaneGeometry(2, 2), new MeshStandardMaterial({ transparent: true, opacity: faded ? 0 : 1, userData: { renderRest: { opacity: 1 } }, side: DoubleSide }));
  ceiling.name = 'ceiling';
  ceiling.userData = { render: 'keep' };
  ceiling.visible = !faded;
  const rim = new Mesh(new BoxGeometry(1, 1, 1), new MeshStandardMaterial({ transparent: faded, opacity: faded ? 0.3 : 1, userData: { normalised: true, renderRest: { opacity: 1 } } }));
  rim.name = 'rim';
  rim.userData = { render: 'keep' };
  scene.add(wallGroup, ceiling, rim);
  return scene;
};
const summary = (root: Object3D) => meshes(root).map((m) => ({ n: m.name, v: m.visible, t: material(m).transparent, o: material(m).opacity, type: material(m).type }));

describe('buildRenderScene: hand-over of the shell', () => {
  it('does not depend on the fade state: a faded wall and a hidden ceiling give the same render scene as the unfaded shell', () => {
    const a = build(shell(true));
    const b = build(shell(false));
    expect(summary(a.scene)).toEqual(summary(b.scene));
    expect(summary(a.scene).every((m) => m.v && !m.t && m.o === 1 && m.type === 'MeshStandardMaterial')).toBe(true);
    // The faded wall (opacity 0.15, transparent) is exactly the glass rule; it must not have become glass.
    expect(a.report.materials.glass).toBe(0);
    expect(a.report.lint).toEqual([]);
  });

  it('never touches the live scene or its materials', () => {
    const live = shell(true);
    const wall = named(live, 'wall');
    const before = { v: wall.parent!.visible, o: material(wall).opacity, t: material(wall).transparent };
    const result = build(live);
    expect(material(named(result.scene, 'wall'))).not.toBe(material(wall));
    expect({ v: wall.parent!.visible, o: material(wall).opacity, t: material(wall).transparent }).toEqual(before);
    expect(wall.parent!.parent).toBe(live);
  });

  it('restores an item faded by applyItemFade (itemOpacity / itemTransparent / itemDepthWrite)', () => {
    const live = new Scene();
    const item = new Group();
    item.name = 'placed-item-a';
    item.userData = { render: 'keep' };
    item.visible = false;
    const mesh = new Mesh(new BoxGeometry(), new MeshStandardMaterial({ transparent: true, opacity: 0.2, depthWrite: false, userData: { itemOpacity: 1, itemTransparent: false, itemDepthWrite: true } }));
    item.add(mesh);
    live.add(item);
    const out = build(live);
    const m = material(meshes(out.scene)[0]!);
    expect([m.opacity, m.transparent, m.depthWrite, out.scene.getObjectByName('placed-item-a')!.visible]).toEqual([1, false, true, true]);
  });
});

describe('buildRenderScene: dropping editor-only objects', () => {
  it('drops tagged excludes by reason, untagged invisible objects and untagged lines; reports them', () => {
    const live = new Scene();
    const pick = new Mesh(new BoxGeometry(), new MeshStandardMaterial({ colorWrite: false }));
    Object.assign(pick, renderExclude('pick-box'));
    const shadow = new Mesh(new BoxGeometry(), new MeshBasicMaterial({ colorWrite: false }));
    Object.assign(shadow, renderExclude('helper'));
    const hidden = new Mesh(new BoxGeometry(), new MeshStandardMaterial());
    hidden.visible = false;
    const line = new Line(new BufferGeometry(), new LineBasicMaterial());
    line.name = 'stray-line';
    const real = new Mesh(new BoxGeometry(), new MeshStandardMaterial());
    real.name = 'real';
    live.add(pick, shadow, hidden, line, real, new DirectionalLight(), new PerspectiveCamera());
    const out = build(live);
    expect(meshes(out.scene).map((m) => m.name)).toEqual(['real']);
    expect(out.report.excluded).toMatchObject({ 'pick-box': 1, helper: 1, invisible: 1, line: 1, light: 1, camera: 1 });
    expect(out.report.unsupported.map((u) => u.kind)).toContain('object-type');
    expect(renderSceneLint(live).map((v) => v.rule).sort()).toEqual(['invisible', 'object-type']);
    expect(out.report.lint).toEqual([]);
  });

  it('drops a platform / dropped-ceiling cap that the live view pushes behind the wall (positive polygon offset)', () => {
    const live = new Scene();
    const cap = new Mesh(new PlaneGeometry(), new MeshStandardMaterial({ polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1 }));
    live.add(cap);
    expect(build(live).report.excluded['behind-wall']).toBe(1);
  });

  it('drops a loading placeholder box and reports it', () => {
    const live = new Scene();
    const box = new Mesh(new BoxGeometry(), new MeshStandardMaterial({ transparent: true, opacity: 0.6 }));
    box.userData = { renderPlaceholder: 'loading' };
    live.add(box);
    const out = build(live);
    expect(meshes(out.scene)).toHaveLength(0);
    expect(out.report.unsupported[0]).toMatchObject({ kind: 'loading-placeholder' });
  });

  it.each([['failed-model', [{ kind: 'failed-model', itemId: 'p1' }]], ['placeholder', []]] as const)('draws the box of a %s and reports it only when its model failed to load', (renderPlaceholder, reported) => {
    const live = new Scene();
    const group = new Group();
    group.name = 'placed-item-p1';
    const box = new Mesh(new BoxGeometry(), new MeshStandardMaterial());
    box.userData = { renderPlaceholder, fixtureProxy: false };
    group.add(box);
    live.add(group);
    const out = build(live);
    expect(meshes(out.scene)).toHaveLength(1);
    expect(out.report.unsupported).toMatchObject(reported);
  });
});

describe('buildRenderScene: material conversion', () => {
  it('MeshBasic becomes MeshStandard with the same colour and map; unknown shaders become neutral and are reported', () => {
    const live = new Scene();
    const basic = new Mesh(new BoxGeometry(), new MeshBasicMaterial({ color: '#336699' }));
    basic.name = 'basic';
    const shader = new Mesh(new BoxGeometry(), new ShaderMaterial());
    shader.name = 'shader';
    live.add(basic, shader);
    const out = build(live);
    expect(material(named(out.scene, 'basic')).isMeshStandardMaterial).toBe(true);
    expect(material(named(out.scene, 'basic')).color.getHexString()).toBe('336699');
    expect(material(named(out.scene, 'shader')).isMeshStandardMaterial).toBe(true);
    expect(out.report.unsupported).toEqual([expect.objectContaining({ kind: 'material', name: 'shader' })]);
    expect(out.report.materials.basic).toBe(1);
    expect(out.report.lint).toEqual([]);
    // The live lint accepts a visible MeshBasic (converted) and rejects the ShaderMaterial.
    expect(renderSceneLint(live).map((v) => v.rule)).toEqual(['material']);
  });

  it('shared live materials stay shared; arrays of materials are converted entry by entry', () => {
    const shared = new MeshStandardMaterial({ color: '#abcdef' });
    const live = new Scene();
    const a = new Mesh(new BoxGeometry(), shared);
    const b = new Mesh(new BoxGeometry(), shared);
    const c = new Mesh(new BoxGeometry(), [new MeshBasicMaterial(), new MeshStandardMaterial()]);
    live.add(a, b, c);
    const out = build(live);
    const [oa, ob, oc] = meshes(out.scene);
    expect(oa!.material).toBe(ob!.material);
    expect(oa!.material).not.toBe(shared);
    expect((oc!.material as MeshStandardMaterial[]).every((m) => m.isMeshStandardMaterial)).toBe(true);
  });

  it('glass: by transparency, by name, by transmission becomes thin MeshPhysical (transmission, ior 1.5, thickness 0)', () => {
    const live = new Scene();
    const pane = new Mesh(new PlaneGeometry(), new MeshStandardMaterial({ color: '#dfe9ec', transparent: true, opacity: 0.3 }));
    pane.name = 'pane-a';
    const byName = new Mesh(new PlaneGeometry(), new MeshStandardMaterial());
    byName.name = 'WindowGlass';
    const physical = new Mesh(new PlaneGeometry(), new MeshPhysicalMaterial({ transmission: 0.8 }));
    physical.name = 'p';
    const frame = new Mesh(new PlaneGeometry(), new MeshStandardMaterial());
    frame.name = 'Glass_Frame';
    live.add(pane, byName, physical, frame);
    const out = build(live);
    for (const name of ['pane-a', 'WindowGlass', 'p']) {
      const g = named(out.scene, name).material as MeshPhysicalMaterial;
      expect(g.isMeshPhysicalMaterial, name).toBe(true);
      expect([g.ior, g.thickness, g.transparent, g.opacity]).toEqual([1.5, 0, false, 1]);
      expect(g.transmission).toBeGreaterThan(0);
    }
    expect((named(out.scene, 'p').material as MeshPhysicalMaterial).transmission).toBe(0.8);
    expect(material(named(out.scene, 'Glass_Frame')).isMeshPhysicalMaterial).toBeFalsy();
    expect(out.report.materials.glass).toBe(3);
  });

  it('restores what the editor mutated on a metal (metalness, envMap) from the stored originals; clears the selection highlight', () => {
    const live = new Scene();
    const m = new MeshStandardMaterial({ metalness: 0, envMapIntensity: 0.3, emissive: '#34d399', userData: { renderOriginal: { metalness: 1, envMapIntensity: 1 } } });
    m.emissiveIntensity = 0.3;
    live.add(new Mesh(new BoxGeometry(), m));
    const out = build(live);
    const r = material(meshes(out.scene)[0]!);
    expect([r.metalness, r.envMapIntensity, r.envMap, r.emissiveIntensity]).toEqual([1, 1, null, 0]);
    expect(m.metalness).toBe(0);
    expect(out.report.materials).toMatchObject({ metalsRestored: 1, highlightsCleared: 1 });
  });

  it('a cabinet material with the room environment (CV3-09r-1) goes to the tracer without envMap and with plain metalness', () => {
    const live = new Scene();
    const metal = createCabinetMaterial(cabinetLookOf('handle', { materialKey: 'handle.bar-steel' }), new DataTexture(new Uint8Array(4), 1, 1));
    expect([metal.metalness, metal.envMap === null]).toEqual([1, false]);
    live.add(new Mesh(new BoxGeometry(), metal));
    const r = material(meshes(build(live).scene)[0]!);
    expect([r.metalness, r.envMap, r.roughness]).toEqual([0, null, 0.38]);
    expect(metal.envMap).not.toBeNull();
  });

  it('CV3-09r-7: a storage mirror stays a mirror in the tracer; cabinet glass with the Fresnel patch still becomes transmission', () => {
    const env = new DataTexture(new Uint8Array(4), 1, 1);
    const live = new Scene();
    const mirror = new Mesh(new BoxGeometry(), createCabinetMaterial(mirrorLook(), env));
    mirror.name = 'cabinet-mirror';
    const glass = new Mesh(new BoxGeometry(), createCabinetMaterial(cabinetLookOf('glass', { materialKey: 'glass.clear' }), env));
    glass.name = 'cabinet-glass';
    live.add(mirror, glass);
    const out = build(live);
    const [m, g] = meshes(out.scene).map((mesh) => material(mesh) as MeshPhysicalMaterial);
    expect([m!.type, m!.metalness, m!.roughness, m!.envMap]).toEqual(['MeshStandardMaterial', 1, 0.02, null]);
    expect([g!.type, g!.transmission, g!.metalness]).toEqual(['MeshPhysicalMaterial', 1, 0]);
    expect(out.report.materials).toMatchObject({ glass: 1 });
  });

  it('a carcass material with baked cavity occlusion (CV3-09r-3) goes to the tracer without vertex colours; the live one keeps them', () => {
    const live = new Scene();
    const carcass = createCabinetMaterial(cabinetLookOf('carcass', { materialKey: 'carcass.white-matt' }), null, true);
    expect(carcass.vertexColors).toBe(true);
    live.add(new Mesh(new BoxGeometry(), carcass));
    expect(material(meshes(build(live).scene)[0]!).vertexColors).toBe(false);
    expect(carcass.vertexColors).toBe(true);
  });

  it('a recess shader patch is reported with the item id; the host is rendered uncut', () => {
    const live = new Scene();
    const item = new Group();
    item.name = 'placed-item-counter';
    const mat = new MeshStandardMaterial();
    mat.customProgramCacheKey = () => `x|${RECESS_PROGRAM_KEY}`;
    const host = new Mesh(new BoxGeometry(), mat);
    host.name = 'worktop';
    item.add(host);
    live.add(item);
    const out = build(live);
    expect(out.report.unsupported).toEqual([{ kind: 'recess-cutout', itemId: 'counter', name: 'worktop', detail: expect.any(String) }]);
    expect(meshes(out.scene)).toHaveLength(1);
  });

  it('a curtain keeps its opacity (no glass conversion) when the web facts name it', () => {
    const live = new Scene();
    const curtain = new Group();
    curtain.name = 'placed-item-c1';
    curtain.add(new Mesh(new BoxGeometry(), new MeshStandardMaterial({ transparent: true, opacity: 0.4 })));
    live.add(curtain);
    const out = build(live, NO_LIGHTING, { webFacts: { curtains: new Map([['c1', 1.4]]) } });
    const m = material(meshes(out.scene)[0]!);
    expect([m.isMeshPhysicalMaterial, m.transparent, m.opacity]).toEqual([undefined, true, 0.4]);
  });
});

describe('buildRenderScene: coplanar finish layers', () => {
  const layer = (name: string, order: number, normal: [number, number, number]) => {
    const g = new PlaneGeometry(1, 1);
    const n = new Float32Array(g.getAttribute('position').count * 3);
    for (let i = 0; i < n.length; i += 3) n.set(normal, i);
    g.setAttribute('normal', new Float32BufferAttribute(n, 3));
    const m = new Mesh(g, new MeshStandardMaterial({ polygonOffset: true, polygonOffsetFactor: -1 - order, polygonOffsetUnits: -1 - order }));
    m.name = name;
    m.renderOrder = order;
    return m;
  };
  it('lifts floor zones up, ceiling zones down, wall zones along their normal, 0.5 mm per renderOrder step', () => {
    const live = new Scene();
    const floor = layer('design-floor-zone:a', 0, [0, 1, 0]);
    const floor2 = layer('design-floor-zone:b', 2, [0, 1, 0]);
    const ceil = layer('design-ceiling-zone:c', 1, [0, -1, 0]);
    const wallGroup = new Group();
    wallGroup.rotation.y = Math.PI / 2; // the wall group is turned
    wallGroup.position.set(1, 0, 0);
    const wallZone = layer('design-wall-zone:d', 2, [0, 0, 1]);
    wallGroup.add(wallZone);
    live.add(floor, floor2, ceil, wallGroup);
    const out = build(live);
    const lift = COPLANAR_LIFT_PER_STEP_M;
    expect(named(out.scene, 'design-floor-zone:a').position.y).toBeCloseTo(lift * 1);
    expect(named(out.scene, 'design-floor-zone:b').position.y).toBeCloseTo(lift * 3);
    expect(named(out.scene, 'design-ceiling-zone:c').position.y).toBeCloseTo(-lift * 2);
    // local +z of the turned group is world +x: the world displacement is 1.5 mm along +x.
    const wz = named(out.scene, 'design-wall-zone:d');
    const world = new Vector3();
    wz.getWorldPosition(world);
    expect(world.x - 1).toBeCloseTo(lift * 3);
    expect(out.report.coplanarLifted).toBe(4);
  });
});

const spot = (over: Partial<RenderLight> = {}): RenderLight => ({
  id: 's1', fixtureType: 'SPOT', kind: 'SPOT', captured: false, defaultSpot: false, housing: 'FLUSH',
  position: [1, 2.5, 1], direction: [0, -1, 0], axis: [1, 0, 0], lumens: 500, cctK: 3000, beamDeg: 60,
  size: { width: 0.08, height: 0.08 }, estimated: true, ...over,
});
const pendant = (over: Partial<RenderLight> = {}): RenderLight => ({
  id: 'p1', fixtureType: 'PENDANT', kind: 'AREA_DISC', captured: false, defaultSpot: false, housing: 'SHADE',
  position: [2, 2, 1], direction: [0, -1, 0], axis: [1, 0, 0], lumens: 800, cctK: 2700, size: { width: 0.4, height: 0.4 }, estimated: true, ...over,
});
const lit = (lights: RenderLight[]): RenderLighting => ({ ...NO_LIGHTING, lights });
const lightsOf = <T extends Object3D>(root: Object3D, type: abstract new (...a: never[]) => T): T[] => {
  const out: T[] = [];
  root.traverse((o) => o instanceof type && out.push(o as T));
  return out;
};

describe('buildRenderScene: lights', () => {
  it('replaces every live light: a 500 lm spot (60 deg) in soft-cone candela and an 800 lm pendant in nits over its disc', () => {
    const live = new Scene();
    live.add(new DirectionalLight(), new PointLight(), new SpotLight());
    const out = build(live, lit([spot(), pendant()]));
    expect(lightsOf(out.scene, DirectionalLight)).toHaveLength(0);
    expect(lightsOf(out.scene, PointLight)).toHaveLength(0);
    const [s] = lightsOf(out.scene, SpotLight);
    expect(s!.intensity).toBeCloseTo(softSpotCandela(500, 60, 0.25));
    expect(s!.intensity).toBeCloseTo(500 / (Math.PI * (2 - Math.cos(Math.PI / 6) - Math.cos(Math.PI / 8))));
    expect(s!.angle).toBeCloseTo(Math.PI / 6);
    expect(s!.position.toArray()).toEqual([1, 2.5, 1]);
    // the target sits one unit along the aim and lives in the graph
    expect(s!.target.parent).toBe(out.scene);
    expect(s!.target.position.toArray()).toEqual([1, 1.5, 1]);
    const [p] = lightsOf(out.scene, RectAreaLight);
    const area = (Math.PI / 4) * 0.4 * 0.4;
    expect(p!.intensity).toBeCloseTo(areaLuminanceNits(800, area));
    expect((p as RectAreaLight & { isCircular?: boolean }).isCircular).toBe(true);
    // flux check: nits * pi * area == lumens
    expect(p!.intensity * Math.PI * area).toBeCloseTo(800);
    // colour is linear (setRGB), warm for 2700 K: red > blue
    expect(p!.color.r).toBeGreaterThan(p!.color.b);
    expect(out.report.counts).toMatchObject({ spotLights: 1, rectLights: 1, pointLights: 0 });
    expect(out.report.estimatedLights).toBe(2);
    expect(out.report.anyLightOn).toBe(true);
    expect(out.report.dark).toBe(false);
  });

  it('a point light is lm / 4 pi candela; a rect faces its normal with its width along the axis (emits towards local -Z)', () => {
    const point = spot({ id: 'c1', fixtureType: 'CHANDELIER', kind: 'POINT', lumens: 2400, housing: 'SHADE' });
    const panel = spot({ id: 'pn', fixtureType: 'PANEL', kind: 'AREA_RECT', lumens: 3600, size: { width: 0.6, height: 0.3 }, axis: [0, 0, 1], direction: [0, -1, 0] });
    const out = build(new Scene(), lit([point, panel]));
    expect(lightsOf(out.scene, PointLight)[0]!.intensity).toBeCloseTo(pointCandela(2400));
    const [r] = lightsOf(out.scene, RectAreaLight);
    expect(r!.intensity).toBeCloseTo(areaLuminanceNits(3600, 0.18));
    r!.updateMatrixWorld(true);
    const emits = new Vector3(0, 0, -1).applyQuaternion(r!.quaternion);
    const widthAxis = new Vector3(1, 0, 0).applyQuaternion(r!.quaternion);
    expect(emits.toArray().map((v) => Math.round(v * 1e6) / 1e6)).toEqual([0, -1, 0]);
    expect(Math.abs(widthAxis.z)).toBeCloseTo(1);
  });

  it('orientRect: emits along the normal for horizontal and vertical normals, width stays on the axis', () => {
    for (const normal of [[0, -1, 0], [0, 1, 0], [1, 0, 0], [0, 0, -1]] as [number, number, number][]) {
      const o = new Group();
      orientRect(o, normal[1] === 0 ? [0, 1, 0] : [1, 0, 0], normal);
      const emits = new Vector3(0, 0, -1).applyQuaternion(o.quaternion);
      expect(emits.distanceTo(new Vector3(...normal))).toBeLessThan(1e-6);
    }
  });

  it('keeps a model-free chandelier proxy visible without blocking its five fallback sources', () => {
    const live = new Scene();
    const group = new Group();
    group.name = 'placed-item-p1';
    const box = new Mesh(new BoxGeometry(), new MeshStandardMaterial());
    box.userData = { renderPlaceholder: 'placeholder', fixtureProxy: true };
    group.add(box);
    live.add(group);
    const out = build(live, lit([pendant({ fixtureType: 'CHANDELIER', kind: 'POINT',
      bulbs: [[0, 0, 0.3], [0.3, 0, 0], [0, 0, -0.3], [-0.3, 0, 0], [0.2, 0, 0.2]], bulbSource: 'RING' })]));
    const proxy = meshes(out.scene.getObjectByName('placed-item-p1')!)[0]!;
    expect(proxy.visible).toBe(true);
    expect(proxy).toHaveProperty('visibleToShadowRays', false);
    expect(out.report.estimatedBulbLayouts).toBe(1);
    expect(box).not.toHaveProperty('visibleToShadowRays');
    out.dispose();
  });

  it('unidentified housing stays opaque, capture proxy clears shadow rays and missing bodies are reported', () => {
    const live = new Scene();
    const shade = new Group();
    shade.name = 'placed-item-p1';
    shade.add(new Mesh(new BoxGeometry(), new MeshStandardMaterial()), new Mesh(new BoxGeometry(), new MeshStandardMaterial()));
    const proxy = new Group();
    proxy.name = 'captured-group-obj1';
    proxy.add(new Mesh(new BoxGeometry(), new MeshStandardMaterial()));
    const flush = new Group();
    flush.name = 'placed-item-s1';
    flush.add(new Mesh(new BoxGeometry(), new MeshStandardMaterial()));
    live.add(shade, proxy, flush);
    const out = build(live, lit([pendant(), spot(), spot({ id: 'cap:obj1', captured: true, housing: 'PROXY', fixtureType: 'SPOT' }), pendant({ id: 'ghost' })]));
    const flag = (name: string) => meshes(out.scene.getObjectByName(name)!).map((m) => (m as Mesh & { visibleToShadowRays?: boolean }).visibleToShadowRays);
    expect(flag('placed-item-p1')).toEqual([undefined, undefined]);
    expect(flag('captured-group-obj1')).toEqual([false]);
    expect(flag('placed-item-s1')).toEqual([undefined]);
    expect(meshes(out.scene).every((m) => m.visible)).toBe(true);
    expect(out.report.housing).toEqual({ shade: 1, proxy: 1 });
    expect(out.report.unsupported).toEqual([expect.objectContaining({ kind: 'housing-missing', itemId: 'ghost' })]);
  });
});

const dayScene = () => ({ ...emptyScene('r'), lighting: { preset: 'DAYLIGHT' } as never });
/** A curtain item on wall 0 hanging over the window (legacy rail), as the engine's curtain factor reads it. */
const curtainScene = () => ({
  ...dayScene(),
  items: [{ id: 'c1', productId: 'perde', variantId: null, assetVersion: 1, position: { x: 2, y: 0, z: 0.2 }, rotationY: 0, anchor: 'WALL', wallIndex: 0, origin: 'MANUAL' }],
  curtainRails: [{ id: 'r', wallIndex: 0, offset: 1.1, length: 1.8, height: 2.45, mount: 'WALL' }],
}) as unknown as ReturnType<typeof dayScene>;
const dayLighting = (curtains?: ReadonlyMap<string, number>) =>
  renderLighting({ room, scene: curtains ? curtainScene() : dayScene(), fixtures: new Map(), ...(curtains ? { webFacts: { curtains } } : {}) });

describe('buildRenderScene: daylight and environment', () => {
  it('adds one rect emitter per daylight opening at the engine\'s nits and colour; no environment light; sky and a ground tone are background only', () => {
    const live = new Scene();
    const floor = new Mesh(new BoxGeometry(4, 0.1, 3), new MeshStandardMaterial());
    floor.position.set(2, -0.05, 1.5);
    live.add(floor);
    const lighting = dayLighting();
    expect(lighting.daylight.on).toBe(true);
    const out = build(live, lighting);
    const [win] = lighting.daylight.openings;
    const [emitter] = lightsOf(out.scene, RectAreaLight);
    const e = openingEmission(lighting.daylight, win!);
    expect(emitter!.intensity).toBeCloseTo(e.nits);
    expect(emitter!.width).toBeCloseTo(1.2);
    expect(emitter!.position.toArray()).toEqual(win!.center);
    expect(new Vector3(0, 0, -1).applyQuaternion(emitter!.quaternion).distanceTo(new Vector3(...win!.normal))).toBeLessThan(1e-6);
    expect(out.scene.environment).toBeNull();
    expect(out.scene.environmentIntensity).toBe(0);
    expect(out.scene.background).not.toBeNull();
    expect(out.scene.backgroundIntensity).toBeGreaterThan(0);
    // N10: no ground geometry at all; the view below the horizon is a ground TONE in the background picture, and the background is no light
    expect(out.scene.getObjectByName('render-ground')).toBeUndefined();
    const picture = out.scene.background as DataTexture;
    expect(picture.isDataTexture).toBe(true);
    expect(out.scene.backgroundIntensity).toBe(1);
    expect(out.report.ground).toBe(true);
    // white balance: the report carries the white point of the lighting (Y = 1)
    expect(out.report.illuminantRgb[0] * 0.2126 + out.report.illuminantRgb[1] * 0.7152 + out.report.illuminantRgb[2] * 0.0722).toBeCloseTo(1, 6);
    expect(out.report.illuminantRgb[2]).toBeGreaterThan(out.report.illuminantRgb[0]); // a sky-lit room is cool
    expect(out.report.counts.daylightEmitters).toBe(1);
    expect(out.report.dark).toBe(false);
  });

  it('a curtain over the window does not dim the emitter twice: the emitter keeps the engine\'s nits (curtain factor included once) and moves room-side of the curtain', () => {
    const live = new Scene();
    const curtain = new Group();
    curtain.name = 'placed-item-c1';
    const cloth = new Mesh(new BoxGeometry(1.4, 2.2, 0.15), new MeshStandardMaterial({ transparent: true, opacity: 0.5 }));
    cloth.position.set(2, 1.3, 0.2); // spans z 0.125..0.275 in front of the window wall
    curtain.add(cloth);
    live.add(curtain);
    const curtains = new Map([['c1', 1.4]]);
    const lighting = dayLighting(curtains);
    const [win] = lighting.daylight.openings;
    const bare = renderLighting({ room, scene: curtainScene(), fixtures: new Map() });
    expect(win!.curtainFactor).toBeLessThan(1);
    const out = build(live, lighting, { webFacts: { curtains } });
    const [emitter] = lightsOf(out.scene, RectAreaLight);
    expect(emitter!.intensity).toBeCloseTo(openingEmission(lighting.daylight, win!).nits);
    expect(emitter!.intensity).toBeLessThan(openingEmission(bare.daylight, bare.daylight.openings[0]!).nits);
    // the emitter is beyond the curtain's room-side face (z 0.275) along the inward normal (+z)
    expect(emitter!.position.z).toBeGreaterThan(0.275);
    expect(out.report.curtainPushed).toEqual([{ openingId: 'win', by: expect.any(Number) }]);
    // the curtain itself is untouched and not glass
    expect(material(meshes(out.scene.getObjectByName('placed-item-c1')!)[0]!).isMeshPhysicalMaterial).toBeFalsy();
  });

  it('an opening without a curtain is not moved', () => {
    const out = build(new Scene(), dayLighting());
    expect(out.report.curtainPushed).toEqual([]);
  });

  it('a room with no lit fixture and no daylight is reported dark; night gives no ground', () => {
    const night = renderLighting({ room, scene: { ...emptyScene('r'), lighting: { preset: 'DIM', exterior: { mode: 'MOON', intensity: 0, azimuth: 0, elevation: 30, colorTemp: 4100 } } as never }, fixtures: new Map() });
    const out = build(new Scene(), { ...night, daylight: { ...night.daylight, on: false, openings: [] } });
    expect(out.report.dark).toBe(true);
    expect(out.report.anyLightOn).toBe(false);
    expect(out.report.ground).toBe(false);
  });
});

describe('buildRenderScene: camera guard and report', () => {
  it('accepts only the perspective room camera', () => {
    for (const mode of ['TOP_DOWN', 'TOP_3D', 'DOLLHOUSE', 'ELEVATION', 'FLOOR_PLAN']) {
      const r = buildRenderScene(new Scene(), { camera: camera(), cameraMode: mode, room, lighting: NO_LIGHTING });
      expect(r).toMatchObject({ ok: false, reason: 'CAMERA_MODE' });
    }
    const ortho = buildRenderScene(new Scene(), { camera: new OrthographicCamera(), cameraMode: 'ORBIT', room, lighting: NO_LIGHTING });
    expect(ortho).toMatchObject({ ok: false, reason: 'NOT_PERSPECTIVE' });
    expect(buildRenderScene(new Scene(), { camera: camera(), cameraMode: 'WALKTHROUGH', room, lighting: NO_LIGHTING }).ok).toBe(true);
  });

  it('returns a copy of the camera (aspect overridden) and a report with counts, camera kind and an empty output lint', () => {
    const live = camera();
    const live3 = new Scene();
    live3.add(new Mesh(new BoxGeometry(), new MeshStandardMaterial()));
    const out = build(live3, NO_LIGHTING, { aspect: 2, camera: live });
    expect(out.camera).not.toBe(live);
    expect(out.camera.aspect).toBe(2);
    expect(out.camera.position.toArray()).toEqual(live.position.toArray());
    expect(live.aspect).toBe(1.5);
    expect(out.report).toMatchObject({ cameraKind: 'perspective', lint: [], counts: { meshes: 1 } });
    expect(out.report.counts.materials).toBe(1);
    out.dispose();
  });

  it('survives circular userData on a live node', () => {
    const live = new Scene();
    const m = new Mesh(new BoxGeometry(), new MeshStandardMaterial());
    const cyc: Record<string, unknown> = { render: 'keep' };
    cyc.self = cyc;
    m.userData = cyc;
    live.add(m);
    expect(meshes(build(live).scene)).toHaveLength(1);
    expect(m.userData.self).toBe(cyc);
  });

  it('keep-tag helpers produce frozen shared props', () => {
    expect(Object.isFrozen(renderKeep().userData)).toBe(true);
    expect(renderExclude('line').userData).toBe(renderExclude('line').userData);
  });
});

describe('review B3 / N3: camera guard and pose', () => {
  const at = (x: number, y: number, z: number, mode = 'ORBIT') => {
    const c = camera();
    c.position.set(x, y, z);
    c.updateMatrixWorld(true);
    return buildRenderScene(new Scene(), { camera: c, cameraMode: mode, room, lighting: NO_LIGHTING });
  };
  it('refuses a camera outside the footprint, above the ceiling or under the floor, with exported reason codes', () => {
    expect(RENDER_REFUSALS).toEqual(['CAMERA_MODE', 'NOT_PERSPECTIVE', 'CAMERA_OUTSIDE']);
    expect(at(10, 1.5, 10)).toMatchObject({ ok: false, reason: 'CAMERA_OUTSIDE' }); // ORBIT from outside
    expect(at(2, 5, 2)).toMatchObject({ ok: false, reason: 'CAMERA_OUTSIDE' }); // above the ceiling
    expect(at(2, -0.1, 2)).toMatchObject({ ok: false, reason: 'CAMERA_OUTSIDE' });
    expect(at(2, 1.5, 2, 'DOLLHOUSE')).toMatchObject({ ok: false, reason: 'CAMERA_MODE' });
    expect(at(2, 1.5, 2).ok).toBe(true);
  });
  it('the render camera takes the live camera WORLD pose when the camera sits under a transformed parent', () => {
    const rig = new Group();
    rig.position.set(1, 0, 0.5);
    rig.rotation.y = 0.4;
    const c = new PerspectiveCamera(70, 2, 0.1, 30);
    c.position.set(0.5, 1.4, 1);
    rig.add(c);
    rig.updateMatrixWorld(true);
    const world = new Vector3().setFromMatrixPosition(c.matrixWorld);
    const out = buildRenderScene(new Scene(), { camera: c, cameraMode: 'ORBIT', room, lighting: NO_LIGHTING });
    if (!out.ok) throw new Error(out.reason);
    expect(out.camera.parent).toBeNull();
    expect(out.camera.position.distanceTo(world)).toBeLessThan(1e-9);
    expect(out.camera.fov).toBe(70);
    const look = new Vector3(0, 0, -1);
    expect(look.applyQuaternion(out.camera.quaternion).distanceTo(new Vector3(0, 0, -1).transformDirection(c.matrixWorld))).toBeLessThan(1e-9);
  });
});

describe('review B2: fitted GLB material inside a faded wall group', () => {
  it('applyAlpha stores the resting state once; the render restores it; the opaque GLB is not glass, a real glass pane still is', () => {
    const live = new Scene();
    const wallGroup = new Group();
    const door = new Mesh(new BoxGeometry(), new MeshStandardMaterial({ color: '#8a5a32' })); // opaque, no stored base
    door.name = 'door-leaf';
    const pane = new Mesh(new PlaneGeometry(), new MeshStandardMaterial({ transparent: true, opacity: 0.3, depthWrite: false }));
    pane.name = 'pane';
    wallGroup.add(door, pane);
    wallGroup.userData = { render: 'keep' };
    live.add(wallGroup);
    applyAlpha(wallGroup, 0.15);
    applyAlpha(wallGroup, 0.1);
    expect((door.material as MeshStandardMaterial).userData.renderRest).toEqual({ opacity: 1, transparent: false, depthWrite: true });
    expect((door.material as MeshStandardMaterial).opacity).toBeCloseTo(0.1); // live view unchanged: faded as before
    const out = build(live);
    expect([material(named(out.scene, 'door-leaf')).opacity, material(named(out.scene, 'door-leaf')).transparent, material(named(out.scene, 'door-leaf')).isMeshPhysicalMaterial]).toEqual([1, false, undefined]);
    const glass = named(out.scene, 'pane').material as MeshPhysicalMaterial;
    expect(glass.isMeshPhysicalMaterial).toBe(true);
    expect(out.report.materials.glass).toBe(1);
  });
});

describe('review B4: curtain push-out from the meshes\' own boxes', () => {
  const n = new Vector3(Math.SQRT1_2, 0, Math.SQRT1_2);
  const axis = new Vector3(Math.SQRT1_2, 0, -Math.SQRT1_2);
  const centre = new Vector3(2, 1.5, 1);
  const curtainAt = (distance: number, id = 'c1') => {
    const g = new Group();
    g.name = `placed-item-${id}`;
    const cloth = new Mesh(new BoxGeometry(1.4, 2.2, 0.1), new MeshStandardMaterial({ transparent: true, opacity: 0.5 }));
    cloth.rotation.y = Math.PI / 4; // local z along the 45 degree wall's inward normal
    cloth.position.copy(centre).addScaledVector(n, distance);
    g.add(cloth);
    return g;
  };
  /** The window of `dayLighting` moved onto a wall at 45 degrees (centre, normal and axis replaced; factors kept). */
  const diagonalLighting = () => {
    const base = dayLighting(new Map([['c1', 1.4]]));
    const [win] = base.daylight.openings;
    const corners = [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([a, b]) => centre.clone().addScaledVector(axis, (a! * 1.2) / 2).add(new Vector3(0, (b! * 1.2) / 2, 0)).toArray()) as typeof win extends undefined ? never : NonNullable<typeof win>['corners'];
    return { ...base, daylight: { ...base.daylight, openings: [{ ...win!, center: centre.toArray() as [number, number, number], normal: n.toArray() as [number, number, number], axis: axis.toArray() as [number, number, number], corners }] } };
  };
  it('reach on a 45 degree wall is the curtain\'s own extent along the normal, not that of a world box', () => {
    const lighting = diagonalLighting();
    const opening = lighting.daylight.openings[0]!;
    const g = curtainAt(0.2);
    const live = new Scene();
    live.add(g);
    live.updateMatrixWorld(true);
    const points = worldCornerPoints(g);
    expect(points).toHaveLength(8);
    expect(curtainReach(opening, points)).toBeCloseTo(0.25, 6);
    // the world AABB of the same body would reach far further into the room
    const box = boxOfPoints(points);
    const aabbPoints = [box.min.x, box.max.x].flatMap((x) => [box.min.y, box.max.y].flatMap((y) => [box.min.z, box.max.z].map((z) => new Vector3(x, y, z))));
    expect(curtainReach(opening, aabbPoints)!).toBeGreaterThan(0.6);
  });
  it('the emitter moves just beyond the curtain, keeps the engine nits, and the curtain keeps shadowing', () => {
    const lighting = diagonalLighting();
    const live = new Scene();
    live.add(curtainAt(0.2));
    const out = build(live, lighting, { webFacts: { curtains: new Map([['c1', 1.4]]) } });
    const [emitter] = lightsOf(out.scene, RectAreaLight);
    const along = emitter!.position.clone().sub(centre).dot(n);
    expect(along).toBeCloseTo(0.26, 6);
    expect(emitter!.intensity).toBeCloseTo(openingEmission(lighting.daylight, lighting.daylight.openings[0]!).nits);
    expect(out.report.curtainPushed).toEqual([{ openingId: 'win', by: expect.closeTo(0.26, 6) }]);
    expect(out.report.curtainFallback).toEqual([]);
    expect(meshes(out.scene.getObjectByName('placed-item-c1')!).every((m) => (m as Mesh & { visibleToShadowRays?: boolean }).visibleToShadowRays === undefined)).toBe(true);
  });
  it(`a push over ${MAX_CURTAIN_PUSH_M} m keeps the emitter on the opening plane and the curtain stops shadowing it (reported)`, () => {
    const lighting = diagonalLighting();
    const live = new Scene();
    live.add(curtainAt(0.5));
    const out = build(live, lighting, { webFacts: { curtains: new Map([['c1', 1.4]]) } });
    const [emitter] = lightsOf(out.scene, RectAreaLight);
    expect(emitter!.position.toArray()).toEqual(centre.toArray());
    expect(out.report.curtainFallback).toEqual([{ openingId: 'win', reason: 'MAX_PUSH' }]);
    expect(out.report.curtainPushed).toEqual([]);
    expect(meshes(out.scene.getObjectByName('placed-item-c1')!).every((m) => (m as Mesh & { visibleToShadowRays?: boolean }).visibleToShadowRays === false)).toBe(true);
  });
  it('an emitter that would end inside another item stays on the plane and the curtain stops shadowing it', () => {
    const lighting = diagonalLighting();
    const live = new Scene();
    live.add(curtainAt(0.2));
    const shelf = new Group();
    shelf.name = 'placed-item-shelf';
    const board = new Mesh(new BoxGeometry(0.4, 0.4, 0.4), new MeshStandardMaterial());
    board.position.copy(centre).addScaledVector(n, 0.26);
    shelf.add(board);
    live.add(shelf);
    const out = build(live, lighting, { webFacts: { curtains: new Map([['c1', 1.4]]) } });
    expect(lightsOf(out.scene, RectAreaLight)[0]!.position.toArray()).toEqual(centre.toArray());
    expect(out.report.curtainFallback).toEqual([{ openingId: 'win', reason: 'BLOCKED' }]);
  });
});

describe('review B5a / N4: exposure, dark', () => {
  it('lists emitting openings whose far side is unknown (an open door); a window is not listed', () => {
    const withDoor: RoomDocument = { ...room, openings: [...room.openings, { id: 'door', wallIndex: 2, type: 'DOOR', width: 0.9, height: 2.1, sillHeight: 0, offset: 1, swing: 'INWARD_LEFT' }] } as RoomDocument;
    const lighting = renderLighting({ room: withDoor, scene: dayScene(), fixtures: new Map(), webFacts: { openDoors: { door: true } } });
    expect(lighting.daylight.openings.map((o) => `${o.id}:${o.exposure}`).sort()).toEqual(['door:UNKNOWN', 'win:OUTSIDE']);
    const out = build(new Scene(), lighting);
    expect(out.report.unknownExposureOpenings).toEqual(['door']);
    expect(out.report.counts.daylightEmitters).toBe(2);
  });
  it('is dark when every listed light has 0 lumens and nothing emits through an opening', () => {
    const off = { ...NO_LIGHTING, daylight: { ...NO_LIGHTING.daylight, on: false, openings: [] } };
    const dark = build(new Scene(), { ...off, lights: [spot({ lumens: 0 })] });
    expect(dark.report).toMatchObject({ dark: true, anyLightOn: false });
    expect(lightsOf(dark.scene, SpotLight)).toHaveLength(0);
    expect(build(new Scene(), { ...off, lights: [spot()] }).report.dark).toBe(false);
  });
});

describe('review N1 / N2 / N8', () => {
  it('a cut-out (alphaMap or alphaTest) never becomes glass', () => {
    const live = new Scene();
    const leaf = new Mesh(new PlaneGeometry(), new MeshStandardMaterial({ transparent: true, opacity: 0.3, alphaTest: 0.5 }));
    leaf.name = 'leaf';
    const win = new Mesh(new PlaneGeometry(), new MeshStandardMaterial({ transparent: true, opacity: 0.3 }));
    win.name = 'plain-glass';
    live.add(leaf, win);
    const out = build(live);
    expect(material(named(out.scene, 'leaf')).isMeshPhysicalMaterial).toBeFalsy();
    expect(material(named(out.scene, 'plain-glass')).isMeshPhysicalMaterial).toBe(true);
  });
  it('the strict lint allows a Bone', () => {
    const g = new Group();
    g.add(new Bone());
    expect(renderSceneLint(g, { stage: 'render' })).toEqual([]);
  });
  it('a spot without a beam uses the engine default (100 degrees) for both the cone and the candela', () => {
    const { beamDeg: _beam, ...noBeam } = spot();
    const out = build(new Scene(), lit([noBeam as RenderLight]));
    const [s] = lightsOf(out.scene, SpotLight);
    expect(DEFAULT_RENDER_BEAM_DEG).toBe(100);
    expect(s!.angle).toBeCloseTo((100 / 2) * (Math.PI / 180));
    expect(s!.intensity).toBeCloseTo(softSpotCandela(500, 100, 0.25));
  });
});

describe('review N6 / N7: how a lit lamp looks (the analytic light does the lighting)', () => {
  const fixtureGroup = (id: string) => {
    const g = new Group();
    g.name = `placed-item-${id}`;
    const glow = new Mesh(new BoxGeometry(0.1, 0.01, 0.1), new MeshStandardMaterial({ color: '#ffffff', emissive: '#ffffff', emissiveIntensity: 0.4 }));
    glow.name = 'Glow';
    const shade = new Mesh(new BoxGeometry(0.3, 0.3, 0.3), new MeshStandardMaterial({ color: '#eee3d0', roughness: 0.4 }));
    shade.name = 'Shade';
    const base = new Mesh(new BoxGeometry(0.1, 0.4, 0.1), new MeshStandardMaterial({ color: '#c0c0c0', metalness: 0.9, roughness: 0.2 }));
    base.name = 'Base';
    const disc = new Mesh(new PlaneGeometry(0.1, 0.1), new MeshBasicMaterial({ color: '#ffd9a0' }));
    disc.name = 'Disc';
    g.add(glow, shade, base, disc);
    return g;
  };
  it('SHADE: the glow shows its physical luminance (LV-9 1d) in the light colour, non-metal meshes get a thin translucency, metal is unchanged', () => {
    const live = new Scene();
    const g = fixtureGroup('p1');
    live.add(g);
    const out = build(live, lit([pendant()]));
    const find = (name: string) => material(named(out.scene.getObjectByName('placed-item-p1')!, name));
    const glow = find('Glow');
    expect(glow.emissiveIntensity).toBe(1);
    expect(glow.emissive.r).toBeGreaterThan(GLOW_NITS_RANGE.min * 0.5);
    expect(glow.emissive.r).toBeGreaterThan(glow.emissive.b); // 2700 K is warm
    expect(glow.emissive.r).toBeLessThan(GLOW_NITS_RANGE.max * 3);
    const shade = find('Shade') as MeshPhysicalMaterial;
    expect([shade.isMeshPhysicalMaterial, shade.transmission, shade.roughness >= SHADE_MIN_ROUGHNESS, shade.thickness]).toEqual([true, SHADE_TRANSMISSION, true, 0]);
    expect(find('Base').isMeshPhysicalMaterial).toBeFalsy();
    expect(find('Base').metalness).toBe(0.9);
    // the unlit disc surface counts as a glow surface too
    expect(find('Disc').emissive.r).toBeGreaterThan(GLOW_NITS_RANGE.min * 0.5);
    expect(out.report).toMatchObject({ glowSurfaces: 2, translucentShades: 1 });
    // live materials untouched
    expect((g.children[0] as Mesh<BoxGeometry, MeshStandardMaterial>).material.emissiveIntensity).toBe(0.4);
    expect(((g.children[1] as Mesh).material as { isMeshPhysicalMaterial?: boolean }).isMeshPhysicalMaterial).toBeFalsy();
  });
  it.each([true, false])('keeps an unsplit, masked chandelier opaque and obeys the switch in bake mode %s', (bakeMode) => {
    const live = new Scene();
    const group = new Group();
    group.name = 'placed-item-p1';
    live.add(group);
    const mask = new DataTexture(new Uint8Array([0, 0, 0, 255, 255, 169, 40, 255]), 2, 1);
    const std = new MeshStandardMaterial({ metalness: 1, map: mask, emissive: '#ffffff', emissiveMap: mask });
    recordLuminairePart(std, 'housing');
    const mesh = new Mesh(new BoxGeometry(0.3, 0.35, 0.3), std);
    mesh.name = 'one-atlas';
    group.add(mesh);
    const part = prepareFixturePart(mesh, std, { isGlow: false, modelHasGlow: false });
    const lamp = pendant({ fixtureType: 'CHANDELIER', bulbs: [[0, 2, 0], [0.1, 2, 0]], bulbSource: 'RING' });
    const setting = { on: true, strength: 1, brightness: 0.5, color: '#fff4db' };
    applyFixtureEmission([part], setting, false);
    const result = build(live, lit([lamp]), { bakeMode });
    const on = named(result.scene, 'one-atlas');
    expect((on as Mesh & { visibleToShadowRays?: boolean }).visibleToShadowRays).not.toBe(false);
    expect(material(on).emissiveMap).toBe(mask);
    expect(material(on).emissive.r).toBeGreaterThan(0);
    expect(result.report.glowSurfaces).toBe(1);
    applyFixtureEmission([part], { ...setting, on: false }, true);
    const off = build(live, NO_LIGHTING, { bakeMode });
    expect(material(named(off.scene, 'one-atlas')).emissiveIntensity).toBe(0);
    expect(off.report.glowSurfaces).toBe(0);
    expect(std.emissiveMap).toBe(mask);
    result.dispose();
    off.dispose();
  });

  it('FLUSH (spot): glow capped, no shade translucency; an unlit or zero-lumen fixture keeps the plain look', () => {
    const live = new Scene();
    live.add(fixtureGroup('s1'), fixtureGroup('s2'));
    live.children[1]!.name = 'placed-item-s2';
    const out = build(live, lit([spot(), spot({ id: 's2', lumens: 0 })]));
    const on = out.scene.getObjectByName('placed-item-s1')!;
    expect(material(named(on, 'Shade')).isMeshPhysicalMaterial).toBeFalsy();
    expect(material(named(on, 'Glow')).emissive.r).toBeGreaterThan(GLOW_NITS * 0.5);
    const off = out.scene.getObjectByName('placed-item-s2')!;
    expect(material(named(off, 'Glow')).emissive.r).toBeLessThanOrEqual(1);
    expect(out.report.glowSurfaces).toBe(2);
  });
});

describe('S7-07a §9 item 6: the baked camera\'s fixture glow gain stays out of the render', () => {
  it('a fixture body scaled live by the gain is handed over at its unscaled intensity', () => {
    const live = new Scene();
    const body = new Mesh(new BoxGeometry(0.2, 0.2, 0.2), new MeshStandardMaterial({ color: '#ffffff', map: new DataTexture() }));
    body.name = 'Body';
    live.add(body);
    const parts = [prepareFixturePart(body, body.material, { isGlow: false, modelHasGlow: false })];
    applyFixtureEmission(parts, { on: true, color: '#ffffff', strength: 0.8, brightness: 1 }, true);
    setFixtureGlowGain(body.material, 2.5);
    expect(body.material.emissiveIntensity).toBeCloseTo(2, 12);
    const out = build(live);
    expect(material(named(out.scene, 'Body')).emissiveIntensity).toBeCloseTo(0.8, 12);
    // live material keeps its gain
    expect(body.material.emissiveIntensity).toBeCloseTo(2, 12);
  });
});

describe('S7-07d: the lamp-glow gate stays out of the render and the bake', () => {
  const discOf = (tag: Record<string, unknown>) => {
    const disc = new Mesh(new PlaneGeometry(0.1, 0.1), new MeshBasicMaterial({ color: '#ffd9a0', colorWrite: false, depthWrite: false }));
    disc.name = 'fixture-disc';
    disc.userData = tag;
    return disc;
  };
  it('an on flush disc before a bake (colour write closed, gatedGlow) is kept and becomes the capped glow; an off disc is dropped', () => {
    const live = new Scene();
    const on = new Group();
    on.name = 'placed-item-s1';
    on.add(discOf(GATED_GLOW_TAG as Record<string, unknown>));
    const off = new Group();
    off.name = 'placed-item-s2';
    off.add(discOf(renderExclude('glow-halo').userData as Record<string, unknown>));
    live.add(on, off);
    const out = build(live, lit([spot(), spot({ id: 's2' })]));
    const disc = material(named(out.scene.getObjectByName('placed-item-s1')!, 'fixture-disc'));
    expect(disc.emissive.r).toBeGreaterThan(GLOW_NITS * 0.5);
    expect(disc.colorWrite).toBe(true);
    expect(out.scene.getObjectByName('placed-item-s2')!.getObjectByName('fixture-disc')).toBeUndefined();
    expect(out.report.glowSurfaces).toBe(1);
    expect(renderSceneLint(out.scene, { stage: 'render' })).toEqual([]);
  });

  it('an on map-glow body with the gate closed (intensity 0 live) is handed over at its base; in bake mode it is not flattened and keeps its map', () => {
    const live = new Scene();
    const map = new DataTexture(new Uint8Array([255, 200, 150, 255]), 1, 1);
    const body = new Mesh(new BoxGeometry(0.2, 0.2, 0.2), new MeshStandardMaterial({ color: '#ffffff', map }));
    body.name = 'Body';
    live.add(body);
    applyFixtureEmission([prepareFixturePart(body, body.material, { isGlow: false, modelHasGlow: false })], { on: true, color: '#ffffff', strength: 0.8, brightness: 1 }, false);
    expect(body.material.emissiveIntensity).toBe(0);
    const render = material(named(build(live).scene, 'Body'));
    expect(render.emissiveIntensity).toBeCloseTo(0.8, 12);
    const baked = material(named(build(live, NO_LIGHTING, { bakeMode: true }).scene, 'Body'));
    expect(baked.emissiveIntensity).toBeCloseTo(0.8, 12);
    expect(baked.map).toBe(map);
    expect(baked.emissiveMap).toBe(map);
    // live material untouched by the hand-over
    expect(body.material.emissiveIntensity).toBe(0);
  });

  it('a hidden-LED storage strip with the gate closed is handed over at the switch intensity', () => {
    const live = new Scene();
    const led = createLedMaterial();
    setLedOn(led, true, false);
    expect(led.emissiveIntensity).toBe(0);
    const strip = new Mesh(new BoxGeometry(0.5, 0.01, 0.02), led);
    strip.name = 'storage-led-strip';
    live.add(strip);
    expect(material(named(build(live).scene, 'storage-led-strip')).emissiveIntensity).toBe(LED_LOOK.intensity);
  });
});

describe('CV3-10-2: built-in LED in the Render view', () => {
  const ledScene = (on: boolean) => {
    // The way WallTreatmentZone leaves it (wall along x at z = 0, room toward +z).
    const live = shell(false);
    const g = wallTreatmentGeometry({ zoneId: 'z', from: 0.5, to: 3, top: 1.0, protrusion: 0.04, panel: { style: 'FLAT', led: 'TOP' } }, { start: [0, 0], dir: [1, 0], inwardNormal: [0, 1] }, { ceilingHeight: 2.6 })!;
    const led = createLedMaterial('wall-led');
    led.userData.base = 1;
    setLedOn(led, on, true);
    const strip = new Mesh(g.strips!, led);
    strip.name = 'wall-led-strip:z';
    strip.userData = { ledStrip: true };
    live.add(strip);
    if (on) {
      const diffuser = new Mesh(g.diffuser!, led);
      diffuser.name = 'wall-led-diffuser:z';
      diffuser.visible = false;
      diffuser.userData = { render: 'keep', ledDiffuser: true };
      const wash = new Mesh(g.wash!, createLedWashMaterial(0.6));
      wash.name = 'wall-led-wash:z';
      wash.userData = { ledWash: true };
      live.add(diffuser, wash);
    }
    return live;
  };

  it('drops the wash, turns the diffuser face into a capped 3000 K emitter and the strip body into a plain diffuser', () => {
    const live = ledScene(true);
    expect(renderSceneLint(live)).toEqual([]);
    const out = build(live);
    expect(out.report.excluded['led-wash']).toBe(1);
    expect(meshes(out.scene).some((m) => m.name === 'wall-led-wash:z')).toBe(false);
    expect(out.report.ledEmitters).toBe(1);
    // The strip is a light source: no "No light is on" note.
    expect(out.report.anyLightOn).toBe(true);
    expect(out.report.dark).toBe(false);
    const diffuser = named(out.scene, 'wall-led-diffuser:z');
    expect(diffuser.visible).toBe(true);
    expect(material(diffuser).emissive.r).toBeGreaterThan(GLOW_NITS * 0.5);
    expect(material(diffuser).emissive.r).toBeGreaterThan(material(diffuser).emissive.b);
    expect(material(named(out.scene, 'wall-led-strip:z')).emissiveIntensity).toBe(0);
    expect(out.report.lint).toEqual([]);
    // The live strip keeps its glow.
    expect(material(named(live, 'wall-led-strip:z')).emissiveIntensity).toBe(LED_LOOK.intensity);
  });

  it('CV3-11: light line faces and hidden emitters become emitters, a lit niche back at its own lower share', () => {
    const { room: lineRoom, design } = litLines([ZONES.gap, ZONES.slot]);
    const g = lightLineGeometry(design.lightLines, { room: lineRoom });
    const led = createLedMaterial('light-line-led');
    const live = ledScene(false);
    (named(live, 'wall-led-strip:z').material as MeshStandardMaterial).vertexColors = true;
    const add = (name: string, geometry: BufferGeometry, userData: Record<string, unknown>, visible = true) => {
      const m = new Mesh(geometry, led);
      Object.assign(m, { name, userData, visible });
      live.add(m);
    };
    add('light-line-faces', g.faces!.geometry, { render: 'keep', ledDiffuser: true });
    add('light-line-emitters', g.emitters!.geometry, { render: 'keep', ledDiffuser: true }, false);
    add('wall-led-back:z', g.faces!.geometry, { render: 'keep', ledDiffuser: true, ledGlowScale: 0.15 }, false);
    const out = build(live);
    expect(out.report.ledEmitters).toBe(3);
    expect(named(out.scene, 'light-line-emitters').visible).toBe(true);
    expect(material(named(out.scene, 'light-line-emitters')).emissiveIntensity).toBe(1);
    expect(material(named(out.scene, 'wall-led-back:z')).emissiveIntensity).toBe(0.15);
    expect(material(named(out.scene, 'wall-led-strip:z')).vertexColors).toBe(false);
    expect(out.report.lint).toEqual([]);
  });

  it('with "Gizli LED" off the strips are plain in the tracer and nothing emits', () => {
    const out = build(ledScene(false));
    expect(out.report.ledEmitters).toBe(0);
    expect(material(named(out.scene, 'wall-led-strip:z')).emissiveIntensity).toBe(0);
  });
});
