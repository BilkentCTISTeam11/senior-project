// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { type CanvasTexture } from 'three';
import { CABINET_MATERIAL_KEYS } from '@keyif/scene-engine';
import { CABINET_MATERIALS, cabinetLookOf } from '../materials';
import { CABINET_GRAIN_SIZE, cabinetGrainMap, createCabinetMaterial } from './cabinetMaterials';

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
