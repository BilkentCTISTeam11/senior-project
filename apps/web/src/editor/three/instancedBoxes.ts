/**
 * CV3-09 §7.5 — instanced unit shapes with a per-instance matrix and a palette colour: the draw behind the storage fill (books,
 * stacks, garments), written so slat panels (the next track) can reuse it. One `InstancedMesh` is one draw call however many
 * instances it shows; `count` is set (not hidden per instance), so a hidden zone costs nothing.
 */
import { Color, InstancedBufferAttribute, InstancedMesh, MeshStandardMaterial, type BufferGeometry, type Texture } from 'three';
import { CABINET_FINISH_LOOKS } from '../materials';
import { cabinetEnvStrength } from './cabinetMaterials';

/**
 * The fill palette, indexed by the fill's `tint` (engine `FILL_PALETTE_SIZE` entries): 0..15 the muted general tints (linen, boxes,
 * folded stacks); CV3-09r-8: 16..25 book spines (deeper, more saturated, so a shelf reads as books), 26..28 hangers (wood, black,
 * white), 29..33 deep garment colours (navy, charcoal, denim, white shirt, black). Flat colours on one material: no texture.
 */
export const FILL_PALETTE: readonly string[] = [
  '#b7a58c', '#8f9a8a', '#a3836b', '#7d8b99', '#c4b8a4', '#8a7466', '#9aa5a0', '#b98f7e',
  '#6f7d73', '#c9c0b0', '#7a6a5d', '#a9b2b8', '#d1b89a', '#6d7a86', '#b3a08f', '#968b7d',
  // Spines.
  '#7b2d2a', '#24375a', '#2f4f3a', '#c09a3e', '#5e2436', '#2d6466', '#e4dac3', '#3a3b3e', '#b4683a', '#5b6f8f',
  // Hangers.
  '#9c7550', '#26262a', '#ecebe7',
  // Deep garments.
  '#27324a', '#45474b', '#4c6584', '#f1efe9', '#1e1e21',
];
const PALETTE_RGB = FILL_PALETTE.map((hex) => {
  const c = new Color(hex);
  return [c.r, c.g, c.b] as const;
});

/** CV3-09r review: the albedo the environment strength is cut by for the fill (a mid value: deep spines and garments next to linen). */
export const FILL_ENV_ALBEDO = 0.3;

/**
 * One material per kind and item: item fade writes the opacity of every material it finds, so none may be shared. With the shared
 * room `environment` the fill is lit like a matte cabinet surface (09r-1), so books and garments next to the env-lit carcass do not
 * fall to black in a room without a window; the env map and program stay shared, the strength follows day and night through
 * `useCabinetEnvIntensity`, and the Render view drops the env map (`renderOriginal`) like on the cabinet materials.
 */
export function createFillMaterial(environment: Texture | null = null): MeshStandardMaterial {
  const material = new MeshStandardMaterial({ color: '#ffffff', roughness: 0.9, metalness: 0 });
  if (environment) {
    const look = CABINET_FINISH_LOOKS.matte;
    const data = material.userData as Record<string, unknown>;
    data.renderOriginal = { metalness: material.metalness, envMapIntensity: material.envMapIntensity };
    data.cabinetEnvIntensity = look.envIntensity;
    data.cabinetAlbedo = FILL_ENV_ALBEDO;
    material.envMap = environment;
    material.envMapIntensity = cabinetEnvStrength(look.envIntensity, FILL_ENV_ALBEDO, 'SUN');
  }
  return material;
}

/** An instanced mesh for `capacity` instances, none shown yet. It never takes a ray (the fill is not selectable) and is not culled by its unit bounds. */
export function createInstancedBoxes(geometry: BufferGeometry, material: MeshStandardMaterial, capacity: number, name: string): InstancedMesh {
  const mesh = new InstancedMesh(geometry, material, Math.max(1, capacity));
  mesh.name = name;
  mesh.count = 0;
  mesh.instanceColor = new InstancedBufferAttribute(new Float32Array(Math.max(1, capacity) * 3), 3);
  mesh.frustumCulled = false;
  mesh.raycast = () => undefined;
  mesh.castShadow = false;
  mesh.receiveShadow = false;
  return mesh;
}

/** Writes the shown instances of one mesh in order: `push` ... `push`, then `end` sets `count` and flags the buffers. */
export class InstanceWriter {
  private n = 0;
  constructor(private readonly mesh: InstancedMesh) {}

  /** `matrices` holds 16 floats per instance; `dz` shifts the instance along Z (a drawer pulled out). */
  push(matrices: Float32Array, index: number, tint: number, dz = 0): void {
    const target = this.mesh.instanceMatrix.array as Float32Array;
    const at = this.n * 16;
    for (let k = 0; k < 16; k++) target[at + k] = matrices[index * 16 + k]!;
    target[at + 14] = target[at + 14]! + dz;
    const rgb = PALETTE_RGB[tint % PALETTE_RGB.length]!;
    const colours = this.mesh.instanceColor!.array as Float32Array;
    colours[this.n * 3] = rgb[0];
    colours[this.n * 3 + 1] = rgb[1];
    colours[this.n * 3 + 2] = rgb[2];
    this.n++;
  }

  end(): number {
    const shown = this.n;
    this.mesh.count = shown;
    this.mesh.instanceMatrix.needsUpdate = true;
    this.mesh.instanceColor!.needsUpdate = true;
    this.n = 0;
    return shown;
  }
}
