import { describe, expect, it } from 'vitest';
import { MeshPhysicalMaterial, MeshStandardMaterial, Texture } from 'three';
import { editorMetalness } from './editorMaterial';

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
