import { describe, expect, it } from 'vitest';
import { MeshPhysicalMaterial, MeshStandardMaterial, type Group, type Mesh } from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { ShaderLib } from 'three';
import { GLASS_FRESNEL_GLSL, isGlassMaterial, nameWords, patchGlassFresnelShader } from './glassMaterial';

describe('isGlassMaterial (task 57-B)', () => {
  it('detects transmission', () => {
    expect(isGlassMaterial(new MeshPhysicalMaterial({ transmission: 0.9 }))).toBe(true);
    expect(isGlassMaterial(new MeshPhysicalMaterial({ transmission: 0 }))).toBe(false);
  });

  it('detects see-through transparency, but not an opaque material marked transparent for fading', () => {
    expect(isGlassMaterial(new MeshStandardMaterial({ transparent: true, opacity: 0.35 }))).toBe(
      true,
    );
    expect(isGlassMaterial(new MeshStandardMaterial({ transparent: true, opacity: 1 }))).toBe(
      false,
    );
    expect(isGlassMaterial(new MeshStandardMaterial({ transparent: false, opacity: 0.35 }))).toBe(
      false,
    );
  });

  it('detects glass by material or mesh name', () => {
    expect(isGlassMaterial(new MeshStandardMaterial({ name: 'Glass' }))).toBe(true);
    expect(isGlassMaterial(new MeshStandardMaterial({ name: 'window_glazing' }))).toBe(true);
    expect(isGlassMaterial(new MeshStandardMaterial(), 'Pane_2')).toBe(true);
    expect(isGlassMaterial(new MeshStandardMaterial(), 'Upper Panes')).toBe(true);
    expect(isGlassMaterial(new MeshStandardMaterial({ name: 'Cam' }))).toBe(true);
    expect(isGlassMaterial(new MeshStandardMaterial({ name: 'kapi-cam' }))).toBe(true);
    expect(isGlassMaterial(undefined, 'GlassPane')).toBe(true);
  });

  it('does not take frames, panels or cameras for glass', () => {
    expect(isGlassMaterial(new MeshStandardMaterial({ name: 'Frame' }), 'Frame')).toBe(false);
    expect(isGlassMaterial(new MeshStandardMaterial({ name: 'DoorPanel' }), 'Panel')).toBe(false);
    expect(isGlassMaterial(new MeshStandardMaterial({ name: 'Camera' }), 'Camber')).toBe(false);
    expect(isGlassMaterial(null)).toBe(false);
  });

  it('splits camelCase names into words before matching', () => {
    expect(nameWords('WindowPane_02')).toEqual(['window', 'pane', '02']);
    expect(nameWords('KAPI CAMI')).toEqual(['kapi', 'cami']);
    expect(isGlassMaterial(undefined, 'WindowPane')).toBe(true);
    expect(isGlassMaterial(undefined, 'DoorCam')).toBe(true);
    expect(isGlassMaterial(undefined, 'Pane2')).toBe(true);
    expect(isGlassMaterial(new MeshStandardMaterial({ name: 'KapıCamı' }))).toBe(true);
    expect(isGlassMaterial(undefined, 'Campaign')).toBe(false);
    expect(isGlassMaterial(undefined, 'Paneling')).toBe(false);
  });

  it('errs toward opaque: a frame named after its glass is not glass, glass named after its frame is', () => {
    expect(isGlassMaterial(new MeshStandardMaterial(), 'Cam_Frame')).toBe(false);
    expect(isGlassMaterial(new MeshStandardMaterial(), 'GlassFrame')).toBe(false);
    expect(isGlassMaterial(new MeshStandardMaterial({ name: 'CamCerceve' }))).toBe(false);
    expect(isGlassMaterial(new MeshStandardMaterial(), 'Frame_Glass')).toBe(true);
    expect(isGlassMaterial(new MeshStandardMaterial(), 'FrameCam')).toBe(true);
    // A see-through material still counts whatever the frame-ish name.
    expect(
      isGlassMaterial(new MeshStandardMaterial({ transparent: true, opacity: 0.3 }), 'Cam_Frame'),
    ).toBe(true);
  });
});

/**
 * CV2-16g3a section 9.5: the curtain materials as the GLTFLoader builds them. A tul is `alphaMode: BLEND` with a base colour alpha of 0.85
 * and no transmission, so three marks it `transparent` at `opacity` 0.85 and `isGlassMaterial` counts it as glass (no sun shadow, which is
 * wanted for a sheer fabric). A fon is opaque with `KHR_materials_sheen`, so it stays a shadow caster.
 */
describe('isGlassMaterial on loaded curtain materials (CV2-16g3a)', () => {
  const gltf = {
    asset: { version: '2.0' },
    scene: 0,
    scenes: [{ nodes: [0, 1] }],
    nodes: [
      { mesh: 0, name: 'Tul' },
      { mesh: 1, name: 'Fon' },
    ],
    meshes: [
      { name: 'Tul', primitives: [{ attributes: { POSITION: 0 }, material: 0 }] },
      { name: 'Fon', primitives: [{ attributes: { POSITION: 0 }, material: 1 }] },
    ],
    materials: [
      {
        name: 'FabricTul',
        alphaMode: 'BLEND',
        doubleSided: true,
        pbrMetallicRoughness: {
          baseColorFactor: [0.93, 0.9, 0.82, 0.85],
          metallicFactor: 0,
          roughnessFactor: 0.9,
        },
      },
      {
        name: 'FabricFon',
        pbrMetallicRoughness: {
          baseColorFactor: [0.2, 0.25, 0.22, 1],
          metallicFactor: 0,
          roughnessFactor: 0.8,
        },
        extensions: {
          KHR_materials_sheen: { sheenColorFactor: [0.3, 0.4, 0.35], sheenRoughnessFactor: 0.7 },
        },
      },
    ],
    extensionsUsed: ['KHR_materials_sheen'],
    accessors: [
      {
        bufferView: 0,
        componentType: 5126,
        count: 3,
        type: 'VEC3',
        min: [0, 0, 0],
        max: [1, 1, 0],
      },
    ],
    bufferViews: [{ buffer: 0, byteLength: 36 }],
    buffers: [{ byteLength: 36 }],
  };
  /** A binary GLB (JSON chunk + one triangle in the BIN chunk), so the loader needs no network or DOM. */
  const glb = (): ArrayBuffer => {
    const enc = new TextEncoder();
    const json = enc.encode(JSON.stringify(gltf));
    const jsonPad = (4 - (json.length % 4)) % 4;
    const bin = new Uint8Array(new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]).buffer);
    const jsonLen = json.length + jsonPad;
    const total = 12 + 8 + jsonLen + 8 + bin.length;
    const out = new Uint8Array(total);
    const view = new DataView(out.buffer);
    out.set(enc.encode('glTF'), 0);
    view.setUint32(4, 2, true);
    view.setUint32(8, total, true);
    view.setUint32(12, jsonLen, true);
    out.set(enc.encode('JSON'), 16);
    out.set(json, 20);
    out.fill(0x20, 20 + json.length, 20 + jsonLen);
    const binAt = 20 + jsonLen;
    view.setUint32(binAt, bin.length, true);
    out.set([0x42, 0x49, 0x4e, 0x00], binAt + 4);
    out.set(bin, binAt + 8);
    return out.buffer;
  };
  const load = () =>
    new Promise<{ scene: Group }>((resolve, reject) =>
      new GLTFLoader().parse(glb(), '', resolve as never, reject),
    );

  it('counts a BLEND tul (alpha 0.85, no transmission) as glass and an opaque sheen fon as not glass', async () => {
    const { scene } = await load();
    const materials = new Map<string, MeshPhysicalMaterial>();
    scene.traverse((o) => {
      const mesh = o as Mesh;
      if (mesh.isMesh) materials.set(mesh.name, mesh.material as MeshPhysicalMaterial);
    });
    const tul = materials.get('Tul')!;
    const fon = materials.get('Fon')!;
    expect(tul.transparent).toBe(true);
    expect(tul.opacity).toBeCloseTo(0.85, 5);
    expect(tul.transmission ?? 0).toBe(0);
    expect(isGlassMaterial(tul, 'Tul')).toBe(true);
    expect(fon.transparent).toBe(false);
    expect(fon.sheen).toBeGreaterThan(0);
    expect(fon.transmission ?? 0).toBe(0);
    expect(isGlassMaterial(fon, 'Fon')).toBe(false);
    // the fabric material names themselves never read as glass
    expect(isGlassMaterial(new MeshStandardMaterial({ name: tul.name }))).toBe(false);
    expect(isGlassMaterial(new MeshStandardMaterial({ name: fon.name }))).toBe(false);
  });
});

describe('glass Fresnel patch (CV3-09r-7)', () => {
  it('splices the term before the opaque output of the standard program and declares its uniform', () => {
    const shader = { fragmentShader: ShaderLib.standard.fragmentShader };
    expect(patchGlassFresnelShader(shader)).toBe(true);
    expect(shader.fragmentShader.startsWith('uniform float glassEdgeGain;')).toBe(true);
    expect(shader.fragmentShader.indexOf(GLASS_FRESNEL_GLSL)).toBeLessThan(shader.fragmentShader.indexOf('#include <opaque_fragment>'));
    expect(shader.fragmentShader.indexOf('#include <lights_fragment_begin>')).toBeLessThan(shader.fragmentShader.indexOf(GLASS_FRESNEL_GLSL));
  });

  it('leaves a program without the anchor untouched', () => {
    const shader = { fragmentShader: 'void main() {}' };
    expect(patchGlassFresnelShader(shader)).toBe(false);
    expect(shader.fragmentShader).toBe('void main() {}');
  });
});
