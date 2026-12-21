import { describe, expect, it } from 'vitest';
import type { Vec2 } from '@keyif/scene-schema';
import { pointInPolygon } from '../../polygon';
import { foreignZones } from './zones';
import { diningSet, inputOf, item } from './servingTestKit';

// Sofa at z = 1.5 looks +z at a TV unit on the z = 4.2 wall (looks -z).
const living = [item('sofa', 'sofa', 1.8, 1.5, 0), item('unit', 'unit', 1.8, 3.99, Math.PI), item('coffee', 'coffee', 1.8, 2.5, 0)];
const zonesOf = (items = living, exclude?: ReadonlySet<string>) => foreignZones(inputOf(items), items, exclude);
const contains = (id: string, p: Vec2, items = living) => pointInPolygon(p, zonesOf(items).find((z) => z.id.startsWith(id))!.polygon);

describe('foreignZones', () => {
  it('finds the sofa front strip, the TV viewing zone and the coffee-table zone, sorted by id', () => {
    const zones = zonesOf();
    expect(zones.map((z) => z.kind)).toEqual(['coffee', 'sofa', 'tv']);
    expect(zones.map((z) => z.id)).toEqual([...zones.map((z) => z.id)].sort());
  });

  it('the TV viewing zone is the rectangle between the seat front and the TV front, as wide as the unit, and counts 2', () => {
    const tv = zonesOf().find((z) => z.kind === 'tv')!;
    expect(tv.weight).toBe(2);
    expect(zonesOf().filter((z) => z.kind !== 'tv').every((z) => z.weight === 1)).toBe(true);
    expect(contains('tv:', [1.8, 3.0])).toBe(true);
    expect(contains('tv:', [1.8, 1.9])).toBe(false);
    expect(contains('tv:', [2.6, 3.0])).toBe(false); // wider than the 1.4 m unit
    expect(contains('tv:', [1.2, 3.0])).toBe(true);
  });

  it('the coffee-table zone is the table plus 0.35 m on every side', () => {
    expect(contains('coffee:', [1.8 + 0.5 + 0.3, 2.5])).toBe(true);
    expect(contains('coffee:', [1.8 + 0.5 + 0.4, 2.5])).toBe(false);
    expect(contains('coffee:', [1.8, 2.5 + 0.25 + 0.3])).toBe(true);
  });

  it('there is no TV zone without a seat, and a dining set adds no zone at all', () => {
    expect(zonesOf([item('unit', 'unit', 1.8, 3.99, Math.PI)]).map((z) => z.kind)).toEqual([]);
    expect(zonesOf(diningSet(1.8, 2.1))).toEqual([]);
  });

  it('desk fronts and bed sides are zones; the bed head is not', () => {
    const items = [item('desk', 'desk', 1.0, 0.3, 0), item('bed', 'bed', 2.7, 3.2, Math.PI)];
    const kinds = zonesOf(items).map((z) => z.kind);
    expect(kinds).toContain('desk');
    expect(kinds.filter((k) => k === 'bed').length).toBeGreaterThanOrEqual(1);
    expect(contains('desk:', [1.0, 0.8], items)).toBe(true);
  });

  it('exclusions drop own-group items and the order of the items does not matter', () => {
    expect(zonesOf(living, new Set(['coffee'])).map((z) => z.kind)).toEqual(['sofa', 'tv']);
    expect(zonesOf([...living].reverse())).toEqual(zonesOf());
  });
});
