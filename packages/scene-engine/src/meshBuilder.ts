import type { Vec2 } from '@keyif/scene-schema';
import type { MeshData } from './extrude';
import type { ConvexSolid } from './stairConvexSolids';

export type V3 = [number, number, number];

/** An additive solid sink never affects mesh emission. */
export function convexBetweenRings(bottom: readonly V3[], top: readonly V3[]): ConvexSolid {
  const n = bottom.length;
  return { vertices: [...bottom, ...top], faces: [Array.from({ length: n }, (_, i) => i), Array.from({ length: n }, (_, i) => n + i), ...Array.from({ length: n }, (_, i) => [i, (i + 1) % n, n + (i + 1) % n, n + i])] };
}
export class MeshBuilder {
  constructor(private readonly solidSink?: ConvexSolid[]) {}
  solid(solid: ConvexSolid): void { this.solidSink?.push(solid); }

  positions: number[] = [];
  normals: number[] = [];
  uvs: number[] = [];
  indices: number[] = [];

  /** A planar quad; corners in any order around the quad, flipped to face `hint`. */
  quad(a: V3, b: V3, c: V3, d: V3, hint: V3): void {
    let n = cross(sub(b, a), sub(d, a));
    let pts = [a, b, c, d];
    if (dot(n, hint) < 0) {
      pts = [a, d, c, b];
      n = [-n[0], -n[1], -n[2]];
    }
    const len = Math.hypot(n[0], n[1], n[2]) || 1;
    const nn: V3 = [n[0] / len, n[1] / len, n[2] / len];
    const base = this.positions.length / 3;
    for (const p of pts) {
      this.positions.push(p[0], p[1], p[2]);
      this.normals.push(nn[0], nn[1], nn[2]);
      if (Math.abs(nn[1]) > 0.5) this.uvs.push(p[0], p[2]);
      else if (Math.abs(nn[0]) > Math.abs(nn[2])) this.uvs.push(p[2], p[1]);
      else this.uvs.push(p[0], p[1]);
    }
    this.indices.push(base, base + 1, base + 2, base, base + 2, base + 3);
  }

  /** Rectangle polygon (4 plan points) as a slab: top at y, bottom at y - thickness (0 = top face only). */
  slab(poly: readonly Vec2[], y: number, thickness: number): void {
    const top = poly.map((p): V3 => [p[0], y, p[1]]);
    if (poly.length !== 4) return this.convexSlab(poly, y, thickness);
    this.quad(top[0]!, top[1]!, top[2]!, top[3]!, [0, 1, 0]);
    if (thickness <= 0) return;
    const yb = y - thickness;
    const bot = poly.map((p): V3 => [p[0], yb, p[1]]);
    this.solid(convexBetweenRings(bot, top));
    this.quad(bot[0]!, bot[1]!, bot[2]!, bot[3]!, [0, -1, 0]);
    const cx = poly.reduce((s, p) => s + p[0], 0) / poly.length;
    const cz = poly.reduce((s, p) => s + p[1], 0) / poly.length;
    for (let i = 0; i < poly.length; i++) {
      const j = (i + 1) % poly.length;
      const mx = (poly[i]![0] + poly[j]![0]) / 2 - cx;
      const mz = (poly[i]![1] + poly[j]![1]) / 2 - cz;
      this.quad(top[i]!, top[j]!, bot[j]!, bot[i]!, [mx, 0, mz]);
    }
  }

  /** A convex polygon (any vertex count) as a slab, fan-triangulated; top at y, bottom at y - thickness (0 = top only). */
  convexSlab(poly: readonly Vec2[], y: number, thickness: number, topFace = true): void {
    const fan = (yy: number, up: boolean) => {
      const base = this.positions.length / 3;
      for (const p of poly) {
        this.positions.push(p[0], yy, p[1]);
        this.normals.push(0, up ? 1 : -1, 0);
        this.uvs.push(p[0], p[1]);
      }
      for (let i = 1; i < poly.length - 1; i++) {
        // The polygon is counter-clockwise in (x, z); that faces down in y-up, so the top face reverses the fan.
        if (up) this.indices.push(base, base + i + 1, base + i);
        else this.indices.push(base, base + i, base + i + 1);
      }
    };
    if (topFace) fan(y, true);
    if (thickness <= 0) return;
    this.solid(convexBetweenRings(poly.map((p): V3 => [p[0], y - thickness, p[1]]), poly.map((p): V3 => [p[0], y, p[1]])));
    fan(y - thickness, false);
    const cx = poly.reduce((s, p) => s + p[0], 0) / poly.length;
    const cz = poly.reduce((s, p) => s + p[1], 0) / poly.length;
    for (let i = 0; i < poly.length; i++) {
      const j = (i + 1) % poly.length;
      this.quad([poly[i]![0], y, poly[i]![1]], [poly[j]![0], y, poly[j]![1]], [poly[j]![0], y - thickness, poly[j]![1]], [poly[i]![0], y - thickness, poly[i]![1]], [(poly[i]![0] + poly[j]![0]) / 2 - cx, 0, (poly[i]![1] + poly[j]![1]) / 2 - cz]);
    }
  }

  build(): MeshData {
    return {
      positions: new Float32Array(this.positions),
      normals: new Float32Array(this.normals),
      uvs: new Float32Array(this.uvs),
      indices: new Uint32Array(this.indices),
    };
  }
}

const sub = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const cross = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const dot = (a: V3, b: V3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

