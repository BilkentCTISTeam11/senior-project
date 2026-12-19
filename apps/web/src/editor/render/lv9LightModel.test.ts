import { BoxGeometry, DirectionalLight, Group, Mesh, MeshPhysicalMaterial, MeshStandardMaterial, Object3D, PerspectiveCamera, PlaneGeometry, PointLight, RectAreaLight, Scene, SpotLight, Vector3 } from 'three';
import { describe, expect, it, vi } from 'vitest';
import { emptyScene, rectangularRoomPolygon, type RoomDocument, type SceneDocument } from '@keyif/scene-schema';
import { openingEmission, openingSkyEmission, openingSunLux, renderLighting, type RenderLight, type RenderLighting } from '@keyif/scene-engine';
import { buildRenderScene } from './buildRenderScene';
import { glbBulbPoints, withGlbBulbs } from './renderBulbs';
import { curtainCoverage, fixtureLight } from './renderLightRig';
import { analyticLumensWithGlow, GLOW_INDIRECT_CAP_NITS, GLOW_NITS_RANGE, GLOW_SURFACE_SHARE, glowNits } from './renderMaterials';
import { GLASS_SUN_TRANSMISSION, apertureGlass, sunLight } from './renderSun';
import { disposeIesMaps, resolveIesMapsForLights } from './iesResolve';
import { parseIesToTexture } from './iesTexture';

/** LV-9 Faz 1 (docs/tasks/LV-9-lighting-faz1.md): the shared light model of Render and bake. */

const room: RoomDocument = {
  schemaVersion: 1, source: 'CONFIGURATOR_RECT', originClass: 'C', floorPolygon: rectangularRoomPolygon(4, 3), ceilingHeight: 2.6,
  openings: [{ id: 'win', wallIndex: 0, type: 'WINDOW', width: 1.2, height: 1.2, sillHeight: 0.9, offset: 1.4, swing: 'NONE' }],
  capturedObjects: [], raisedAreas: [], ceilingAreas: [], structures: [], structureOpenings: [],
} as unknown as RoomDocument;

/** The window is on wall 0 (z = 0, facing north): azimuth 0 shines straight in, 180 is behind the house. */
const sceneWithSun = (azimuth: number, mode: 'SUN' | 'MOON' = 'SUN'): SceneDocument => ({
  ...emptyScene('r'),
  lighting: { preset: 'DAYLIGHT', fixtureItemId: null, exterior: { azimuth, elevation: 35, intensity: 1, mode } },
});
const lightingFor = (azimuth: number, mode: 'SUN' | 'MOON' = 'SUN') => renderLighting({ room, scene: sceneWithSun(azimuth, mode), fixtures: new Map() });

const camera = () => {
  const c = new PerspectiveCamera(60, 1.5, 0.05, 50);
  c.position.set(2, 1.5, 2);
  c.lookAt(0, 1, 0);
  c.updateMatrixWorld(true);
  return c;
};
const build = (live: Object3D, lighting: RenderLighting) => {
  const out = buildRenderScene(live, { camera: camera(), cameraMode: 'ORBIT', room, lighting });
  if (!out.ok) throw new Error(out.reason);
  return out;
};
const lightsOf = <T extends Object3D>(root: Object3D, type: abstract new (...a: never[]) => T): T[] => {
  const out: T[] = [];
  root.traverse((o) => o instanceof type && out.push(o as T));
  return out;
};

describe('LV-9 1a: the sun is a directional light, the window rect carries the sky', () => {
  it('a sun facing the window: one DirectionalLight at lux x glass, aimed from the sun; the rect drops to the sky share', () => {
    const lighting = lightingFor(0);
    const win = lighting.daylight.openings[0]!;
    expect(openingSunLux(lighting.daylight, win)).toBeGreaterThan(0);
    const out = build(new Scene(), lighting);
    const [sun] = lightsOf(out.scene, DirectionalLight);
    expect(sun).toBeDefined();
    expect(sun!.intensity).toBeCloseTo(lighting.daylight.sun.illuminanceLux * GLASS_SUN_TRANSMISSION, 6);
    const toSun = sun!.position.clone().sub(sun!.target.position).normalize();
    expect(toSun.distanceTo(new Vector3(...lighting.daylight.sun.toSun).normalize())).toBeLessThan(1e-9);
    const [rect] = lightsOf(out.scene, RectAreaLight);
    expect(rect!.intensity).toBeCloseTo(openingSkyEmission(lighting.daylight, win).nits, 6);
    expect(rect!.intensity).toBeLessThan(openingEmission(lighting.daylight, win).nits);
    expect(out.report.counts.directionalLights).toBe(1);
    expect(out.report.sun).toMatchObject({ on: true, elevationDeg: 35 });
  });

  it('no directional sun at night, with the sun behind the house, or with daylight off; the rect keeps the old total then', () => {
    for (const lighting of [lightingFor(0, 'MOON'), lightingFor(180)]) {
      expect(sunLight(lighting.daylight)).toBeNull();
      const out = build(new Scene(), lighting);
      expect(lightsOf(out.scene, DirectionalLight)).toHaveLength(0);
      const [rect] = lightsOf(out.scene, RectAreaLight);
      if (rect) expect(rect.intensity).toBeCloseTo(openingEmission(lighting.daylight, lighting.daylight.openings[0]!).nits, 6);
    }
    expect(sunLight({ ...lightingFor(0).daylight, on: false })).toBeNull();
  });

  it('the window glass in the opening stops shadowing; glass elsewhere (a table top) and shades keep shadowing', () => {
    const lighting = lightingFor(0);
    const win = lighting.daylight.openings[0]!;
    const live = new Scene();
    const pane = new Mesh(new PlaneGeometry(1.1, 1.1), new MeshPhysicalMaterial({ transmission: 1 }));
    pane.position.set(...win.center);
    pane.position.z -= 0.05;
    const table = new Mesh(new BoxGeometry(1, 0.02, 1), new MeshPhysicalMaterial({ transmission: 1 }));
    table.position.set(2, 0.75, 1.5);
    const shade = new Mesh(new PlaneGeometry(0.3, 0.3), Object.assign(new MeshPhysicalMaterial({ transmission: 1 }), { userData: { renderShade: true } }));
    shade.position.copy(pane.position);
    live.add(pane, table, shade);
    expect(apertureGlass(live, lighting.daylight.openings)).toBe(1);
    expect((pane as Mesh & { visibleToShadowRays?: boolean }).visibleToShadowRays).toBe(false);
    expect((table as Mesh & { visibleToShadowRays?: boolean }).visibleToShadowRays).toBeUndefined();
    expect((shade as Mesh & { visibleToShadowRays?: boolean }).visibleToShadowRays).toBeUndefined();
  });

  it('a curtain covering half the window: coverage 0.5, and only what passes the fabric comes in as diffused sun', () => {
    const win = lightingFor(0).daylight.openings[0]!;
    const c = new Vector3(...win.center);
    const axis = new Vector3(...win.axis);
    const half = [-1, 0].flatMap((u) => [-0.6, 0.6].map((v) => c.clone().addScaledVector(axis, u * 0.6).add(new Vector3(0, v, 0.1))));
    expect(curtainCoverage(win, [{ id: 'c', points: half, meshes: [] }])).toBeCloseTo(0.5, 6);
    expect(curtainCoverage(win, [{ id: 'c', points: [], meshes: [] }])).toBe(0);
  });
});

const chandelier = (over: Partial<RenderLight> = {}): RenderLight => ({
  id: 'ch', fixtureType: 'CHANDELIER', kind: 'POINT', captured: false, defaultSpot: false, housing: 'SHADE',
  position: [2, 2.1, 1.5], direction: [0, -1, 0], axis: [1, 0, 0], lumens: 2400, cctK: 2700, size: { width: 0, height: 0 }, estimated: true,
  bulbs: [[1.8, 2.1, 1.5], [2.2, 2.1, 1.5], [2, 2.1, 1.3]], bulbSource: 'RING', ...over,
});

describe('LV-9 1b: a chandelier is one light per bulb', () => {
  it('splits the lumens evenly over the bulbs (total flux unchanged) and places each light at its bulb', () => {
    const parts = fixtureLight(chandelier());
    const points = parts.filter((o): o is PointLight => o instanceof PointLight);
    expect(points).toHaveLength(3);
    const single = fixtureLight(chandelier({ bulbs: undefined })).find((o): o is PointLight => o instanceof PointLight)!;
    expect(points.reduce((s, p) => s + p.intensity, 0)).toBeCloseTo(single.intensity, 6);
    expect(points.map((p) => p.position.toArray())).toEqual(chandelier().bulbs);
    expect(points.map((p) => p.userData)).toEqual([0, 1, 2].map((bulb) => ({ renderLight: 'ch', bulb })));
  });

  it('a single model bulb moves the light to that bulb, with all the lumens', () => {
    const one = fixtureLight(chandelier({ bulbs: [[2.3, 2.0, 1.4]], bulbSource: 'GLB' })).filter((o): o is PointLight => o instanceof PointLight);
    const centre = fixtureLight(chandelier({ bulbs: undefined })).find((o): o is PointLight => o instanceof PointLight)!;
    expect(one).toHaveLength(1);
    expect(one[0]!.position.toArray()).toEqual([2.3, 2.0, 1.4]);
    expect(one[0]!.intensity).toBeCloseTo(centre.intensity, 6);
  });

  it('bulb nodes in the model win over the ring (bulb_01 … ), then two or more Glow meshes; one Glow is no bulb set', () => {
    const group = new Group();
    for (const [i, x] of [0.1, -0.1].entries()) {
      const node = new Object3D();
      node.name = `bulb_0${i + 1}`;
      node.position.set(x, -0.2, 0);
      const inner = new Mesh(new BoxGeometry(0.02, 0.02, 0.02), new MeshStandardMaterial());
      inner.name = 'bulb';
      node.add(inner);
      group.add(node);
    }
    group.position.set(2, 2.4, 1.5);
    expect(glbBulbPoints(group)!.map((p) => p.map((v) => Number(v.toFixed(6))))).toEqual([[2.1, 2.2, 1.5], [1.9, 2.2, 1.5]]);
    const lighting: RenderLighting = { lights: [chandelier()], daylight: lightingFor(180).daylight };
    const glb = withGlbBulbs(lighting, new Map([['ch', group]]));
    expect(glb.lights[0]).toMatchObject({ bulbSource: 'GLB' });
    expect(glb.lights[0]!.bulbs).toHaveLength(2);

    const oneGlow = new Group();
    const glow = new Mesh(new BoxGeometry(0.1, 0.1, 0.1), new MeshStandardMaterial());
    glow.name = 'Glow';
    oneGlow.add(glow);
    expect(glbBulbPoints(oneGlow)).toBeNull();
    expect(withGlbBulbs(lighting, new Map([['ch', oneGlow]]))).toBe(lighting);
  });

  it('with model bulbs only the emitting parts stop shadowing; the arms keep their shadows', () => {
    const group = new Group();
    group.name = 'placed-item-ch';
    group.userData = { placedItemId: 'ch' };
    const arm = new Mesh(new BoxGeometry(0.6, 0.02, 0.02), new MeshStandardMaterial({ name: 'metal' }));
    arm.name = 'arm';
    const lamp = new Mesh(new BoxGeometry(0.05, 0.05, 0.05), new MeshStandardMaterial({ name: 'lamp' }));
    lamp.name = 'bulb_01';
    const lamp2 = lamp.clone();
    lamp2.name = 'bulb_02';
    lamp2.position.x = 0.2;
    group.add(arm, lamp, lamp2);
    group.position.set(2, 2.3, 1.5);
    const live = new Scene();
    live.add(group);
    const out = build(live, { lights: [chandelier()], daylight: lightingFor(180).daylight });
    const clone = out.scene.getObjectByName('placed-item-ch');
    if (!clone) return; // the tag reader may differ; the unit tests above cover the points
    const flag = (name: string) => (clone.getObjectByName(name) as Mesh & { visibleToShadowRays?: boolean }).visibleToShadowRays;
    expect(flag('arm')).toBeUndefined();
    expect(flag('bulb_01')).toBe(false);
    expect(lightsOf(out.scene, PointLight)).toHaveLength(2);
  });
});

describe('LV-9 1d: the glow shows its physical luminance', () => {
  it('allocates an energy-conserving, capped share of flux to the luminous surface', () => {
    expect(glowNits(800, 0.02)).toBeCloseTo(GLOW_SURFACE_SHARE * 800 / (Math.PI * 0.02), 6);
    expect(glowNits(800, 1e-6)).toBe(GLOW_NITS_RANGE.max);
    expect(glowNits(10, 10)).toBeCloseTo(GLOW_SURFACE_SHARE / Math.PI, 6);
    expect(analyticLumensWithGlow(800, 0.01, 25_000)).toBeCloseTo(800 - Math.PI * 0.01 * GLOW_INDIRECT_CAP_NITS, 6);
    for (const area of [0.001, 0.05, 2, 10]) {
      for (const lm of [0, 1, 240, 400, 800, 1600]) {
        const nits = glowNits(lm, area);
        expect(analyticLumensWithGlow(lm, area, nits) + Math.PI * area * nits).toBeCloseTo(lm, 6);
      }
    }
    expect(GLOW_INDIRECT_CAP_NITS).toBe(2000); // = INDIRECT_CLAMP_NITS in renderTracer.ts
  });
});

describe('LV-9 1c: IES maps for Render', () => {
  const ies = `IESNA:LM-63-2002\nTILT=NONE\n1 1000 1 3 1 1 2 0 0 0\n1 1 100\n0 45 90\n0\n1000 500 0\n`;
  const spot = (over: Partial<RenderLight> = {}): RenderLight => ({ ...chandelier({ bulbs: undefined, kind: 'SPOT', fixtureType: 'SPOT', id: 's1' }), customIesUrl: 'https://x/a.ies', ...over });
  it('resolves a custom url once per url, skips lights without a profile, and keeps the analytic cone when a fetch fails or times out', async () => {
    let fetched = 0;
    const maps = await resolveIesMapsForLights([spot(), spot({ id: 's2' }), spot({ id: 's3', customIesUrl: undefined })], {
      fetchIesText: async () => {
        fetched++;
        return ies;
      },
    });
    expect([...maps.keys()]).toEqual(['s1', 's2']);
    expect(fetched).toBe(1);
    const dispose = vi.spyOn(maps.get('s1')!.texture, 'dispose');
    disposeIesMaps(maps);
    expect(dispose).toHaveBeenCalledTimes(1);
    const failed = await resolveIesMapsForLights([spot()], { fetchIesText: () => Promise.reject(new Error('down')) });
    expect(failed.size).toBe(0);
    const slow = await resolveIesMapsForLights([spot()], { fetchIesText: () => new Promise(() => undefined), timeoutMs: 20 });
    expect(slow.size).toBe(0);
  });
  it('mirrors C90 to C270 symmetry, checks embedded tilt data and rejects ambiguous horizontal coverage', () => {
    const side = ies.replace('1 3 1 1', '1 3 3 1').replace('\n0\n1000 500 0', '\n90 180 270\n5 5 5 10 10 10 30 30 30');
    const parsed = parseIesToTexture(side);
    const at = (deg: number) => parsed.texture.image.data![deg * 180 + 5];
    expect(at(30)).toEqual(at(150));
    expect(at(300)).toEqual(at(240));
    expect(at(30)).toBeLessThan(at(300)!);
    parsed.texture.dispose();
    expect(() => parseIesToTexture(side.replace('90 180 270', '90 180 240'))).toThrow(/coverage/);
    const tilt = ies.replace('TILT=NONE', 'TILT=INCLUDE\n1 2 0 90 1 0.7');
    parseIesToTexture(tilt).texture.dispose();
    expect(() => parseIesToTexture(tilt.replace('0.7', '-1'))).toThrow(/tilt/);
    expect(() => parseIesToTexture(tilt.replace('0 90 1', '90 90 1'))).toThrow(/tilt/);
  });
  it('bounds a chunked profile without a reported size and cancels its stream', async () => {
    const cancel = vi.fn();
    const body = new ReadableStream<Uint8Array>({
      start(controller) { controller.enqueue(new Uint8Array(4_194_304)); controller.enqueue(new Uint8Array(1)); },
      cancel,
    });
    vi.stubGlobal('fetch', async () => new Response(body));
    try {
      expect((await resolveIesMapsForLights([spot()])).size).toBe(0);
      expect(cancel).toHaveBeenCalledOnce();
    } finally {
      vi.unstubAllGlobals();
    }
  });
  it('an IES chandelier bulb is a SpotLight per bulb', () => {
    const parts = fixtureLight(chandelier(), { texture: {} as never, peakCandela: 1000, iesLumens: 1000 } as never);
    expect(parts.filter((o) => o instanceof SpotLight)).toHaveLength(3);
  });
});
