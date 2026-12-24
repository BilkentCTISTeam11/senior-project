import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Vec2 } from '@keyif/scene-schema';

/**
 * What each engine function the API calls does when a polygon operation has no result at all (the library fails on the input as given and on the
 * joined input, see `polygonClip.ts`): it answers, or says so in its own way; the error never comes out of it.
 */
const inject = vi.hoisted(() => ({ on: false }));
vi.mock('polygon-clipping', async (importOriginal) => {
  const real = ((await importOriginal()) as { default: Record<string, (...a: unknown[]) => unknown> }).default;
  const wrap = (name: string) => (...a: unknown[]) => {
    if (inject.on) throw new Error(`injected ${name} failure`);
    return real[name]!(...a);
  };
  return { default: { ...real, union: wrap('union'), difference: wrap('difference'), intersection: wrap('intersection') } };
});

import { corpusHomes, homePolygon } from './__fixtures__/homeCorpus';
import { buildingChecks, type MassingUnit } from './buildingMassing';
import { homeAreaTable } from './homeAreaTable';
import { closeFootprint, unionOutlines } from './homeFootprint';
import type { HomePlanInput } from './homePlan';
import { mergeRoomIntoZone, type MergeSide } from './roomMerge';
import { roomStairView } from './roomStairView';
import { stairOverlapEntry, stairPairOverlapArea } from './stairOverlap';
import { seedStairParams } from './stairSeed';
import { createStairSolidChecker } from './stairSolidCheck';
import { clipZonesToFloor, resolveZones } from './zones';

const homes = corpusHomes();
const placed = (input: (typeof homes)[number]['input']) => input.spaces.filter((s) => s.placed && !s.room.invalid && s.room.floorPolygon.length >= 3);

beforeEach(() => {
  inject.on = true;
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
});
afterEach(() => {
  inject.on = false;
  vi.restoreAllMocks();
});

const units = (outlineOf: (input: (typeof homes)[number]['input'], levelId: string) => MassingUnit['levels'][number]['outline']): MassingUnit[] => homes.slice(2, 5).map((h, i) => ({
  homeId: h.id, kind: 'FLAT', placement: { bx: i * 2, bz: 0, bRotationY: 0.1 }, by: 0,
  levels: [{ levelId: 'B0', outline: outlineOf(h.input, h.input.levels[0]!.id), floorY: 0, maxCeiling: 2.6 }],
}));

describe('the engine functions the API calls, when no polygon operation has a result', () => {
  it.each(homes.map((h) => [h.id, h.input] as const))('%s: areas, footprints, stairs and room views still answer', (_, input) => {
    const table = homeAreaTable(input as unknown as HomePlanInput);
    expect(Number.isFinite(table.total)).toBe(true);
    expect(table.rows.length).toBe(input.spaces.filter((s) => s.kind !== undefined).length);

    const closed = closeFootprint(placed(input).map((s) => homePolygon(s)));
    expect(closed.fallback).toBe(true);
    expect(unionOutlines([closed, closed]).outline.length).toBeGreaterThan(0);

    const stairs = input.connections.filter((c) => c.kind === 'STAIR');
    const check = createStairSolidChecker(input as unknown as HomePlanInput);
    for (const c of stairs) {
      check(c as never);
      const entry = stairOverlapEntry(input as never, c as never);
      if (entry) expect(stairPairOverlapArea(entry, entry)).toBeGreaterThanOrEqual(0);
      seedStairParams(input as never, { spaceAId: c.spaceAId, spaceBId: c.spaceBId! });
    }
    // The stairs that a room sees stay the same: which rooms a stair passes is then judged by corners.
    for (const s of input.spaces) {
      const now = roomStairView(input, s.id).stairs.map((e) => `${e.connectionId}:${e.role}`);
      inject.on = false;
      const usual = roomStairView(input, s.id).stairs.map((e) => `${e.connectionId}:${e.role}`);
      inject.on = true;
      expect(now, s.id).toEqual(usual);
    }
  });

  it('building checks answer for units that overlap', () => {
    const all = units((input, levelId) => placed(input).filter((s) => s.levelId === levelId).map((s) => [homePolygon(s)]));
    const r = buildingChecks({ levels: [{ id: 'B0', kind: 'GROUND', sortOrder: 0, elevation: 0 }], units: all });
    expect(Object.keys(r.byUnit)).toHaveLength(3);
  });

  it('zones are refused with a reason or kept, never an exception', () => {
    const floor: Vec2[] = [[0, 0], [8, 0], [8, 5], [0, 5]];
    const zones = [{ id: 'z', name: 'Z', roomType: null, source: 'USER' as const, polygon: [[1, 1], [4, 1], [4, 4], [1, 4]] as Vec2[] }];
    expect(resolveZones(floor, zones)).toHaveProperty('ok');
    expect(clipZonesToFloor(floor, zones)).toHaveProperty('zones');
  });

  it('merging rooms answers with a refusal or a merge, never an exception', () => {
    for (const h of homes) {
      const rooms = placed(h.input);
      for (const a of rooms) {
        for (const b of rooms) {
          if (a === b || a.levelId !== b.levelId) continue;
          const side = (s: typeof a): MergeSide => ({
            spaceId: s.id, roomId: s.room.id, name: s.room.name, kind: s.kind as MergeSide['kind'], roomType: (s.roomType ?? null) as MergeSide['roomType'],
            pose: { x: s.x, z: s.z, rotationY: s.rotationY, elevation: s.elevation }, levelElevation: 0, hasLiveItemsDesign: false,
            document: { ...s.room, walls: s.room.floorPolygon.map((_p, i) => ({ id: `${s.id}-w${i}` })) } as never,
          });
          expect(mergeRoomIntoZone(side(a), side(b)), `${h.id} ${a.id}+${b.id}`).toHaveProperty('ok');
        }
      }
    }
  });
});
