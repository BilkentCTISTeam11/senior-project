/**
 * OC-21: a binary glTF made of boxes, with real buffers (positions and indices in the BIN chunk, the accessors' min and
 * max), so the thickness check can cast rays through it, `glbFacts` can measure it and gltf-transform can finish it.
 * Boxes are given in millimetres on the script's axes (X width, Y depth with the front -Y, Z up), as forma writes them.
 * No test framework is imported here.
 */
type Vec3 = [number, number, number];
/** OC-23: `top` gives the box's top face its own x and y range (a frustum: a flared or tapered part); left out, a box. */
export interface GlbBox { min: Vec3; max: Vec3; top?: { min: [number, number]; max: [number, number] } }
export interface GlbPart {
  name: string;
  material: string;
  boxes: GlbBox[];
}
export interface GlbMaterial { name: string; color?: [number, number, number]; metallic?: number; roughness?: number }

/** The 12 triangles of a box, outward. */
const FACES: readonly number[] = [0, 2, 1, 0, 3, 2, 4, 5, 6, 4, 6, 7, 0, 1, 5, 0, 5, 4, 1, 2, 6, 1, 6, 5, 2, 3, 7, 2, 7, 6, 3, 0, 4, 3, 4, 7];

/** A GLB of the parts (one node and one mesh each); `materials` give colours (linear), metallic and roughness by name. */
export function boxesGlb(parts: readonly GlbPart[], materials: readonly GlbMaterial[] = []): Buffer {
  const names = [...new Set(parts.map((part) => part.material))];
  const chunks: Buffer[] = [];
  let offset = 0;
  const views: { buffer: number; byteOffset: number; byteLength: number }[] = [];
  const accessors: Record<string, unknown>[] = [];
  const meshes: Record<string, unknown>[] = [];
  for (const part of parts) {
    const positions: number[] = [];
    const indices: number[] = [];
    for (const box of part.boxes) {
      const base = positions.length / 3;
      const [x0, y0, z0] = box.min, [x1, y1, z1] = box.max;
      const [u0, v0] = box.top?.min ?? [x0, y0], [u1, v1] = box.top?.max ?? [x1, y1];
      const corners: Vec3[] = [[x0, y0, z0], [x1, y0, z0], [x1, y1, z0], [x0, y1, z0], [u0, v0, z1], [u1, v0, z1], [u1, v1, z1], [u0, v1, z1]];
      // Script mm to glTF metres: x, z up as y, -y as z.
      for (const [x, y, z] of corners) positions.push(x / 1000, z / 1000, -y / 1000);
      for (const face of FACES) indices.push(base + face);
    }
    const pos = Buffer.from(new Float32Array(positions).buffer);
    const idx = Buffer.from(new Uint32Array(indices).buffer);
    const min = [0, 1, 2].map((axis) => Math.min(...positions.filter((_v, i) => i % 3 === axis)));
    const max = [0, 1, 2].map((axis) => Math.max(...positions.filter((_v, i) => i % 3 === axis)));
    // Float32 rounding: the accessor's bounds are the stored values.
    const f32 = (value: number) => new Float32Array([value])[0]!;
    views.push({ buffer: 0, byteOffset: offset, byteLength: pos.length });
    accessors.push({ bufferView: views.length - 1, componentType: 5126, count: positions.length / 3, type: 'VEC3', min: min.map(f32), max: max.map(f32) });
    chunks.push(pos);
    offset += pos.length;
    views.push({ buffer: 0, byteOffset: offset, byteLength: idx.length });
    accessors.push({ bufferView: views.length - 1, componentType: 5125, count: indices.length, type: 'SCALAR' });
    chunks.push(idx);
    offset += idx.length;
    meshes.push({ name: part.name, primitives: [{ attributes: { POSITION: accessors.length - 2 }, indices: accessors.length - 1, material: names.indexOf(part.material) }] });
  }
  const bin = Buffer.concat(chunks);
  const json = {
    asset: { version: '2.0' },
    scene: 0,
    scenes: [{ nodes: parts.map((_part, index) => index) }],
    nodes: parts.map((part, index) => ({ name: part.name, mesh: index })),
    meshes,
    materials: names.map((name) => {
      const given = materials.find((material) => material.name === name);
      return { name, pbrMetallicRoughness: { baseColorFactor: [...(given?.color ?? [0.5, 0.5, 0.5]), 1], metallicFactor: given?.metallic ?? 0, roughnessFactor: given?.roughness ?? 0.5 } };
    }),
    accessors,
    bufferViews: views,
    buffers: [{ byteLength: bin.length }],
  };
  let text = JSON.stringify(json);
  while (text.length % 4 !== 0) text += ' ';
  const jsonChunk = Buffer.from(text, 'utf8');
  const binChunk = Buffer.concat([bin, Buffer.alloc((4 - (bin.length % 4)) % 4)]);
  const header = Buffer.alloc(12);
  header.write('glTF', 0, 'latin1');
  header.writeUInt32LE(2, 4);
  header.writeUInt32LE(12 + 8 + jsonChunk.length + 8 + binChunk.length, 8);
  const jsonHead = Buffer.alloc(8);
  jsonHead.writeUInt32LE(jsonChunk.length, 0);
  jsonHead.writeUInt32LE(0x4e4f534a, 4);
  const binHead = Buffer.alloc(8);
  binHead.writeUInt32LE(binChunk.length, 0);
  binHead.writeUInt32LE(0x004e4942, 4);
  return Buffer.concat([header, jsonHead, jsonChunk, binHead, binChunk]);
}

/** The OC-21 coffee table (640 x 640 x 630 mm): a top part and a pedestal. `top` is the top part's boxes. */
export function coffeeTableGlb(top: GlbBox[], materials: readonly GlbMaterial[] = []): Buffer {
  return boxesGlb([
    { name: 'top', material: 'walnut', boxes: top },
    { name: 'pedestal', material: 'beige', boxes: [{ min: [-88, -88, 0], max: [88, 88, Math.min(...top.map((box) => box.min[2]))] }] },
  ], materials);
}
/** A solid top 114.4 mm high (the sc-2 run 8e4d). */
export const SOLID_TOP: GlbBox[] = [{ min: [-320, -320, 515.6], max: [320, 320, 630] }];
/** An open top: a 25 mm board over a 20 mm thick apron ring 60 mm high, one part (the F0 opusmed shape). */
export const OPEN_TOP: GlbBox[] = [
  { min: [-320, -320, 605], max: [320, 320, 630] },
  { min: [-320, -320, 545], max: [320, -300, 605] }, { min: [-320, 300, 545], max: [320, 320, 605] },
  { min: [-320, -300, 545], max: [-300, 300, 605] }, { min: [300, -300, 545], max: [320, 300, 605] },
];
