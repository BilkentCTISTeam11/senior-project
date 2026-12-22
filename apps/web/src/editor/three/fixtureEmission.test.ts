import { describe, expect, it } from 'vitest';
import { BoxGeometry, Group, Mesh, MeshStandardMaterial, Texture } from 'three';
import {
  applyFixtureEmission,
  applyFixtureGlowGain,
  fixtureGlowBase,
  lampGlowShown,
  prepareFixturePart,
  setFixtureGlowGain,
  writeLampGlow,
  type FixturePart,
} from './fixtureEmission';

/**
 * S7-07d: the lamp-glow registry, `emissiveIntensity = shown ? base · gain : 0`, on plain materials. Before a bake is applied
 * (`shown` false) a switched-on lamp looks exactly like the same lamp switched off; the base is recorded whatever the gate.
 */
const on = (strength = 0.6) => ({ on: true, color: '#ffd9a0', strength, brightness: 1 });
const off = { on: false, color: '#ffd9a0', strength: 0.6, brightness: 1 };

function lamp(): { parts: FixturePart[]; glow: MeshStandardMaterial; authored: MeshStandardMaterial; mapped: MeshStandardMaterial; inert: MeshStandardMaterial; meshes: Mesh[] } {
  const glow = new MeshStandardMaterial({ color: '#ffffff', emissive: '#ffffff' });
  const authored = new MeshStandardMaterial({ color: '#ffffff', emissive: '#ffeecc', emissiveIntensity: 2.5 });
  const mapped = new MeshStandardMaterial({ color: '#ffffff', map: new Texture() });
  const meshes = [glow, authored, mapped].map((m) => new Mesh(new BoxGeometry(0.1, 0.1, 0.1), m));
  meshes.forEach((mesh) => (mesh.castShadow = true));
  const parts = [
    prepareFixturePart(meshes[0]!, glow, { isGlow: true, modelHasGlow: false }),
    prepareFixturePart(meshes[1]!, authored, { isGlow: false, modelHasGlow: false }),
    prepareFixturePart(meshes[2]!, mapped, { isGlow: false, modelHasGlow: false }),
  ];
  // A non-Glow part of a model that has a Glow mesh: never touched.
  const inert = new MeshStandardMaterial({ color: '#333333', emissiveIntensity: 1 });
  parts.push(prepareFixturePart(new Mesh(new BoxGeometry(), inert), inert, { isGlow: false, modelHasGlow: true }));
  return { parts, glow, authored, mapped, inert, meshes };
}

describe('S7-07d: the lamp-glow gate in the registry', () => {
  it('on with the gate closed: every glow part shows 0 and keeps its ungated base (Glow 1, authored, map strength)', () => {
    const l = lamp();
    applyFixtureEmission(l.parts, on(), false);
    expect([l.glow, l.authored, l.mapped].map((m) => m.emissiveIntensity)).toEqual([0, 0, 0]);
    expect([l.glow, l.authored, l.mapped].map((m) => fixtureGlowBase(m))).toEqual([1, 2.5, 0.6]);
    expect(lampGlowShown(l.mapped)).toBe(false);
    applyFixtureEmission(l.parts, on(), true);
    expect([l.glow, l.authored, l.mapped].map((m) => m.emissiveIntensity)).toEqual([1, 2.5, 0.6]);
    expect(lampGlowShown(l.mapped)).toBe(true);
  });

  it('a plain on lamp has exactly the material state of the same lamp switched off (colour, map, emissive tint, intensity)', () => {
    const a = lamp();
    const b = lamp();
    applyFixtureEmission(a.parts, on(), false);
    applyFixtureEmission(b.parts, off, false);
    for (const key of ['glow', 'authored', 'mapped'] as const) {
      expect(a[key].emissiveIntensity).toBe(b[key].emissiveIntensity);
      expect(a[key].emissive.getHex()).toBe(b[key].emissive.getHex());
      expect(a[key].color.getHex()).toBe(b[key].color.getHex());
      expect(Boolean(a[key].emissiveMap)).toBe(Boolean(b[key].emissiveMap));
    }
  });

  it('off is 0 with base 0 whatever the gate; the inert part is never touched', () => {
    const l = lamp();
    applyFixtureEmission(l.parts, off, true);
    expect([l.glow, l.authored, l.mapped].map((m) => m.emissiveIntensity)).toEqual([0, 0, 0]);
    expect([l.glow, l.authored, l.mapped].map((m) => fixtureGlowBase(m))).toEqual([0, 0, 0]);
    expect(l.inert.emissiveIntensity).toBe(1);
    expect(fixtureGlowBase(l.inert)).toBeUndefined();
  });

  it('a gain set while the gate is closed is kept and shows when it opens; the gate never touches the base', () => {
    const l = lamp();
    applyFixtureEmission(l.parts, on(0.5), false);
    expect(setFixtureGlowGain(l.mapped, 3)).toBe(true);
    expect(l.mapped.emissiveIntensity).toBe(0);
    expect(fixtureGlowBase(l.mapped)).toBe(0.5);
    applyFixtureEmission(l.parts, on(0.5), true);
    expect(l.mapped.emissiveIntensity).toBeCloseTo(1.5, 12);
    applyFixtureEmission(l.parts, on(0.5), false);
    expect(l.mapped.emissiveIntensity).toBe(0);
    expect(fixtureGlowBase(l.mapped)).toBe(0.5);
  });

  it('a non-gainable entry (an LED strip) ignores the baked-camera gain: setFixtureGlowGain is false, applyFixtureGlowGain skips it', () => {
    const strip = new MeshStandardMaterial({ color: '#fff6e6', emissive: '#ffe0b0' });
    writeLampGlow(strip, 2.2, true, { gainable: false });
    expect(setFixtureGlowGain(strip, 4)).toBe(false);
    expect(strip.emissiveIntensity).toBe(2.2);
    const root = new Group();
    root.add(new Mesh(new BoxGeometry(), strip));
    const l = lamp();
    applyFixtureEmission(l.parts, on(), true);
    l.meshes.forEach((mesh) => root.add(mesh));
    expect(applyFixtureGlowGain(root, 2)).toBe(3);
    expect(strip.emissiveIntensity).toBe(2.2);
    writeLampGlow(strip, 2.2, false, { gainable: false });
    expect(strip.emissiveIntensity).toBe(0);
    expect(fixtureGlowBase(strip)).toBe(2.2);
  });

  it('D4: applyFixtureEmission never touches castShadow (on, off, gate closed or open)', () => {
    const l = lamp();
    l.meshes[1]!.castShadow = false; // e.g. glass: whatever the clone set stays
    for (const [emission, shown] of [[on(), false], [on(), true], [off, false], [off, true]] as const) {
      applyFixtureEmission(l.parts, emission, shown);
      expect(l.meshes.map((mesh) => mesh.castShadow)).toEqual([true, false, true]);
    }
  });
});
