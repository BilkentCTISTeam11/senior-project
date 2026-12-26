/** GENEL-27: what a model file declares must fit what it holds, and has an upper bound, before the library reads it. */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Document } from '@gltf-transform/core';
import { EXTMeshoptCompression } from '@gltf-transform/extensions';
import sharp from 'sharp';
import { beforeAll, describe, expect, it, vi } from 'vitest';

vi.mock('./config.js', () => ({ config: { BLENDER_MODE: 'off', WORKER_TMP_DIR: '/tmp' } }));
import { gltfJsonToGlb } from './convert.js';
import { buildParametricBox, inspectGlb, normalizeGlb, readGlb, writeGlb } from './glb.js';

type Json = Record<string, unknown>;
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- the tests bend the JSON in ways its type does not allow
type Loose = { [key: string]: any };
const FLOAT = 5126, U16 = 5123;

/** A GLB from its JSON and its binary chunk, exactly as given. */
function rawGlb(json: Json | string, bin: Buffer = Buffer.alloc(0)): Buffer {
  const text = Buffer.from(typeof json === 'string' ? json : JSON.stringify(json));
  const body = Buffer.concat([text, Buffer.alloc((4 - (text.length % 4)) % 4, 0x20)]);
  const data = Buffer.concat([bin, Buffer.alloc((4 - (bin.length % 4)) % 4)]);
  const u32 = (...values: number[]) => Buffer.from(new Uint32Array(values).buffer);
  const chunks = Buffer.concat([u32(body.length, 0x4e4f534a), body, ...(data.length ? [u32(data.length, 0x004e4942), data] : [])]);
  return Buffer.concat([u32(0x46546c67, 2, 12 + chunks.length), chunks]);
}
/** One mesh of `count` vertices whose positions are all in the file; `change` edits the JSON. */
function model(count = 3, change: (json: Loose) => void = () => {}): Buffer {
  const bytes = count * 12;
  const json = {
    asset: { version: '2.0' }, scene: 0, scenes: [{ nodes: [0] }], nodes: [{ mesh: 0 }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }],
    buffers: [{ byteLength: bytes }], bufferViews: [{ buffer: 0, byteLength: bytes }],
    accessors: [{ bufferView: 0, componentType: FLOAT, count, type: 'VEC3' }] as Json[],
  };
  change(json);
  const positions = new Float32Array(count * 3);
  for (let i = 0; i < positions.length; i++) positions[i] = (i * 7) % 11;
  return rawGlb(json, Buffer.from(positions.buffer));
}
const many = <T>(n: number, make: (i: number) => T): T[] => Array.from({ length: n }, (_, i) => make(i));

describe('declared counts must fit the data', () => {
  it.each<[string, Buffer]>([
    ['an accessor longer than its buffer view', model(3, (j) => { j.accessors[0].count = 4; })],
    ['an interleaved accessor longer than its buffer view', model(4, (j) => { j.bufferViews[0].byteStride = 24; })],
    ['an accessor that starts too late', model(3, (j) => { j.accessors[0].byteOffset = 4; })],
    ['a buffer view longer than the binary chunk', model(3, (j) => { j.buffers[0].byteLength = 4800; j.bufferViews[0].byteLength = 4800; j.accessors[0].count = 400; })],
    ['a buffer view of a buffer that is not there', model(3, (j) => { j.bufferViews[0].buffer = 1; })],
    ['more sparse values than their buffer view holds', model(3, (j) => {
      j.accessors[0].sparse = { count: 3, indices: { bufferView: 0, componentType: U16 }, values: { bufferView: 0, byteOffset: 12 } };
    })],
    ['more sparse values than elements', model(3, (j) => {
      j.accessors[0].sparse = { count: 4, indices: { bufferView: 0, componentType: U16 }, values: { bufferView: 0 } };
    })],
    ['a count that is no number of elements', model(3, (j) => { j.accessors[0].count = -1; })],
    ['a mesh whose positions are nowhere in the file', model(3, (j) => { delete j.accessors[0].bufferView; })],
    ['an unknown element type', model(3, (j) => { j.accessors[0].type = 'VEC9'; })],
    ['an image past the end of the file', model(3, (j) => { j.bufferViews.push({ buffer: 0, byteOffset: 36, byteLength: 64 }); j.images = [{ bufferView: 1, mimeType: 'image/png' }]; })],
  ])('refuses %s', async (_name, file) => {
    await expect(readGlb(file)).rejects.toMatchObject({ code: 'GLB_DATA_MISMATCH' });
  });
});

describe('what a file may declare has an upper bound', () => {
  let solid: Buffer;
  beforeAll(async () => {
    solid = await sharp({ create: { width: 9000, height: 9000, channels: 3, background: '#888' } }).png({ compressionLevel: 9 }).toBuffer();
  }, 30_000);

  it.each<[string, () => Buffer]>([
    ['elements without data', () => model(3, (j) => { delete j.accessors[0].bufferView; j.accessors[0].count = 20_000_000; })],
    ['elements with only sparse data', () => model(3, (j) => {
      delete j.accessors[0].bufferView; j.accessors[0].count = 20_000_000;
      j.accessors[0].sparse = { count: 1, indices: { bufferView: 0, componentType: U16 }, values: { bufferView: 0 } };
    })],
    ['decompressed data', () => model(3, (j) => {
      j.extensionsUsed = ['EXT_meshopt_compression'];
      j.bufferViews[0] = { buffer: 0, byteLength: 240_000_000, extensions: { EXT_meshopt_compression: { buffer: 0, byteLength: 36, byteStride: 12, count: 20_000_000, mode: 'ATTRIBUTES' } } };
    })],
    ['many accessors over one buffer view', () => model(100_000, (j) => {
      j.accessors = many(200, () => j.accessors[0]);
      j.meshes[0].primitives = many(200, (i) => ({ mode: 0, attributes: { [`_A${i}`]: i } }));
    })],
    ['many primitives over one accessor', () => model(100_000, (j) => { j.meshes[0].primitives = many(200, () => ({ attributes: { POSITION: 0 } })); })],
    ['many nodes that draw one mesh', () => model(100_000, (j) => { j.nodes = many(200, () => ({ mesh: 0 })); j.scenes[0].nodes = many(200, (i) => i); })],
    ['many images over one buffer view', () => model(100_000, (j) => { j.images = many(200, () => ({ bufferView: 0, mimeType: 'image/png' })); })],
    ['nodes', () => model(3, (j) => { j.nodes = many(20_001, () => ({})); j.scenes[0].nodes = []; })],
    ['the depth of the node tree', () => model(3, (j) => { j.nodes = many(2_000, (i) => (i < 1_999 ? { children: [i + 1] } : { mesh: 0 })); })],
    ['a node that is its own ancestor', () => model(3, (j) => { j.nodes = [{ mesh: 0, children: [1] }, { children: [2] }, { children: [1] }]; })],
    ['JSON values', () => rawGlb(`{"asset":{"version":"2.0"},"extras":[${'{},'.repeat(600_000)}0]}`)],
    ['nested JSON', () => rawGlb(`{"asset":{"version":"2.0"},"extras":${'['.repeat(5_000)}${']'.repeat(5_000)}}`)],
  ])('bounds %s', async (_name, file) => {
    await expect(readGlb(file())).rejects.toMatchObject({ code: 'GLB_TOO_COMPLEX' });
  }, 20_000);

  it('bounds the pixels of all textures together, by the size the images state', async () => {
    const file = rawGlb({ asset: { version: '2.0' }, buffers: [{ byteLength: solid.length }], bufferViews: [{ buffer: 0, byteLength: solid.length }],
      images: many(4, () => ({ bufferView: 0, mimeType: 'image/png' })) }, solid);
    const doc = await readGlb(file);
    await expect(normalizeGlb(doc)).rejects.toMatchObject({ code: 'TEXTURE_OVER_BUDGET' });
  }, 20_000);

  it('holds for a .gltf file too', async () => {
    const json = { asset: { version: '2.0' }, accessors: [{ componentType: FLOAT, count: 20_000_000, type: 'VEC3' }] };
    await expect(gltfJsonToGlb(Buffer.from(JSON.stringify(json)))).rejects.toMatchObject({ code: 'GLB_TOO_COMPLEX' });
  });
});

describe('legal files still read', () => {
  /** A flat grid: it compresses far below the size of its data. */
  function grid(side: number, meshopt: boolean): Document {
    const doc = new Document(), buffer = doc.createBuffer();
    const positions = new Float32Array(side * side * 3), indices: number[] = [];
    for (let y = 0; y < side; y++) for (let x = 0; x < side; x++) {
      positions.set([x, 0, y], (y * side + x) * 3);
      if (x + 1 < side && y + 1 < side) { const a = y * side + x; indices.push(a, a + side, a + 1, a + 1, a + side, a + side + 1); }
    }
    const prim = doc.createPrimitive()
      .setAttribute('POSITION', doc.createAccessor().setType('VEC3').setArray(positions).setBuffer(buffer))
      .setAttribute('TEXCOORD_0', doc.createAccessor().setType('VEC2').setArray(new Float32Array(side * side * 2)).setBuffer(buffer))
      .setIndices(doc.createAccessor().setType('SCALAR').setArray(new Uint32Array(indices)).setBuffer(buffer));
    const scene = doc.createScene().addChild(doc.createNode().setMesh(doc.createMesh().addPrimitive(prim)));
    doc.getRoot().setDefaultScene(scene);
    if (meshopt) doc.createExtension(EXTMeshoptCompression).setRequired(true);
    return doc;
  }

  it('plain, interleaved and compressed, also far over the triangle limit', async () => {
    const plain = await writeGlb(grid(600, false)), compressed = await writeGlb(grid(600, true));
    expect(compressed.length).toBeLessThan(plain.length / 5);
    for (const file of [plain, compressed]) expect((await inspectGlb(await readGlb(file))).triangleCount).toBe(2 * 599 * 599);
  });

  it('sparse data, with and without a base', async () => {
    const values = Buffer.concat([Buffer.from(new Uint16Array([1, 0]).buffer), Buffer.from(new Float32Array([5, 6, 7]).buffer)]);
    const sparse = { count: 1, indices: { bufferView: 0, componentType: U16 }, values: { bufferView: 0, byteOffset: 4 } };
    const doc = await readGlb(rawGlb({ asset: { version: '2.0' }, buffers: [{ byteLength: 16 }], bufferViews: [{ buffer: 0, byteLength: 16 }],
      accessors: [{ componentType: FLOAT, count: 2, type: 'VEC3', sparse }, { componentType: FLOAT, count: 2, type: 'VEC3' }] }, values));
    expect(doc.getRoot().listAccessors().map((a) => Array.from(a.getArray()!))).toEqual([[0, 0, 0, 5, 6, 7], [0, 0, 0, 0, 0, 0]]);
  });

  it('one vertex list shared by many indexed parts', async () => {
    const json = (j: Loose) => {
      j.bufferViews.push({ buffer: 0, byteLength: 6 });
      j.accessors.push({ bufferView: 1, componentType: U16, count: 3, type: 'SCALAR' });
      j.meshes[0].primitives = many(40, () => ({ attributes: { POSITION: 0 }, indices: 1 }));
    };
    expect((await inspectGlb(await readGlb(model(100_000, json)))).triangleCount).toBe(40);
  });

  it('a .gltf with its data inside', async () => {
    const uri = `data:application/octet-stream;base64,${Buffer.from(new Float32Array(9).buffer).toString('base64')}`;
    const json = { asset: { version: '2.0' }, buffers: [{ byteLength: 36, uri }], bufferViews: [{ buffer: 0, byteLength: 36 }],
      accessors: [{ bufferView: 0, componentType: FLOAT, count: 3, type: 'VEC3' }], meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }], nodes: [{ mesh: 0 }], scenes: [{ nodes: [0] }] };
    const glb = await gltfJsonToGlb(Buffer.from(JSON.stringify(json)));
    expect((await inspectGlb(await readGlb(glb))).triangleCount).toBe(1);
  });

  it('the placeholder and every model of the seed', async () => {
    await readGlb(await buildParametricBox({ width: 1, depth: 1, height: 1 }));
    const seed = fileURLToPath(new URL('../../../seed', import.meta.url));
    const files = readdirSync(seed, { recursive: true, encoding: 'utf8' }).filter((f) => f.endsWith('.glb'));
    expect(files.length).toBeGreaterThan(50);
    for (const file of files) await readGlb(readFileSync(join(seed, file)));
  }, 30_000);
});
