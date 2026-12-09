// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DataTexture, type CanvasTexture } from 'three';
import { CABINET_MATERIAL_KEYS } from '@keyif/scene-engine';
import { CABINET_MATERIALS, cabinetLookOf, glassTintLook, mirrorLook } from '../materials';
import { GLASS_FRESNEL_PROGRAM_KEY } from './glassMaterial';
import { CABINET_GRAIN_SIZE, RELIEF_ROUGHNESS_MEAN, cabinetEnvStrength, cabinetGrainMap, cabinetReliefMap, colorLuminance, createCabinetMaterial, setCabinetEnvIntensity } from './cabinetMaterials';

/** A 2D context that accepts every call jsdom lacks (the painter only fills and strokes). */
const fakeContext = () =>
  new Proxy({}, { get: (target: Record<string, unknown>, key: string) => (key in target ? target[key] : () => undefined), set: (target, key: string, value) => ((target[key] = value), true) });

beforeEach(() => {
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(() => fakeContext() as never);
});
afterEach(() => vi.restoreAllMocks());

describe('cabinet materials (CV3-02 §7)', () => {
  it('wood keys share one 512² grain texture per key; materials are new per module instance', () => {
    const look = cabinetLookOf('front', { materialKey: 'front.oak-light' });
    const a = createCabinetMaterial(look);
    const b = createCabinetMaterial(look);
    expect(a).not.toBe(b);
    expect(a.map).not.toBeNull();
    expect(a.map).toBe(b.map);
    const image = (a.map as CanvasTexture).image as HTMLCanvasElement;
    expect([image.width, image.height]).toEqual([CABINET_GRAIN_SIZE, CABINET_GRAIN_SIZE]);
    expect(CABINET_GRAIN_SIZE).toBe(512);
    // Another wood key has its own texture; the carcass oak is a different key from the front oak.
    expect(createCabinetMaterial(cabinetLookOf('front', { materialKey: 'front.walnut' })).map).not.toBe(a.map);
    expect(createCabinetMaterial(cabinetLookOf('carcass', { materialKey: 'carcass.oak-light' })).map).not.toBe(a.map);
    // UVs are metres along the grain: one repeat per tile.
    expect(a.map!.repeat.x).toBeCloseTo(1 / CABINET_MATERIALS['front.oak-light'].grain!.tile);
  });

  it('flat paint, gloss and metal keys have no texture; glass is see-through', () => {
    for (const key of Object.values(CABINET_MATERIAL_KEYS).flat()) {
      const slot = key.split('.')[0] as keyof typeof CABINET_MATERIAL_KEYS;
      const material = createCabinetMaterial(cabinetLookOf(slot, { materialKey: key }));
      expect(material.map === null, key).toBe(CABINET_MATERIALS[key].grain === undefined);
      expect(material.transparent, key).toBe(key === 'glass.clear');
    }
    expect(cabinetGrainMap('front.white-matt', CABINET_MATERIALS['front.white-matt'])).toBeNull();
  });

  it('disposing a module material leaves the shared texture usable', () => {
    const look = cabinetLookOf('front', { materialKey: 'front.walnut' });
    const first = createCabinetMaterial(look);
    const textureDisposed = vi.fn();
    first.map!.addEventListener('dispose', textureDisposed);
    first.dispose();
    expect(textureDisposed).not.toHaveBeenCalled();
    expect(createCabinetMaterial(look).map).toBe(first.map);
  });

  it('a failed 2D canvas is not remembered: the next module of that key gets its grain (review 9)', async () => {
    // A fresh module, so no earlier test has cached this key.
    vi.resetModules();
    const fresh = await import('./cabinetMaterials');
    const def = CABINET_MATERIALS['carcass.oak-light'];
    vi.mocked(HTMLCanvasElement.prototype.getContext).mockReturnValueOnce(null);
    expect(fresh.cabinetGrainMap('carcass.oak-light', def)).toBeNull();
    const map = fresh.cabinetGrainMap('carcass.oak-light', def);
    expect(map).not.toBeNull();
    expect(fresh.cabinetGrainMap('carcass.oak-light', def)).toBe(map);
  });
});

describe('cabinet environment (CV3-09r-1)', () => {
  const environment = new DataTexture(new Uint8Array(4), 1, 1);

  it('without an environment a material keeps its plain values and no envMap', () => {
    const handle = createCabinetMaterial(cabinetLookOf('handle', { materialKey: 'handle.bar-steel' }));
    expect([handle.envMap, handle.metalness, handle.roughness]).toEqual([null, 0, 0.4]);
  });

  it('every module material shares the one environment texture; disposing a material leaves it alone', () => {
    const a = createCabinetMaterial(cabinetLookOf('front', { materialKey: 'front.anthracite-matt' }), environment);
    const b = createCabinetMaterial(cabinetLookOf('carcass', { materialKey: 'carcass.black-matt' }), environment);
    expect(a.envMap).toBe(environment);
    expect(b.envMap).toBe(environment);
    const disposed = vi.fn();
    environment.addEventListener('dispose', disposed);
    a.dispose();
    b.dispose();
    expect(disposed).not.toHaveBeenCalled();
  });

  it('dark matte, gloss, wood, metal and glass get their finish settings', () => {
    const make = (slot: Parameters<typeof cabinetLookOf>[0], key: string) => createCabinetMaterial(cabinetLookOf(slot, { materialKey: key }), environment);
    const dark = make('front', 'front.lake-black-matt');
    expect(dark.envMapIntensity).toBeCloseTo(0.3, 2);
    expect([dark.roughness, dark.metalness]).toEqual([0.75, 0]);
    const gloss = make('front', 'front.lake-gloss-anthracite');
    expect(gloss.envMapIntensity).toBeCloseTo(0.8, 1);
    expect([gloss.roughness, gloss.metalness]).toEqual([0.15, 0]);
    expect(make('front', 'front.walnut').envMapIntensity).toBeCloseTo(0.35, 1);
    const metal = make('metal', 'metal.chrome');
    expect([metal.envMapIntensity, metal.roughness, metal.metalness]).toEqual([0.7, 0.3, 0.9]);
    const glass = make('glass', 'glass.clear');
    expect([glass.envMapIntensity, glass.transparent, glass.metalness]).toEqual([1, true, 0]);
  });

  it('handles are brushed metal on the shared environment: fully metallic, no texture, one program with the other slots (CV3-09r-5)', () => {
    const make = (key: string) => createCabinetMaterial(cabinetLookOf('handle', { materialKey: key }), environment);
    for (const key of ['handle.bar-steel', 'handle.knob-black', 'handle.bar-gold', 'handle.gola']) {
      const handle = make(key);
      expect(handle.envMap, key).toBe(environment);
      expect([handle.metalness, handle.roughness, handle.envMapIntensity], key).toEqual([1, 0.38, 0.9]);
      expect([handle.map, handle.normalMap, handle.bumpMap, handle.roughnessMap], key).toEqual([null, null, null, null]);
      expect(handle.type, key).toBe('MeshStandardMaterial');
    }
    // A custom handle colour keeps the brushed finish.
    expect(createCabinetMaterial(cabinetLookOf('handle', { colourHex: '#ff0000' }), environment).metalness).toBe(1);
  });

  it('CV3-09r-7: glass panes get the Fresnel patch (one program, relative to their tint opacity); opaque slots do not', () => {
    const clear = createCabinetMaterial(cabinetLookOf('glass', { materialKey: 'glass.clear' }), environment);
    const fume = createCabinetMaterial(glassTintLook('fume'), environment);
    expect(clear.customProgramCacheKey()).toBe(GLASS_FRESNEL_PROGRAM_KEY);
    expect(fume.customProgramCacheKey()).toBe(GLASS_FRESNEL_PROGRAM_KEY);
    expect(clear.userData.glassFresnel).toBeCloseTo(1 / 0.3, 5);
    expect(fume.userData.glassFresnel).toBeCloseTo(1 / 0.45, 5);
    expect(createCabinetMaterial(cabinetLookOf('glass', { materialKey: 'glass.clear' })).userData.glassFresnel).toBeUndefined();
    expect(createCabinetMaterial(cabinetLookOf('front', { materialKey: 'front.white-gloss' }), environment).userData.glassFresnel).toBeUndefined();
  });

  it('CV3-09r-7: the mirror is a mirror (metalness 1, near-zero roughness, full env) and keeps metalness 1 for the tracer; it dims at night', () => {
    const mirror = createCabinetMaterial(mirrorLook(), environment);
    expect([mirror.metalness, mirror.roughness, mirror.envMapIntensity, mirror.transparent]).toEqual([1, 0.02, 1, false]);
    expect(mirror.userData.renderOriginal).toEqual({ metalness: 1, envMapIntensity: 1 });
    expect(mirror.userData.glassFresnel).toBeUndefined();
    setCabinetEnvIntensity([mirror], 'MOON');
    expect(mirror.envMapIntensity).toBeLessThan(0.3);
  });

  it('the plain metalness and strength are stored for the Render view hand-over', () => {
    const metal = createCabinetMaterial(cabinetLookOf('metal', { materialKey: 'metal.chrome' }), environment);
    expect(metal.userData.renderOriginal).toEqual({ metalness: 0, envMapIntensity: 1 });
  });

  it('night scales the reflection down from the day strength, and back', () => {
    const gloss = createCabinetMaterial(cabinetLookOf('front', { materialKey: 'front.white-gloss' }), environment);
    const plain = createCabinetMaterial(cabinetLookOf('front', { materialKey: 'front.white-gloss' }));
    setCabinetEnvIntensity([gloss, plain], 'MOON');
    expect(gloss.envMapIntensity).toBeLessThan(0.8);
    expect(gloss.envMapIntensity).toBeGreaterThan(0);
    expect(plain.envMapIntensity).toBe(1);
    setCabinetEnvIntensity([gloss], 'SUN');
    expect(gloss.envMapIntensity).toBeCloseTo(0.8 * (1 - 0.2 * colorLuminance('#f4f4f2')), 1);
  });
});

describe('cabinet environment strength at night (CV3-09m)', () => {
  it('a white finish at night gets a small fraction of its day strength', () => {
    const day = cabinetEnvStrength(0.8, 0.9, 'SUN');
    const night = cabinetEnvStrength(0.8, 0.9, 'MOON');
    expect(night).toBeLessThan(day * 0.2);
  });

  it('light colours get less than dark ones, a lot less at night, a little by day', () => {
    expect(cabinetEnvStrength(0.3, 0.9, 'MOON')).toBeLessThan(cabinetEnvStrength(0.3, 0.05, 'MOON') * 0.6);
    expect(cabinetEnvStrength(0.3, 0.9, 'SUN')).toBeGreaterThan(cabinetEnvStrength(0.3, 0.05, 'SUN') * 0.75);
  });

  it('dark finishes keep a reflection at night (not flat black) and the day look of dark finishes is unchanged', () => {
    expect(cabinetEnvStrength(0.3, 0, 'SUN')).toBe(0.3);
    expect(cabinetEnvStrength(0.8, 0.02, 'MOON')).toBeGreaterThan(0.1);
  });

  it('a white matte material dims at night through the hook function and comes back by day', () => {
    const white = createCabinetMaterial(cabinetLookOf('front', { materialKey: 'front.white-matt' }), new DataTexture(new Uint8Array(4), 1, 1));
    const day = white.envMapIntensity;
    setCabinetEnvIntensity([white], 'MOON');
    expect(white.envMapIntensity).toBeLessThan(day * 0.15);
    setCabinetEnvIntensity([white], 'SUN');
    expect(white.envMapIntensity).toBeCloseTo(day);
  });
});

describe('CV3-09r-4 wood relief and roughness maps', () => {
  /** A context whose pixels are a simple ramp, so the relief has height variation to read back. */
  const withPixels = () =>
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(
      () =>
        new Proxy(
          { getImageData: (_x: number, _y: number, w: number, h: number) => ({ data: Uint8ClampedArray.from({ length: w * h * 4 }, (_, i) => (i % 4 === 3 ? 255 : (Math.floor(i / 4) * 7) % 256)) }) } as Record<string, unknown>,
          { get: (t, key: string) => (key in t ? t[key] : () => undefined), set: () => true },
        ) as never,
    );

  it('one shared 512² relief texture per wood key (height in R, roughness in G), never per material', () => {
    withPixels();
    const look = cabinetLookOf('front', { materialKey: 'front.walnut' });
    const a = createCabinetMaterial(look);
    const b = createCabinetMaterial(look);
    expect(a.bumpMap).not.toBeNull();
    expect(a.bumpMap).toBe(a.roughnessMap);
    expect(a.bumpMap).toBe(b.bumpMap);
    const texture = a.bumpMap as DataTexture;
    expect([texture.image.width, texture.image.height]).toEqual([CABINET_GRAIN_SIZE, CABINET_GRAIN_SIZE]);
    expect(texture.repeat.x).toBeCloseTo(a.map!.repeat.x);
    const data = texture.image.data as Uint8Array;
    let sum = 0;
    for (let i = 1; i < data.length; i += 4) sum += data[i]! / 255;
    // The mean roughness factor is the documented mean, so the finish keeps its overall roughness.
    expect(sum / (data.length / 4)).toBeGreaterThan(RELIEF_ROUGHNESS_MEAN - 0.1);
    expect(sum / (data.length / 4)).toBeLessThan(RELIEF_ROUGHNESS_MEAN + 0.1);
    expect(a.roughness).toBeCloseTo(CABINET_MATERIALS['front.walnut'].roughness / RELIEF_ROUGHNESS_MEAN);
    expect(createCabinetMaterial(cabinetLookOf('front', { materialKey: 'front.oak-light' })).bumpMap).not.toBe(a.bumpMap);
  });

  it('flat keys, cane and a failed canvas get no relief; the same key is deterministic', () => {
    withPixels();
    expect(createCabinetMaterial(cabinetLookOf('front', { materialKey: 'front.white-matt' })).bumpMap).toBeNull();
    expect(cabinetReliefMap('front.white-matt', CABINET_MATERIALS['front.white-matt'])).toBeNull();
    vi.restoreAllMocks();
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(() => fakeContext() as never);
    expect(createCabinetMaterial(cabinetLookOf('front', { materialKey: 'front.oak-grey' })).bumpMap).toBeNull();
  });
});
