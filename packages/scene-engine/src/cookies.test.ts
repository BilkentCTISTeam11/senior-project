import { describe, expect, it } from 'vitest';
import {
  COOKIE_SIZE,
  ovalCookieBytes,
  ovalCookieValue,
  WASH_TARGET_IRRADIANCE,
  washCookieBytes,
  washCookieColumn,
  washCookieKey,
  washSideWeight,
  washWeight,
} from './cookies';
import { washGeometry } from './washOptics';
import { fluxBoost, OPTIC_TRANSMISSION } from './spotOptics';
import { rectangularRoomPolygon } from '@keyif/scene-schema';

describe('oval cookie (spec 6.3)', () => {
  const at = (bytes: Uint8Array, i: number, j: number) => bytes[j * COOKIE_SIZE + i]! / 255;

  it('is a 2:1 ellipse whose half-max contour reaches the nominal radius on the long axis', () => {
    const half = (axis: 'u' | 'v') => {
      // Walk outward from the centre until the value drops under 0.5.
      let r = 0;
      while (r < 2 && (axis === 'u' ? ovalCookieValue(r, 0) : ovalCookieValue(0, r)) >= 0.5)
        r += 0.0005;
      return r;
    };
    expect(half('u')).toBeCloseTo(1, 2);
    expect(half('v')).toBeCloseTo(0.5, 2);
    expect(half('u') / half('v')).toBeGreaterThan(1.97);
    expect(half('u') / half('v')).toBeLessThan(2.03);
  });

  it('is white at the centre and black at the corners and past the ends of the short axis', () => {
    const bytes = ovalCookieBytes();
    expect(bytes).toHaveLength(COOKIE_SIZE * COOKIE_SIZE);
    expect(at(bytes, 32, 32)).toBeGreaterThan(0.99);
    expect(at(bytes, 0, 0)).toBe(0);
    expect(at(bytes, 63, 63)).toBe(0);
    expect(at(bytes, 32, 62)).toBeLessThan(0.02); // v = 0.95 on the short axis (0.5)
    expect(at(bytes, 63, 32)).toBeGreaterThan(0.5); // the end of the long axis is still lit, softly
    expect(at(bytes, 63, 32)).toBeLessThan(0.95);
  });

  it('is symmetric in both axes', () => {
    for (const [i, j] of [
      [10, 20],
      [40, 5],
      [31, 31],
    ] as const) {
      const b = ovalCookieBytes();
      expect(at(b, i, j)).toBe(at(b, COOKIE_SIZE - 1 - i, j));
      expect(at(b, i, j)).toBe(at(b, i, COOKIE_SIZE - 1 - j));
    }
  });
});

describe('wash cookie (spec 6.4, 14.16.1 smooth roll-off)', () => {
  const room = { floorPolygon: rectangularRoomPolygon(6, 5) };
  const geo = washGeometry(room, { anchor: 'CEILING' }, [0.5, 2.58, 2.5])!; // the worked example
  const half = (geo.halfAngleDeg * Math.PI) / 180;
  const column = washCookieColumn(geo.distance, 2.58, half);

  /** The wall irradiance of the cookie light at `drop` metres below it, in the rig's frame (independent of the library's own mapping). */
  const wallE = (drop: number) => {
    const target = [0, 0.5 * 2.58, -geo.distance];
    const z = norm([0, 2.58 - target[1]!, geo.distance]);
    const x = norm(cross([0, 1, 0], z));
    const y = cross(z, x);
    const p = [0, -drop, -geo.distance];
    const dz = -(p[0]! * z[0]! + p[1]! * z[1]! + p[2]! * z[2]!);
    const v = (p[0]! * y[0]! + p[1]! * y[1]! + p[2]! * y[2]!) / dz / Math.tan(half);
    const f = ((v + 1) / 2) * COOKIE_SIZE - 0.5;
    const j0 = Math.max(0, Math.min(COOKIE_SIZE - 1, Math.floor(f)));
    const j1 = Math.min(COOKIE_SIZE - 1, j0 + 1);
    const a = Math.max(0, Math.min(1, f - j0));
    const w = column[j0]! * (1 - a) + column[j1]! * a;
    const L = Math.hypot(p[1]!, p[2]!);
    const nominal = 6 * 0.9 * OPTIC_TRANSMISSION.WASH * fluxBoost(half);
    return { w, e: (nominal * (geo.distance / L)) / (L * L) };
  };

  it('levels the wall: about the target from the top down to 1.5 m below the light, falling off naturally below (P2 band 0.66 to 1.0)', () => {
    for (const drop of [0.3, 0.5, 1.0, 1.5]) {
      const { w, e } = wallE(drop);
      expect(w * e).toBeGreaterThan(0.9 * WASH_TARGET_IRRADIANCE);
      expect(w * e).toBeLessThan(1.02 * WASH_TARGET_IRRADIANCE);
    }
    const low = wallE(2.0);
    expect(low.w * low.e).toBeGreaterThan(0.55);
    expect(low.w * low.e).toBeLessThan(0.75);
    // Without the cookie the same wall runs from 34 at the top to 0.66 at 2 m: the cookie is what tames the top 50 times over.
    expect(wallE(0.25).e).toBeGreaterThan(30);
    expect(wallE(0.25).w * wallE(0.25).e).toBeLessThan(1.02);
  });

  it('has no kink: the leveled profile bends far more gently than the hard min(target, raw) it replaces', () => {
    const drops = Array.from({ length: 90 }, (_, i) => 0.3 + i * 0.02);
    const kink = (values: number[]) => {
      const slope = values.slice(1).map((v, i) => (v - values[i]!) / 0.02);
      return Math.max(...slope.slice(1).map((s, i) => Math.abs(s - slope[i]!)));
    };
    const soft = kink(drops.map((d) => wallE(d).w * wallE(d).e));
    const hard = kink(drops.map((d) => Math.min(wallE(d).e, WASH_TARGET_IRRADIANCE)));
    expect(soft).toBeLessThan(0.7 * hard);
  });

  it('weights are in (0, 1], 1 where the wall is dim, and the soft minimum is monotone', () => {
    for (const w of column) {
      expect(w).toBeGreaterThan(0);
      expect(w).toBeLessThanOrEqual(1);
    }
    expect(washWeight(0)).toBe(1);
    expect(washWeight(0.01)).toBeGreaterThan(0.999);
    expect(washWeight(WASH_TARGET_IRRADIANCE)).toBeCloseTo(Math.pow(2, -1 / 6), 9);
    expect(washWeight(100) * 100).toBeCloseTo(1, 1);
    let previous = 1;
    for (const raw of [0.1, 0.5, 1, 2, 5, 20, 100]) {
      expect(washWeight(raw)).toBeLessThan(previous);
      previous = washWeight(raw);
    }
  });

  it('is the vertical profile in every row, full in the middle columns and faded to the sides', () => {
    const bytes = washCookieBytes(geo.distance, 2.58, half);
    expect(bytes).toHaveLength(COOKIE_SIZE * COOKIE_SIZE);
    for (const j of [0, 17, 63]) {
      const row = (i: number) => bytes[j * COOKIE_SIZE + i]!;
      expect(row(31)).toBe(
        Math.round(255 * column[j]! * washSideWeight((31.5 / COOKIE_SIZE) * 2 - 1)),
      );
      expect(row(0)).toBeLessThanOrEqual(Math.round(255 * column[j]! * 0.01) + 1);
      expect(row(63)).toBe(row(0));
      expect(row(20)).toBeGreaterThanOrEqual(row(5));
    }
    expect(washSideWeight(0)).toBe(1);
    expect(washSideWeight(0.5)).toBe(1);
    expect(washSideWeight(1)).toBe(0);
  });

  it('keys by 5 cm steps and half degrees', () => {
    expect(washCookieKey(0.5, 2.6, half)).toBe(washCookieKey(0.51, 2.61, half));
    expect(washCookieKey(0.5, 2.58, half)).not.toBe(washCookieKey(0.6, 2.58, half));
  });
});

type V3 = [number, number, number];
function cross(a: readonly number[], b: readonly number[]): V3 {
  return [
    a[1]! * b[2]! - a[2]! * b[1]!,
    a[2]! * b[0]! - a[0]! * b[2]!,
    a[0]! * b[1]! - a[1]! * b[0]!,
  ];
}
function norm(a: readonly number[]): V3 {
  const l = Math.hypot(a[0]!, a[1]!, a[2]!) || 1;
  return [a[0]! / l, a[1]! / l, a[2]! / l];
}
