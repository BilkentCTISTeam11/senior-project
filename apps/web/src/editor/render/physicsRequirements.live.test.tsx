// @vitest-environment jsdom
import './liveScene.testkit'; // first: registers the mocks
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  type AmbientLight,
  Color,
  DoubleSide,
  Group,
  type HemisphereLight,
  type Material,
  type Mesh,
  type MeshStandardMaterial,
  type Object3D,
  PerspectiveCamera,
  type PointLight,
  type RectAreaLight,
  Raycaster,
  Vector3,
} from 'three';
import { kelvinToLinearRgb, renderLighting, type RenderLight } from '@keyif/scene-engine';
import { useEditorStore } from '../editor.store';
import { fixtureDimsOf } from '../three/fixtureLights';
import { recoverIrradiance } from '../bake/atlasRasterizer';
import { selectProbeMaterials } from '../bake/probeMaterials';
import { buildRenderScene } from './buildRenderScene';
import { LIVE_ROOM, mountLiveScene, type LiveScene } from './liveScene.testkit';
import { resolveBulbPositions } from './renderBulbs';
import { fixtureLight } from './renderLightRig';
import { pointInOpening } from './renderSun';
import { placedItemIdOf } from './renderTags';

/**
 * Three physical requirements for the bake (and the render, which shares the light model), checked on the CPU without a GPU:
 *  1. Closed shell: outside light (sun, sky) reaches the room only through openings, never through ceiling, walls or floor.
 *  2. Real light sources: the bake emits from the fixture's bulbs, keeps lumens and Kelvin, and draws no halo sprite.
 *  3. Interreflection: no fake fill light, surfaces keep their albedo, irradiance is recovered without bias.
 * A requirement that main does NOT meet yet is written as `it.fails` with a `GAP` note: CI stays green, and the test turns red (and must be
 * flipped to `it`) the day the gap is fixed. What only a real WebGPU bake can show (noise, the denoiser, the look) is not covered here.
 */
let live: LiveScene | undefined;
afterEach(async () => {
  await live?.unmount();
  live = undefined;
});

async function bakeScene(prepare?: (scene: Object3D) => void) {
  live = await mountLiveScene();
  prepare?.(live.scene);
  const state = useEditorStore.getState();
  const lighting = renderLighting({ room: LIVE_ROOM, scene: state.scene!, fixtures: fixtureDimsOf(state.products) });
  const eye = new PerspectiveCamera(60, 1.5, 0.05, 50);
  eye.position.set(2.5, 1.5, 2);
  eye.updateMatrixWorld(true);
  const result = buildRenderScene(live.scene, { camera: eye, cameraMode: 'ORBIT', room: LIVE_ROOM, lighting, bakeMode: true });
  if (!result.ok) throw new Error(result.reason);
  return { result, lighting };
}

const materials = (o: Object3D): Material[] => {
  const m = (o as Mesh).material;
  return Array.isArray(m) ? m : m ? [m] : [];
};

/** The sofa becomes polished metal in the live scene (the mocked models carry no metal of their own). */
const metalSofa = (scene: Object3D) =>
  scene.traverse((o) => {
    if (placedItemIdOf(o) !== 'sofa-1') return;
    o.traverse((m) => {
      for (const mat of materials(m)) Object.assign(mat as MeshStandardMaterial, { metalness: 1, roughness: 0.1 });
    });
  });
const metalCount = (root: Object3D) => {
  let n = 0;
  root.traverse((o) => {
    for (const m of materials(o)) if ((m as MeshStandardMaterial).metalness >= 0.5) n++;
  });
  return n;
};

/** Fibonacci sphere: `n` evenly spread unit directions. */
function directions(n: number): Vector3[] {
  const out: Vector3[] = [];
  const golden = Math.PI * (3 - Math.sqrt(5));
  for (let i = 0; i < n; i++) {
    const y = 1 - ((i + 0.5) / n) * 2;
    const r = Math.sqrt(1 - y * y);
    out.push(new Vector3(Math.cos(golden * i) * r, y, Math.sin(golden * i) * r));
  }
  return out;
}

/** Where a ray from inside the 5 x 2.7 x 4 m room box first crosses the box (the inner face of the shell). */
function exitPoint(p: Vector3, d: Vector3): Vector3 {
  const max = [5, 2.7, 4];
  let t = Infinity;
  (['x', 'y', 'z'] as const).forEach((axis, i) => {
    const v = d[axis];
    if (Math.abs(v) < 1e-9) return;
    const tt = ((v > 0 ? max[i]! : 0) - p[axis]) / v;
    if (tt > 0) t = Math.min(t, tt);
  });
  return p.clone().addScaledVector(d, t);
}

describe('LV-10 requirement 1: closed shell, outside light only through openings', () => {
  it('no ray from inside the room escapes except through a window or door rectangle (shadow rays hit both faces, as in the tracer)', async () => {
    const { result, lighting } = await bakeScene();
    const occluders: Object3D[] = [];
    result.scene.updateMatrixWorld(true);
    result.scene.traverse((o) => {
      const mesh = o as Mesh & { visibleToShadowRays?: boolean };
      if (!mesh.isMesh || !mesh.visible || mesh.visibleToShadowRays === false) return;
      const mats = materials(mesh);
      if (mats.length === 0 || mats.every((m) => m.transparent && m.opacity <= 0.01)) return;
      // Worst case for a leak: every glass pane lets light through (the tracer does so for the sun, `apertureGlass`).
      if (mats.every((m) => ((m as { transmission?: number }).transmission ?? 0) > 0.5)) return;
      for (const m of mats) m.side = DoubleSide; // three-gpu-pathtracer: shadow rays hit both sides of every surface
      occluders.push(mesh);
    });
    const openings = lighting.daylight?.openings ?? [];
    expect(openings.length).toBeGreaterThan(0);
    const ray = new Raycaster();
    ray.far = 50;
    let escaped = 0;
    const leaks: string[] = [];
    const dirs = directions(160);
    for (const x of [0.4, 1.8, 3.2, 4.6]) {
      for (const z of [0.4, 1.6, 2.8, 3.6]) {
        for (const y of [0.4, 1.3, 2.2]) {
          const p = new Vector3(x, y, z);
          for (const d of dirs) {
            ray.set(p, d);
            if (ray.intersectObjects(occluders, false).length > 0) continue;
            escaped++;
            const at = exitPoint(p, d);
            if (!openings.some((o) => pointInOpening(o, at))) leaks.push(`${p.toArray().join(',')} -> ${at.toArray().map((v) => v.toFixed(2)).join(',')}`);
          }
        }
      }
    }
    result.dispose();
    expect(escaped).toBeGreaterThan(0); // the window really lets light in
    expect(leaks.slice(0, 10)).toEqual([]);
  }, 120_000);

  it('the sky enters only from emitters sitting in an opening, and nothing lights the room from "everywhere" (no environment, no ambient)', async () => {
    const { result, lighting } = await bakeScene();
    const openings = lighting.daylight?.openings ?? [];
    const sky: RectAreaLight[] = [];
    let fill = 0;
    result.scene.traverse((o) => {
      if ((o as RectAreaLight).isRectAreaLight && o.userData.renderLight === undefined) sky.push(o as RectAreaLight);
      if ((o as AmbientLight).isAmbientLight || (o as HemisphereLight).isHemisphereLight) fill++;
    });
    expect(fill).toBe(0);
    // A bounce ray that misses all geometry picks up scene.environment only (three-gpu-pathtracer megakernel): it must be black.
    expect(result.scene.environment).toBeNull();
    expect(result.scene.environmentIntensity ?? 0).toBe(0);
    expect(sky.length).toBeGreaterThan(0);
    for (const light of sky) {
      const at = light.getWorldPosition(new Vector3());
      const inPlane = openings.some((o) => {
        const d = at.clone().sub(new Vector3(...o.center));
        const u = new Vector3(...o.axis);
        const v = new Vector3().crossVectors(new Vector3(...o.normal), u).normalize();
        return Math.abs(d.dot(u)) <= o.width / 2 + 0.01 && Math.abs(d.dot(v)) <= o.height / 2 + 0.01 && Math.abs(d.dot(new Vector3(...o.normal))) <= 0.3;
      });
      expect(inPlane, `sky emitter at ${at.toArray().map((x) => x.toFixed(2)).join(',')}`).toBe(true);
    }
    result.dispose();
  });
});

describe('LV-10 requirement 2: real light sources', () => {
  const chandelier = (extra: Partial<RenderLight> = {}): RenderLight =>
    ({
      id: 'ch-1',
      fixtureType: 'CHANDELIER',
      kind: 'POINT',
      captured: false,
      housing: 'SHADE',
      position: [2.5, 2.2, 2],
      direction: [0, -1, 0],
      axis: [1, 0, 0],
      lumens: 2400,
      cctK: 2700,
      size: { width: 0.6, height: 0.6 },
      estimated: false,
      bulbs: [[2.5, 2.2, 2], [2.6, 2.2, 2], [2.4, 2.2, 2], [2.5, 2.2, 2.1], [2.5, 2.2, 1.9]],
      bulbSource: 'RING',
      ...extra,
    }) as RenderLight;
  const fittingWithBulbs = (count: number, prefix = 'bulb') => {
    const group = new Group();
    group.position.set(2.5, 2.1, 2);
    for (let i = 0; i < count; i++) {
      const node = new Group();
      node.name = `${prefix}.${String(i + 1).padStart(3, '0')}`;
      const a = (i / count) * Math.PI * 2;
      node.position.set(Math.cos(a) * 0.25, 0, Math.sin(a) * 0.25);
      group.add(node);
    }
    return group;
  };
  const points = (objects: Object3D[]) => objects.filter((o): o is PointLight => (o as PointLight).isPointLight);

  it('a chandelier with bulb nodes emits from each bulb, and the bulbs together carry exactly the fixture lumens', () => {
    const group = fittingWithBulbs(5);
    const [resolved] = resolveBulbPositions([chandelier()], () => group);
    expect(resolved!.bulbSource).toBe('GLB');
    expect(resolved!.bulbs).toHaveLength(5);
    group.updateWorldMatrix(true, true);
    const lights = points(fixtureLight(resolved!));
    expect(lights).toHaveLength(5);
    for (const [i, light] of lights.entries()) {
      expect(light.position.distanceTo(group.children[i]!.getWorldPosition(new Vector3()))).toBeLessThan(1e-6);
    }
    const flux = lights.reduce((sum, l) => sum + 4 * Math.PI * l.intensity, 0);
    expect(flux).toBeCloseTo(2400, 3);
  });

  it('when no bulb name matches, the chandelier falls back to an estimated ring (marked RING, not GLB): a guess, flagged as such', () => {
    const group = new Group();
    const body = new Group();
    body.name = 'Chandelier_Body';
    group.add(body);
    const [resolved] = resolveBulbPositions([chandelier()], () => group);
    expect(resolved!.bulbSource).toBe('RING');
    expect(points(fixtureLight(resolved!))).toHaveLength(5);
  });

  // GAP: only CHANDELIER gets `bulbs` (packages/scene-engine/src/renderLights.ts `bulbRing` for type CHANDELIER only), so
  // `resolveBulbPositions` skips every other fixture: a three-shade pendant or a two-bulb sconce still lights from one point.
  it.fails('GAP: a multi-bulb pendant emits from each of its bulb nodes', () => {
    const group = fittingWithBulbs(3);
    const pendant = chandelier({ id: 'p-1', fixtureType: 'PENDANT', bulbs: undefined, bulbSource: undefined } as Partial<RenderLight>);
    delete (pendant as { bulbs?: unknown }).bulbs;
    const [resolved] = resolveBulbPositions([pendant], () => group);
    expect(points(fixtureLight(resolved!))).toHaveLength(3);
  });

  it('the light colour follows the Kelvin value: 2700 K is warmer (more red, less blue) than 6500 K', () => {
    const warm = points(fixtureLight(chandelier({ cctK: 2700, bulbs: undefined } as Partial<RenderLight>)))[0]!.color;
    const cold = points(fixtureLight(chandelier({ cctK: 6500, bulbs: undefined } as Partial<RenderLight>)))[0]!.color;
    expect(warm.r / warm.b).toBeGreaterThan(1.5 * (cold.r / cold.b));
    const [r, g, b] = kelvinToLinearRgb(2700);
    expect(warm.r / warm.g).toBeCloseTo(r / g, 3);
    expect(warm.b / warm.g).toBeCloseTo(b / g, 3);
  });

  it('the bake scene draws no glow halo sprite: the fixtures light the room only through their tracer lights and glow surfaces', async () => {
    const { result, lighting } = await bakeScene();
    const names: string[] = [];
    result.scene.traverse((o) => names.push(o.name));
    expect(names.some((n) => /halo/i.test(n))).toBe(false);
    let fixtureLights = 0;
    result.scene.traverse((o) => {
      if (o.userData.renderLight !== undefined && (o as PointLight).isLight) fixtureLights++;
    });
    expect(fixtureLights).toBeGreaterThanOrEqual(lighting.lights.filter((l) => l.lumens > 0).length);
    result.dispose();
  });
});

describe('LV-10 requirement 3: interreflection without fakes', () => {
  // GAP: atlasRasterizer.ts recovers E = pi * L / max(albedo, ALBEDO_RECOVERY_FLOOR = 0.08). Below 8 % albedo (black carpet, dark
  // wood, black leather) the stored irradiance is too low by albedo / 0.08, so a dark floor bakes darker than physics says.
  it.fails('GAP: a 3 % albedo surface (black carpet) gets back its true irradiance from the traced radiance', () => {
    const E = 120; // lux
    const albedo = 0.03;
    const L = (albedo * E) / Math.PI;
    const { irr } = recoverIrradiance(
      new Float32Array([L, L, L, 1]),
      new Float32Array([albedo, albedo, albedo, 1]),
      new Float32Array([0, 0, 0, 1]),
      1,
      1,
      0,
    );
    expect(irr[0]).toBeCloseTo(E, 1);
  });

  it('a surface at or above 8 % albedo gets back its true irradiance (no hidden gain)', () => {
    for (const albedo of [0.08, 0.3, 0.85]) {
      const E = 120;
      const L = (albedo * E) / Math.PI;
      const { irr } = recoverIrradiance(new Float32Array([L, L, L, 1]), new Float32Array([albedo, albedo, albedo, 1]), new Float32Array([0, 0, 0, 1]), 1, 1, 0);
      expect(irr[0]).toBeCloseTo(E, 3);
    }
  });

  it('bake receivers keep their colour (diffuse bounce carries the wall colour), and the probe pass gets the full material back', async () => {
    const { result } = await bakeScene(metalSofa);
    expect(metalCount(live!.scene)).toBeGreaterThan(0); // the precondition of the metal GAP test below
    let matte = 0;
    result.scene.traverse((o) => {
      for (const m of materials(o)) {
        const std = m as MeshStandardMaterial;
        if (!std.isMeshStandardMaterial || std.roughness !== 1 || std.metalness !== 0 || std.map) continue;
        matte++;
        expect(std.color.equals(new Color(0, 0, 0)), `${o.name} lost its colour`).toBe(false);
      }
    });
    expect(matte).toBeGreaterThan(0);
    expect(selectProbeMaterials(result.scene, true)).toBe(true);
    expect(metalCount(result.scene)).toBeGreaterThan(0);
    result.dispose();
  });

  // GAP: buildRenderScene.ts bake mode sets roughness 1 / metalness 0 on every receiver, so a polished metal or a glossy floor bounces
  // light diffusely in the lightmap bake (the probe pass keeps the original material, the lightmap pass does not).
  it.fails('GAP: a polished metal surface keeps its metalness in the lightmap bake scene', async () => {
    const { result } = await bakeScene(metalSofa);
    expect(metalCount(live!.scene)).toBeGreaterThan(0);
    const metals = metalCount(result.scene);
    result.dispose();
    expect(metals).toBeGreaterThan(0);
  });

  // GAP: renderTracer.ts never sets the bounce count; it is three-gpu-pathtracer 0.0.27's default (15, Russian roulette). A library
  // update can change how many times light bounces in the room without any change in Renoda.
  it.fails('GAP: the tracer pins its bounce count instead of relying on the library default', () => {
    const source = readFileSync(resolve(process.cwd(), 'src/editor/render/renderTracer.ts'), 'utf8');
    expect(source).toMatch(/\.maxBounces\s*=/);
  });
});
