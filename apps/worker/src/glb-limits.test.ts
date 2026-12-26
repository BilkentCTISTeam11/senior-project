/** GENEL-27: what a model file declares must fit what it holds, and has an upper bound. */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Document } from '@gltf-transform/core';
import { EXTMeshoptCompression } from '@gltf-transform/extensions';
import { describe, expect, it } from 'vitest';
import { buildParametricBox, computeBounds, inspectGlb, readGlb, writeGlb } from './glb.js';
import { gltfJsonToGlb } from './model-convert.js';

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
    ['an unknown element type', model(3, (j) => { j.accessors[0].type = 'VEC9'; })],
    ['an element type that is only the name of an object member', model(3, (j) => { delete j.accessors[0].bufferView; j.accessors[0].type = 'constructor'; })],
    ['a component type that is only the name of an object member', model(3, (j) => { delete j.accessors[0].bufferView; j.accessors[0].componentType = 'toString'; })],
    ['a component type written as text', model(3, (j) => { j.accessors[0].componentType = '5126'; })],
    ['a stride that is no number', model(3, (j) => { j.bufferViews[0].byteStride = 'constructor'; })],
    ['an entry that is no object', model(3, (j) => { j.accessors.push(null); })],
    ...(['type', 'count', 'componentType'] as const).map((field): [string, Buffer] => [`sparse values with a ${field} of their own`, model(3, (j) => {
      const own = { type: 'VEC3', count: 1, componentType: FLOAT }[field];
      j.accessors[0].sparse = { count: 1, indices: { bufferView: 0, componentType: U16 }, values: { bufferView: 0, [field]: own } };
    })]),
    ...(['type', 'count'] as const).map((field): [string, Buffer] => [`sparse indices with a ${field} of their own`, model(3, (j) => {
      j.accessors[0].sparse = { count: 1, indices: { bufferView: 0, componentType: U16, [field]: field === 'type' ? 'SCALAR' : 1 }, values: { bufferView: 0 } };
    })]),
    ['sparse indices that are no whole numbers', model(3, (j) => {
      j.accessors[0].sparse = { count: 1, indices: { bufferView: 0, componentType: FLOAT }, values: { bufferView: 0 } };
    })],
    ['an image past the end of the file', model(3, (j) => { j.bufferViews.push({ buffer: 0, byteOffset: 36, byteLength: 64 }); j.images = [{ bufferView: 1, mimeType: 'image/png' }]; })],
  ])('refuses %s', async (_name, file) => {
    await expect(readGlb(file)).rejects.toMatchObject({ code: 'GLB_DATA_MISMATCH' });
  });
});

describe('a reference is the number of an entry that is there', () => {
  it.each<[string, (json: Loose, value: unknown) => void]>([
    ['the node of a scene', (j, v) => { j.scenes[0].nodes = [v]; }],
    ['the child of a node', (j, v) => { j.nodes[0].children = [v]; }],
    ['the mesh of a node', (j, v) => { j.nodes[0].mesh = v; }],
    ['the indices of a primitive', (j, v) => { j.meshes[0].primitives[0].indices = v; }],
    ['an attribute', (j, v) => { j.meshes[0].primitives[0].attributes.NORMAL = v; }],
    ['an attribute of a morph target', (j, v) => { j.meshes[0].primitives[0].targets = [{ POSITION: v }]; }],
    ['the buffer view of an accessor', (j, v) => { j.accessors[0].bufferView = v; }],
    ['the buffer of a buffer view', (j, v) => { j.bufferViews[0].buffer = v; }],
    ['the buffer view of an image', (j, v) => { j.images = [{ bufferView: v, mimeType: 'image/png' }]; }],
  ])('%s', async (_name, change) => {
    for (const value of ['0', 7, -1, 0.5, 'constructor']) {
      await expect(readGlb(model(3, (j) => change(j, value))), String(value)).rejects.toMatchObject({ code: 'GLB_DATA_MISMATCH' });
    }
  });
});

describe('the data of a file has an upper bound', () => {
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
    ['accessors over one buffer view', () => model(100_000, (j) => { j.accessors = many(200, () => j.accessors[0]); })],
    ['images over one buffer view', () => model(100_000, (j) => { j.images = many(200, () => ({ bufferView: 0, mimeType: 'image/png' })); })],
  ])('%s', async (_name, file) => {
    await expect(readGlb(file())).rejects.toMatchObject({ code: 'GLB_TOO_COMPLEX' });
  });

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

  it('lists that are null, as if they were not there', async () => {
    const doc = await readGlb(model(3, (j) => { j.animations = null; j.skins = null; j.images = null; j.materials = null; }));
    expect((await inspectGlb(doc)).triangleCount).toBe(1);
  });

  it.each([['beside other data', true], ['in a file without any data', false]])('positions that are all zero without stored data, %s, and writes them again', async (_name, more) => {
    const file = model(3, (j) => {
      j.accessors.push({ componentType: FLOAT, count: 6, type: 'VEC3' });
      j.meshes.push({ primitives: [{ attributes: { POSITION: 1 } }] });
      j.nodes.push({ mesh: 1 }); j.scenes[0].nodes = more ? [0, 1] : [1];
      if (!more) { delete j.buffers; delete j.bufferViews; j.accessors[0] = j.accessors[1]; }
    });
    const again = await readGlb(await writeGlb(await readGlb(file)));
    expect((await inspectGlb(again)).triangleCount).toBe(more ? 3 : 2);
    if (!more) expect(computeBounds(again)).toEqual({ min: [0, 0, 0], max: [0, 0, 0] });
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
