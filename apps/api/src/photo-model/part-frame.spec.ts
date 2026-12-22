import { describe, expect, it } from 'vitest';
import { frameMatrix, partFrameOf, partOffsetMm, surfaceCovariance, symmetricEigen, type PartFrame } from './part-frame';

/** A box's 12 triangles (8 corners), rotated by `rot` (row-major 3×3) about the origin; sizes in mm. */
function box(size: [number, number, number], rot: number[][] = [[1, 0, 0], [0, 1, 0], [0, 0, 1]]) {
  const [w, h, d] = size;
  const corners: number[][] = [];
  for (const z of [-d / 2, d / 2]) for (const y of [-h / 2, h / 2]) for (const x of [-w / 2, w / 2]) corners.push([x, y, z]);
  const pos = corners.flatMap((c) => [0, 1, 2].map((r) => rot[r]![0]! * c[0]! + rot[r]![1]! * c[1]! + rot[r]![2]! * c[2]!));
  // Corner index = x + 2y + 4z.
  const faces = [[0, 1, 3, 2], [4, 6, 7, 5], [0, 4, 5, 1], [2, 3, 7, 6], [0, 2, 6, 4], [1, 5, 7, 3]];
  const order = faces.flatMap(([a, b, c, e]) => [a!, b!, c!, a!, c!, e!]);
  return { pos, order };
}
const rotX = (deg: number) => { const r = (deg * Math.PI) / 180; return [[1, 0, 0], [0, Math.cos(r), -Math.sin(r)], [0, Math.sin(r), Math.cos(r)]]; };
const rotZ = (deg: number) => { const r = (deg * Math.PI) / 180; return [[Math.cos(r), -Math.sin(r), 0], [Math.sin(r), Math.cos(r), 0], [0, 0, 1]]; };
const frameOf = (size: [number, number, number], rot?: number[][]): PartFrame => { const b = box(size, rot); return partFrameOf(surfaceCovariance(b.pos, b.order)); };
const angleDeg = (a: readonly number[], b: readonly number[]) => (Math.acos(Math.min(1, Math.abs(a[0]! * b[0]! + a[1]! * b[1]! + a[2]! * b[2]!))) * 180) / Math.PI;

describe('OC-30 f4: the part frame (spec S7, architect A9)', () => {
  it('the Jacobi solver returns sorted eigenvalues of a symmetric matrix', () => {
    const { values, vectors } = symmetricEigen([[4, 1, 0], [1, 3, 0], [0, 0, 1]]);
    expect(values[0]).toBeGreaterThan(values[1]);
    expect(values[2]).toBeCloseTo(1, 9);
    expect(Math.abs(vectors[2][2])).toBeCloseTo(1, 9);
  });

  it('axis-aligned parts keep the world frame exactly (a cube, a board, a leg, a slat)', () => {
    for (const size of [[400, 400, 400], [800, 20, 400], [40, 700, 40], [600, 80, 15]] as [number, number, number][]) {
      expect(frameOf(size).axes).toEqual([[1, 0, 0], [0, 1, 0], [0, 0, 1]]);
    }
    // Within the 3° snap too.
    expect(frameOf([40, 700, 40], rotX(2)).axes).toEqual([[1, 0, 0], [0, 1, 0], [0, 0, 1]]);
  });

  it('a splayed leg (15° about z) is framed on its long axis, which takes the place of y', () => {
    const f = frameOf([40, 700, 40], rotZ(15));
    expect(f.kind).toBe('long');
    expect(angleDeg(f.axes[1], [-Math.sin((15 * Math.PI) / 180), Math.cos((15 * Math.PI) / 180), 0])).toBeLessThan(0.5);
    expect(f.axes[1][1]).toBeGreaterThan(0); // up stays up
    // Orthonormal and right-handed.
    const [x, y, z] = f.axes;
    expect(x[0] * y[0] + x[1] * y[1] + x[2] * y[2]).toBeCloseTo(0, 9);
    expect(x[1] * y[2] - x[2] * y[1]).toBeCloseTo(z[0], 9);
  });

  it('a leaning back panel (20° about x) is framed on its normal; a leaning slat gets its full frame', () => {
    const panel = frameOf([500, 450, 20], rotX(-20));
    expect(panel.kind).toBe('flat');
    expect(angleDeg(panel.axes[2], [0, Math.sin((-20 * Math.PI) / 180) * -1, Math.cos((20 * Math.PI) / 180)])).toBeLessThan(0.5);
    const slat = frameOf([60, 600, 15], rotX(-20));
    expect(slat.kind).toBe('slat');
    expect(angleDeg(slat.axes[1], [0, Math.cos((20 * Math.PI) / 180), Math.sin((-20 * Math.PI) / 180)])).toBeLessThan(0.5);
  });

  it('the frame matrix rotates the world matrix and adds the offset in mm; offsets are deterministic and within the repeat', () => {
    const f = frameOf([40, 700, 40], rotZ(15));
    const m = frameMatrix(f, null, [10, 20, 30]);
    // A point on the leg's axis maps onto the frame's y.
    const p = [-Math.sin((15 * Math.PI) / 180) * 0.3, Math.cos((15 * Math.PI) / 180) * 0.3, 0];
    const q = [0, 1, 2].map((r) => m[r]! * p[0]! + m[4 + r]! * p[1]! + m[8 + r]! * p[2]! + m[12 + r]!);
    expect(q[0]).toBeCloseTo(0.01, 6);
    expect(q[1]).toBeCloseTo(0.3 + 0.02, 6);
    const o = partOffsetMm('leg_front_left', [500, 300]);
    expect(o).toEqual(partOffsetMm('leg_front_left', [500, 300]));
    expect(o.every((v) => v >= 0 && v < 500)).toBe(true);
    expect(partOffsetMm('leg_front_right', [500, 300])).not.toEqual(o);
  });
});
