import { describe, expect, it } from 'vitest';
import {
  BUILDING_EXTERIOR_DOORS_MAX,
  BUILDING_EXTERIOR_MAX_BYTES,
  BuildingExteriorSchema,
  HomeExteriorSchema,
} from './index';

const UUID = '0b6f8d3e-2c64-4c7a-9b0a-0d2f4e5a6b7c';

describe('BuildingExteriorSchema (P3-8e S3)', () => {
  it('parses the minimal object and fills the roof defaults (HIP, WINGS) only when a roof object is given', () => {
    expect(BuildingExteriorSchema.parse({ v: 1 })).toEqual({ v: 1, doorsDefault: 'ASK' });
    const roof = BuildingExteriorSchema.parse({ v: 1, roof: {} }).roof;
    expect(roof).toMatchObject({ type: 'HIP', scope: 'WINGS' });
  });

  it('keeps the TOP / ALL / WINGS scopes of a roof and refuses other values', () => {
    for (const scope of ['TOP', 'ALL', 'WINGS'])
      expect(BuildingExteriorSchema.parse({ v: 1, roof: { type: 'GABLE', scope } }).roof?.scope).toBe(scope);
    expect(BuildingExteriorSchema.safeParse({ v: 1, roof: { type: 'GABLE', scope: 'MOST' } }).success).toBe(false);
    expect(BuildingExteriorSchema.safeParse({ v: 1, roof: { type: 'DOME' } }).success).toBe(false);
  });

  it('is strict and versioned', () => {
    expect(BuildingExteriorSchema.safeParse({ v: 1, extra: 1 }).success).toBe(false);
    expect(BuildingExteriorSchema.safeParse({ v: 1, plot: { style: 'CITY', seed: 1, address: 'x' } }).success).toBe(false);
    expect(BuildingExteriorSchema.safeParse({ v: 2 }).success).toBe(false);
    expect(BuildingExteriorSchema.safeParse({}).success).toBe(false);
  });

  it('holds the ranges: wall thickness, pitch, overhang, ground, entrance', () => {
    const p = (o: object) => BuildingExteriorSchema.safeParse({ v: 1, ...o }).success;
    expect(p({ wallThickness: 0.05 })).toBe(true);
    expect(p({ wallThickness: 1 })).toBe(true);
    expect(p({ wallThickness: 0.04 })).toBe(false);
    expect(p({ wallThickness: 1.01 })).toBe(false);
    expect(p({ roof: { type: 'HIP', pitchDeg: 4.9 } })).toBe(false);
    expect(p({ roof: { type: 'HIP', pitchDeg: 50 } })).toBe(true);
    expect(p({ roof: { type: 'HIP', overhang: 1.01 } })).toBe(false);
    expect(p({ ground: { floorAboveGround: 60.1 } })).toBe(false);
    expect(p({ entrance: { x: 12.5, z: -3 } })).toBe(true);
    expect(p({ entrance: null })).toBe(true);
    expect(p({ entrance: { x: 12.5 } })).toBe(false);
    expect(p({ entrance: { x: Number.NaN, z: 0 } })).toBe(false);
    expect(p({ entrance: { x: 1, z: 1, id: 'seg' } })).toBe(false);
    expect(p({ entrance: { x: 1e7, z: 0 } })).toBe(false);
  });

  it('takes door answers by opening id, at most the cap, and a bulk default', () => {
    expect(BuildingExteriorSchema.safeParse({ v: 1, doors: { [UUID]: 'EXTERIOR_DOOR' }, doorsDefault: 'BALCONY' }).success).toBe(true);
    expect(BuildingExteriorSchema.safeParse({ v: 1, doors: { [UUID]: 'WINDOW' } }).success).toBe(false);
    expect(BuildingExteriorSchema.safeParse({ v: 1, doorsDefault: 'ALL' }).success).toBe(false);
    const many = (n: number) => Object.fromEntries(Array.from({ length: n }, (_, i) => [`d${i}`, 'BALCONY']));
    expect(BuildingExteriorSchema.safeParse({ v: 1, doors: many(BUILDING_EXTERIOR_DOORS_MAX) }).success).toBe(true);
    const over = BuildingExteriorSchema.safeParse({ v: 1, doors: many(BUILDING_EXTERIOR_DOORS_MAX + 1) });
    expect(over.success).toBe(false);
    expect(over.error?.issues[0]?.message).toBe('EXTERIOR_DOORS_TOO_MANY');
  });

  it('caps the serialised size', () => {
    const level = (i: number) => `L${String(i).padStart(2, '0')}${'x'.repeat(58)}`;
    const byLevel = Object.fromEntries(Array.from({ length: 40 }, (_, i) => [level(i), { key: `facade/${'k'.repeat(40)}` }]));
    const doors = Object.fromEntries(Array.from({ length: 64 }, (_, i) => [`${'d'.repeat(60)}${String(i).padStart(4, '0')}`, 'UNSCANNED_ROOM']));
    const body = { v: 1, facade: { byLevel }, doors };
    const r = BuildingExteriorSchema.safeParse(body);
    expect(JSON.stringify(body).length).toBeGreaterThan(BUILDING_EXTERIOR_MAX_BYTES);
    expect(r.success).toBe(false);
    expect(r.error?.issues.map((i) => i.message)).toContain('EXTERIOR_TOO_LARGE');
    expect(BUILDING_EXTERIOR_MAX_BYTES).toBe(8192);
    expect(BUILDING_EXTERIOR_DOORS_MAX).toBe(64);
  });

  it('is independent of the home schema (a home object with a building-only key fails there)', () => {
    expect(HomeExteriorSchema.safeParse({ v: 1, entrance: { x: 1, z: 2 } }).success).toBe(false);
  });

  it('holds no location field (KVKK / CON-12): the entrance is a plan point, nothing else', () => {
    const out = BuildingExteriorSchema.parse({ v: 1, entrance: { x: 1, z: 2 }, plot: { style: 'CITY', seed: 3 } });
    expect(Object.keys(out).sort()).toEqual(['doorsDefault', 'entrance', 'plot', 'v']);
  });
});
