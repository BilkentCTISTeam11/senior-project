import { describe, expect, it } from 'vitest';
import { Document, type Primitive } from '@gltf-transform/core';
import sharp from 'sharp';
import { buildMobileDerivative, inspectGlb, readGlb, writeGlb } from './glb.js';

/** UV sphere as unwelded triangle soup: every corner its own vertex, optional flat normals, UV seam at u = 0 / 1. */
async function soupSphere(options: {
  rings: number;
  segments: number;
  flat: boolean;
  indexed: boolean;
  morph?: boolean;
}) {
  const { rings, segments, flat } = options;
  const R = 0.3;
  const P: number[][] = [];
  const N: number[][] = [];
  const U: number[][] = [];
  const point = (i: number, j: number) => {
    const theta = (i / rings) * Math.PI;
    const phi = (j / segments) * 2 * Math.PI;
    const p = [
      R * Math.sin(theta) * Math.cos(phi),
      R * Math.cos(theta) + R,
      R * Math.sin(theta) * Math.sin(phi),
    ];
    return {
      p,
      n: [Math.sin(theta) * Math.cos(phi), Math.cos(theta), Math.sin(theta) * Math.sin(phi)],
      uv: [j / segments, i / rings],
    };
  };
  const tri = (
    a: ReturnType<typeof point>,
    b: ReturnType<typeof point>,
    c: ReturnType<typeof point>,
  ) => {
    const u = [b.p[0]! - a.p[0]!, b.p[1]! - a.p[1]!, b.p[2]! - a.p[2]!];
    const v = [c.p[0]! - a.p[0]!, c.p[1]! - a.p[1]!, c.p[2]! - a.p[2]!];
    const f = [
      u[1]! * v[2]! - u[2]! * v[1]!,
      u[2]! * v[0]! - u[0]! * v[2]!,
      u[0]! * v[1]! - u[1]! * v[0]!,
    ];
    const l = Math.hypot(f[0]!, f[1]!, f[2]!);
    if (l < 1e-12) return; // pole slivers
    for (const q of [a, b, c]) {
      P.push(q.p);
      N.push(flat ? f.map((x) => x / l) : q.n);
      U.push(q.uv);
    }
  };
  for (let i = 0; i < rings; i++)
    for (let j = 0; j < segments; j++) {
      const a = point(i, j),
        b = point(i, j + 1),
        c = point(i + 1, j),
        d = point(i + 1, j + 1);
      tri(a, c, b);
      tri(b, c, d);
    }
  const doc = new Document();
  const buffer = doc.createBuffer();
  const acc = (type: 'VEC3' | 'VEC2' | 'SCALAR', array: Float32Array | Uint32Array) =>
    doc.createAccessor().setType(type).setArray(array).setBuffer(buffer);
  // A texture keeps TEXCOORD_0 alive through the pipeline's prune step (as on real models).
  const png = await sharp({ create: { width: 64, height: 64, channels: 3, background: '#a08060' } })
    .png()
    .toBuffer();
  const material = doc
    .createMaterial('m')
    .setBaseColorFactor([1, 1, 1, 1])
    .setBaseColorTexture(
      doc.createTexture('t').setImage(new Uint8Array(png)).setMimeType('image/png'),
    );
  const prim = doc
    .createPrimitive()
    .setAttribute('POSITION', acc('VEC3', new Float32Array(P.flat())))
    .setAttribute('NORMAL', acc('VEC3', new Float32Array(N.flat())))
    .setAttribute('TEXCOORD_0', acc('VEC2', new Float32Array(U.flat())))
    .setMaterial(material);
  if (options.indexed)
    prim.setIndices(
      acc(
        'SCALAR',
        Uint32Array.from({ length: P.length }, (_, i) => i),
      ),
    );
  if (options.morph)
    prim.addTarget(
      doc.createPrimitiveTarget().setAttribute('POSITION', acc('VEC3', new Float32Array(P.flat()))),
    );
  doc
    .createScene('s')
    .addChild(doc.createNode('n').setMesh(doc.createMesh('mesh').addPrimitive(prim)));
  return { glb: await writeGlb(doc), triangles: P.length / 3 };
}

const BUDGET = { maxTriangles: 25_000, maxTexturePx: 1024 };
function read(prim: Primitive) {
  const pos = prim.getAttribute('POSITION')!;
  const nrm = prim.getAttribute('NORMAL')!;
  const uv = prim.getAttribute('TEXCOORD_0')!;
  const idx = prim.getIndices()!;
  return {
    pos,
    nrm,
    uv,
    idx,
    el: (a: typeof pos, i: number) => a.getElement(i, new Array(a.getElementSize()).fill(0)),
  };
}

describe('mobile derivative: position-welded fallback for triangle soup (R5)', { timeout: 60_000 }, () => {
  it('derives an unwelded flat-shaded soup the plain simplifier cannot touch, keeping bounds, UV seams and flat normals', async () => {
    const { glb, triangles } = await soupSphere({
      rings: 120,
      segments: 240,
      flat: true,
      indexed: true,
    });
    expect(triangles).toBeGreaterThan(50_000);
    const out = await buildMobileDerivative(await readGlb(glb), BUDGET, glb.length);
    expect(out.report.weldedFallback).toBe(true);
    expect(out.report.trianglesAfter).toBeLessThanOrEqual(25_000);
    expect(out.report.trianglesAfter).toBeGreaterThan(20_000);
    const before = await inspectGlb(await readGlb(glb));
    const doc = await readGlb(out.buffer);
    const after = await inspectGlb(doc);
    for (let a = 0; a < 3; a++) {
      expect(Math.abs(after.bounds.min[a]! - before.bounds.min[a]!)).toBeLessThan(2e-3);
      expect(Math.abs(after.bounds.max[a]! - before.bounds.max[a]!)).toBeLessThan(2e-3);
    }
    const { pos, nrm, uv, idx, el } = read(doc.getRoot().listMeshes()[0]!.listPrimitives()[0]!);
    // Flat normals rebuilt: unit length, and the three corners of every triangle carry the same normal (flat stays flat).
    // (The pipeline ends in meshopt compression, which quantizes normals and positions: allow its tolerance.)
    const distinctNormals = new Set<string>();
    for (let t = 0; t < idx.getCount() / 3; t += 31) {
      const [a, b, c] = [0, 1, 2].map((k) => el(nrm, idx.getScalar(t * 3 + k)));
      for (const n of [a!, b!, c!])
        expect(Math.abs(Math.hypot(n[0]!, n[1]!, n[2]!) - 1)).toBeLessThan(0.02);
      expect(a![0]! * b![0]! + a![1]! * b![1]! + a![2]! * b![2]!).toBeGreaterThan(0.99);
      expect(a![0]! * c![0]! + a![1]! * c![1]! + a![2]! * c![2]!).toBeGreaterThan(0.99);
      distinctNormals.add(a!.map((x) => x.toFixed(1)).join(','));
    }
    expect(distinctNormals.size).toBeGreaterThan(20);
    void pos;
    // UVs: every value still in range, and the seam (u = 0 and u = 1 at the same position) survives as two vertices.
    let seamLow = 0,
      seamHigh = 0;
    for (let i = 0; i < uv.getCount(); i++) {
      const [u0, v0] = el(uv, i);
      expect(u0).toBeGreaterThanOrEqual(0);
      expect(u0).toBeLessThanOrEqual(1);
      expect(v0).toBeGreaterThanOrEqual(0);
      expect(v0).toBeLessThanOrEqual(1);
      if (u0 === 0) seamLow++;
      if (u0 === 1) seamHigh++;
    }
    expect(seamLow).toBeGreaterThan(0);
    expect(seamHigh).toBeGreaterThan(0);
    // The surface stays closed: position-welded, every edge is shared by exactly two triangles.
    const key = (i: number) =>
      el(pos, i)
        .map((x) => Math.round(x * 1e5))
        .join(',');
    const edges = new Map<string, number>();
    for (let t = 0; t < idx.getCount(); t += 3)
      for (let e = 0; e < 3; e++) {
        const a = key(idx.getScalar(t + e)),
          b = key(idx.getScalar(t + ((e + 1) % 3)));
        const k = a < b ? `${a}|${b}` : `${b}|${a}`;
        edges.set(k, (edges.get(k) ?? 0) + 1);
      }
    expect([...edges.values()].filter((n) => n !== 2).length).toBe(0);
    expect(out.report.weldedError).toBeGreaterThanOrEqual(0);
  });
  it('is deterministic: the same input gives the same bytes', async () => {
    const { glb } = await soupSphere({ rings: 100, segments: 200, flat: true, indexed: false });
    const a = await buildMobileDerivative(await readGlb(glb), BUDGET, glb.length);
    const b = await buildMobileDerivative(await readGlb(glb), BUDGET, glb.length);
    expect(a.report.weldedFallback).toBe(true);
    expect(Buffer.compare(a.buffer, b.buffer)).toBe(0);
  });
  it('keeps smooth normals where they are real data (normal is part of the weld key)', async () => {
    const { glb } = await soupSphere({ rings: 120, segments: 240, flat: false, indexed: true });
    const out = await buildMobileDerivative(await readGlb(glb), BUDGET, glb.length);
    expect(out.report.trianglesAfter).toBeLessThanOrEqual(25_000);
    const result = await readGlb(out.buffer);
    const { pos, nrm, el } = read(result.getRoot().listMeshes()[0]!.listPrimitives()[0]!);
    // The compressed output stores quantized positions under a node transform: apply it before comparing.
    const m = result
      .getRoot()
      .listNodes()
      .find((n) => n.getMesh())!
      .getWorldMatrix();
    // Sphere: the normal is the (centred) position direction at every vertex.
    for (let i = 0; i < pos.getCount(); i += 37) {
      const q = el(pos, i);
      const p = [
        m[0]! * q[0]! + m[4]! * q[1]! + m[8]! * q[2]! + m[12]!,
        m[1]! * q[0]! + m[5]! * q[1]! + m[9]! * q[2]! + m[13]!,
        m[2]! * q[0]! + m[6]! * q[1]! + m[10]! * q[2]! + m[14]!,
      ];
      const c = [p[0]!, p[1]! - 0.3, p[2]!];
      const l = Math.hypot(c[0]!, c[1]!, c[2]!);
      const n = el(nrm, i);
      expect((c[0]! * n[0]! + c[1]! * n[1]! + c[2]! * n[2]!) / l).toBeGreaterThan(0.99);
    }
  });
  it('leaves meshes the plain simplifier can already handle on the original path (no fallback)', async () => {
    const doc = await readGlb(
      await (await import('./glb.js')).buildParametricBox({ width: 1, depth: 1, height: 1 }),
    );
    const out = await buildMobileDerivative(doc, BUDGET, 100);
    expect(out.report.weldedFallback).toBeUndefined();
    expect(out.report.trianglesAfter).toBe(12);
  });
  it('still fails with the original message for meshes it does not understand (morph targets)', async () => {
    const { glb } = await soupSphere({
      rings: 120,
      segments: 240,
      flat: true,
      indexed: true,
      morph: true,
    });
    await expect(buildMobileDerivative(await readGlb(glb), BUDGET, glb.length)).rejects.toThrow(
      'Could not simplify asset to 25000 triangles without losing topology',
    );
  });
});
