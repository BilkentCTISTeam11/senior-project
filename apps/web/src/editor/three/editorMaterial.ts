import { type MeshStandardMaterial } from 'three';

/** The editor has no environment map, so unmapped metals otherwise render near-black. */
export function editorMetalness(material: Pick<MeshStandardMaterial, 'metalness' | 'metalnessMap'>): number {
  return !material.metalnessMap && material.metalness > 0.5 ? 0 : material.metalness;
}
