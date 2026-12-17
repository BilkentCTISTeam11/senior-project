/**
 * OC-26: forma 0.4.6 instances identical parts (one mesh, several nodes, a transform on each). `bakeNodeTransforms` gives
 * every node its own mesh, already in place. The real file is `forma-chair.glb`, written by the pinned forma from
 * `forma-chair.forma` (both beside the API's fixtures, so the API's specs read the same bytes); its baked form is
 * `forma-chair.baked.glb`, which the API's size and thickness specs measure.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Document, type Node, type mat4 } from '@gltf-transform/core';
import { getBounds } from '@gltf-transform/functions';
import { describe, expect, it } from 'vitest';
import { readGlb, writeGlb } from '../glb.js';
import { bakeNodeTransforms, glbNeedsBake } from './sculpt-glb.js';

const FIXTURES = fileURLToPath(new URL('../../../api/src/photo-model/__fixtures__/oc26/', import.meta.url));
const RAW = readFileSync(`${FIXTURES}forma-chair.glb`);
const BAKED = readFileSync(`${FIXTURES}forma-chair.baked.glb`);
const MAX = 16 * 1024 * 1024;

/** The parts' boxes as forma's own observation reported them for `forma-chair.forma` (mm, X width, Y depth, Z up). */
const FORMA_PARTS: Record<string, [[number, number, number], [number, number, number]]> = {
  back: [[-200, 180, 440], [200, 200, 740]],
  back_leg_l: [[-195, 165, 0], [-165, 195, 400]],
  back_leg_r: [[165, 165, 0], [195, 195, 400]],
  front_leg_l: [[-195, -195, 0], [-165, -165, 400]],
  front_leg_r: [[165, -195, 0], [195, -165, 400]],
  rail: [[-200, -10, 290], [200, 10, 310]],
  seat: [[-200, -200, 400], [200, 200, 440]],
};

function json(glb: Buffer): { nodes: Record<string, unknown>[]; meshes: unknown[]; accessors: unknown[] } {
  return JSON.parse(glb.toString('utf8', 20, 20 + glb.readUInt32LE(12)));
}
/** A node's world box in glTF metres, read through the document (so it applies any transform the file has). */
const boxOf = (node: Node) => getBounds(node);
async function worldBoxes(glb: Buffer): Promise<Map<string, { min: number[]; max: number[] }[]>> {
  const doc = await readGlb(glb);
  const out = new Map<string, { min: number[]; max: number[] }[]>();
  for (const node of doc.getRoot().listNodes()) {
    if (!node.getMesh()) continue;
    out.set(node.getName(), [...(out.get(node.getName()) ?? []), boxOf(node)]);
  }
  return out;
}
const close = (a: readonly number[], b: readonly number[], tolerance = 1e-5): void => {
  expect(a.length).toBe(b.length);
  a.forEach((value, i) => expect(Math.abs(value - b[i]!)).toBeLessThanOrEqual(tolerance));
};

/** A unit cube mesh (positions, normals, indices) of one material. */
function cube(doc: Document, name: string) {
  const buffer = doc.getRoot().listBuffers()[0] ?? doc.createBuffer();
  const p: number[] = [], n: number[] = [], idx: number[] = [];
  const faces: [number[], number[], number[]][] = [
    [[1, 0, 0], [0, 1, 0], [0, 0, 1]], [[-1, 0, 0], [0, 0, 1], [0, 1, 0]], [[0, 1, 0], [0, 0, 1], [1, 0, 0]],
    [[0, -1, 0], [1, 0, 0], [0, 0, 1]], [[0, 0, 1], [1, 0, 0], [0, 1, 0]], [[0, 0, -1], [0, 1, 0], [1, 0, 0]],
  ];
  for (const [normal, u, v] of faces) {
    const base = p.length / 3;
    for (const [a, b] of [[-1, -1], [1, -1], [1, 1], [-1, 1]] as const) {
      for (let k = 0; k < 3; k++) p.push(0.5 * (normal[k]! + a * u[k]! + b * v[k]!));
      n.push(...normal);
    }
    idx.push(base, base + 1, base + 2, base, base + 2, base + 3);
  }
  const material = doc.getRoot().listMaterials()[0] ?? doc.createMaterial('oak');
  const prim = doc.createPrimitive().setMaterial(material)
    .setAttribute('POSITION', doc.createAccessor().setType('VEC3').setArray(new Float32Array(p)).setBuffer(buffer))
    .setAttribute('NORMAL', doc.createAccessor().setType('VEC3').setArray(new Float32Array(n)).setBuffer(buffer))
    .setIndices(doc.createAccessor().setType('SCALAR').setArray(new Uint32Array(idx)).setBuffer(buffer));
  return doc.createMesh(name).addPrimitive(prim);
}

/** One mesh, three nodes: in place, moved, and turned + scaled under a moved parent. */
async function synthetic(): Promise<Buffer> {
  const doc = new Document();
  const leg = cube(doc, 'leg');
  const scene = doc.createScene();
  const left = doc.createNode('leg_l').setMesh(leg);
  const right = doc.createNode('leg_r').setMesh(leg).setTranslation([0.38, 0, 0]);
  const frame = doc.createNode('frame').setTranslation([0, 1, 0]);
  const bar = doc.createNode('bar').setMesh(leg).setRotation([0, 0, Math.SQRT1_2, Math.SQRT1_2]).setScale([2, 1, 1]);
  frame.addChild(bar);
  scene.addChild(left).addChild(right).addChild(frame);
  return writeGlb(doc);
}

describe('bakeNodeTransforms', () => {
  it('a file with no transform and no shared mesh comes back as it came, byte for byte', async () => {
    const result = await bakeNodeTransforms(BAKED, MAX);
    expect(result).toEqual({ glb: BAKED, baked: false });
    expect('glb' in result && result.glb).toBe(BAKED);
  });

  it('the real forma file: one mesh used by four nodes, translations and scales; after the bake none of either', async () => {
    const before = json(RAW);
    expect(before.nodes.map((node) => node.mesh)).toEqual([0, 1, 1, 0, 0, 2, 0]);
    expect(before.nodes.filter((node) => 'translation' in node || 'scale' in node).map((node) => node.name)).toEqual(['back_leg_r', 'front_leg_l', 'front_leg_r', 'seat']);
    expect(glbNeedsBake(RAW)).toBe(true);

    const result = await bakeNodeTransforms(RAW, MAX);
    if (!('glb' in result)) throw new Error(result.error);
    expect(result.baked).toBe(true);
    const after = json(result.glb);
    // Names and order kept; one mesh per node; no transform key at all.
    expect(after.nodes.map((node) => node.name)).toEqual(before.nodes.map((node) => node.name));
    expect(new Set(after.nodes.map((node) => node.mesh)).size).toBe(after.nodes.length);
    for (const node of after.nodes) for (const key of ['translation', 'rotation', 'scale', 'matrix']) expect(node).not.toHaveProperty(key);
    // The first users keep their own mesh index; the clones follow the file's meshes.
    expect(after.nodes.map((node) => node.mesh)).toEqual([0, 1, 3, 4, 5, 2, 6]);
    expect(after.meshes).toHaveLength(7);
    expect(glbNeedsBake(result.glb)).toBe(false);

    // Every part where it was: the world box of each node before = after = forma's own report (mm, Z up -> glTF Y up).
    const was = await worldBoxes(RAW);
    const is = await worldBoxes(result.glb);
    expect([...is.keys()].sort()).toEqual(Object.keys(FORMA_PARTS));
    for (const [name, [[x0, y0, z0], [x1, y1, z1]]] of Object.entries(FORMA_PARTS)) {
      close(is.get(name)![0]!.min, was.get(name)![0]!.min);
      close(is.get(name)![0]!.max, was.get(name)![0]!.max);
      close(is.get(name)![0]!.min, [x0 / 1000, z0 / 1000, -y1 / 1000]);
      close(is.get(name)![0]!.max, [x1 / 1000, z1 / 1000, -y0 / 1000]);
    }
    // And the same bytes as the fixture the API's specs measure (deterministic across runs).
    expect(result.glb.equals(BAKED)).toBe(true);
    const again = await bakeNodeTransforms(RAW, MAX);
    expect('glb' in again && again.glb.equals(result.glb)).toBe(true);
  });

  it('nested parents, rotation and scale: the world matrix goes into the vertices and the normals', async () => {
    const raw = await synthetic();
    const result = await bakeNodeTransforms(raw, MAX);
    if (!('glb' in result)) throw new Error(result.error);
    const was = await worldBoxes(raw);
    const is = await worldBoxes(result.glb);
    for (const name of ['leg_l', 'leg_r', 'bar']) {
      close(is.get(name)![0]!.min, was.get(name)![0]!.min);
      close(is.get(name)![0]!.max, was.get(name)![0]!.max);
    }
    close(is.get('leg_r')![0]!.min, [-0.12, -0.5, -0.5]);
    // The bar: scaled 2 in x, then turned 90 deg about z, under a parent 1 up: 1 wide, 2 tall, centred at y = 1.
    close(is.get('bar')![0]!.min, [-0.5, 0, -0.5]);
    close(is.get('bar')![0]!.max, [0.5, 2, 0.5]);
    const doc = await readGlb(result.glb);
    for (const node of doc.getRoot().listNodes()) expect(node.getMatrix()).toEqual([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1] satisfies mat4);
    // The bar's +x face (normal +x before) now faces +y, and its normals are still unit length.
    const bar = doc.getRoot().listNodes().find((node) => node.getName() === 'bar')!.getMesh()!.listPrimitives()[0]!;
    const normal = bar.getAttribute('NORMAL')!;
    close(normal.getElement(0, []), [0, 1, 0]);
    for (let i = 0; i < normal.getCount(); i++) expect(Math.hypot(...normal.getElement(i, []))).toBeCloseTo(1, 6);
    // The replaced accessors are not written: 3 meshes x (position, normal, indices).
    expect(json(result.glb).accessors).toHaveLength(9);
    const again = await bakeNodeTransforms(raw, MAX);
    expect('glb' in again && again.glb.equals(result.glb)).toBe(true);
  });

  it('a file over the cap once written out, or not a GLB, is refused (never stored with its transforms)', async () => {
    expect(await bakeNodeTransforms(RAW, RAW.length)).toEqual({ error: 'TOO_LARGE' });
    expect(await bakeNodeTransforms(Buffer.from('not a glb at all, really not'), MAX)).toEqual({ error: 'UNREADABLE' });
    // A JSON chunk that says "shared" but whose binary chunk is not there: the full read fails.
    const broken = Buffer.from(RAW.subarray(0, 20 + RAW.readUInt32LE(12)));
    broken.writeUInt32LE(broken.length, 8);
    expect(await bakeNodeTransforms(broken, MAX)).toEqual({ error: 'UNREADABLE' });
  });

  it('glbNeedsBake: a transform key (even an identity one) or a mesh used twice', () => {
    const glb = (nodes: unknown[]): Buffer => {
      let text = JSON.stringify({ asset: { version: '2.0' }, nodes });
      while (text.length % 4) text += ' ';
      const head = Buffer.alloc(20);
      head.write('glTF', 0, 'latin1'); head.writeUInt32LE(2, 4); head.writeUInt32LE(20 + text.length, 8); head.writeUInt32LE(text.length, 12); head.writeUInt32LE(0x4e4f534a, 16);
      return Buffer.concat([head, Buffer.from(text)]);
    };
    expect(glbNeedsBake(glb([{ mesh: 0 }, { mesh: 1 }]))).toBe(false);
    expect(glbNeedsBake(glb([{ mesh: 0 }, { mesh: 0 }]))).toBe(true);
    expect(glbNeedsBake(glb([{ mesh: 0, translation: [0, 0, 0] }]))).toBe(true);
    expect(glbNeedsBake(glb([{ children: [1], matrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 1, 0, 1] }, { mesh: 0 }]))).toBe(true);
    expect(glbNeedsBake(Buffer.from('nope'))).toBeNull();
  });
});
