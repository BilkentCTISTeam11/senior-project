import type { BuildingFacadeBody } from './buildingExterior';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type * as OffsetRing from './offsetRing';

/**
 * P3-8e Rev 2 item 6: in building mode a failed union of a level falls back to each unit's own union side by side, flagged `LEVEL_APPROXIMATE`
 * (a home keeps the biggest-room fallback of `levelOutlineAt`, which would drop every other unit). polygon-clipping is hard to make throw on
 * demand, so `unionMulti` of `offsetRing` throws here when it is handed more than `limit` parts: the union of all the rooms of a level fails,
 * the union of one unit's rooms (and the closing's own union of two parts) does not.
 */
const failing = vi.hoisted(() => ({ limit: Infinity, calls: 0 }));
vi.mock('./offsetRing', async (importOriginal) => {
  const orig = await importOriginal<typeof OffsetRing>();
  return {
    ...orig,
    unionMulti: (parts: readonly OffsetRing.MultiPoly2[]) => {
      failing.calls++;
      if (parts.length > failing.limit) throw new Error('forced union failure');
      return orig.unionMulti(parts);
    },
  };
});

const { buildBuildingEnvelope, buildingDollhouse } = await import('./buildingExterior');
const { buildEnvelope } = await import('./envelopeFacade');
const { multiArea } = await import('./offsetRing');
type Body = BuildingFacadeBody;

afterEach(() => {
  failing.limit = Infinity;
});

const win = (id: string, wallIndex: number, offset: number) => ({ id, wallIndex, type: 'WINDOW' as const, kind: 'WINDOW' as const, width: 1.2, height: 1.3, sillHeight: 0.9, offset });

/** Three flats of two rooms each, side by side (0.3 m party gaps), on two levels; one room is much bigger than the rest. */
function block(): Body {
  const levels = [{ id: 'B0', kind: 'GROUND', sortOrder: 0, elevation: 0 }, { id: 'B1', kind: 'NORMAL', sortOrder: 1, elevation: 3 }];
  const units = [0, 1, 2].map((u) => ({
    homeId: `U${u}`,
    kind: 'FLAT',
    placement: { bx: u * 7.3, bz: 0, bRotationY: 0 },
    by: 0,
    homeLevels: [{ id: `U${u}-0`, elevation: 0, buildingLevelId: 'B0' }, { id: `U${u}-1`, elevation: 3, buildingLevelId: 'B1' }],
    rooms: [0, 1].flatMap((l) =>
      [0, 1].map((r) => ({
        id: `U${u}l${l}r${r}`, homeLevelId: `U${u}-${l}`, kind: 'ROOM', roomType: null, x: r === 0 ? 0 : 4, z: 0, rotationY: 0, elevation: 0, ceilingHeight: 2.6,
        floorPolygon: r === 0 ? [[0, 0], [4, 0], [4, 5], [0, 5]] as [number, number][] : [[0, 0], [3, 0], [3, 5], [0, 5]] as [number, number][],
        openings: [win(`U${u}l${l}r${r}w`, 0, 1)],
      })),
    ),
  }));
  return { levels, units };
}

describe('building mode: a failed union of a level', () => {
  it('without the failure the three flats are one closed outline per level', () => {
    const r = buildBuildingEnvelope(block(), { wallThickness: 0.3 });
    expect(r.ok).toBe(true);
    for (const lv of r.envelope!.levels) {
      expect(lv.approximate).toBe(false);
      expect(lv.outer).toHaveLength(1);
      expect(multiArea(lv.outer)).toBeGreaterThan(3 * 7 * 5);
    }
    expect(r.notes.some((n) => n.code === 'LEVEL_APPROXIMATE')).toBe(false);
  });

  it('with the union of a whole level failing, every unit is still drawn (side by side) and the level is flagged approximate', () => {
    failing.limit = 2; // six rooms per level fail; two rooms of one unit (and the closing's union of two parts) do not
    const r = buildBuildingEnvelope(block(), { wallThickness: 0.3 });
    expect(r.ok).toBe(true);
    const env = r.envelope!;
    expect(env.levels).toHaveLength(2);
    for (const lv of env.levels) {
      expect(lv.approximate).toBe(true);
      expect(lv.notes.map((n) => n.code)).toContain('LEVEL_APPROXIMATE');
      expect(lv.outer).toHaveLength(3); // one outline per unit, not just the biggest one
      for (const poly of lv.outer) expect(multiArea([poly])).toBeGreaterThan(7 * 5);
    }
    expect(r.notes).toContainEqual(expect.objectContaining({ code: 'LEVEL_APPROXIMATE', levelId: 'B0' }));
    expect(env.segments.flatMap((s) => s.openings).length).toBeGreaterThan(0);
    // the facade is still built from those outlines: windows of all three units are present
    const units = new Set(env.segments.flatMap((s) => s.openings.map((o) => o.spaceId.slice(0, 2))));
    expect(units).toEqual(new Set(['U0', 'U1', 'U2']));
  });

  it('a home (no building mode) keeps its plain fallback: the biggest room only', () => {
    failing.limit = 2;
    const dh = buildingDollhouse(block());
    const home = buildEnvelope(dh.input, { wallThickness: 0.3, stairs: [] });
    expect(home.levels[0]!.approximate).toBe(true);
    expect(home.levels[0]!.outer).toHaveLength(1);
    expect(multiArea(home.levels[0]!.outer)).toBeLessThan(7 * 5 + 1);
  });

  it('when even a unit\'s own union fails the level is still built (flagged), never thrown', () => {
    failing.limit = 1;
    const r = buildBuildingEnvelope(block(), { wallThickness: 0.3 });
    expect(r.ok).toBe(true);
    expect(r.envelope!.levels.every((l) => l.approximate)).toBe(true);
  });
});
