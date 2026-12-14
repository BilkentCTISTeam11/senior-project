import { describe, expect, it } from 'vitest';
import { BoxGeometry, Group, Mesh, MeshBasicMaterial, MeshStandardMaterial, PlaneGeometry, Texture } from 'three';
import { GATED_GLOW_TAG } from '../render/renderTags';
import { createLedMaterial, setLedOn } from '../three/ledLook';
import { applyFixtureEmission, prepareFixturePart, setFixtureGlowGain } from '../three/fixtureEmission';
import { collectProbeTargets } from './applyBakedLightmaps';
import { collectBakeReceivers, isEmissiveGlowMesh } from './bakeReceivers';

// S7-07a review finding 5: the baked camera's glow gain must not change which live meshes count as glow (and lose their
// lightmap) when the binder re-collects receivers.
describe('isEmissiveGlowMesh under the baked-camera glow gain', () => {
  it('classifies a fixture body by its unscaled glow, whatever the gain', () => {
    const material = new MeshStandardMaterial({ color: '#ffffff', map: new Texture() });
    const mesh = new Mesh(new BoxGeometry(0.1, 0.1, 0.1), material);
    const parts = [prepareFixturePart(mesh, material, { isGlow: false, modelHasGlow: false })];
    applyFixtureEmission(parts, { on: true, color: '#ffffff', strength: 0.005, brightness: 1 }, true);
    const before = isEmissiveGlowMesh(mesh);
    setFixtureGlowGain(material, 4);
    expect(isEmissiveGlowMesh(mesh)).toBe(before);
    setFixtureGlowGain(material, 1);
  });
});

// S7-07d: lighting is shown only in the bake, so before one is applied a lit lamp's live glow is gated to 0. The bake binding syncs
// BEFORE `setLightmapApplied(true)` opens the gate: classification must read the ungated base, or a lit lamp would become a receiver.
describe('S7-07d: emitter classification with the lamp-glow gate closed', () => {
  const lampGroup = () => {
    const group = new Group();
    group.name = 'placed-item-lamp';
    const map = new Texture();
    const body = new Mesh(new BoxGeometry(0.2, 0.2, 0.2), new MeshStandardMaterial({ color: '#ffffff', map }));
    body.name = 'Body';
    const authored = new Mesh(new BoxGeometry(0.1, 0.1, 0.1), new MeshStandardMaterial({ color: '#ffffff', emissive: '#ffeecc', emissiveIntensity: 2 }));
    authored.name = 'Bulb';
    const plain = new Mesh(new BoxGeometry(0.1, 0.1, 0.1), new MeshStandardMaterial({ color: '#777777' }));
    plain.name = 'Stand';
    // The flush disc (always mounted; on: in the render scene, `gatedGlow`, colour write follows the gate).
    const disc = new Mesh(new PlaneGeometry(0.1, 0.1), new MeshBasicMaterial({ colorWrite: false }));
    disc.name = 'fixture-disc';
    disc.userData = GATED_GLOW_TAG;
    group.add(body, authored, plain, disc);
    const parts = [
      prepareFixturePart(body, body.material, { isGlow: false, modelHasGlow: false }),
      prepareFixturePart(authored, authored.material, { isGlow: false, modelHasGlow: false }),
    ];
    return { group, body, authored, plain, disc, parts };
  };
  const emission = (on: boolean) => ({ on, color: '#ffffff', strength: 0.6, brightness: 1 });

  it('an on map-glow and an on authored part are glow with the gate closed (live intensity 0); off they are not', () => {
    const lamp = lampGroup();
    applyFixtureEmission(lamp.parts, emission(true), false);
    expect(lamp.body.material.emissiveIntensity).toBe(0);
    expect(lamp.authored.material.emissiveIntensity).toBe(0);
    expect(isEmissiveGlowMesh(lamp.body)).toBe(true);
    expect(isEmissiveGlowMesh(lamp.authored)).toBe(true);
    applyFixtureEmission(lamp.parts, emission(false), false);
    expect(isEmissiveGlowMesh(lamp.body)).toBe(false);
    expect(isEmissiveGlowMesh(lamp.authored)).toBe(false);
  });

  it('a storage hidden-LED strip (untagged) switched on is glow with the gate closed; switched off it is not', () => {
    const led = createLedMaterial();
    const strip = new Mesh(new BoxGeometry(0.5, 0.01, 0.02), led);
    setLedOn(led, true, false);
    expect(led.emissiveIntensity).toBe(0);
    expect(isEmissiveGlowMesh(strip)).toBe(true);
    setLedOn(led, false, false);
    expect(isEmissiveGlowMesh(strip)).toBe(false);
  });

  it('receivers, their keys (disc included in the index) and the probe targets are identical with the gate closed and open', () => {
    const lamp = lampGroup();
    const root = new Group();
    root.add(lamp.group);
    const snapshot = () => {
      const { shellMeshes, itemMeshes } = collectBakeReceivers(root);
      const receivers = [...shellMeshes, ...itemMeshes];
      return {
        keys: receivers.map((r) => `${r.key}=${r.mesh.name}`),
        probe: [...collectProbeTargets(root, receivers, undefined).keys()].map((m) => m.uuid),
      };
    };
    applyFixtureEmission(lamp.parts, emission(true), false);
    const closed = snapshot();
    // The lamp's own glowing parts are never receivers or probe targets, gate closed or not.
    expect(closed.keys.some((k) => k.endsWith('=Body') || k.endsWith('=Bulb'))).toBe(false);
    expect(closed.keys.some((k) => k.endsWith('=Stand'))).toBe(true);
    expect(closed.probe).not.toContain(lamp.body.material.uuid);
    expect(closed.probe).not.toContain(lamp.authored.material.uuid);
    applyFixtureEmission(lamp.parts, emission(true), true);
    (lamp.disc.material as MeshBasicMaterial).colorWrite = true;
    expect(snapshot()).toEqual(closed);
  });
});
