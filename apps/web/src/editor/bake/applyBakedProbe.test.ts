// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  BoxGeometry,
  DataTexture,
  Group,
  Mesh,
  MeshStandardMaterial,
  PMREMGenerator,
  PlaneGeometry,
  RGBAFormat,
  Scene,
  Texture,
  UnsignedByteType,
  type WebGLRenderTarget,
  type WebGLRenderer,
} from 'three';
import type { ExteriorMode } from '@keyif/scene-engine';
import type { BakeManifestV2, BakeProbeRecord, DesignBakeRecord } from './bake.api';
import { createBakeBinding, type LoadedBakeTextures } from './applyBakedLightmaps';
import { DEFAULT_PROBE_ENCODING, probeBlockSize } from './probeCodec';
import { buildProbeCube, decodeProbeFaces, type LoadedBakeProbe } from './probeDecode';
import { BAKED_PROBE_PROGRAM_KEY, BAKED_PROBE_SPECULAR_KEY, bakedProbeUniforms, hasBakedProbeHook, isBakedProbeBound } from '../three/bakedProbe';
import { disposeEditorEnvironment, editorEnvironment } from '../three/editorEnvironment';
import { EDITOR_METAL_ENV_INTENSITY, applyEditorMaterial, cabinetEnvStrength, editorMetalEnvIntensity, setEditorMetalEnvIntensity } from '../three/editorMaterial';
import { setCabinetEnvIntensity } from '../three/cabinetMaterials';
import { renderExclude } from '../render/renderTags';
import { toRenderMaterial, type MaterialContext } from '../render/renderMaterials';

const P = 16;

const tex = (v: number) => {
  const t = new DataTexture(new Uint8Array([v, v, v, 255]), 1, 1, RGBAFormat, UnsignedByteType);
  t.channel = 1;
  return t;
};

const probeRecord: BakeProbeRecord = {
  x: 0,
  y: 0,
  face: P,
  position: [2, 1.5, 1.5],
  box: { center: [2, 1.35, 1.5], halfExtents: [2, 1.35, 1.5], yaw: 0.1 },
  encoding: { ...DEFAULT_PROBE_ENCODING },
};

const cube = (byte: number) => {
  const { width, height } = probeBlockSize(P);
  return buildProbeCube(decodeProbeFaces(new Uint8ClampedArray(width * height * 4).fill(byte), P, DEFAULT_PROBE_ENCODING), P);
};

function makeProbe(nightLit = true): LoadedBakeProbe {
  const day = cube(180);
  return nightLit
    ? { record: probeRecord, day, night: cube(60), dayIntensity: 1, nightIntensity: 1 }
    : { record: probeRecord, day, night: day, dayIntensity: 1, nightIntensity: 0 };
}

function makeBake(probe = true): DesignBakeRecord {
  const manifest: BakeManifestV2 = {
    version: 2,
    encoding: { headroom: 8, knee: 4 },
    uvAlgo: 1,
    day: { displayExposure: 0.004, keyIrradiance: 500 },
    night: { displayExposure: 0.02, keyIrradiance: 90 },
    shellCharts: [{ key: 'shell:floor-inner:0', u0: 0, v0: 0, u1: 0.5, v1: 0.5, uv: 'planar', axisU: [1, 0, 0], axisV: [0, 1, 0], vc: 6 }],
    itemCharts: [],
    samplesPerTexel: 32,
    durationMs: 1000,
    nightHasLitFixtures: true,
    ...(probe ? { probe: probeRecord } : {}),
  };
  return {
    id: 'b-probe',
    designId: 'd1',
    designVersion: 3,
    sceneSignature: 'p'.repeat(64),
    resolution: 1024,
    itemResolution: 1024,
    manifest,
    dayShellUrl: 'day-shell.webp',
    dayItemsUrl: null,
    nightShellUrl: 'night-shell.webp',
    nightItemsUrl: null,
    totalBytes: 1,
    createdAt: '2026-12-14T00:00:00.000Z',
  };
}

const gl = {} as WebGLRenderer;

beforeEach(() => {
  vi.spyOn(PMREMGenerator.prototype, 'fromScene').mockImplementation(() => ({ texture: new Texture(), dispose: vi.fn() }) as unknown as WebGLRenderTarget);
  vi.spyOn(PMREMGenerator.prototype, 'dispose').mockImplementation(() => undefined);
});

afterEach(() => {
  disposeEditorEnvironment(gl);
  vi.restoreAllMocks();
});

/** A room: a lightmapped floor, a metal tap and a cabinet front on the editor environment, a pane, a glow, a shade, an excluded helper. */
function makeScene() {
  const env = editorEnvironment(gl);
  const scene = new Scene();

  const floorMat = new MeshStandardMaterial({ color: 0xcccccc, roughness: 0.6 });
  const floor = new Mesh(new PlaneGeometry(4, 3), floorMat);
  floor.name = 'floor-inner';
  floor.rotation.x = -Math.PI / 2;
  scene.add(floor);

  const tapGroup = new Group();
  tapGroup.name = 'placed-item-tap-1';
  const metalMat = new MeshStandardMaterial({ metalness: 1, roughness: 0.2 });
  applyEditorMaterial(metalMat, env);
  tapGroup.add(new Mesh(new BoxGeometry(0.1, 0.3, 0.1), metalMat));
  scene.add(tapGroup);

  const cabinetGroup = new Group();
  cabinetGroup.name = 'placed-item-cab-1';
  const cabinetMat = new MeshStandardMaterial({ color: '#f4f1ea', roughness: 0.4 });
  Object.assign(cabinetMat.userData, { cabinetEnvIntensity: 0.8, cabinetAlbedo: 0.9, renderOriginal: { metalness: 0, envMapIntensity: 1 } });
  cabinetMat.envMap = env;
  cabinetMat.envMapIntensity = cabinetEnvStrength(0.8, 0.9, 'SUN');
  cabinetGroup.add(new Mesh(new BoxGeometry(0.6, 0.7, 0.02), cabinetMat));
  // A product material with its own environment: not the editor's, left alone.
  const foreignMat = new MeshStandardMaterial();
  foreignMat.envMap = new Texture();
  cabinetGroup.add(new Mesh(new BoxGeometry(0.1, 0.1, 0.1), foreignMat));
  scene.add(cabinetGroup);

  const paneMat = new MeshStandardMaterial({ transparent: true, opacity: 0.3, roughness: 0.05 });
  const pane = new Mesh(new PlaneGeometry(1, 1), paneMat);
  pane.name = 'WindowPane';
  scene.add(pane);

  const glowMat = new MeshStandardMaterial({ emissive: 0xffffff, emissiveIntensity: 1 });
  const glow = new Mesh(new BoxGeometry(0.1, 0.1, 0.1), glowMat);
  glow.name = 'Glow';
  scene.add(glow);

  const shadeMat = new MeshStandardMaterial({ transparent: true, opacity: 0.6 });
  shadeMat.userData.renderShade = true;
  scene.add(new Mesh(new BoxGeometry(0.3, 0.3, 0.3), shadeMat));

  const helper = new Group();
  helper.userData = { ...renderExclude('helper').userData };
  const helperMat = new MeshStandardMaterial({ metalness: 1 });
  applyEditorMaterial(helperMat, env);
  helper.add(new Mesh(new BoxGeometry(0.1, 0.1, 0.1), helperMat));
  scene.add(helper);

  return { scene, env, floor, floorMat, metalMat, cabinetMat, foreignMat, paneMat, glowMat, shadeMat, helperMat };
}

type Fixture = ReturnType<typeof makeScene>;
const all = (f: Fixture) => [f.floorMat, f.metalMat, f.cabinetMat, f.foreignMat, f.paneMat, f.glowMat, f.shadeMat, f.helperMat];
const snapshot = (f: Fixture) =>
  all(f).map((m) => ({ envMap: m.envMap, envMapIntensity: m.envMapIntensity, key: m.customProgramCacheKey(), lightMap: m.lightMap, lightMapIntensity: m.lightMapIntensity }));

const textures = (probe: LoadedBakeProbe | null): LoadedBakeTextures => ({ dayShell: tex(200), nightShell: tex(40), dayItems: null, nightItems: null, probe });

describe('S7-07b baked probe binding (§8 B1, B6, S7, S11)', () => {
  it('a manifest without `probe` changes nothing about environments or programs', () => {
    const f = makeScene();
    const before = snapshot(f);
    const handle = createBakeBinding(makeBake(false), textures(makeProbe()), 'day', { gl });
    expect(handle.sync(f.scene)).toBe(1);
    expect(handle.probeBoundCount).toBe(0);
    for (const m of all(f)) {
      expect(isBakedProbeBound(m)).toBe(false);
      expect(hasBakedProbeHook(m)).toBe(false);
    }
    expect(snapshot(f).map(({ envMap, envMapIntensity, key }) => ({ envMap, envMapIntensity, key }))).toEqual(
      before.map(({ envMap, envMapIntensity, key }) => ({ envMap, envMapIntensity, key })),
    );
    handle.restore();
    expect(snapshot(f)).toEqual(before);
    // A probe record whose decode failed (no loaded probe) is the same as none.
    const failed = createBakeBinding(makeBake(true), textures(null), 'day', { gl });
    failed.sync(f.scene);
    expect(failed.probeBoundCount).toBe(0);
    expect(all(f).some((m) => hasBakedProbeHook(m))).toBe(false);
    failed.restore();
  });

  it('binds the S11 targets (glass specular-only), leaves glow, shades, excluded and foreign envs alone; restore gives everything back', () => {
    const f = makeScene();
    const before = snapshot(f);
    const probe = makeProbe();
    const handle = createBakeBinding(makeBake(), textures(probe), 'day', { gl, exteriorMode: () => 'SUN' });
    handle.sync(f.scene);
    expect(handle.probeBoundCount).toBe(4);
    for (const m of [f.floorMat, f.metalMat, f.cabinetMat, f.paneMat]) {
      expect(isBakedProbeBound(m)).toBe(true);
      expect(m.envMap).toBe(probe.day);
      expect(m.envMapIntensity).toBe(1);
    }
    for (const m of [f.foreignMat, f.glowMat, f.shadeMat, f.helperMat]) expect(isBakedProbeBound(m)).toBe(false);
    expect(f.floorMat.lightMap).not.toBeNull();
    const base = new MeshStandardMaterial().customProgramCacheKey();
    expect(f.floorMat.customProgramCacheKey()).toBe(`${base}|${BAKED_PROBE_PROGRAM_KEY}`);
    expect(f.paneMat.customProgramCacheKey()).toBe(`${base}|${BAKED_PROBE_PROGRAM_KEY}|${BAKED_PROBE_SPECULAR_KEY}`);
    expect(bakedProbeUniforms(f.floorMat).bakedProbeYaw.value).toBe(0.1);
    expect(bakedProbeUniforms(f.floorMat).bakedProbePos.value.toArray()).toEqual([2, 1.5, 1.5]);
    // Idempotent: a second sync binds nothing new.
    expect(handle.sync(f.scene)).toBe(0);

    handle.restore();
    expect(snapshot(f)).toEqual(before);
    expect(f.metalMat.envMap).toBe(f.env);
    expect(f.metalMat.envMapIntensity).toBe(EDITOR_METAL_ENV_INTENSITY);
    for (const m of all(f)) expect(isBakedProbeBound(m)).toBe(false);
    expect(handle.probeBoundCount).toBe(0);
  });

  it('SUN/MOON while bound does not overwrite the probe; restore recomputes each owner for the current mode', () => {
    const f = makeScene();
    let exterior: ExteriorMode = 'SUN';
    const handle = createBakeBinding(makeBake(), textures(makeProbe()), 'day', { gl, exteriorMode: () => exterior });
    handle.sync(f.scene);
    exterior = 'MOON';
    setEditorMetalEnvIntensity([f.metalMat, f.helperMat], 'MOON');
    setCabinetEnvIntensity([f.cabinetMat], 'MOON');
    expect(f.metalMat.envMapIntensity).toBe(1);
    expect(f.cabinetMat.envMapIntensity).toBe(1);
    // Unbound materials still follow the writers.
    expect(f.helperMat.envMapIntensity).toBe(editorMetalEnvIntensity('MOON'));
    handle.restore();
    expect(f.metalMat.envMapIntensity).toBe(editorMetalEnvIntensity('MOON'));
    expect(f.cabinetMat.envMapIntensity).toBe(cabinetEnvStrength(0.8, 0.9, 'MOON'));
    expect(f.floorMat.envMapIntensity).toBe(1);
    expect(f.floorMat.envMap).toBeNull();
  });

  it('day/night swaps the cube without changing the program key; an unlit night is intensity 0 on the same cube', () => {
    const f = makeScene();
    const probe = makeProbe(true);
    const handle = createBakeBinding(makeBake(), textures(probe), 'day', { gl });
    handle.sync(f.scene);
    const keys = all(f).map((m) => m.customProgramCacheKey());
    handle.setMode('night');
    expect(f.floorMat.envMap).toBe(probe.night);
    expect(f.metalMat.envMap).toBe(probe.night);
    expect(f.floorMat.lightMap).not.toBeNull();
    expect(all(f).map((m) => m.customProgramCacheKey())).toEqual(keys);
    // Same face size, so the same PMREM size (`envMapCubeUVHeight`) and program.
    expect((probe.night.image as DataTexture[])[0]!.image.width).toBe((probe.day.image as DataTexture[])[0]!.image.width);
    handle.restore();

    const unlit = makeProbe(false);
    const dark = createBakeBinding(makeBake(), textures(unlit), 'night', { gl });
    dark.sync(f.scene);
    expect(f.floorMat.envMap).toBe(unlit.day);
    expect(f.floorMat.envMapIntensity).toBe(0);
    const darkKeys = all(f).map((m) => m.customProgramCacheKey());
    dark.setMode('day');
    expect(f.floorMat.envMapIntensity).toBe(1);
    expect(all(f).map((m) => m.customProgramCacheKey())).toEqual(darkKeys);
    dark.restore();
  });

  it('restores the editor environment symbolically: a rebuilt environment (context restore) is what comes back', () => {
    const f = makeScene();
    const handle = createBakeBinding(makeBake(), textures(makeProbe()), 'day', { gl });
    handle.sync(f.scene);
    disposeEditorEnvironment(gl);
    handle.restore();
    expect(f.metalMat.envMap).not.toBe(f.env);
    expect(f.metalMat.envMap).toBe(editorEnvironment(gl));
    expect(f.cabinetMat.envMap).toBe(editorEnvironment(gl));
    expect(f.floorMat.envMap).toBeNull();
  });

  it('rebinds a mesh whose material object was replaced (RoomShell key switch); the dispose event asks for the sync', () => {
    const f = makeScene();
    const onMaterialDisposed = vi.fn();
    const probe = makeProbe();
    const handle = createBakeBinding(makeBake(), textures(probe), 'day', { gl, onMaterialDisposed });
    handle.sync(f.scene);
    const replacement = new MeshStandardMaterial({ color: 0xbbbbbb });
    f.floor.material = replacement;
    f.floorMat.dispose();
    expect(onMaterialDisposed).toHaveBeenCalledTimes(1);
    handle.sync(f.scene);
    expect(replacement.lightMap).not.toBeNull();
    expect(replacement.lightMapIntensity).toBe(8);
    expect(isBakedProbeBound(replacement)).toBe(true);
    expect(replacement.envMap).toBe(probe.day);
    handle.setMode('night');
    expect(replacement.envMap).toBe(probe.night);
    handle.restore();
    expect(replacement.lightMap).toBeNull();
    expect(replacement.envMap).toBeNull();
    expect(isBakedProbeBound(replacement)).toBe(false);
    // Listeners are gone after restore.
    replacement.dispose();
    expect(onMaterialDisposed).toHaveBeenCalledTimes(1);
  });

  it('leaves editor previews alone (no depth or no colour write: KitchenGhost, a depth mask), even when they look like glass', () => {
    const f = makeScene();
    const env = f.env;
    const ghostMat = new MeshStandardMaterial({ color: '#10b981', transparent: true, opacity: 0.35, depthWrite: false });
    ghostMat.envMap = env;
    f.scene.add(new Mesh(new BoxGeometry(0.6, 0.9, 0.6), ghostMat));
    const maskMat = new MeshStandardMaterial({ colorWrite: false, depthWrite: false });
    maskMat.envMap = env;
    f.scene.add(new Mesh(new BoxGeometry(1, 1, 1), maskMat));
    const handle = createBakeBinding(makeBake(), textures(makeProbe()), 'day', { gl });
    handle.sync(f.scene);
    expect(isBakedProbeBound(ghostMat)).toBe(false);
    expect(isBakedProbeBound(maskMat)).toBe(false);
    expect(ghostMat.envMap).toBe(env);
    expect(isBakedProbeBound(f.paneMat)).toBe(true);
    handle.restore();
  });

  it('a hook installed on a bound material after the bind (here a Fresnel replace) gets the probe back on the next sync', () => {
    const f = makeScene();
    const handle = createBakeBinding(makeBake(), textures(makeProbe()), 'day', { gl });
    handle.sync(f.scene);
    f.paneMat.onBeforeCompile = () => undefined;
    expect(hasBakedProbeHook(f.paneMat)).toBe(false);
    const version = f.paneMat.version;
    expect(handle.sync(f.scene)).toBe(0);
    expect(hasBakedProbeHook(f.paneMat)).toBe(true);
    expect(f.paneMat.version).toBeGreaterThan(version);
    expect(f.paneMat.customProgramCacheKey()).toContain(`|${BAKED_PROBE_PROGRAM_KEY}|${BAKED_PROBE_SPECULAR_KEY}`);
    handle.restore();
  });

  it('Render clones strip the probe environment', () => {
    const f = makeScene();
    const handle = createBakeBinding(makeBake(), textures(makeProbe()), 'day', { gl });
    handle.sync(f.scene);
    const ctx = (): MaterialContext => ({ meshName: 'floor-inner', noGlass: false, unsupported: [], stats: { converted: 0, basic: 0, glass: 0, highlightsCleared: 0, restored: 0, metalsRestored: 0 } });
    const floor = toRenderMaterial(f.floorMat, ctx()) as MeshStandardMaterial;
    expect(floor.envMap).toBeNull();
    expect(floor.envMapIntensity).toBe(1);
    expect(isBakedProbeBound(floor)).toBe(false);
    const metal = toRenderMaterial(f.metalMat, ctx()) as MeshStandardMaterial;
    expect(metal.envMap).toBeNull();
    handle.restore();
  });
});
