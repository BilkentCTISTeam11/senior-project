import { describe, expect, it } from 'vitest';
import { BoxGeometry, Mesh, MeshStandardMaterial, Texture } from 'three';
import { applyFixtureEmission, prepareFixturePart, setFixtureGlowGain } from '../three/fixtureEmission';
import { isEmissiveGlowMesh } from './bakeReceivers';

// S7-07a review finding 5: the baked camera's glow gain must not change which live meshes count as glow (and lose their
// lightmap) when the binder re-collects receivers.
describe('isEmissiveGlowMesh under the baked-camera glow gain', () => {
  it('classifies a fixture body by its unscaled glow, whatever the gain', () => {
    const material = new MeshStandardMaterial({ color: '#ffffff', map: new Texture() });
    const mesh = new Mesh(new BoxGeometry(0.1, 0.1, 0.1), material);
    const parts = [prepareFixturePart(mesh, material, { isGlow: false, modelHasGlow: false })];
    applyFixtureEmission(parts, { on: true, color: '#ffffff', strength: 0.005, brightness: 1 });
    const before = isEmissiveGlowMesh(mesh);
    setFixtureGlowGain(material, 4);
    expect(isEmissiveGlowMesh(mesh)).toBe(before);
    setFixtureGlowGain(material, 1);
  });
});
