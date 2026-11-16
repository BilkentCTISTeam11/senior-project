import { describe, expect, it } from 'vitest';
import { HOME_EXTERIOR_DOORS_MAX, HOME_EXTERIOR_MAX_BYTES, HomeExteriorSchema, MaterialRefSchema } from './index';

const ok = { v: 1, roof: { type: 'GABLE' }, plot: { style: 'SUBURB', seed: 12345 } };
const UUID = '0b6f8d3e-2c64-4c7a-9b0a-0d2f4e5a6b7c';

describe('HomeExteriorSchema', () => {
  it('parses the minimal settings and defaults the roof scope to TOP', () => {
    const r = HomeExteriorSchema.parse(ok);
    expect(r.roof?.scope).toBe('TOP');
    expect(HomeExteriorSchema.parse({ v: 1 })).toEqual({ v: 1 });
  });

  it('is strict: an unknown key at any depth is rejected', () => {
    expect(HomeExteriorSchema.safeParse({ ...ok, extra: 1 }).success).toBe(false);
    expect(HomeExteriorSchema.safeParse({ ...ok, roof: { type: 'GABLE', colour: 'red' } }).success).toBe(false);
    expect(HomeExteriorSchema.safeParse({ ...ok, plot: { style: 'CITY', seed: 1, address: 'x' } }).success).toBe(false);
  });

  it('is versioned: only v 1 parses', () => {
    expect(HomeExteriorSchema.safeParse({ ...ok, v: 2 }).success).toBe(false);
    expect(HomeExteriorSchema.safeParse({ roof: { type: 'FLAT' } }).success).toBe(false);
  });

  it('holds the documented ranges', () => {
    const roof = (r: object) => HomeExteriorSchema.safeParse({ v: 1, roof: { type: 'GABLE', ...r } }).success;
    expect(roof({ pitchDeg: 5 })).toBe(true);
    expect(roof({ pitchDeg: 50 })).toBe(true);
    expect(roof({ pitchDeg: 4.9 })).toBe(false);
    expect(roof({ pitchDeg: 50.1 })).toBe(false);
    expect(roof({ overhang: 0 })).toBe(true);
    expect(roof({ overhang: 1.01 })).toBe(false);
    expect(roof({ parapet: 0.14 })).toBe(false);
    expect(roof({ parapet: 1.4 })).toBe(true);
    expect(roof({ ridge: 'SHORT' })).toBe(true);
    expect(roof({ ridge: 'MIDDLE' })).toBe(false);
    expect(roof({ fall: 361 })).toBe(false);
    expect(roof({ pitchDeg: Number.NaN })).toBe(false);
    const ground = (g: number) => HomeExteriorSchema.safeParse({ v: 1, ground: { floorAboveGround: g } }).success;
    expect(ground(0)).toBe(true);
    expect(ground(60)).toBe(true);
    expect(ground(-0.1)).toBe(false);
    expect(ground(60.1)).toBe(false);
    const plot = (p: object) => HomeExteriorSchema.safeParse({ v: 1, plot: { style: 'CITY', seed: 1, ...p } }).success;
    expect(plot({ width: 11.9 })).toBe(false);
    expect(plot({ width: 120, depth: 12 })).toBe(true);
    expect(plot({ seed: -1 })).toBe(false);
    expect(plot({ seed: 2 ** 31 })).toBe(false);
    expect(plot({ seed: 1.5 })).toBe(false);
    expect(HomeExteriorSchema.safeParse({ v: 1, plot: { style: 'MOON', seed: 1 } }).success).toBe(false);
  });

  it('takes finishes as MaterialRef and a strict hex colour for the frames', () => {
    const mat = { key: 'facade/render-white' };
    expect(MaterialRefSchema.safeParse(mat).success).toBe(true);
    const good = { v: 1, facade: { wall: mat, plinth: { key: 'facade/stone', productId: UUID }, frames: '#ffffff', byLevel: { L0: mat } } };
    expect(HomeExteriorSchema.safeParse(good).success).toBe(true);
    expect(HomeExteriorSchema.safeParse({ v: 1, facade: { frames: '#FFFFFF' } }).success).toBe(false);
    expect(HomeExteriorSchema.safeParse({ v: 1, facade: { wall: { colorHex: '#aabbcc' } } }).success).toBe(false); // key is required
    expect(HomeExteriorSchema.safeParse({ v: 1, facade: { wall: { key: 'k', colorHex: '#aabbcc', productId: UUID } } }).success).toBe(false); // MaterialRef rule
    expect(HomeExteriorSchema.safeParse({ v: 1, facade: { byLevel: { L0: { nope: 1 } } } }).success).toBe(false);
  });

  it('stays under 2 kB: too many per-level finishes are rejected', () => {
    const many = Object.fromEntries(Array.from({ length: 41 }, (_, i) => [`L${i}`, { key: 'k' }]));
    expect(HomeExteriorSchema.safeParse({ v: 1, facade: { byLevel: many } }).success).toBe(false);
    const big = Object.fromEntries(Array.from({ length: 40 }, (_, i) => [`level-${String(i).padStart(2, '0')}-${'x'.repeat(40)}`, { key: 'facade/some-long-material-key-name' }]));
    const r = HomeExteriorSchema.safeParse({ v: 1, facade: { byLevel: big } });
    expect(JSON.stringify({ v: 1, facade: { byLevel: big } }).length).toBeGreaterThan(HOME_EXTERIOR_MAX_BYTES);
    expect(r.success).toBe(false);
    const small = HomeExteriorSchema.parse(good());
    expect(JSON.stringify(small).length).toBeLessThan(HOME_EXTERIOR_MAX_BYTES);
  });

  it('P3-9 S1b: answers per scanned door (balcony / unscanned room / exterior door), keyed by opening id, strict and capped', () => {
    const id = (i: number) => `0b6f8d3e-2c64-4c7a-9b0a-${String(i).padStart(12, '0')}`;
    const doors = (d: object) => HomeExteriorSchema.safeParse({ v: 1, doors: d });
    expect(doors({ [id(1)]: 'BALCONY', [id(2)]: 'UNSCANNED_ROOM', [id(3)]: 'EXTERIOR_DOOR' }).success).toBe(true);
    expect(HomeExteriorSchema.parse({ v: 1, doors: { [UUID]: 'BALCONY' } }).doors).toEqual({ [UUID]: 'BALCONY' });
    expect(doors({}).success).toBe(true);
    // only the three answers; nothing else as a value
    expect(doors({ [id(1)]: 'GARDEN' }).success).toBe(false);
    expect(doors({ [id(1)]: true }).success).toBe(false);
    expect(doors({ [id(1)]: { answer: 'BALCONY' } }).success).toBe(false);
    // keys are opening ids (`RoomOpening.id` is any non-empty string, in practice a uuid): not empty, at most 64 characters like the per-level keys
    expect(doors({ '': 'BALCONY' }).success).toBe(false);
    expect(doors({ ['x'.repeat(65)]: 'BALCONY' }).success).toBe(false);
    expect(doors({ ['x'.repeat(64)]: 'BALCONY' }).success).toBe(true);
    // the count is capped
    const many = (n: number) => Object.fromEntries(Array.from({ length: n }, (_, i) => [id(i), 'BALCONY']));
    expect(HOME_EXTERIOR_DOORS_MAX).toBe(16);
    expect(doors(many(HOME_EXTERIOR_DOORS_MAX)).success).toBe(true);
    const over = doors(many(HOME_EXTERIOR_DOORS_MAX + 1));
    expect(over.success).toBe(false);
    expect(JSON.stringify(over.error?.issues)).toContain('EXTERIOR_DOORS_TOO_MANY');
    // a full map still fits the byte cap next to a roof, finishes and a plot (the reason the cap is 3 kB and not 2 kB)
    const full = { ...good(), doors: many(HOME_EXTERIOR_DOORS_MAX) };
    expect(JSON.stringify(full).length).toBeLessThan(HOME_EXTERIOR_MAX_BYTES);
    expect(HomeExteriorSchema.safeParse(full).success).toBe(true);
    // even with 64-character ids (the longest a key may be) the full map fits next to a roof and a plot
    const longIds = { v: 1, roof: { type: 'GABLE', pitchDeg: 30, overhang: 0.5, scope: 'TOP' }, plot: { style: 'SUBURB', seed: 9 }, doors: Object.fromEntries(Array.from({ length: HOME_EXTERIOR_DOORS_MAX }, (_, i) => [`${'x'.repeat(60)}${String(i).padStart(4, '0')}`, 'UNSCANNED_ROOM'])) };
    expect(JSON.stringify(longIds).length).toBeLessThan(HOME_EXTERIOR_MAX_BYTES);
    expect(HomeExteriorSchema.safeParse(longIds).success).toBe(true);
    // the strict object still rejects unknown keys next to it, and an array is not a map
    expect(HomeExteriorSchema.safeParse({ v: 1, doors: [UUID] }).success).toBe(false);
    expect(HomeExteriorSchema.safeParse({ v: 1, door: { [UUID]: 'BALCONY' } }).success).toBe(false);
  });

  it('holds no location: no address, coordinate or place field exists anywhere in the schema (KVKK / CON-12)', () => {
    const keys = new Set<string>();
    type Node = { _zod?: { def?: Def }; def?: Def };
    type Def = { shape?: Record<string, Node>; innerType?: Node; in?: Node; getter?: () => Node };
    const walk = (s: Node | undefined, depth = 0): void => {
      if (!s || depth > 6) return;
      const def = s._zod?.def ?? s.def;
      if (!def) return;
      if (def.shape) for (const [k, v] of Object.entries(def.shape)) { keys.add(k); walk(v, depth + 1); }
      if (def.innerType) walk(def.innerType, depth + 1);
      if (def.in) walk(def.in, depth + 1);
      if (def.getter) walk(def.getter(), depth + 1);
    };
    walk(HomeExteriorSchema as unknown as Node);
    expect([...keys].sort()).toEqual(
      // The MaterialRef fields (key, productId, variantId, colorHex) come in through the lazy finish reference.
      ['accessible', 'byLevel', 'colorHex', 'depth', 'doors', 'facade', 'fall', 'floorAboveGround', 'frames', 'ground', 'key', 'overhang', 'parapet', 'pitchDeg', 'plinth', 'plot', 'productId', 'ridge', 'roof', 'roofing', 'scope', 'seed', 'style', 'type', 'v', 'variantId', 'wall', 'width'].sort(),
    );
    const forbidden = /address|adres|lat|lng|lon|coord|geo|location|city|street|parcel|ada|parsel|postal|zip|place/i;
    // `style: 'CITY'` is a value of a generic style enum, not a field; only field names are checked here.
    expect([...keys].filter((k) => forbidden.test(k) && k !== 'plot')).toEqual([]);
  });
});

function good() {
  return { v: 1, roof: { type: 'HIP', pitchDeg: 30, overhang: 0.5, scope: 'TOP' }, facade: { wall: { key: 'facade/render' }, frames: '#333333' }, ground: { floorAboveGround: 3 }, plot: { style: 'SUBURB', seed: 9 } };
}
