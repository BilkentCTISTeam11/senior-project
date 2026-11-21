import { describe, expect, it } from 'vitest';
import { buildBuildingEnvelope, buildingFloorAboveGround, type BuildingFacadeBody } from './buildingExterior';
import { SYNTHETIC_NOISE_HEAVY, SYNTHETIC_NOISE_ROOMS, syntheticBuildingRooms, type SyntheticBuildingNoise } from './buildingSynthetic';
import { buildBuildingRoofs, resolveBuildingRoofSettings, roofPatches } from './envelopeRoof';
import { intersectMulti, multiArea, offsetMulti, unionMulti, differenceMulti } from './offsetRing';
import { SURROUNDINGS_GROUND_DROP, surroundingsInputFor } from './surroundings';

/** Review of 44166ed7 (P3-8e S1): realistic noise, storey snapping, the plinth, the eave flap, the stagger. */

const terraces = (body: BuildingFacadeBody) => {
  const r = buildBuildingEnvelope(body, { wallThickness: 0.3 });
  // scope TOP: every patch below the top is a flat TERRACE, so a spurious setback strip shows up as a patch
  return roofPatches(r.envelope!, resolveBuildingRoofSettings({ scope: 'TOP' })).filter((p) => p.kind === 'TERRACE');
};

describe('noise between stacked storeys makes no terrace strips at the slab lines', () => {
  const STRONG: SyntheticBuildingNoise = { partition: 0.12, unitShift: 0.07, unitRotationDeg: 0.3, roomRotationDeg: 0.5, cornerJitter: 0.01 };
  for (const [name, noise] of [['rooms +-0.3 deg', SYNTHETIC_NOISE_ROOMS], ['heavy', SYNTHETIC_NOISE_HEAVY], ['strong (+-7 cm per flat)', STRONG]] as const) {
    for (const seed of [1, 2, 3]) {
      it(`24 flats, ${name}, seed ${seed}: no terrace patch`, () => {
        const t = terraces(syntheticBuildingRooms({ levels: 6, unitsPerLevel: 4, roomsPerUnit: 6, seed, noise }));
        expect(t.map((p) => p.area.toFixed(2))).toEqual([]);
      });
    }
  }

  it('a real setback (a 3-storey wing beside the 6-storey block) still gets exactly one terrace, on the wing, with noise', () => {
    const body = syntheticBuildingRooms({ levels: 6, unitsPerLevel: 4, roomsPerUnit: 6, seed: 1, wingLevels: 3, noise: SYNTHETIC_NOISE_HEAVY });
    const t = terraces(body);
    expect(t).toHaveLength(1);
    expect(t[0]!.area).toBeGreaterThan(20);
    expect(t[0]!.levelId).toBe('B2');
  });

  it('a setback of 1 m (a block 1 m narrower than the storey below) is kept', () => {
    const body = syntheticBuildingRooms({ levels: 3, unitsPerLevel: 1, roomsPerUnit: 4, seed: 1, noise: SYNTHETIC_NOISE_ROOMS });
    // the top storey's unit stands 1 m further back: a 1 m strip stays open on the level below (and the storey overhangs 1 m on the other side)
    const top = body.units.filter((u) => u.by === 6);
    for (const u of top) u.placement = { ...u.placement!, bz: u.placement!.bz + 1 };
    const t = terraces(body);
    expect(t.length).toBeGreaterThanOrEqual(1);
    expect(Math.max(...t.map((p) => p.area))).toBeGreaterThan(5);
  });
});

describe('a building whose lowest skinned level stands above the ground reaches the ground (plinth)', () => {
  const body = () => {
    const b = syntheticBuildingRooms({ levels: 3, unitsPerLevel: 2, roomsPerUnit: 4, seed: 1 });
    b.levels[0]!.kind = 'SEMI_BASEMENT';
    b.levels[1]!.kind = 'GROUND';
    return b;
  };

  it('GROUND 3 m above a skipped semi-basement, floorAboveGround 1.2: no gap between the skin and the ground plane', () => {
    const r = buildBuildingEnvelope(body(), { wallThickness: 0.3, floorAboveGround: 1.2 });
    const env = r.envelope!;
    expect(env.levels[0]!.levelId).toBe('B1');
    expect(env.floorAboveGround).toBeCloseTo(1.2, 9);
    expect(buildingFloorAboveGround(r)).toBeCloseTo(1.2, 9);
    const s = surroundingsInputFor(r.ground!, { homeId: 'b', floorAboveGround: buildingFloorAboveGround(r), lod: 'LOW' });
    const plane = s.groundY + SURROUNDINGS_GROUND_DROP;
    expect(env.levels[0]!.baseY).toBeLessThanOrEqual(plane + 1e-9);
    expect(env.levels[0]!.plinthDrop).toBeCloseTo(1.2, 9);
    for (const seg of env.segments.filter((x) => x.levelId === 'B1')) expect(seg.y0).toBeLessThanOrEqual(plane + 1e-9);
    // the plinth carries no window: every opening starts above the floor of B1
    for (const seg of env.segments.filter((x) => x.levelId === 'B1')) for (const o of seg.openings) expect(o.y0).toBeGreaterThanOrEqual(3 - 1e-6);
  });

  it('floorAboveGround 0: no plinth, the slab underside stays the base', () => {
    const r = buildBuildingEnvelope(body(), { wallThickness: 0.3 });
    const lv = r.envelope!.levels[0]!;
    expect(lv.plinthDrop).toBeUndefined();
    expect(lv.baseY).toBeCloseTo(3 - 0.1, 9);
  });

  it('the typed value is not the envelope value when the ground level has no rooms: the helper says which to use', () => {
    const b = body();
    // no room on the GROUND level B1: the lowest skinned floor is B2's, 3 m higher than the ground level's
    for (const u of b.units) u.rooms = u.rooms.filter((r) => u.homeLevels.find((h) => h.id === r.homeLevelId)?.buildingLevelId !== 'B1');
    const r = buildBuildingEnvelope(b, { wallThickness: 0.3, floorAboveGround: 1.2 });
    expect(buildingFloorAboveGround(r)).toBeCloseTo(4.2, 9);
  });
});

describe('a hip roof next to a taller wing has no eave flap in front of the taller facade', () => {
  it('the eave of the low wing ends at the taller wall: nothing of the roof lies in the overhang band of a higher outer face outside its own patch', () => {
    const body = syntheticBuildingRooms({ levels: 4, unitsPerLevel: 2, roomsPerUnit: 6, seed: 1, wingLevels: 2 });
    const env = buildBuildingEnvelope(body, { wallThickness: 0.3 }).envelope!;
    const settings = resolveBuildingRoofSettings({ type: 'HIP', scope: 'WINGS', overhang: 0.5 });
    const roofs = buildBuildingRoofs(env, settings);
    const patches = new Map(roofPatches(env, settings).map((p) => [p.id, p.polygon]));
    const low = roofs.filter((r) => r.levelId === 'B1');
    expect(low.length).toBeGreaterThan(0);
    for (const roof of low) {
      const floor = env.levels.find((l) => l.levelId === roof.levelId)!.floorY;
      const higher = env.levels.filter((l) => l.floorY > floor + 0.05);
      const band = unionMulti(higher.map((l) => offsetMulti(l.outer, roof.overhang - 0.01)));
      const flap = differenceMulti(band, [patches.get(roof.patchId)!]);
      expect(multiArea(intersectMulti(roof.grown, flap))).toBeLessThan(1e-3);
      for (const c of roof.cells) expect(multiArea(intersectMulti([[c.ring, ...c.holes]], flap))).toBeLessThan(1e-3);
      // the roof is still there, and its free eaves are kept
      expect(multiArea(roof.grown)).toBeGreaterThan(patches.get(roof.patchId)! ? multiArea([patches.get(roof.patchId)!]) : 0);
    }
  });
});

describe('the stagger option puts every other unit one room depth back', () => {
  it('3 m (one room depth), so the neighbours still touch over 3 m and the plan has notches, not pinched corners', () => {
    const body = syntheticBuildingRooms({ levels: 1, unitsPerLevel: 2, roomsPerUnit: 6, seed: 1, stagger: true });
    expect(body.units[0]!.placement!.bz).toBe(0);
    expect(body.units[1]!.placement!.bz).toBe(3);
    const r = buildBuildingEnvelope(body, { wallThickness: 0.3 });
    const outer = r.envelope!.levels[0]!.outer;
    // one piece, no hole; a staircase of eight corners, not two blocks pinched at a corner
    expect(outer).toHaveLength(1);
    expect(outer[0]).toHaveLength(1);
    expect(outer[0]![0]).toHaveLength(8);
  });
});

describe('the unit outlines are cached per unit and level and the second pass reuses them', () => {
  it('doorsDefault BALCONY (a possible second pass over the same composed input) gives the same level outlines as ASK', () => {
    const body = syntheticBuildingRooms({ levels: 3, unitsPerLevel: 3, roomsPerUnit: 6, seed: 1, noise: SYNTHETIC_NOISE_HEAVY });
    const a = buildBuildingEnvelope(body, { wallThickness: 0.3 });
    const b = buildBuildingEnvelope(body, { wallThickness: 0.3, doorsDefault: 'BALCONY' });
    expect(b.passes).toBeGreaterThanOrEqual(1);
    expect(b.envelope!.levels.map((l) => l.outer)).toEqual(a.envelope!.levels.map((l) => l.outer));
  });

  it('heavy noise: a unit outline per level is a handful of vertices, not one corner per rotated room', () => {
    const body = syntheticBuildingRooms({ levels: 2, unitsPerLevel: 1, roomsPerUnit: 6, seed: 1, noise: SYNTHETIC_NOISE_HEAVY });
    const lv = buildBuildingEnvelope(body, { wallThickness: 0.3 }).envelope!.levels[0]!;
    expect(lv.outer).toHaveLength(1);
    expect(lv.outer[0]!.length).toBe(1);
    expect(lv.outer[0]![0]!.length).toBeLessThanOrEqual(12);
    expect(lv.outline.reduce((s, p) => s + p.reduce((t, ring) => t + ring.length, 0), 0)).toBeLessThanOrEqual(64);
  });
});
