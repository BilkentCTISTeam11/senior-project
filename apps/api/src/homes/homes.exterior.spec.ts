import { BadRequestException } from '@nestjs/common';
import { describe, expect, it } from 'vitest';
import { HOME_EXTERIOR_MAX_BYTES, HomeExteriorSchema, jsonByteLength } from '@keyif/scene-schema';
import { HOME_EXTERIOR_CAPABILITY, homeExteriorOf, parseHomeExteriorInput } from './homes.exterior';

const refused = (input: unknown) => {
  try {
    parseHomeExteriorInput(input);
  } catch (error) {
    expect(error).toBeInstanceOf(BadRequestException);
    return (error as BadRequestException).getResponse() as { code: string; message: string; details: { path: string; reason: string } };
  }
  throw new Error('expected EXTERIOR_INVALID');
};

describe('home exterior (P3-9 S5): the body is validated by HomeExteriorSchema as a whole', () => {
  const ok = {
    v: 1,
    roof: { type: 'GABLE', pitchDeg: 30, overhang: 0.5, scope: 'TOP' },
    facade: { wall: { key: 'wall/render' }, frames: '#223344' },
    ground: { floorAboveGround: 1.5 },
    plot: { style: 'SUBURB', seed: 42 },
  };

  it('accepts a valid object and returns the parsed value (defaults filled in, exactly what the schema says)', () => {
    expect(parseHomeExteriorInput(ok)).toEqual(ok);
    expect(parseHomeExteriorInput({ v: 1, roof: { type: 'FLAT' } })).toEqual({ v: 1, roof: { type: 'FLAT', scope: 'TOP' } });
    expect(parseHomeExteriorInput({ v: 1 })).toEqual({ v: 1 });
  });

  it('refuses with EXTERIOR_INVALID and the path of zod’s first issue', () => {
    const bad = refused({ ...ok, roof: { type: 'GABLE', pitchDeg: 80 } });
    expect(bad.code).toBe('EXTERIOR_INVALID');
    expect(bad.details.path).toBe('roof.pitchDeg');
    expect(typeof bad.details.reason).toBe('string');
    expect(bad.message).toBe(bad.details.reason);
    expect(refused({ roof: { type: 'FLAT' } }).details.path).toBe('v');
    expect(refused({ ...ok, v: 2 }).details.path).toBe('v');
    expect(refused({ ...ok, plot: { style: 'CITY', seed: 1.5 } }).details.path).toBe('plot.seed');
  });

  it('names an unknown key (the schema is strict: no address or coordinates can be stored)', () => {
    expect(refused({ ...ok, address: 'x' }).details.path).toBe('address');
    expect(refused({ ...ok, plot: { style: 'CITY', seed: 1, address: 'x' } }).details.path).toBe('plot.address');
  });

  it('refuses a non-object: a string, a number, an array, a boolean (null is handled by the caller as "clear")', () => {
    for (const value of ['x', 5, true, [], [ok], undefined]) expect(refused(value).details.path).toBe('');
  });

  it('enforces the byte cap, counted in UTF-8 bytes (not UTF-16 units)', () => {
    const wide = { v: 1, facade: { wall: { key: 'ş'.repeat(1100) } } };
    expect(JSON.stringify(wide).length).toBeLessThan(HOME_EXTERIOR_MAX_BYTES);
    expect(jsonByteLength(wide)).toBeGreaterThan(HOME_EXTERIOR_MAX_BYTES);
    expect(HomeExteriorSchema.safeParse(wide).success).toBe(true); // the schema alone would let it through
    const r = refused(wide);
    expect(r.code).toBe('EXTERIOR_INVALID');
    expect(r.details.reason).toBe('EXTERIOR_TOO_LARGE');
    expect(refused({ v: 1, facade: { wall: { key: 'a'.repeat(2100) } } }).details.reason).toBe('EXTERIOR_TOO_LARGE');
    const fits = { v: 1, facade: { wall: { key: 'a'.repeat(1800) } } };
    expect(parseHomeExteriorInput(fits)).toEqual(fits);
  });

  it('reads a stored value leniently: valid -> the object, null/malformed/unknown version -> null (never a 500)', () => {
    expect(homeExteriorOf(ok)).toEqual(ok);
    expect(homeExteriorOf({ v: 1, roof: { type: 'FLAT' } })).toEqual({ v: 1, roof: { type: 'FLAT', scope: 'TOP' } });
    for (const stored of [null, undefined, 'x', 5, [], {}, { v: 2 }, { v: 1, roof: { type: 'DOME' } }]) expect(homeExteriorOf(stored)).toBeNull();
  });

  it('names its capability', () => {
    expect(HOME_EXTERIOR_CAPABILITY).toBe('home-exterior@1');
  });
});
