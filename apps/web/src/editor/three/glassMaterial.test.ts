import { describe, expect, it } from 'vitest';
import { MeshPhysicalMaterial, MeshStandardMaterial, type Group, type Mesh } from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { isGlassMaterial, nameWords } from './glassMaterial';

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
  const glb = () => {
    const json = Buffer.from(JSON.stringify(gltf));
    const jsonPadded = Buffer.concat([json, Buffer.alloc((4 - (json.length % 4)) % 4, 0x20)]);
    const bin = Buffer.from(new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]).buffer);
    const header = Buffer.alloc(12);
    header.write('glTF', 0, 'latin1');
    header.writeUInt32LE(2, 4);
    header.writeUInt32LE(12 + 8 + jsonPadded.length + 8 + bin.length, 8);
    const chunk = (type: string, body: Buffer) => {
      const head = Buffer.alloc(8);
      head.writeUInt32LE(body.length, 0);
      head.write(type, 4, 'latin1');
      return Buffer.concat([head, body]);
    };
    const all = Buffer.concat([header, chunk('JSON', jsonPadded), chunk('BIN\0', bin)]);
    return all.buffer.slice(all.byteOffset, all.byteOffset + all.length);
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
