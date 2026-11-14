import { describe, expect, it } from 'vitest';
import { MeshPhysicalMaterial, MeshStandardMaterial, Texture } from 'three';
import { applyEditorMaterial, EDITOR_METAL_ENV_INTENSITY, editorMetalEnvIntensity, editorMetalness, setEditorMetalEnvIntensity } from './editorMaterial';

describe.each([MeshStandardMaterial, MeshPhysicalMaterial])('%s editor metalness', (Material) => {
  it('returns zero for an unmapped metal without mutating the source or roughness', () => {
    const material = new Material({ metalness: 1, roughness: 0.37 });
    expect(editorMetalness(material)).toBe(0);
    expect(material.metalness).toBe(1);
    expect(material.roughness).toBe(0.37);
  });

  it('preserves a metal with a metalness map', () => {
    const material = new Material({ metalness: 1, metalnessMap: new Texture() });
    expect(editorMetalness(material)).toBe(1);
  });

  it('preserves low metalness, including the threshold', () => {
    for (const metalness of [0, 0.3, 0.5]) {
      expect(editorMetalness(new Material({ metalness }))).toBe(metalness);
    }
  });
});

describe.each([MeshStandardMaterial, MeshPhysicalMaterial])('%s applyEditorMaterial', (Material) => {
  const environment = new Texture();

  it('gives a metal the environment and keeps its metalness', () => {
    const material = new Material({ metalness: 1, roughness: 0.37 });
    applyEditorMaterial(material, environment);
    expect(material.metalness).toBe(1);
    expect(material.roughness).toBe(0.37);
    expect(material.envMap).toBe(environment);
    expect(material.envMapIntensity).toBe(EDITOR_METAL_ENV_INTENSITY);
  });

  it('gives a mapped metal the environment', () => {
    const material = new Material({ metalness: 0.2, metalnessMap: new Texture() });
    applyEditorMaterial(material, environment);
    expect(material.metalness).toBe(0.2);
    expect(material.envMap).toBe(environment);
  });

  it('falls back to metalness 0 for an unmapped metal without an environment', () => {
    const material = new Material({ metalness: 1, roughness: 0.37 });
    applyEditorMaterial(material, null);
    expect(material.metalness).toBe(0);
    expect(material.roughness).toBe(0.37);
    expect(material.envMap).toBeNull();
  });

  it('leaves a non-metal untouched, with no envMap', () => {
    for (const metalness of [0, 0.3, 0.5]) {
      const material = new Material({ metalness, roughness: 0.6 });
      const intensity = material.envMapIntensity;
      applyEditorMaterial(material, environment);
      expect(material.metalness).toBe(metalness);
      expect(material.roughness).toBe(0.6);
      expect(material.envMap).toBeNull();
      expect(material.envMapIntensity).toBe(intensity);
    }
  });

  it('never mutates the source material the clone was made from', () => {
    const source = new Material({ metalness: 1, roughness: 0.37 });
    const clone = source.clone();
    applyEditorMaterial(clone, environment);
    expect(source.envMap).toBeNull();
    expect(source.metalness).toBe(1);
    expect(clone.envMap).toBe(environment);
  });
});

describe('editorMetalEnvIntensity', () => {
  it('is the day constant under the sun and weaker, but not zero, under the moon', () => {
    expect(editorMetalEnvIntensity('SUN')).toBe(EDITOR_METAL_ENV_INTENSITY);
    expect(editorMetalEnvIntensity('MOON')).toBeGreaterThan(0);
    expect(editorMetalEnvIntensity('MOON')).toBeLessThan(EDITOR_METAL_ENV_INTENSITY / 1.5);
  });

  it('is set on every given material', () => {
    const materials = [new MeshStandardMaterial({ metalness: 1 }), new MeshPhysicalMaterial({ metalness: 1 })];
    setEditorMetalEnvIntensity(materials, 'MOON');
    for (const material of materials) expect(material.envMapIntensity).toBe(editorMetalEnvIntensity('MOON'));
    setEditorMetalEnvIntensity(materials, 'SUN');
    for (const material of materials) expect(material.envMapIntensity).toBe(EDITOR_METAL_ENV_INTENSITY);
  });
});
