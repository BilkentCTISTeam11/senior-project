import { BuildingExteriorSchema } from '@keyif/scene-schema';
import { describe, expect, it } from 'vitest';
import {
  normalizeExterior, parseDecimal, pruneDoors, sameExterior, setDoorAnswer, setDoorsDefault, setEntrance, setFloorAboveGround, setPitch, setRoofType, setWallThickness,
} from './buildingExteriorDraft';

describe('the building exterior draft helpers', () => {
  it('every edit of nothing yields an object the BUILDING schema accepts, and no helper mutates its input', () => {
    const all = [
      setRoofType(null, 'GABLE'), setPitch(null, 35), setWallThickness(null, 0.4), setFloorAboveGround(null, 1.2), setDoorAnswer(null, 'op1', 'BALCONY'),
      setDoorsDefault(null, 'BALCONY'), setEntrance(null, { x: 1.23456, z: -2 }),
    ];
    for (const ex of all) expect(BuildingExteriorSchema.safeParse(ex).success, JSON.stringify(ex)).toBe(true);
    const start = Object.freeze({ v: 1 as const, doorsDefault: 'ASK' as const, roof: Object.freeze({ type: 'HIP' as const, scope: 'WINGS' as const }) });
    expect(() => setPitch(start, 40)).not.toThrow();
  });

  it('the first roof edit keeps the building defaults: HIP and the WINGS scope', () => {
    expect(setPitch(null, 35).roof).toEqual({ type: 'HIP', scope: 'WINGS', pitchDeg: 35 });
    expect(setRoofType(null, 'GABLE').roof).toEqual({ type: 'GABLE', scope: 'WINGS' });
  });

  it('a flat roof drops pitch, overhang, ridge and fall but keeps the scope', () => {
    const ex = setRoofType(setPitch(null, 35), 'FLAT');
    expect(ex.roof).toEqual({ type: 'FLAT', scope: 'WINGS' });
  });

  it('other fields travel through an edit untouched (plot, facade, doors, entrance)', () => {
    const plot = { style: 'CITY' as const, seed: 5 };
    const start = { v: 1 as const, doorsDefault: 'BALCONY' as const, plot, doors: { a: 'BALCONY' as const }, entrance: { x: 1, z: 2 }, wallThickness: 0.3 };
    const next = setRoofType(start, 'FLAT');
    expect(next).toMatchObject({ plot, doors: { a: 'BALCONY' }, entrance: { x: 1, z: 2 }, wallThickness: 0.3, doorsDefault: 'BALCONY' });
  });

  it('empty values remove their key; the entrance is rounded to a millimetre and removable', () => {
    expect(setFloorAboveGround({ v: 1, doorsDefault: 'ASK', ground: { floorAboveGround: 2 } }, 0).ground).toBeUndefined();
    expect(setWallThickness({ v: 1, doorsDefault: 'ASK', wallThickness: 0.4 }, undefined).wallThickness).toBeUndefined();
    expect(setEntrance(null, { x: 1.23456, z: -2.00049 }).entrance).toEqual({ x: 1.235, z: -2 });
    expect(setEntrance(setEntrance(null, { x: 1, z: 1 }), null).entrance).toBeUndefined();
  });

  it('null and an empty object mean the same; schema defaults do not make a difference', () => {
    expect(sameExterior(null, { v: 1, doorsDefault: 'ASK' })).toBe(true);
    expect(sameExterior(null, setDoorsDefault(null, 'BALCONY'))).toBe(false);
    expect(sameExterior({ v: 1, doorsDefault: 'ASK', roof: { type: 'HIP', scope: 'WINGS' } }, { v: 1, doorsDefault: 'ASK', roof: { type: 'HIP', scope: 'WINGS' } })).toBe(true);
    expect(sameExterior(setRoofType(null, 'FLAT'), null)).toBe(false);
    expect(normalizeExterior({ v: 1, doorsDefault: 'ASK', roof: { type: 'HIP' } } as never).roof?.scope).toBe('WINGS');
  });

  it('stale door answers are pruned and the empty record disappears', () => {
    const ex = { v: 1 as const, doorsDefault: 'ASK' as const, doors: { a: 'BALCONY' as const, b: 'EXTERIOR_DOOR' as const } };
    expect(pruneDoors(ex, ['a']).doors).toEqual({ b: 'EXTERIOR_DOOR' });
    expect(pruneDoors(ex, ['a', 'b']).doors).toBeUndefined();
    expect(pruneDoors(ex, ['zzz'])).toBe(ex);
  });

  it('parses typed decimals with comma or point, and refuses everything else', () => {
    expect(parseDecimal('0,35')).toBe(0.35);
    expect(parseDecimal(' 12.5 ')).toBe(12.5);
    expect(parseDecimal('')).toBeNull();
    expect(parseDecimal('-1')).toBe('invalid');
    expect(parseDecimal('1e3')).toBe('invalid');
  });
});
