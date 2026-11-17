import { BadRequestException } from '@nestjs/common';
import { describe, expect, it } from 'vitest';
import { buildingExteriorOf, parseBuildingExteriorInput } from './buildings.exterior';

const details = (fn: () => unknown) => {
  try {
    fn();
  } catch (e) {
    expect(e).toBeInstanceOf(BadRequestException);
    return (e as BadRequestException).getResponse() as { code: string; details: { path: string; reason: string } };
  }
  throw new Error('did not throw');
};

describe('parseBuildingExteriorInput', () => {
  it('fills the defaults and rounds the entrance point to a millimetre', () => {
    const out = parseBuildingExteriorInput({ v: 1, roof: {}, entrance: { x: 1.23456, z: -7.0004 } });
    expect(out.roof).toMatchObject({ type: 'HIP', scope: 'WINGS' });
    expect(out.doorsDefault).toBe('ASK');
    expect(out.entrance).toEqual({ x: 1.235, z: -7 });
  });

  it('answers EXTERIOR_INVALID with the path and reason of the first issue; an unknown key is named', () => {
    expect(details(() => parseBuildingExteriorInput({ v: 1, roof: { type: 'HIP', pitchDeg: 80 } }))).toMatchObject({ code: 'EXTERIOR_INVALID', details: { path: 'roof.pitchDeg' } });
    expect(details(() => parseBuildingExteriorInput({ v: 1, address: 'x' })).details.path).toBe('address');
    expect(details(() => parseBuildingExteriorInput('nope')).details.path).toBe('');
  });

  it('refuses an object over the byte cap with EXTERIOR_TOO_LARGE', () => {
    const doors = Object.fromEntries(Array.from({ length: 64 }, (_, i) => [`${'d'.repeat(60)}${String(i).padStart(4, '0')}`, 'UNSCANNED_ROOM']));
    const byLevel = Object.fromEntries(Array.from({ length: 40 }, (_, i) => [`L${String(i).padStart(2, '0')}${'x'.repeat(58)}`, { key: `facade/${'k'.repeat(40)}` }]));
    expect(details(() => parseBuildingExteriorInput({ v: 1, doors, facade: { byLevel } })).details.reason).toBe('EXTERIOR_TOO_LARGE');
  });
});

describe('buildingExteriorOf', () => {
  it('reads null, malformed and unknown versions as null (derived defaults)', () => {
    expect(buildingExteriorOf(null)).toBeNull();
    expect(buildingExteriorOf(undefined)).toBeNull();
    expect(buildingExteriorOf({ v: 9 })).toBeNull();
    expect(buildingExteriorOf({ v: 1, roof: { type: 'X' } })).toBeNull();
    expect(buildingExteriorOf({ v: 1 })).toEqual({ v: 1, doorsDefault: 'ASK' });
  });
});
