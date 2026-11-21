import { describe, expect, it } from 'vitest';
import { isVillaHome } from './homeVilla';

const levels = [{ id: 'l1' }, { id: 'l2' }];
const spaces = [{ id: 'a', levelId: 'l1' }, { id: 'b', levelId: 'l2' }, { id: 'c', levelId: 'l1' }];
const stair = { kind: 'STAIR', spaceAId: 'a', spaceBId: 'b' };
const home = (over: Record<string, unknown> = {}) => ({ levels, spaces, connections: [stair], ...over });

describe('isVillaHome (mirror of apps/api homes.villa.ts isVilla)', () => {
  it('two levels joined by a stair, no building field (old API = unknown): a villa', () => {
    expect(isVillaHome(home())).toBe(true);
  });
  it('buildingUnit null (not in a building): a villa', () => {
    expect(isVillaHome(home({ buildingUnit: null }))).toBe(true);
  });
  it('a unit of a building with ONE unit stays a villa; with two or more it is a flat', () => {
    expect(isVillaHome(home({ buildingUnit: { buildingId: 'b1', unitCount: 1 } }))).toBe(true);
    expect(isVillaHome(home({ buildingUnit: { buildingId: 'b1', unitCount: 2 } }))).toBe(false);
    expect(isVillaHome(home({ buildingUnit: { buildingId: 'b1', unitCount: 7 } }))).toBe(false);
  });
  it('RAMP and LIFT count like a stair', () => {
    expect(isVillaHome(home({ connections: [{ ...stair, kind: 'RAMP' }] }))).toBe(true);
    expect(isVillaHome(home({ connections: [{ ...stair, kind: 'LIFT' }] }))).toBe(true);
  });
  it('one level, or two levels without a vertical connection, is not a villa', () => {
    expect(isVillaHome(home({ levels: [{ id: 'l1' }], spaces: [{ id: 'a', levelId: 'l1' }, { id: 'b', levelId: 'l1' }] }))).toBe(false);
    expect(isVillaHome(home({ connections: [] }))).toBe(false);
    expect(isVillaHome(home({ connections: [{ kind: 'DOOR', spaceAId: 'a', spaceBId: 'b' }] }))).toBe(false);
  });
  it('a stair whose two ends are on one level, that leads outside (null) or names an unknown space does not count', () => {
    expect(isVillaHome(home({ connections: [{ kind: 'STAIR', spaceAId: 'a', spaceBId: 'c' }] }))).toBe(false);
    expect(isVillaHome(home({ connections: [{ kind: 'STAIR', spaceAId: 'a', spaceBId: null }] }))).toBe(false);
    expect(isVillaHome(home({ connections: [{ kind: 'STAIR', spaceAId: 'a', spaceBId: 'zz' }] }))).toBe(false);
  });
});
