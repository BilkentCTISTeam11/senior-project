/**
 * A tiny GLB writer for the layered-curtain e2e: a pleated curtain panel (origin bottom-centre, z-centred on the rod line, like a G3a pair)
 * with one material, so the real editor loads a real GLB without a catalogue. Test only.
 */
export interface CurtainGlbOptions {
  width: number;
  height: number;
  /** Peak-to-peak fold depth (metres). */
  depth: number;
  folds: number;
  color: [number, number, number];
  /** 1 = opaque; below 1 the material is BLEND (a tül). */
  alpha: number;
}

export function curtainGlb(o: CurtainGlbOptions): Buffer {
  // Like the frozen G3a pairs: ONE mesh whose geometry is two overlapping panels (two connected components), so the editor's load-time panel split
  // (CV2-21d) has something to cut. Panel 0 spans [-w/2, +1.5 cm], panel 1 [-1.5 cm, +w/2].
  const nx = 36;
  const ny = 2;
  const overlap = 0.03;
  const positions: number[] = [];
  const normals: number[] = [];
  const indices: number[] = [];
  const ranges: [number, number][] = [[-o.width / 2, overlap / 2], [-overlap / 2, o.width / 2]];
  for (const [x0, x1] of ranges) {
    const base = positions.length / 3;
    for (let j = 0; j <= ny; j++)
      for (let i = 0; i <= nx; i++) {
        const x = x0 + ((x1 - x0) * i) / nx;
        const phase = ((x + o.width / 2) / o.width) * o.folds * Math.PI * 2;
        positions.push(x, (j / ny) * o.height, (o.depth / 2) * Math.sin(phase));
        const slope = (o.depth / 2) * Math.cos(phase) * ((o.folds * Math.PI * 2) / o.width);
        const len = Math.hypot(slope, 1);
        normals.push(-slope / len, 0, 1 / len);
      }
    for (let j = 0; j < ny; j++)
      for (let i = 0; i < nx; i++) {
        const a = base + j * (nx + 1) + i;
        const b = a + 1;
        const c = a + nx + 1;
        const d = c + 1;
        indices.push(a, b, c, b, d, c);
      }
  }
  const pos = Buffer.from(new Float32Array(positions).buffer);
  const nor = Buffer.from(new Float32Array(normals).buffer);
  const idx = Buffer.from(new Uint16Array(indices).buffer);
  const pad = (b: Buffer, byte: number) => Buffer.concat([b, Buffer.alloc((4 - (b.length % 4)) % 4, byte)]);
  const bin = Buffer.concat([pad(pos, 0), pad(nor, 0), pad(idx, 0)]);
  const xs = positions.filter((_, k) => k % 3 === 0);
  const zs = positions.filter((_, k) => k % 3 === 2);
  const json = {
    asset: { version: '2.0' },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [{ mesh: 0, name: 'curtain' }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0, NORMAL: 1 }, indices: 2, material: 0 }] }],
    materials: [
      {
        pbrMetallicRoughness: { baseColorFactor: [...o.color, o.alpha], metallicFactor: 0, roughnessFactor: 0.95 },
        alphaMode: o.alpha < 1 ? 'BLEND' : 'OPAQUE',
        doubleSided: true,
      },
    ],
    accessors: [
      { bufferView: 0, componentType: 5126, count: positions.length / 3, type: 'VEC3', min: [Math.min(...xs), 0, Math.min(...zs)], max: [Math.max(...xs), o.height, Math.max(...zs)] },
      { bufferView: 1, componentType: 5126, count: normals.length / 3, type: 'VEC3' },
      { bufferView: 2, componentType: 5123, count: indices.length, type: 'SCALAR' },
    ],
    bufferViews: [
      { buffer: 0, byteOffset: 0, byteLength: pos.length },
      { buffer: 0, byteOffset: pad(pos, 0).length, byteLength: nor.length },
      { buffer: 0, byteOffset: pad(pos, 0).length + pad(nor, 0).length, byteLength: idx.length },
    ],
    buffers: [{ byteLength: bin.length }],
  };
  const jsonChunk = pad(Buffer.from(JSON.stringify(json)), 0x20);
  const header = Buffer.alloc(12);
  header.write('glTF', 0, 'ascii');
  header.writeUInt32LE(2, 4);
  header.writeUInt32LE(12 + 8 + jsonChunk.length + 8 + bin.length, 8);
  const chunk = (type: string, body: Buffer) => {
    const h = Buffer.alloc(8);
    h.writeUInt32LE(body.length, 0);
    h.write(type, 4, 'ascii');
    return Buffer.concat([h, body]);
  };
  return Buffer.concat([header, chunk('JSON', jsonChunk), chunk('BIN\0', bin)]);
}
