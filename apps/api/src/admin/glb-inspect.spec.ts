import { describe, expect, it } from 'vitest';
import { GlbError, inspectGlb, proxyChecks } from './glb-inspect';

/** Builds a minimal GLB: a JSON chunk only (the reader never touches the binary chunk). */
function glb(json: object, version = 2): Buffer {
  let text = JSON.stringify(json);
  while (text.length % 4 !== 0) text += ' ';
  const chunk = Buffer.from(text, 'utf8');
  const header = Buffer.alloc(20);
  header.write('glTF', 0, 'ascii');
  header.writeUInt32LE(version, 4);
  header.writeUInt32LE(20 + chunk.length, 8);
  header.writeUInt32LE(chunk.length, 12);
  header.writeUInt32LE(0x4e4f534a, 16);
  return Buffer.concat([header, chunk]);
}

const box = (normals = true, minY = 0) =>
  glb({
    asset: { version: '2.0' },
    meshes: [{ primitives: [{ attributes: { POSITION: 0, ...(normals ? { NORMAL: 1 } : {}) }, indices: 2 }] }],
    accessors: [
      { count: 24, min: [-0.4, minY, -0.3], max: [0.4, minY + 0.8, 0.3] },
      { count: 24 },
      { count: 36 },
    ],
  });

const ranges = { widthMinCm: 40, widthMaxCm: 400, depthMinCm: 30, depthMaxCm: 180, heightMinCm: 30, heightMaxCm: 160 };

describe('inspectGlb', () => {
  it('reads triangles, bounds and normals from the JSON chunk', () => {
    const s = inspectGlb(box());
    expect(s.triangles).toBe(12);
    expect(s.size.width).toBeCloseTo(0.8);
    expect(s.size.depth).toBeCloseTo(0.6);
    expect(s.size.height).toBeCloseTo(0.8);
    expect(s.normals).toBe(true);
  });

  it('rejects files that are not glTF 2.0 binaries', () => {
    expect(() => inspectGlb(Buffer.from('PK\u0003\u0004 a zip file'))).toThrow(GlbError);
    expect(() => inspectGlb(box().fill(1, 4, 5))).toThrow(/2\.0/);
    expect(() => inspectGlb(glb({ asset: { version: '2.0' }, meshes: [] }))).toThrow(/no measurable mesh/);
  });
});

describe('proxyChecks', () => {
  it('passes a centred, grounded, small box within its ranges', () => {
    const s = inspectGlb(box());
    expect(proxyChecks(s, 50_000, ranges, 'FLOOR')).toEqual({ normals: true, pivot: true, bounds: true, mobile: true });
  });

  it('flags missing normals, a floating pivot, sizes out of range and heavy meshes', () => {
    const floating = inspectGlb(box(false, 0.2));
    const checks = proxyChecks(floating, 3 * 1024 * 1024, { ...ranges, heightMaxCm: 50 }, 'FLOOR');
    expect(checks).toEqual({ normals: false, pivot: false, bounds: false, mobile: false });
  });
});
